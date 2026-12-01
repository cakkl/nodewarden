/**
 * 邮箱地址变更的单元测试。
 *
 * 覆盖两层：
 * - 服务层（`email-change.ts`）：码的生成/校验/过期/尝试上限/重发配额；
 * - handler 层：只走**不需要 SMTP 握手**的路径 —— 自助第一步的「未验证 / 密码错 / 查重 /
 *   未配置邮件」四个拒绝分支，以及**管理员预置 + 第二步落库**的完整链路
 *   （预置不发信，因此完成动作可以端到端验证）。
 *
 * 发信本身由 `mail-smtp-client.test.ts` 覆盖，这里不重复。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { AuthService } from '../src/services/auth';
import {
  ADMIN_TTL_MS,
  MAX_ATTEMPTS,
  SELF_TTL_MS,
  checkSelfSendQuota,
  clearPendingChange,
  issueChangeCode,
  readPendingChange,
  verifyChangeCode,
} from '../src/services/email-change';
import {
  handleAdminCancelEmailPreset,
  handleAdminPresetEmailChange,
  handleCancelMyEmailChange,
  handleGetEmailChangeStatus,
  handlePostEmail,
  handlePostEmailToken,
} from '../src/handlers/account-email-change';
import type { Env, User } from '../src/types';
import { getUserById } from '../src/services/storage-user-repo';
import { TEST_JWT_SECRET, createSchemaDatabase, insertUser } from './lib/test-harness';

const USER_ID = '3d9a7b10-55c4-4f2e-8a51-0c6e4b7d9f21';
const USER_EMAIL = 'change@example.test';
const ADMIN_ID = 'c1a4e880-1f77-4b2c-9d3a-6b8f0e2c4d55';
const CLIENT_HASH = 'client-hash-v1';
const NEW_EMAIL = 'brand-new@example.test';

async function setup(options: { verified?: boolean; optIn?: boolean; twoFactorEmail?: boolean } = {}) {
  const handle = await createSchemaDatabase();
  const env = { DB: handle.db, JWT_SECRET: TEST_JWT_SECRET } as unknown as Env;
  const auth = new AuthService(env);
  const stored = await auth.hashPasswordServer(CLIENT_HASH);
  insertUser(handle.connection, USER_ID, { email: USER_EMAIL, masterPasswordHash: stored });
  insertUser(handle.connection, ADMIN_ID, { email: 'admin@example.test', role: 'admin', masterPasswordHash: stored });
  handle.connection
    .prepare('UPDATE users SET email_verified = ?, mail_opt_in = ?, two_factor_email_enabled = ? WHERE id = ?')
    .run(options.verified === false ? 0 : 1, options.optIn ? 1 : 0, options.twoFactorEmail ? 1 : 0, USER_ID);
  const user = await getUserById(handle.db, USER_ID);
  assert.ok(user, '测试用户应能被读出');
  return { handle, env, user: user as User };
}

function post(path: string, body: unknown): Request {
  return new Request(`https://vault.example.test${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function get(path: string): Request {
  return new Request(`https://vault.example.test${path}`, { method: 'GET' });
}

// ---------------------------------------------------------------- 服务层

test('服务层：正确码通过；换地址、错码、超次数、过期各有明确结果', async () => {
  const { handle, env } = await setup();
  const now = new Date('2026-06-01T00:00:00.000Z');
  const issued = await issueChangeCode(handle.db, {
    userId: USER_ID,
    kind: 'self',
    newEmail: NEW_EMAIL,
    secret: env.JWT_SECRET,
  }, now);
  assert.equal(issued.code.length, 6);

  const ok = await verifyChangeCode(
    handle.db,
    { userId: USER_ID, newEmail: NEW_EMAIL, code: issued.code, secret: env.JWT_SECRET },
    now
  );
  assert.equal(ok, 'ok');

  // 换一个目标地址：即使码对也不能用（防止「验证过的地址」与「写入的地址」不是同一个）
  const mismatchEmail = await verifyChangeCode(
    handle.db,
    { userId: USER_ID, newEmail: 'other@example.test', code: issued.code, secret: env.JWT_SECRET },
    now
  );
  assert.equal(mismatchEmail, 'email-mismatch');

  // 错码累计到上限后整条作废
  let last = '';
  for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
    last = await verifyChangeCode(
      handle.db,
      { userId: USER_ID, newEmail: NEW_EMAIL, code: '000000', secret: env.JWT_SECRET },
      now
    );
  }
  assert.equal(last, 'too-many-attempts');
  assert.equal(await readPendingChange(handle.db, USER_ID), null, '超次数后待确认记录应被清掉');

  // 过期
  const second = await issueChangeCode(handle.db, {
    userId: USER_ID,
    kind: 'self',
    newEmail: NEW_EMAIL,
    secret: env.JWT_SECRET,
  }, now);
  const expired = await verifyChangeCode(
    handle.db,
    { userId: USER_ID, newEmail: NEW_EMAIL, code: second.code, secret: env.JWT_SECRET },
    new Date(now.getTime() + SELF_TTL_MS + 1000)
  );
  assert.equal(expired, 'expired');
});

test('服务层：管理员预置用 72 小时有效期', async () => {
  const { handle, env } = await setup();
  const now = new Date('2026-06-01T00:00:00.000Z');
  const issued = await issueChangeCode(handle.db, {
    userId: USER_ID,
    kind: 'admin',
    newEmail: NEW_EMAIL,
    secret: env.JWT_SECRET,
    createdBy: ADMIN_ID,
  }, now);
  assert.equal(issued.expiresAt, new Date(now.getTime() + ADMIN_TTL_MS).toISOString());
  const pending = await readPendingChange(handle.db, USER_ID);
  assert.equal(pending?.kind, 'admin');
  assert.equal(pending?.createdBy, ADMIN_ID);
});

test('服务层：自助重发 60 秒内被拒（管理员预置不受此限）', async () => {
  const { handle, env } = await setup();
  const now = new Date('2026-06-02T00:00:00.000Z');
  await issueChangeCode(handle.db, { userId: USER_ID, kind: 'self', newEmail: NEW_EMAIL, secret: env.JWT_SECRET }, now);
  const quota = await checkSelfSendQuota(handle.db, USER_ID, new Date(now.getTime() + 10_000));
  assert.equal(quota.allowed, false);
  assert.equal(quota.allowed === false && quota.reason, 'too-soon');
});

// ---------------------------------------------------------------- 第一步（不发信的分支）

test('第一步：未验证邮箱 ⇒ 400，且不写待确认记录', async () => {
  const { handle, env, user } = await setup({ verified: false });
  const response = await handlePostEmailToken(
    post('/accounts/email-token', { newEmail: NEW_EMAIL, masterPasswordHash: CLIENT_HASH }),
    env,
    user
  );
  assert.equal(response.status, 400);
  assert.equal(await readPendingChange(handle.db, USER_ID), null);
});

test('第一步：主密码错 ⇒ 400', async () => {
  const { handle, env, user } = await setup();
  const response = await handlePostEmailToken(
    post('/accounts/email-token', { newEmail: NEW_EMAIL, masterPasswordHash: 'wrong-hash' }),
    env,
    user
  );
  assert.equal(response.status, 400);
  assert.equal(await readPendingChange(handle.db, USER_ID), null);
});

test('第一步：新邮箱已被占用 ⇒ 409（文案与官方一致）', async () => {
  const { handle, env, user } = await setup();
  insertUser(handle.connection, 'a1b2c3d4-0000-4000-8000-000000000001', { email: NEW_EMAIL });
  const response = await handlePostEmailToken(
    post('/accounts/email-token', { newEmail: NEW_EMAIL, masterPasswordHash: CLIENT_HASH }),
    env,
    user
  );
  assert.equal(response.status, 409);
  assert.match(String(((await response.json()) as { error_description?: string }).error_description), /already in use/i);
});

test('第一步：服务器未配置邮件 ⇒ 503（不能让用户干等）', async () => {
  const { env, user } = await setup();
  const response = await handlePostEmailToken(
    post('/accounts/email-token', { newEmail: NEW_EMAIL, masterPasswordHash: CLIENT_HASH }),
    env,
    user
  );
  assert.equal(response.status, 503);
});

// ---------------------------------------------------------------- 第二步（完整落库）

async function presetCode(handle: Awaited<ReturnType<typeof setup>>['handle'], env: Env) {
  const actor = (await getUserById(handle.db, ADMIN_ID)) as User;
  const response = await handleAdminPresetEmailChange(
    post(`/api/admin/users/${USER_ID}/email-preset`, { newEmail: NEW_EMAIL, masterPasswordHash: CLIENT_HASH }),
    env,
    actor,
    USER_ID
  );
  assert.equal(response.status, 200);
  const body = (await response.json()) as { code: string; newEmail: string };
  return body;
}

function confirmBody(code: string) {
  return {
    newEmail: NEW_EMAIL,
    token: code,
    masterPasswordHash: CLIENT_HASH,
    newMasterPasswordHash: 'new-client-hash',
    key: '2.new-iv|new-data|new-mac',
  };
}

test('管理员预置：返回一次性码，且不改动 users 行', async () => {
  const { handle, env } = await setup();
  const body = await presetCode(handle, env);
  assert.match(body.code, /^\d{6}$/);
  const row = handle.connection.prepare('SELECT email, email_verified FROM users WHERE id = ?').get(USER_ID) as {
    email: string;
    email_verified: number;
  };
  assert.equal(row.email, USER_EMAIL, '预置阶段不得改动邮箱');
  assert.equal(row.email_verified, 1, '预置阶段不得改动验证状态');
});

test('第二步（管理员预置）：一次写入并重置偏好、清会话', async () => {
  const { handle, env, user } = await setup({ optIn: true, twoFactorEmail: true });
  const before = handle.connection
    .prepare('SELECT security_stamp, master_password_hash FROM users WHERE id = ?')
    .get(USER_ID) as { security_stamp: string; master_password_hash: string };
  handle.connection
    .prepare('INSERT INTO refresh_tokens(token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run('token-a', USER_ID, Date.now() + 86_400_000, Date.now());

  const { code } = await presetCode(handle, env);
  const response = await handlePostEmail(post('/accounts/email', confirmBody(code)), env, user);
  assert.equal(response.status, 200);

  const row = handle.connection
    .prepare(
      'SELECT email, master_password_hash, key, security_stamp, email_verified, mail_opt_in, two_factor_email_enabled FROM users WHERE id = ?'
    )
    .get(USER_ID) as Record<string, unknown>;
  assert.equal(row.email, NEW_EMAIL);
  assert.notEqual(row.master_password_hash, before.master_password_hash, '必须换成客户端提交的新哈希');
  assert.equal(row.key, '2.new-iv|new-data|new-mac');
  assert.notEqual(row.security_stamp, before.security_stamp, '安全戳必须轮换（强制重新登录）');
  assert.equal(row.email_verified, 0, '管理员预置没发信 ⇒ 不得假装已验证');
  assert.equal(row.mail_opt_in, 0, '新地址从未同意过收通知');
  assert.equal(row.two_factor_email_enabled, 0, '与官方 web vault 的警告一致');

  const tokens = handle.connection.prepare('SELECT COUNT(*) AS count FROM refresh_tokens WHERE user_id = ?').get(USER_ID) as { count: number };
  assert.equal(tokens.count, 0, '旧会话必须全部作废');
  assert.equal(await readPendingChange(handle.db, USER_ID), null);
});

test('第二步（自助）：落库后 email_verified = 1', async () => {
  const { handle, env, user } = await setup();
  const issued = await issueChangeCode(handle.db, {
    userId: USER_ID,
    kind: 'self',
    newEmail: NEW_EMAIL,
    secret: env.JWT_SECRET,
  });
  const response = await handlePostEmail(post('/accounts/email', confirmBody(issued.code)), env, user);
  assert.equal(response.status, 200);
  const row = handle.connection.prepare('SELECT email, email_verified FROM users WHERE id = ?').get(USER_ID) as {
    email: string;
    email_verified: number;
  };
  assert.equal(row.email, NEW_EMAIL);
  assert.equal(row.email_verified, 1, '自助路径已收到码 ⇒ 新地址已验证');
});

test('第二步：KDF 与库中不同 ⇒ 400，且邮箱不变', async () => {
  const { handle, env, user } = await setup();
  const issued = await issueChangeCode(handle.db, {
    userId: USER_ID,
    kind: 'self',
    newEmail: NEW_EMAIL,
    secret: env.JWT_SECRET,
  });
  const response = await handlePostEmail(
    post('/accounts/email', { ...confirmBody(issued.code), kdfIterations: 1_000_000 }),
    env,
    user
  );
  assert.equal(response.status, 400);
  const row = handle.connection.prepare('SELECT email FROM users WHERE id = ?').get(USER_ID) as { email: string };
  assert.equal(row.email, USER_EMAIL);
});

test('第二步：缺 newMasterPasswordHash / key ⇒ 400（否则会留下「能登录但解不开」的账户）', async () => {
  const { handle, env, user } = await setup();
  const issued = await issueChangeCode(handle.db, {
    userId: USER_ID,
    kind: 'self',
    newEmail: NEW_EMAIL,
    secret: env.JWT_SECRET,
  });
  const response = await handlePostEmail(
    post('/accounts/email', { newEmail: NEW_EMAIL, token: issued.code, masterPasswordHash: CLIENT_HASH }),
    env,
    user
  );
  assert.equal(response.status, 400);
});

test('第二步：码错 ⇒ 400，且邮箱不变', async () => {
  const { handle, env, user } = await setup();
  await issueChangeCode(handle.db, {
    userId: USER_ID,
    kind: 'self',
    newEmail: NEW_EMAIL,
    secret: env.JWT_SECRET,
  });
  const response = await handlePostEmail(post('/accounts/email', confirmBody('000000')), env, user);
  assert.equal(response.status, 400);
  const row = handle.connection.prepare('SELECT email FROM users WHERE id = ?').get(USER_ID) as { email: string };
  assert.equal(row.email, USER_EMAIL);
});

// ---------------------------------------------------------------- 状态与作废

test('状态端点：未验证 ⇒ canSelfService=false；有待确认 ⇒ 回显目标地址', async () => {
  const { handle, env, user } = await setup({ verified: false });
  const first = (await (await handleGetEmailChangeStatus(get('/api/accounts/email-change'), env, user)).json()) as {
    canSelfService: boolean;
    pending: unknown;
  };
  assert.equal(first.canSelfService, false);
  assert.equal(first.pending, null);

  await issueChangeCode(handle.db, {
    userId: USER_ID,
    kind: 'admin',
    newEmail: NEW_EMAIL,
    secret: env.JWT_SECRET,
    createdBy: ADMIN_ID,
  });
  const second = (await (await handleGetEmailChangeStatus(get('/api/accounts/email-change'), env, user)).json()) as {
    pending: { newEmail: string; kind: string } | null;
  };
  assert.equal(second.pending?.newEmail, NEW_EMAIL);
  assert.equal(second.pending?.kind, 'admin');
});

test('管理员作废预置：清掉待确认记录', async () => {
  const { handle, env } = await setup();
  await presetCode(handle, env);
  const actor = (await getUserById(handle.db, ADMIN_ID)) as User;
  const response = await handleAdminCancelEmailPreset(
    new Request(`https://vault.example.test/api/admin/users/${USER_ID}/email-preset`, { method: 'DELETE' }),
    env,
    actor,
    USER_ID
  );
  assert.equal(response.status, 200);
  assert.equal(await readPendingChange(handle.db, USER_ID), null);
  // 二次作废 ⇒ 404（没有待确认记录可清）
  const again = await handleAdminCancelEmailPreset(
    new Request(`https://vault.example.test/api/admin/users/${USER_ID}/email-preset`, { method: 'DELETE' }),
    env,
    actor,
    USER_ID
  );
  assert.equal(again.status, 404);
});

test('用户自己放弃待确认的新邮箱（管理员预置也适用）', async () => {
  const { handle, env, user } = await setup();
  await presetCode(handle, env);
  assert.ok(await readPendingChange(handle.db, USER_ID), '预置后应有待确认记录');

  const response = await handleCancelMyEmailChange(
    new Request('https://vault.example.test/api/accounts/email-change', { method: 'DELETE' }),
    env,
    user
  );
  assert.equal(response.status, 200);
  assert.equal(await readPendingChange(handle.db, USER_ID), null);

  // 用户行不受影响（没改邮箱、没动验证状态）
  const row = handle.connection.prepare('SELECT email, email_verified FROM users WHERE id = ?').get(USER_ID) as {
    email: string;
    email_verified: number;
  };
  assert.equal(row.email, USER_EMAIL);
  assert.equal(row.email_verified, 1);

  // 审计要留痕（不依赖提示文案，直接查库）
  const audit = handle.connection
    .prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE action = 'account.email.change.cancel'")
    .get() as { count: number };
  assert.equal(audit.count, 1);
});

test('没有待确认记录时放弃 ⇒ 404', async () => {
  const { env, user } = await setup();
  const response = await handleCancelMyEmailChange(
    new Request('https://vault.example.test/api/accounts/email-change', { method: 'DELETE' }),
    env,
    user
  );
  assert.equal(response.status, 404);
});

test('服务层：clearPendingChange 幂等', async () => {
  const { handle } = await setup();
  await clearPendingChange(handle.db, USER_ID);
  await clearPendingChange(handle.db, USER_ID);
  assert.equal(await readPendingChange(handle.db, USER_ID), null);
});
