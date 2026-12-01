// 官方「改邮箱」路径的语义护栏（router 级）。
//
// 本站的邮箱验证是**自有流程**（6 位数字码，`/api/accounts/email-verification/*`）。
// 官方那两个路径的语义是**改邮箱**，曾为了防「同名异义」把它们留成 501 桩 ——
// 因为旧实现读的是 `email` 字段，而官方传的是 `newEmail`，请求体不同**不会报错**，
// 只会**静默给旧地址发一枚码**。
//
// 现在这两个路径已按官方语义实装，所以护栏方向反转：断言的是「必须真的按官方语义处理」
// 而不是「必须 501」。
//   - 未验证邮箱 ⇒ 400（本站规则：先验证当前邮箱，或让管理员预置）；
//   - 只带旧字段名 `email` ⇒ 400 且不产生任何待确认记录；
//   - 服务器未配置邮件 ⇒ 503（说明已经进到 handler，而不是被 501 桩拦住）。
//
// 运行方式：npm run test:email-endpoint-paths
import assert from 'node:assert/strict';
import test from 'node:test';

import { handleAuthenticatedRoute } from '../src/router-authenticated';
import { AuthService } from '../src/services/auth';
import type { Env, User } from '../src/types';
import { TEST_JWT_SECRET, createSchemaDatabase, insertUser } from './lib/test-harness';

const USER_ID = '2b7f5c40-9a13-4e88-bb26-1f4d7a0c3e59';
const EMAIL = 'paths@example.test';
/** 客户端侧哈希（测试里当明文用） */
const CLIENT_HASH = 'client-hash-v1';

async function setup(options: { verified?: boolean } = {}) {
  const handle = await createSchemaDatabase();
  const env = { DB: handle.db, JWT_SECRET: TEST_JWT_SECRET } as unknown as Env;
  // 必须用**真实**的服务端口令哈希，否则第一道「密码错」就会把请求拦掉，
  // 测不到后面「未配置邮件」那个分支。
  const stored = await new AuthService(env).hashPasswordServer(CLIENT_HASH);
  insertUser(handle.connection, USER_ID, { email: EMAIL, masterPasswordHash: stored });
  handle.connection
    .prepare('UPDATE users SET email_verified = ? WHERE id = ?')
    .run(options.verified === false ? 0 : 1, USER_ID);
  const user = {
    id: USER_ID,
    email: EMAIL,
    name: 'Path User',
    emailVerified: options.verified !== false,
    status: 'active',
    role: 'user',
  } as unknown as User;
  return { handle, env, user };
}

function post(path: string, body: unknown = {}): Request {
  return new Request(`https://vault.example${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function dispatch(path: string, body?: unknown, options: { verified?: boolean } = {}) {
  const { handle, env, user } = await setup(options);
  const response = await handleAuthenticatedRoute(post(path, body), env, USER_ID, user, path, 'POST');
  return { response, handle };
}

function pendingCount(handle: Awaited<ReturnType<typeof setup>>['handle']): number {
  return (handle.connection.prepare('SELECT COUNT(*) AS count FROM email_changes').get() as { count: number }).count;
}

test('官方改邮箱路径不再 501：未验证邮箱 ⇒ 400（本站要求先验证当前邮箱）', async () => {
  for (const path of ['/api/accounts/email-token', '/accounts/email-token']) {
    const { response, handle } = await dispatch(
      path,
      { newEmail: 'new@example.test', masterPasswordHash: 'hash' },
      { verified: false }
    );
    assert.ok(response, `${path} 应当被显式处理（返回响应而非 null/404）`);
    assert.notEqual(response.status, 501, `${path} 不应再是 501 桩`);
    assert.equal(response.status, 400, `${path} 未验证邮箱必须 400`);
    assert.equal(pendingCount(handle), 0, '未验证邮箱不得产生任何待确认记录（也就不可能发信）');
  }
});

test('官方改邮箱第一步：只带旧字段 `email` ⇒ 400 且不产生待确认记录', async () => {
  // 这正是当年那个坑：旧实现读 `email`，于是在「改邮箱」的请求上给**旧地址**发了码。
  const { response, handle } = await dispatch('/accounts/email-token', { email: EMAIL, masterPasswordHash: 'hash' });
  assert.ok(response);
  assert.equal(response.status, 400);
  assert.equal(pendingCount(handle), 0);
});

test('官方改邮箱第一步：已验证但服务器未配置邮件 ⇒ 503（证明已进入 handler）', async () => {
  const { response } = await dispatch('/accounts/email-token', {
    newEmail: 'new@example.test',
    masterPasswordHash: CLIENT_HASH,
  });
  assert.ok(response);
  assert.equal(response.status, 503, '未配置 SMTP 时应明确失败，而不是假装已发码');
});

test('官方改邮箱第二步 `/accounts/email` ⇒ 不再 501', async () => {
  for (const path of ['/api/accounts/email', '/accounts/email']) {
    const { response } = await dispatch(path, { newEmail: 'new@example.test', token: '123456', masterPasswordHash: 'hash' });
    assert.ok(response);
    assert.notEqual(response.status, 501);
    // 没有待确认记录 + 缺 newMasterPasswordHash：两种理由都会是 400
    assert.equal(response.status, 400);
  }
});

test('官方 `/accounts/verify-email` ⇒ 501（官方是「发链接邮件」，与我们的「提交码」语义不同）', async () => {
  for (const path of ['/api/accounts/verify-email', '/accounts/verify-email']) {
    const { response } = await dispatch(path, { code: '123456' });
    assert.ok(response, `${path} 应当被显式处理`);
    assert.equal(response.status, 501, `${path} 必须 501`);
  }
});

test('自有发码端点 `/api/accounts/email-verification/send` 命中路由（不落 404）', async () => {
  const { response } = await dispatch('/api/accounts/email-verification/send', {}, { verified: false });
  assert.ok(response, '自有发码端点应当被处理，而不是返回 null 交给上层 404');
  // 测试环境没有邮件配置 ⇒ 503；关键是**路由命中了**（既非 null，也非 404/501）
  assert.notEqual(response.status, 501);
  assert.equal(response.status, 503, '未配置发信 ⇒ 503（说明已进入自有 handler）');
});

test('自有确认端点 `/api/accounts/email-verification/confirm` 命中路由', async () => {
  const { response } = await dispatch('/api/accounts/email-verification/confirm', { code: '123456' }, { verified: false });
  assert.ok(response);
  assert.notEqual(response.status, 501);
  assert.equal(response.status, 400, '无待验证的码 ⇒ 400（说明已进入自有 handler）');
});

test('自有路径只接受 POST ⇒ GET 明确 405（不静默）', async () => {
  const { env, user } = await setup();
  const path = '/api/accounts/email-verification/send';
  const get = new Request(`https://vault.example${path}`, { method: 'GET' });
  const response = await handleAuthenticatedRoute(get, env, USER_ID, user, path, 'GET');
  assert.ok(response);
  assert.equal(response.status, 405);
});
