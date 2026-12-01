// 管理端「发送测试邮件」的限流语义。
//
//   npx tsx --import ./scripts/lib/register-cloudflare-stub.mjs --test scripts/mail-test-throttle.test.ts
//
// 回归点（2026-12-01 用户实测发现）：
//   节流名额原先**在校验之前**就被抢走，且发信失败不归还 ⇒ 用户修好密码再点，
//   看到的是「每 10 秒只能发一次」而不是真正的失败原因（例如 AUTH 被拒）。
//   现在：本地校验失败不占名额；SMTP 失败归还名额。
import assert from 'node:assert/strict';
import test from 'node:test';

import { setSmtpScript } from './lib/cloudflare-sockets-stub.mjs';
import { handleAdminSendTestMail } from '../src/handlers/admin-mail';
import { MAIL_TEST_THROTTLE_CONFIG_KEY } from '../src/services/mail-settings';
import type { Env, User } from '../src/types';
import { TEST_JWT_SECRET, createSchemaDatabase, insertUser } from './lib/test-harness';

const ADMIN_ID = '9d1f0c22-4a77-4c1e-9f0b-3c6d8a1e5b47';
const ADMIN_EMAIL = 'mail-admin@example.test';

const SETTINGS = {
  host: 'smtp.example.test',
  port: 587,
  username: 'mailer',
  password: 'test-smtp-password',
  fromAddress: 'noreply@example.test',
  fromName: 'NodeWarden',
};

async function setup() {
  const handle = await createSchemaDatabase();
  insertUser(handle.connection, ADMIN_ID, { email: ADMIN_EMAIL, role: 'admin' });
  const env = { DB: handle.db, JWT_SECRET: TEST_JWT_SECRET } as unknown as Env;
  const actor = { id: ADMIN_ID, email: ADMIN_EMAIL, role: 'admin', status: 'active' } as unknown as User;
  return { handle, env, actor };
}

function post(body: unknown): Request {
  return new Request('https://vault.example.test/api/admin/mail/settings/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** 当前是否还占着节流窗口。 */
function slotClaimed(handle: Awaited<ReturnType<typeof setup>>['handle']): boolean {
  const row = handle.connection
    .prepare('SELECT COUNT(*) AS count FROM config WHERE key = ?')
    .get(MAIL_TEST_THROTTLE_CONFIG_KEY) as { count: number };
  return row.count > 0;
}

test('本地校验失败（缺收件人）不占用节流名额', async () => {
  const { handle, env } = await setup();
  // 管理员行里没有 email ⇒ 走到「操作者没有邮箱地址」这一步
  const actorWithoutEmail = { id: ADMIN_ID, email: '', role: 'admin', status: 'active' } as unknown as User;

  const response = await handleAdminSendTestMail(post(SETTINGS), env, actorWithoutEmail);
  assert.equal(response.status, 400);
  assert.equal(slotClaimed(handle), false, '本地校验失败不应消耗名额');
});

test('SMTP 失败（AUTH 被拒）⇒ 返回真实错误，并归还名额', async () => {
  const { handle, env, actor } = await setup();
  // 让 stub 在 AUTH 阶段报错
  setSmtpScript({ authReply: '535 5.7.8 Authentication credentials invalid' });

  const first = await handleAdminSendTestMail(post(SETTINGS), env, actor);
  assert.notEqual(first.status, 429, '第一次必须是真实失败，不能是限流');
  // ⚠️ 必须是 4xx：前端 `authedFetch` 对 5xx 会自动重试 3 次（把「密码错」当成
  // 「上游临时挂掉」），用户点一下会看到三条 502 与三倍握手耗时。
  assert.equal(first.status, 400, '认证被拒是确定性失败，必须 4xx 让客户端别重试');
  assert.equal(slotClaimed(handle), false, '失败必须归还名额，否则改对密码也无法立刻重试');

  // 紧接着再发一次：不能被 10 秒冷却挡住（本次也会因同样的 stub 失败，但不应是 429）
  const second = await handleAdminSendTestMail(post(SETTINGS), env, actor);
  assert.notEqual(second.status, 429, '失败后立刻重试不应撞上冷却');
});

test('同一窗口内成功发送后，再发一次会收到 429', async () => {
  const { env, actor } = await setup();
  setSmtpScript({});

  const first = await handleAdminSendTestMail(post(SETTINGS), env, actor);
  assert.equal(first.status, 200, '成功的测试发信应 200');

  const second = await handleAdminSendTestMail(post(SETTINGS), env, actor);
  assert.equal(second.status, 429, '同一窗口内第二次必须被限流');
});
