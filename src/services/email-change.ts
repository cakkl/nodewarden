// 邮箱地址变更的待确认码：生成、校验、限流。
//
// 与 `email-verification.ts`（验证**当前**邮箱）分开：本模块证明「**新**地址属于你」，
// 表也不同（`email_changes`），互不覆盖。
//
// 只存哈希；哈希混入 user_id + 新邮箱 ⇒ 既防跨用户重放，也防发码后改目标地址。
// user_id 是主键 ⇒ 每用户同时只有一个待确认变更（新码覆盖旧码）。
import { bytesToBase64 } from './server-secret-crypto';
import { randomCode, timingSafeEqual } from './email-verification';

/** 自助变更的码有效期。 */
export const SELF_TTL_MS = 15 * 60 * 1000;
/** 管理员预置的有效期（72 小时）：要留出线下交付的时间，且预置**不发信**。 */
export const ADMIN_TTL_MS = 72 * 60 * 60 * 1000;
/** 单个码允许的错误尝试次数，超出即作废。 */
export const MAX_ATTEMPTS = 5;
/** 自助重发间隔。 */
export const RESEND_INTERVAL_MS = 60 * 1000;
const PER_HOUR_LIMIT = 5;
const PER_DAY_LIMIT = 10;

export type EmailChangeKind = 'self' | 'admin';

export interface IssuedChangeCode {
  code: string;
  expiresAt: string;
}

export interface PendingEmailChange {
  kind: EmailChangeKind;
  newEmail: string;
  expiresAt: string;
  createdAt: string;
  createdBy: string | null;
}

interface ChangeRow {
  kind: string;
  new_email: string;
  code_hash: string;
  expires_at: string;
  attempts: number;
  created_by: string | null;
  created_at: string;
}

async function hashCode(userId: string, newEmail: string, code: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const payload = new TextEncoder().encode(`email-change:${userId}:${newEmail.toLowerCase()}:${code}`);
  const signature = await crypto.subtle.sign('HMAC', key, payload);
  return bytesToBase64(new Uint8Array(signature));
}

// --- 自助发码限流（管理员预置不走这里：由管理员自己的操作频率约束） ---

interface Counters {
  last: number;
  hour: string;
  hourCount: number;
  day: string;
  dayCount: number;
}

function readCounters(raw: string | null | undefined, now: Date): Counters {
  let parsed: Partial<Counters> = {};
  if (raw) {
    try {
      parsed = JSON.parse(raw) as Partial<Counters>;
    } catch {
      parsed = {};
    }
  }
  const hour = now.toISOString().slice(0, 13);
  const day = now.toISOString().slice(0, 10);
  return {
    last: typeof parsed.last === 'number' ? parsed.last : 0,
    hour,
    hourCount: parsed.hour === hour && typeof parsed.hourCount === 'number' ? parsed.hourCount : 0,
    day,
    dayCount: parsed.day === day && typeof parsed.dayCount === 'number' ? parsed.dayCount : 0,
  };
}

function counterKey(userId: string): string {
  return `emailChange__send__${userId}`;
}

export type SelfSendQuota =
  | { allowed: true }
  | { allowed: false; reason: 'too-soon'; retryAfterSeconds: number }
  | { allowed: false; reason: 'hourly-limit' | 'daily-limit' };

/** 只读检查，不消耗配额。`too-soon` 额外回报剩余秒数（供 429 的 `Retry-After`）。 */
export async function checkSelfSendQuota(
  db: D1Database,
  userId: string,
  now: Date = new Date()
): Promise<SelfSendQuota> {
  const row = await db.prepare('SELECT value FROM config WHERE key = ?').bind(counterKey(userId)).first<{ value: string }>();
  const c = readCounters(row?.value, now);
  if (c.last && now.getTime() - c.last < RESEND_INTERVAL_MS) {
    return {
      allowed: false,
      reason: 'too-soon',
      retryAfterSeconds: Math.ceil((RESEND_INTERVAL_MS - (now.getTime() - c.last)) / 1000),
    };
  }
  if (c.hourCount >= PER_HOUR_LIMIT) return { allowed: false, reason: 'hourly-limit' };
  if (c.dayCount >= PER_DAY_LIMIT) return { allowed: false, reason: 'daily-limit' };
  return { allowed: true };
}

async function consumeSelfSendQuota(db: D1Database, userId: string, now: Date): Promise<void> {
  const key = counterKey(userId);
  const row = await db.prepare('SELECT value FROM config WHERE key = ?').bind(key).first<{ value: string }>();
  const c = readCounters(row?.value, now);
  const next: Counters = {
    last: now.getTime(),
    hour: c.hour,
    hourCount: c.hourCount + 1,
    day: c.day,
    dayCount: c.dayCount + 1,
  };
  await db
    .prepare('INSERT INTO config(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(key, JSON.stringify(next))
    .run();
}

/**
 * 生成并持久化一枚待确认码，返回明文（自助用于发信 / 管理员用于一次性展示）。
 *
 * 调用方负责：自助先过 `checkSelfSendQuota`；管理员已做自身身份校验。
 */
export async function issueChangeCode(
  db: D1Database,
  args: {
    userId: string;
    kind: EmailChangeKind;
    newEmail: string;
    secret: string;
    createdBy?: string | null;
  },
  now: Date = new Date()
): Promise<IssuedChangeCode> {
  const newEmail = args.newEmail.trim().toLowerCase();
  const ttl = args.kind === 'admin' ? ADMIN_TTL_MS : SELF_TTL_MS;
  const code = randomCode();
  const expiresAt = new Date(now.getTime() + ttl).toISOString();
  const codeHash = await hashCode(args.userId, newEmail, code, args.secret);
  await db
    .prepare(
      'INSERT INTO email_changes(user_id, kind, new_email, code_hash, expires_at, attempts, created_by, created_at) ' +
        'VALUES(?, ?, ?, ?, ?, 0, ?, ?) ' +
        'ON CONFLICT(user_id) DO UPDATE SET kind = excluded.kind, new_email = excluded.new_email, ' +
        'code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0, ' +
        'created_by = excluded.created_by, created_at = excluded.created_at'
    )
    .bind(args.userId, args.kind, newEmail, codeHash, expiresAt, args.createdBy ?? null, now.toISOString())
    .run();
  if (args.kind === 'self') await consumeSelfSendQuota(db, args.userId, now);
  return { code, expiresAt };
}

/** 读取待确认记录（**不看**是否过期 —— 调用方按需判断，便于前端显示「已过期」）。 */
export async function readPendingChange(db: D1Database, userId: string): Promise<PendingEmailChange | null> {
  const row = await db
    .prepare('SELECT kind, new_email, expires_at, created_by, created_at FROM email_changes WHERE user_id = ?')
    .bind(userId)
    .first<ChangeRow>();
  if (!row) return null;
  return {
    kind: row.kind === 'admin' ? 'admin' : 'self',
    newEmail: row.new_email,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    createdBy: row.created_by ?? null,
  };
}

export async function clearPendingChange(db: D1Database, userId: string): Promise<void> {
  await db.prepare('DELETE FROM email_changes WHERE user_id = ?').bind(userId).run();
}

export type VerifyChangeOutcome =
  | 'ok'
  | 'no-code'
  | 'expired'
  | 'too-many-attempts'
  | 'mismatch'
  | 'email-mismatch';

/**
 * 校验用户提交的码。
 *
 * `newEmail` 必须与发码时的目标一致 —— 否则用户可能在第二步改填别的地址
 * （那会让「验证过的地址」与「实际写入的地址」不是同一个）。
 */
export async function verifyChangeCode(
  db: D1Database,
  args: { userId: string; newEmail: string; code: string; secret: string },
  now: Date = new Date()
): Promise<VerifyChangeOutcome> {
  const row = await db
    .prepare('SELECT kind, new_email, code_hash, expires_at, attempts, created_by, created_at FROM email_changes WHERE user_id = ?')
    .bind(args.userId)
    .first<ChangeRow>();
  if (!row) return 'no-code';
  if (new Date(row.expires_at).getTime() <= now.getTime()) {
    await clearPendingChange(db, args.userId);
    return 'expired';
  }
  if (row.attempts >= MAX_ATTEMPTS) {
    await clearPendingChange(db, args.userId);
    return 'too-many-attempts';
  }
  const newEmail = args.newEmail.trim().toLowerCase();
  if (row.new_email !== newEmail) return 'email-mismatch';

  const expected = await hashCode(args.userId, row.new_email, args.code, args.secret);
  if (!timingSafeEqual(expected, row.code_hash)) {
    const attempts = row.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await clearPendingChange(db, args.userId);
      return 'too-many-attempts';
    }
    await db.prepare('UPDATE email_changes SET attempts = ? WHERE user_id = ?').bind(attempts, args.userId).run();
    return 'mismatch';
  }
  return 'ok';
}
