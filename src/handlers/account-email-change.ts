/**
 * 邮箱地址变更（官方两步契约）。
 *
 *   POST   /accounts/email-token               验旧密码 → 查重 → 给**新邮箱**发码
 *   POST   /accounts/email                     校码 → 一次写入 email + 新哈希 + 重包的 user key
 *   GET    /api/accounts/email-change          待确认状态
 *   DELETE /api/accounts/email-change          用户放弃待确认记录
 *   POST   /api/admin/users/:id/email-preset   管理员预置（不发信，线下交码）
 *   DELETE /api/admin/users/:id/email-preset   作废预置
 *
 * 必须一起换 `master_password_hash` 与 `key`：主密钥 = KDF(主密码, **邮箱**)，只改
 * `users.email` 会导致登录失败或登录后解不开保管库。
 *
 * ⚠️ 只往用户刚输入的新地址发信；旧地址最多收到「邮箱已变更」通知，
 * 且要求它已验证 **且** `mail_opt_in = 1`。
 */
import type { Env, User } from '../types';
import { jsonResponse, errorResponse, tooManyRequestsResponse } from '../utils/response';
import { generateUUID } from '../utils/uuid';
import { StorageService } from '../services/storage';
import { setEmailVerified, saveUserPreferences } from '../services/storage-user-repo';
import { AuthService } from '../services/auth';
import { auditRequestMetadata, safeWriteAuditEvent } from '../services/audit-events';
import {
  getMailSettings,
  isMailDeliveryAvailableSoft,
  resolveMailConnection,
  resolveMailRenderPreferences,
} from '../services/mail-settings';
import { sendSmtpMail, SmtpDeliveryError } from '../services/smtp-client';
import {
  renderChangeEmailEmail,
  renderNotificationEmail,
} from '../services/mail';
import { clearVerificationCode } from '../services/email-verification';
import { clearChallengeCode } from '../services/email-2fa';
import {
  MAX_ATTEMPTS,
  checkSelfSendQuota,
  clearPendingChange,
  issueChangeCode,
  readPendingChange,
  verifyChangeCode,
} from '../services/email-change';
import { smtpFailureResponse } from './admin-mail';

/** 邮箱形状：沿用注册端的宽松口径（不做 RFC 级校验），只挡明显的垃圾输入。 */
function normalizeEmailInput(value: unknown): string {
  return String(value ?? '').trim().toLowerCase();
}

function isPlausibleEmail(email: string): boolean {
  if (email.length < 3 || email.length > 254) return false;
  if (/\s/.test(email)) return false;
  const at = email.indexOf('@');
  return at > 0 && at === email.lastIndexOf('@') && at < email.length - 1;
}

/** 与 `handlers/accounts.ts` 的同名函数同义：只判断「像不像一个 Bitwarden 加密串」。 */
function looksLikeEncString(value: string): boolean {
  if (!value) return false;
  const firstDot = value.indexOf('.');
  if (firstDot <= 0 || firstDot === value.length - 1) return false;
  return value.slice(firstDot + 1).split('|').length >= 2;
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function readString(source: Record<string, unknown>, key: string): string {
  const value = source[key];
  return typeof value === 'string' ? value.trim() : '';
}

function readNumber(source: Record<string, unknown>, key: string): number | undefined {
  const value = source[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

/**
 * KDF 是否被顺带改动（与 `handleChangePassword` 同口径：改密码与改邮箱都不允许改 KDF）。
 *
 * 返回布尔而不是错误文案：错误文案必须是字面量（`scripts/error-message-guard.test.ts` 会拦动态消息）。
 */
function kdfChanged(user: User, body: Record<string, unknown>): boolean {
  const kdf = readNumber(body, 'kdf');
  const iterations = readNumber(body, 'kdfIterations');
  const memory = readNumber(body, 'kdfMemory');
  const parallelism = readNumber(body, 'kdfParallelism');
  if (kdf !== undefined && kdf !== user.kdfType) return true;
  if (iterations !== undefined && iterations !== user.kdfIterations) return true;
  if (memory !== undefined && memory !== user.kdfMemory) return true;
  if (parallelism !== undefined && parallelism !== user.kdfParallelism) return true;
  return false;
}

/**
 * 「邮箱已变更」通知，发给**旧地址**。
 *
 * ⚠️ 不用 `auditAndNotify`：它在落库之后才解析收件人，那时 `users.email` 已是新地址。
 * 旧地址必须由调用方在写入**之前**取出并显式传进来。
 */
async function notifyOldAddress(
  env: Env,
  recipient: User,
  oldEmail: string,
  request: Request
): Promise<void> {
  try {
    const mailSettings = await getMailSettings(env.DB);
    if (!mailSettings.enabled) return;
    const connection = await resolveMailConnection(env.DB, env, mailSettings);
    if (connection.status !== 'ok') return;

    const mail = renderNotificationEmail(
      {
        event: 'email_changed',
        occurredAt: new Date(),
        ip: request.headers.get('CF-Connecting-IP') || null,
      },
      resolveMailRenderPreferences(recipient)
    );
    await sendSmtpMail(connection.settings, {
      to: oldEmail,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await safeWriteAuditEvent(env, {
      actorUserId: recipient.id,
      action: 'system.mail.notify.failed',
      category: 'system',
      level: 'error',
      targetType: 'user',
      targetId: recipient.id,
      metadata: { type: 'email_changed', error: message.slice(0, 200) },
    });
  }
}

/** 第一步：给新地址发码。 */
export async function handlePostEmailToken(
  request: Request,
  env: Env,
  currentUser: User
): Promise<Response> {
  const storage = new StorageService(env.DB);
  const auth = new AuthService(env);
  const user = await storage.getUserById(currentUser.id);
  if (!user) return errorResponse('User not found', 404);

  const body = await readJsonBody(request);
  const newEmail = normalizeEmailInput(body.newEmail);

  // 只有**已验证**当前邮箱的账户能自助改；未验证请先验证，或请管理员预置。
  if (user.emailVerified !== true) {
    return errorResponse('Verify your current email address before changing it', 400);
  }
  if (!isPlausibleEmail(newEmail)) {
    return errorResponse('Invalid email address', 400);
  }
  if (newEmail === normalizeEmailInput(user.email)) {
    return errorResponse('The new email address must be different from the current one', 400);
  }

  const passwordHash = readString(body, 'masterPasswordHash');
  if (!passwordHash) {
    return errorResponse('Master password verification is required', 400);
  }
  if (!(await auth.verifyPassword(passwordHash, user.masterPasswordHash, user.email))) {
    return errorResponse('Invalid password', 400);
  }

  if (await storage.getUser(newEmail)) {
    return errorResponse('Email already in use.', 409);
  }

  // 发不出信就走不下去 —— 必须硬失败，不能让客户端以为「等邮件即可」。
  const mailSettings = await getMailSettings(env.DB);
  if (!mailSettings.enabled) {
    return errorResponse('Email delivery is not configured on this server', 503);
  }
  const connection = await resolveMailConnection(env.DB, env, mailSettings);
  if (connection.status !== 'ok') {
    return errorResponse('Email delivery is not configured on this server', 503);
  }

  const quota = await checkSelfSendQuota(env.DB, user.id);
  if (!quota.allowed) {
    if (quota.reason === 'too-soon') {
      return tooManyRequestsResponse('Please wait before requesting another verification code', quota.retryAfterSeconds);
    }
    if (quota.reason === 'hourly-limit') {
      return errorResponse('Too many email change requests were made this hour', 429);
    }
    return errorResponse('The daily email change limit has been reached', 429);
  }

  // 先落库再发信：发信失败就把这枚码清掉（宁可重发一次，也不留一枚已发往别处的码）。
  const issued = await issueChangeCode(env.DB, {
    userId: user.id,
    kind: 'self',
    newEmail,
    secret: env.JWT_SECRET,
  });
  const mail = renderChangeEmailEmail(
    { code: issued.code, expiresAt: new Date(issued.expiresAt) },
    resolveMailRenderPreferences(user)
  );
  try {
    await sendSmtpMail(connection.settings, {
      to: newEmail,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    });
  } catch (error) {
    await clearPendingChange(env.DB, user.id).catch(() => undefined);
    if (error instanceof SmtpDeliveryError) return smtpFailureResponse(error);
    throw error;
  }

  return jsonResponse({
    object: 'emailChange',
    sent: true,
    newEmail,
    expiresAt: issued.expiresAt,
    maxAttempts: MAX_ATTEMPTS,
  });
}

/** 第二步：校码并落库（自助与管理员预置共用）。 */
export async function handlePostEmail(
  request: Request,
  env: Env,
  currentUser: User
): Promise<Response> {
  const storage = new StorageService(env.DB);
  const auth = new AuthService(env);
  const user = await storage.getUserById(currentUser.id);
  if (!user) return errorResponse('User not found', 404);

  const body = await readJsonBody(request);
  const newEmail = normalizeEmailInput(body.newEmail);
  if (!isPlausibleEmail(newEmail)) {
    return errorResponse('Invalid email address', 400);
  }
  if (newEmail === normalizeEmailInput(user.email)) {
    return errorResponse('The new email address must be different from the current one', 400);
  }

  if (kdfChanged(user, body)) {
    return errorResponse('KDF settings cannot be changed with the email endpoint', 400);
  }

  const passwordHash = readString(body, 'masterPasswordHash');
  if (!passwordHash) return errorResponse('Master password verification is required', 400);
  if (!(await auth.verifyPassword(passwordHash, user.masterPasswordHash, user.email))) {
    return errorResponse('Invalid password', 400);
  }

  // 客户端会用**新邮箱**当盐重算，所以这两项必须一起给；缺任一项都无法维持「能登录 + 能解锁」。
  const newMasterPasswordHash = readString(body, 'newMasterPasswordHash');
  const newKey = readString(body, 'key');
  if (!newMasterPasswordHash || !newKey) {
    return errorResponse('newMasterPasswordHash and key must be provided together', 400);
  }
  if (!looksLikeEncString(newKey)) {
    return errorResponse('key is not a valid encrypted string', 400);
  }
  const nextPrivateKey = readString(body, 'newEncryptedPrivateKey') || readString(body, 'encryptedPrivateKey');
  const nextPublicKey = readString(body, 'newPublicKey') || readString(body, 'publicKey');
  if (nextPrivateKey && !looksLikeEncString(nextPrivateKey)) {
    return errorResponse('encryptedPrivateKey is not a valid encrypted string', 400);
  }

  // 官方客户端把码叫 `token`；自家前端也允许 `code`。
  const code = readString(body, 'token') || readString(body, 'code');
  if (!code) return errorResponse('A verification code is required', 400);

  // `kind` 决定「改完是否算已验证」，必须在验码前读出来。
  const pending = await readPendingChange(env.DB, user.id);
  const outcome = await verifyChangeCode(env.DB, {
    userId: user.id,
    newEmail,
    code,
    secret: env.JWT_SECRET,
  });
  if (outcome !== 'ok') {
    const message =
      outcome === 'no-code'
        ? 'No email change is pending. Request a new verification code.'
        : outcome === 'expired'
          ? 'This verification code has expired. Request a new one.'
          : outcome === 'too-many-attempts'
            ? 'Too many incorrect attempts. Request a new verification code.'
            : outcome === 'email-mismatch'
              ? 'The email address does not match the pending change.'
              : 'The verification code is incorrect';
    return jsonResponse(
      { error: 'invalid_verification_code', error_description: message, reason: outcome, Object: 'error' },
      400
    );
  }

  const existing = await storage.getUser(newEmail);
  if (existing && existing.id !== user.id) {
    await clearPendingChange(env.DB, user.id);
    return errorResponse('Email already in use.', 409);
  }

  // 自助 = 已收到码 ⇒ 新地址已验证；管理员预置**不发信** ⇒ 不能假装验证过。
  const verifiedAfter = pending?.kind !== 'admin';
  const source = pending?.kind === 'admin' ? 'admin' : 'self';
  const oldEmail = user.email;
  const notifyOld = user.emailVerified === true && user.mailOptIn === true;

  user.email = newEmail;
  user.masterPasswordHash = await auth.hashPasswordServer(newMasterPasswordHash);
  user.key = newKey;
  if (nextPrivateKey) user.privateKey = nextPrivateKey;
  if (nextPublicKey) user.publicKey = nextPublicKey;
  user.securityStamp = generateUUID();
  user.updatedAt = new Date().toISOString();
  await storage.saveUser(user);

  // 这三列不在 `saveUser` 的全字段覆盖里，必须各走专用写入。
  // 新地址从未同意过收通知 ⇒ opt-in 归零；邮件两步登录与官方一样重置。
  await setEmailVerified(env.DB, user.id, verifiedAfter);
  await saveUserPreferences(env.DB, user.id, { mailOptIn: false, twoFactorEmailEnabled: false });

  await Promise.all([
    clearPendingChange(env.DB, user.id),
    clearVerificationCode(env.DB, user.id),
    clearChallengeCode(env.DB, user.id),
    storage.deleteRefreshTokensByUserId(user.id),
  ]);
  AuthService.invalidateUserCache(user.id);

  await safeWriteAuditEvent(env, {
    actorUserId: user.id,
    action: 'account.email.change',
    category: 'security',
    level: 'security',
    targetType: 'user',
    targetId: user.id,
    metadata: {
      email: newEmail,
      targetEmail: newEmail,
      changed: `email:${source}`,
      ...auditRequestMetadata(request),
    },
  });

  if (notifyOld) {
    await notifyOldAddress(env, user, oldEmail, request);
  }

  return jsonResponse({ object: 'emailChange', changed: true, email: newEmail, source }, 200);
}

/** GET /api/accounts/email-change —— 自家前端首帧状态。 */
export async function handleGetEmailChangeStatus(
  request: Request,
  env: Env,
  currentUser: User
): Promise<Response> {
  void request;
  const user = await new StorageService(env.DB).getUserById(currentUser.id);
  if (!user) return errorResponse('User not found', 404);

  const [mailAvailable, pending] = await Promise.all([
    isMailDeliveryAvailableSoft(env),
    readPendingChange(env.DB, user.id),
  ]);
  const pendingAlive = pending && new Date(pending.expiresAt).getTime() > Date.now() ? pending : null;

  return jsonResponse({
    object: 'emailChange',
    email: user.email,
    emailVerified: user.emailVerified === true,
    mailAvailable,
    // 自助前提：当前邮箱已验证 + 能发信（未验证的直接去管理员预置）
    canSelfService: user.emailVerified === true && mailAvailable,
    pending: pendingAlive
      ? {
          newEmail: pendingAlive.newEmail,
          kind: pendingAlive.kind,
          expiresAt: pendingAlive.expiresAt,
          createdAt: pendingAlive.createdAt,
        }
      : null,
  }, 200, { 'Cache-Control': 'no-store' });
}

/**
 * DELETE /api/accounts/email-change —— 用户自己放弃待确认的新邮箱。
 *
 * 管理员预置的码是**线下交付**的，用户可能根本不想换（或怀疑来路不明）。
 * 自助发码后反悔也一样适用 —— 两者都只是删除本用户的 `email_changes` 行。
 * ➜ 不要求主密码：删掉的只是一枚未生效的待确认记录，不涉及任何现有凭据。
 */
export async function handleCancelMyEmailChange(
  request: Request,
  env: Env,
  currentUser: User
): Promise<Response> {
  const pending = await readPendingChange(env.DB, currentUser.id);
  if (!pending) return errorResponse('No email change is pending for this account', 404);

  await clearPendingChange(env.DB, currentUser.id);
  await safeWriteAuditEvent(env, {
    actorUserId: currentUser.id,
    action: 'account.email.change.cancel',
    category: 'security',
    level: 'security',
    targetType: 'user',
    targetId: currentUser.id,
    metadata: { email: pending.newEmail, changed: pending.kind, ...auditRequestMetadata(request) },
  });
  return jsonResponse({ object: 'emailChange', cancelled: true });
}

/** POST /api/admin/users/:id/email-preset —— 管理员预置（不发任何邮件）。 */export async function handleAdminPresetEmailChange(
  request: Request,
  env: Env,
  actorUser: User,
  targetUserId: string
): Promise<Response> {
  const storage = new StorageService(env.DB);
  const auth = new AuthService(env);
  const body = await readJsonBody(request);

  const actor = await storage.getUserById(actorUser.id);
  if (!actor) return errorResponse('User not found', 404);
  const passwordHash = readString(body, 'masterPasswordHash');
  if (!passwordHash) return errorResponse('masterPasswordHash is required', 400);
  if (!(await auth.verifyPassword(passwordHash, actor.masterPasswordHash, actor.email))) {
    return errorResponse('Invalid password', 400);
  }

  const target = await storage.getUserById(targetUserId);
  if (!target) return errorResponse('User not found', 404);

  const newEmail = normalizeEmailInput(body.newEmail);
  if (!isPlausibleEmail(newEmail)) return errorResponse('Invalid email address', 400);
  if (newEmail === normalizeEmailInput(target.email)) {
    return errorResponse('The new email address must be different from the current one', 400);
  }

  const existing = await storage.getUser(newEmail);
  if (existing && existing.id !== target.id) {
    return errorResponse('Email already in use.', 409);
  }

  const issued = await issueChangeCode(env.DB, {
    userId: target.id,
    kind: 'admin',
    newEmail,
    secret: env.JWT_SECRET,
    createdBy: actor.id,
  });

  await safeWriteAuditEvent(env, {
    actorUserId: actor.id,
    action: 'admin.user.email.preset',
    category: 'security',
    level: 'security',
    targetType: 'user',
    targetId: target.id,
    metadata: { email: newEmail, targetEmail: newEmail, ...auditRequestMetadata(request) },
  });

  // ⚠️ 明文码只在这里返回一次：管理员必须当场抄下并线下交付，之后无法再取出。
  return jsonResponse({
    object: 'emailChangePreset',
    userId: target.id,
    newEmail,
    code: issued.code,
    expiresAt: issued.expiresAt,
  });
}

/** DELETE /api/admin/users/:id/email-preset —— 作废预置。 */
export async function handleAdminCancelEmailPreset(
  request: Request,
  env: Env,
  actorUser: User,
  targetUserId: string
): Promise<Response> {
  const storage = new StorageService(env.DB);
  const actor = await storage.getUserById(actorUser.id);
  if (!actor) return errorResponse('User not found', 404);

  // DELETE 没有请求体：管理员口令走查询串或头都不合适，这里只要求「是活跃管理员」（路由层已校验）。
  const pending = await readPendingChange(env.DB, targetUserId);
  if (!pending) return errorResponse('No email change is pending for this user', 404);

  await clearPendingChange(env.DB, targetUserId);
  await safeWriteAuditEvent(env, {
    actorUserId: actor.id,
    action: 'admin.user.email.preset.cancel',
    category: 'security',
    level: 'security',
    targetType: 'user',
    targetId: targetUserId,
    metadata: { email: pending.newEmail, ...auditRequestMetadata(request) },
  });
  return jsonResponse({ object: 'emailChangePreset', cancelled: true, userId: targetUserId });
}
