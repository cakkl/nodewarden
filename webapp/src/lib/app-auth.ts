import {
  createAuthedFetch,
  deriveLoginHashLocally,
  getAccountPasskeyAssertionOptions,
  getProfile,
  isNewDeviceVerificationRequired,
  loadProfileSnapshot,
  loadSession,
  loginWithAccountPasskeyAssertion,
  loginWithPassword,
  refreshAccessToken,
  registerAccount,
  unlockVaultKey,
} from '@/lib/api/auth';
import {
  assertAccountPasskey,
  unlockVaultKeyWithAccountPasskeyPrf,
} from '@/lib/account-passkeys';
import { OfflineRequestError } from '@/lib/api/shared';
import { readInviteCodeFromUrl } from '@/lib/app-support';
import { t, translateServerError } from '@/lib/i18n';
import {
  getOfflineUnlockKdfIterations,
  hasOfflineUnlockRecord,
  kdfIterationsFromLogin,
  loadOfflineProfileSnapshot,
  saveOfflineUnlockRecord,
  unlockOfflineVaultWithMasterKey,
} from '@/lib/offline-auth';
import { probeNodeWardenService } from '@/lib/network-status';
import {
  TWO_FACTOR_PROVIDER_AUTHENTICATOR,
  TWO_FACTOR_PROVIDER_EMAIL,
  TWO_FACTOR_PROVIDER_RECOVERY_CODE,
  TWO_FACTOR_PROVIDER_WEBAUTHN,
  TWO_FACTOR_PROVIDER_YUBIKEY,
} from '@/lib/two-factor-providers';
import { setWebsiteIconsEnabled } from '@/lib/website-icon-settings';
import type { AccountPasskeyPrfOption, AppPhase, Profile, SessionState, TokenSuccess, WebBootstrapResponse } from '@/lib/types';

export interface PendingTotp {
  email: string;
  passwordHash: string;
  masterKey: Uint8Array;
  kdfIterations: number;
  providerType: number;
  providerData?: unknown;
  availableProviders: number[];
  providerDataByType: Record<number, unknown>;
}

/**
 * 新设备验证（NDV）待验证状态。
 *
 * 保留已经派生好的主密码哈希 / `masterKey`，才能在输码后**不重新派生**地重发同一个 password grant。
 */
export interface PendingDeviceVerification {
  email: string;
  passwordHash: string;
  masterKey: Uint8Array;
  kdfIterations: number;
}

export interface PendingPasskeyPassword {
  token: TokenSuccess;
  email: string;
  kdfIterations: number;
}

export type JwtUnsafeReason = 'missing' | 'too_short';

export interface BootstrapAppResult {
  defaultKdfIterations: number;
  registrationInviteRequired?: boolean;
  websiteIconsEnabled: boolean;
  jwtWarning: { reason: JwtUnsafeReason; minLength: number } | null;
  session: SessionState | null;
  profile: Profile | null;
  phase: AppPhase;
  needsBackgroundHydration?: boolean;
}

export interface InitialAppBootstrapState {
  defaultKdfIterations: number;
  registrationInviteRequired?: boolean;
  websiteIconsEnabled: boolean;
  jwtWarning: { reason: JwtUnsafeReason; minLength: number } | null;
  session: SessionState | null;
  phase: AppPhase;
}

export interface CompletedLogin {
  session: SessionState;
  profile: Profile;
  profilePromise: Promise<Profile>;
  freshMasterPasswordHash?: string | null;
  freshUserVerificationToken?: string | null;
}

/** 本前端能处理的两步登录方式（顺序仅供遍历，**不**决定选哪个）。 */
const SUPPORTED_TWO_FACTOR_PROVIDERS = [
  TWO_FACTOR_PROVIDER_AUTHENTICATOR,
  TWO_FACTOR_PROVIDER_EMAIL,
  TWO_FACTOR_PROVIDER_YUBIKEY,
  TWO_FACTOR_PROVIDER_WEBAUTHN,
] as const;

function readTokenUserVerificationToken(token: TokenSuccess): string | null {
  return String(token.UserVerificationToken || token.userVerificationToken || '').trim() || null;
}

type TwoFactorTokenError = {
  TwoFactorProviders?: unknown;
  TwoFactorProviders2?: unknown;
  CustomResponse?: {
    TwoFactorProviders?: unknown;
    TwoFactorProviders2?: unknown;
  };
  ErrorModel?: { Message?: string };
  error_description?: string;
  error?: string;
};

function readTwoFactorProviders(error: TwoFactorTokenError): unknown {
  return error.TwoFactorProviders ?? error.CustomResponse?.TwoFactorProviders ?? error.TwoFactorProviders2 ?? error.CustomResponse?.TwoFactorProviders2;
}

function readTwoFactorProviderData(error: TwoFactorTokenError, providerType: number): unknown {
  const providers2 = error.TwoFactorProviders2 ?? error.CustomResponse?.TwoFactorProviders2;
  if (!providers2 || typeof providers2 !== 'object') return undefined;
  const record = providers2 as Record<string, unknown>;
  return record[String(providerType)] ?? (providerType === TWO_FACTOR_PROVIDER_WEBAUTHN ? record.WebAuthn : undefined);
}

function twoFactorProviderTypeFromValue(value: unknown): number | null {
  const raw = value && typeof value === 'object'
    ? (value as Record<string, unknown>).Type ?? (value as Record<string, unknown>).type
    : value;
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const normalized = text.toLowerCase();
  const numeric = Number(text);
  const provider = Number.isFinite(numeric)
    ? numeric
    : normalized === 'webauthn'
      ? TWO_FACTOR_PROVIDER_WEBAUTHN
      : normalized === 'yubikey' || normalized === 'yubikeyotp'
        ? TWO_FACTOR_PROVIDER_YUBIKEY
        : normalized === 'email'
          ? TWO_FACTOR_PROVIDER_EMAIL
          : normalized === 'authenticator' || normalized === 'totp'
            ? TWO_FACTOR_PROVIDER_AUTHENTICATOR
            : Number.NaN;
  return SUPPORTED_TWO_FACTOR_PROVIDERS.includes(provider as any) ? provider : null;
}

function normalizeTwoFactorProviders(providerTypes: number[]): number[] {
  // ⚠️ 只去重 + 过滤，**绝不重排**：服务端把默认方式放首位，重排会静默抹平该偏好。
  // 弹窗里「其他验证方式」的展示顺序在组件内单独决定。
  const unique: number[] = [];
  for (const provider of providerTypes) {
    if (SUPPORTED_TWO_FACTOR_PROVIDERS.includes(provider as any) && !unique.includes(provider)) unique.push(provider);
  }
  return unique;
}

function readTwoFactorProviderTypes(providers: unknown): number[] {
  const providerTypes: number[] = [];
  if (Array.isArray(providers)) {
    for (const provider of providers) {
      const providerType = twoFactorProviderTypeFromValue(provider);
      if (providerType != null) providerTypes.push(providerType);
    }
  } else if (providers && typeof providers === 'object') {
    for (const [key, value] of Object.entries(providers as Record<string, unknown>)) {
      if (value === false) continue;
      const providerType = twoFactorProviderTypeFromValue(key);
      if (providerType != null) providerTypes.push(providerType);
    }
  }
  return normalizeTwoFactorProviders(providerTypes);
}

function readTwoFactorProviderDataMap(error: TwoFactorTokenError): Record<number, unknown> {
  const providers2 = error.TwoFactorProviders2 ?? error.CustomResponse?.TwoFactorProviders2;
  if (!providers2 || typeof providers2 !== 'object') return {};
  const out: Record<number, unknown> = {};
  for (const [key, value] of Object.entries(providers2 as Record<string, unknown>)) {
    const providerType = twoFactorProviderTypeFromValue(key);
    if (providerType != null) out[providerType] = value;
  }
  return out;
}

function resolvePendingTwoFactorProvider(providers: unknown): number {
  return readTwoFactorProviderTypes(providers)[0] ?? TWO_FACTOR_PROVIDER_AUTHENTICATOR;
}

export type PasswordLoginResult =
  | { kind: 'success'; login: CompletedLogin }
  | { kind: 'totp'; pendingTotp: PendingTotp }
  | { kind: 'device-verification'; pendingDeviceVerification: PendingDeviceVerification }
  | { kind: 'error'; message: string };

export type PasskeyLoginResult =
  | { kind: 'success'; login: CompletedLogin }
  | { kind: 'password'; pendingPasskeyPassword: PendingPasskeyPassword }
  | { kind: 'error'; message: string };

export type RecoverTwoFactorResult =
  | { kind: 'success'; login: CompletedLogin }
  /**
   * 恢复成功但登录还没完成：恢复码会停用**全部** 2FA，而 NDV 的规则是「有 2FA 就不拦」
   * ⇒ 紧接着这次 password grant 正好落进新设备验证（需要邮箱验证码）。
   */
  | { kind: 'device-verification'; pendingDeviceVerification: PendingDeviceVerification }
  | { kind: 'error'; message: string };

function decodeJwtExp(accessToken: string | undefined): number | null {
  try {
    if (!accessToken) return null;
    const parts = accessToken.split('.');
    if (parts.length < 2) return null;
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = payload.padEnd(Math.ceil(payload.length / 4) * 4, '=');
    const json = JSON.parse(atob(padded)) as { exp?: unknown };
    const exp = Number(json.exp);
    return Number.isFinite(exp) ? exp : null;
  } catch {
    return null;
  }
}

type SessionRefreshOutcome =
  | { kind: 'success'; session: SessionState }
  | { kind: 'transient'; session: SessionState; message: string; retryAfterMs?: number }
  | { kind: 'expired' };

async function maybeRefreshSession(session: SessionState): Promise<SessionRefreshOutcome> {
  if (!session.refreshToken && session.authMode !== 'web-cookie') {
    return session.accessToken ? { kind: 'success', session } : { kind: 'expired' };
  }
  const exp = decodeJwtExp(session.accessToken);
  const nowSeconds = Math.floor(Date.now() / 1000);

  if (session.accessToken && exp !== null && exp - nowSeconds > 60) {
    return { kind: 'success', session };
  }

  const refreshed = await refreshAccessToken(session);
  if (!refreshed.ok) {
    if (refreshed.transient) {
      return {
        kind: 'transient',
        session,
        message: refreshed.error || t('txt_session_refresh_temporarily_unavailable'),
        retryAfterMs: refreshed.retryAfterMs,
      };
    }
    return { kind: 'expired' };
  }

  return {
    kind: 'success',
    session: {
      ...session,
      accessToken: refreshed.token.access_token,
      refreshToken: refreshed.token.refresh_token || session.refreshToken,
      authMode: refreshed.token.web_session ? 'web-cookie' : (session.authMode || 'token'),
    },
  };
}

function browserReportsOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function readWindowBootstrap(): WebBootstrapResponse {
  if (typeof window === 'undefined') return {};
  const raw = (window as Window & { __NW_BOOT__?: WebBootstrapResponse }).__NW_BOOT__;
  return raw && typeof raw === 'object' ? raw : {};
}

function normalizeBootstrapResponse(boot: WebBootstrapResponse): Pick<InitialAppBootstrapState, 'defaultKdfIterations' | 'registrationInviteRequired' | 'websiteIconsEnabled' | 'jwtWarning'> {
  const defaultKdfIterations = Number(boot.defaultKdfIterations || 600000);
  const registrationInviteRequired =
    typeof boot.registrationInviteRequired === 'boolean' ? boot.registrationInviteRequired : undefined;
  const websiteIconsEnabled = boot.websiteIconsEnabled !== false;
  const jwtUnsafeReason = boot.jwtUnsafeReason || null;
  const jwtWarning = jwtUnsafeReason
    ? {
        reason: jwtUnsafeReason,
        minLength: Number(boot.jwtSecretMinLength || 32),
      }
    : null;

  return {
    defaultKdfIterations,
    registrationInviteRequired,
    websiteIconsEnabled,
    jwtWarning,
  };
}

async function fetchBootstrapConfig(): Promise<WebBootstrapResponse | null> {
  try {
    const resp = await fetch('/api/web-bootstrap', {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!resp.ok) return null;
    return ((await resp.json()) as WebBootstrapResponse) || null;
  } catch {
    return null;
  }
}

interface AccessTokenClaims {
  sub?: string;
  email?: string;
  name?: string | null;
  premium?: boolean;
}

function decodeAccessTokenClaims(accessToken: string): AccessTokenClaims {
  try {
    const parts = accessToken.split('.');
    if (parts.length < 2) return {};
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = payload.padEnd(Math.ceil(payload.length / 4) * 4, '=');
    return (JSON.parse(atob(padded)) as AccessTokenClaims) || {};
  } catch {
    return {};
  }
}

function buildTransientProfile(token: TokenSuccess, email: string, fallbackProfile: Profile | null = null): Profile {
  const claims = decodeAccessTokenClaims(token.access_token);
  const normalizedEmail = String(claims.email || email || '').trim().toLowerCase();
  const accountKeys = token.accountKeys ?? token.AccountKeys ?? null;
  return {
    id: String(claims.sub || ''),
    email: normalizedEmail,
    name: String(claims.name || normalizedEmail || ''),
    key: String(token.Key || ''),
    privateKey: token.PrivateKey ?? null,
    role: fallbackProfile?.role === 'admin' ? 'admin' : 'user',
    premium: !!claims.premium,
    accountKeys,
    masterPasswordHint: fallbackProfile?.masterPasswordHint ?? null,
    publicKey: fallbackProfile?.publicKey ?? null,
    object: 'profile',
  };
}

function resolveUnauthenticatedPhase(registrationInviteRequired: boolean | undefined, fallback: AppPhase): AppPhase {
  return registrationInviteRequired === false ? 'register' : fallback;
}

export function readInitialAppBootstrapState(): InitialAppBootstrapState {
  const { defaultKdfIterations, registrationInviteRequired, websiteIconsEnabled, jwtWarning } = normalizeBootstrapResponse(readWindowBootstrap());
  setWebsiteIconsEnabled(websiteIconsEnabled);
  const session = loadSession();
  const hasInviteCode = !!readInviteCodeFromUrl();
  const unauthenticatedPhase = hasInviteCode ? 'register' : 'login';

  return {
    defaultKdfIterations,
    registrationInviteRequired,
    websiteIconsEnabled,
    jwtWarning,
    session,
    phase: jwtWarning ? 'login' : session ? 'locked' : resolveUnauthenticatedPhase(registrationInviteRequired, unauthenticatedPhase),
  };
}

export async function bootstrapAppSession(initial: InitialAppBootstrapState = readInitialAppBootstrapState()): Promise<BootstrapAppResult> {
  const remoteBoot = await fetchBootstrapConfig();
  // 远程结果优先：首屏注入的 JWT 警告在修好配置后要能被清掉；拿不到远程时才沿用注入值。
  const normalizedBoot = remoteBoot ? normalizeBootstrapResponse(remoteBoot) : null;
  const defaultKdfIterations = normalizedBoot?.defaultKdfIterations ?? initial.defaultKdfIterations;
  const registrationInviteRequired = normalizedBoot?.registrationInviteRequired ?? initial.registrationInviteRequired;
  const websiteIconsEnabled = normalizedBoot ? normalizedBoot.websiteIconsEnabled : initial.websiteIconsEnabled;
  setWebsiteIconsEnabled(websiteIconsEnabled);
  const jwtWarning = normalizedBoot ? normalizedBoot.jwtWarning : initial.jwtWarning;

  if (jwtWarning) {
    return {
      defaultKdfIterations,
      registrationInviteRequired,
      websiteIconsEnabled,
      jwtWarning,
      session: null,
      profile: null,
      phase: 'login',
    };
  }

  const loaded = initial.session;
  if (!loaded) {
    return {
      defaultKdfIterations,
      registrationInviteRequired,
      websiteIconsEnabled,
      jwtWarning: null,
      session: null,
      profile: null,
      phase: resolveUnauthenticatedPhase(registrationInviteRequired, initial.phase),
    };
  }

  const cachedProfile = loadProfileSnapshot(loaded.email);
  if (cachedProfile) {
    return {
      defaultKdfIterations,
      registrationInviteRequired,
      websiteIconsEnabled,
      jwtWarning: null,
      session: loaded,
      profile: cachedProfile,
      phase: 'locked',
      needsBackgroundHydration: true,
    };
  }

  return {
    defaultKdfIterations,
    registrationInviteRequired,
    websiteIconsEnabled,
    jwtWarning: null,
    session: loaded,
    profile: null,
    phase: 'locked',
    needsBackgroundHydration: true,
  };
}

export async function hydrateLockedSession(
  session: SessionState,
  fallbackProfile: Profile | null = null
): Promise<
  | { kind: 'ready'; session: SessionState; profile: Profile | null }
  | { kind: 'transient'; session: SessionState; profile: Profile | null; message: string; retryAfterMs?: number }
  | { kind: 'expired'; session: null; profile: null }
> {
  const hasOfflineUnlock = hasOfflineUnlockRecord(session.email);
  if (hasOfflineUnlock && browserReportsOffline()) {
    return {
      kind: 'ready',
      session,
      profile: fallbackProfile || loadOfflineProfileSnapshot(session.email),
    };
  }

  const refreshOutcome = await maybeRefreshSession(session);
  if (refreshOutcome.kind === 'expired') {
    return { kind: 'expired', session: null, profile: null };
  }
  if (refreshOutcome.kind === 'transient') {
    if (hasOfflineUnlock && (browserReportsOffline() || !(await probeNodeWardenService()))) {
      return {
        kind: 'ready',
        session,
        profile: fallbackProfile || loadOfflineProfileSnapshot(session.email),
      };
    }
    return {
      kind: 'transient',
      session,
      profile: fallbackProfile,
      message: refreshOutcome.message,
      retryAfterMs: refreshOutcome.retryAfterMs,
    };
  }
  const refreshedSession = refreshOutcome.session;
  try {
    const profile = await getProfile(
      createAuthedFetch(
        () => refreshedSession,
        () => {}
      )
    );
    return {
      kind: 'ready',
      session: refreshedSession,
      profile,
    };
  } catch {
    return {
      kind: 'ready',
      session: refreshedSession,
      profile: fallbackProfile,
    };
  }
}

export async function completeLogin(
  token: TokenSuccess,
  email: string,
  masterKey: Uint8Array,
  fallbackKdfIterations: number,
  freshMasterPasswordHash?: string | null
): Promise<CompletedLogin> {
  const normalizedEmail = email.trim().toLowerCase();
  const fallbackProfile = loadProfileSnapshot(normalizedEmail);
  const baseSession: SessionState = {
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    email: normalizedEmail,
    authMode: token.web_session ? 'web-cookie' : 'token',
  };
  const tempFetch = createAuthedFetch(
    () => baseSession,
    () => {}
  );
  const profile = buildTransientProfile(token, normalizedEmail, fallbackProfile);
  if (!profile.key) {
    throw new Error('Missing profile key');
  }
  const keys = await unlockVaultKey(profile.key, masterKey);
  saveOfflineUnlockRecord({
    email: normalizedEmail,
    profile,
    profileKey: profile.key,
    kdfIterations: kdfIterationsFromLogin(token, fallbackKdfIterations),
  });
  return {
    session: { ...baseSession, ...keys },
    profile,
    profilePromise: getProfile(tempFetch),
    freshMasterPasswordHash: freshMasterPasswordHash || null,
    freshUserVerificationToken: readTokenUserVerificationToken(token),
  };
}

function readPasskeyPrfOption(token: TokenSuccess): AccountPasskeyPrfOption | null {
  const options = (token.UserDecryptionOptions || token.userDecryptionOptions || null) as any;
  return options?.WebAuthnPrfOption || options?.webAuthnPrfOption || null;
}

async function completeLoginWithVaultKeys(
  token: TokenSuccess,
  email: string,
  keys: { symEncKey: string; symMacKey: string },
  fallbackKdfIterations: number,
  freshMasterPasswordHash?: string | null
): Promise<CompletedLogin> {
  const normalizedEmail = email.trim().toLowerCase();
  const fallbackProfile = loadProfileSnapshot(normalizedEmail);
  const baseSession: SessionState = {
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    email: normalizedEmail,
    authMode: token.web_session ? 'web-cookie' : 'token',
  };
  const tempFetch = createAuthedFetch(
    () => baseSession,
    () => {}
  );
  const profile = buildTransientProfile(token, normalizedEmail, fallbackProfile);
  saveOfflineUnlockRecord({
    email: normalizedEmail,
    profile,
    profileKey: profile.key,
    kdfIterations: kdfIterationsFromLogin(token, fallbackKdfIterations),
  });
  return {
    session: { ...baseSession, ...keys },
    profile,
    profilePromise: getProfile(tempFetch),
    freshMasterPasswordHash: freshMasterPasswordHash || null,
    freshUserVerificationToken: readTokenUserVerificationToken(token),
  };
}

export async function performPasswordLogin(
  email: string,
  password: string,
  fallbackIterations: number
): Promise<PasswordLoginResult> {
  const normalizedEmail = email.trim().toLowerCase();
  const derived = await deriveLoginHashLocally(normalizedEmail, password, fallbackIterations);
  const token = await loginWithPassword(normalizedEmail, derived.hash, { useRememberToken: true });

  if ('access_token' in token && token.access_token) {
    return {
      kind: 'success',
      login: await completeLogin(token, normalizedEmail, derived.masterKey, derived.kdfIterations, derived.hash),
    };
  }

  const tokenError = token as TwoFactorTokenError;
  // 新设备验证：服务端在同一次请求里已把码发到邮箱，这里只需切到输码界面。
  if (isNewDeviceVerificationRequired(tokenError)) {
    return {
      kind: 'device-verification',
      pendingDeviceVerification: {
        email: normalizedEmail,
        passwordHash: derived.hash,
        masterKey: derived.masterKey,
        kdfIterations: derived.kdfIterations,
      },
    };
  }
  const providers = readTwoFactorProviders(tokenError);
  if (providers) {
    const providerType = resolvePendingTwoFactorProvider(providers);
    const availableProviders = readTwoFactorProviderTypes(providers);
    const providerDataByType = readTwoFactorProviderDataMap(tokenError);
    return {
      kind: 'totp',
      pendingTotp: {
        email: normalizedEmail,
        passwordHash: derived.hash,
        masterKey: derived.masterKey,
        kdfIterations: derived.kdfIterations,
        providerType,
        providerData: providerDataByType[providerType] ?? readTwoFactorProviderData(tokenError, providerType),
        availableProviders: availableProviders.length ? availableProviders : [providerType],
        providerDataByType,
      },
    };
  }

  return {
    kind: 'error',
    message: translateServerError(tokenError.error_description || tokenError.error, t('txt_login_failed')),
  };
}

export async function performPasskeyLogin(fallbackIterations: number, expectedEmail?: string): Promise<PasskeyLoginResult> {
  try {
    const options = await getAccountPasskeyAssertionOptions();
    const assertion = await assertAccountPasskey(options);
    const token = await loginWithAccountPasskeyAssertion(assertion);

    if (!('access_token' in token) || !token.access_token) {
      const tokenError = token as { error_description?: string; error?: string };
      return {
        kind: 'error',
        message: translateServerError(tokenError.error_description || tokenError.error, t('txt_login_failed')),
      };
    }

    const email = (decodeAccessTokenClaims(token.access_token).email || '').trim().toLowerCase();
    if (!email) {
      return { kind: 'error', message: t('txt_login_failed') };
    }
    const normalizedExpectedEmail = String(expectedEmail || '').trim().toLowerCase();
    if (normalizedExpectedEmail && email !== normalizedExpectedEmail) {
      return { kind: 'error', message: t('txt_passkey_not_for_locked_account') };
    }

    const prfOption = readPasskeyPrfOption(token);
    if (prfOption && assertion.prfKey) {
      const keys = await unlockVaultKeyWithAccountPasskeyPrf(assertion.prfKey, prfOption);
      return {
        kind: 'success',
        login: await completeLoginWithVaultKeys(token, email, keys, fallbackIterations),
      };
    }

    return {
      kind: 'password',
      pendingPasskeyPassword: {
        token,
        email,
        kdfIterations: kdfIterationsFromLogin(token, fallbackIterations),
      },
    };
  } catch (error) {
    // 网络层失败已是本地化文案（`guestFetch`），直接用 —— 旧写法拿 `error.message` 当兜底会透出原文。
    if (error instanceof OfflineRequestError) {
      return { kind: 'error', message: error.message };
    }
    return {
      kind: 'error',
      message: error instanceof Error ? translateServerError(error.message, t('txt_login_failed')) : t('txt_login_failed'),
    };
  }
}

export async function completePasskeyPasswordLogin(
  pending: PendingPasskeyPassword,
  password: string
): Promise<CompletedLogin> {
  const derived = await deriveLoginHashLocally(pending.email, password, pending.kdfIterations);
  return completeLogin(pending.token, pending.email, derived.masterKey, pending.kdfIterations, derived.hash);
}

export async function performTotpLogin(
  pendingTotp: PendingTotp,
  totpCode: string,
  rememberDevice: boolean
): Promise<CompletedLogin> {
  const token = await loginWithPassword(pendingTotp.email, pendingTotp.passwordHash, {
    totpCode: totpCode.trim(),
    twoFactorProvider: pendingTotp.providerType,
    rememberDevice,
  });
  if ('access_token' in token && token.access_token) {
    return completeLogin(token, pendingTotp.email, pendingTotp.masterKey, pendingTotp.kdfIterations, pendingTotp.passwordHash);
  }
  const tokenError = token as { error_description?: string; error?: string };
  const fallback = pendingTotp.providerType === TWO_FACTOR_PROVIDER_WEBAUTHN
    ? t('txt_passkey_verification_failed')
    : t('txt_totp_verify_failed');
  throw new Error(translateServerError(tokenError.error_description || tokenError.error, fallback));
}

export async function performNewDeviceOtpLogin(
  pending: PendingDeviceVerification,
  code: string
): Promise<CompletedLogin> {
  const token = await loginWithPassword(pending.email, pending.passwordHash, { newDeviceOtp: code.trim() });
  if ('access_token' in token && token.access_token) {
    return completeLogin(token, pending.email, pending.masterKey, pending.kdfIterations, pending.passwordHash);
  }
  const tokenError = token as { error_description?: string; error?: string };
  throw new Error(
    translateServerError(tokenError.error_description || tokenError.error, t('txt_new_device_verification_invalid_code'))
  );
}

/**
 * 用一次性恢复码停用两步登录并完成登录。
 * 主密码材料由**调用方**传入：登录弹窗已握着登录第一步派生的哈希与主密钥 ⇒ 不必再输一次主密码。
 */
export async function performRecoverTwoFactorLogin(
  email: string,
  keyMaterial: { passwordHash: string; masterKey: Uint8Array; kdfIterations: number },
  recoveryCode: string
): Promise<RecoverTwoFactorResult> {
  const normalizedEmail = email.trim().toLowerCase();
  // 恢复码本身就是 2FA 提供程序（8）：服务端在同一请求里校验它、停用全部 2FA 并签发 token。
  // ⛔ 不要改成「先 POST /recover-2fa，再补一次 password grant」：那次请求时账号已无 2FA，
  // 而后置的新设备验证（NDV）**只在账号没有 2FA 时生效** ⇒ 拿不到 token，用户只看到「自动登录失败」。
  const token = await loginWithPassword(normalizedEmail, keyMaterial.passwordHash, {
    totpCode: recoveryCode.trim(),
    twoFactorProvider: TWO_FACTOR_PROVIDER_RECOVERY_CODE,
    useRememberToken: false,
  });

  if ('access_token' in token && token.access_token) {
    return {
      kind: 'success',
      login: await completeLogin(token, normalizedEmail, keyMaterial.masterKey, keyMaterial.kdfIterations, keyMaterial.passwordHash),
    };
  }

  const tokenError = token as TwoFactorTokenError;
  if (isNewDeviceVerificationRequired(tokenError)) {
    return {
      kind: 'device-verification',
      pendingDeviceVerification: {
        email: normalizedEmail,
        passwordHash: keyMaterial.passwordHash,
        masterKey: keyMaterial.masterKey,
        kdfIterations: keyMaterial.kdfIterations,
      },
    };
  }

  return {
    kind: 'error',
    message: translateServerError(tokenError.error_description || tokenError.error, t('txt_recover_2fa_failed')),
  };
}

export async function performRegistration(args: {
  email: string;
  name: string;
  password: string;
  masterPasswordHint: string;
  inviteCode: string;
  fallbackIterations: number;
}) {
  return registerAccount({
    email: args.email.trim().toLowerCase(),
    name: args.name.trim(),
    password: args.password,
    masterPasswordHint: args.masterPasswordHint.trim(),
    inviteCode: args.inviteCode.trim(),
    fallbackIterations: args.fallbackIterations,
  });
}

export async function performUnlock(
  session: SessionState,
  profile: Profile | null,
  password: string,
  fallbackIterations: number
): Promise<PasswordLoginResult> {
  const normalizedEmail = (profile?.email || session.email).trim().toLowerCase();
  const offlineIterations = getOfflineUnlockKdfIterations(normalizedEmail);
  const hasOfflineUnlock = !!offlineIterations;
  const kdfIterations = offlineIterations || fallbackIterations;
  const derived = await deriveLoginHashLocally(normalizedEmail, password, kdfIterations);
  const unlockOffline = async (): Promise<PasswordLoginResult> => {
    try {
      const offline = await unlockOfflineVaultWithMasterKey(session, profile, derived.masterKey);
      return {
        kind: 'success',
        login: {
          session: offline.session,
          profile: offline.profile,
          profilePromise: Promise.resolve(offline.profile),
          freshMasterPasswordHash: null,
        },
      };
    } catch {
      return {
        kind: 'error',
        message: t('txt_unlock_failed_master_password_is_incorrect'),
      };
    }
  };

  if (hasOfflineUnlock && browserReportsOffline()) {
    return unlockOffline();
  }

  let token: TokenSuccess | TwoFactorTokenError;
  try {
    token = await loginWithPassword(normalizedEmail, derived.hash, {
      useRememberToken: true,
    });
  } catch {
    if (hasOfflineUnlock && (browserReportsOffline() || !(await probeNodeWardenService()))) {
      return unlockOffline();
    }
    return {
      kind: 'error',
      message: t('txt_unlock_failed_master_password_is_incorrect'),
    };
  }

  if ('access_token' in token && token.access_token) {
    return {
      kind: 'success',
      login: await completeLogin(token, normalizedEmail, derived.masterKey, derived.kdfIterations, derived.hash),
    };
  }

  const tokenError = token as TwoFactorTokenError;
  // 解锁同样走 password grant ⇒ 设备行被清掉后也会碰到新设备验证（不能只处理登录路径）。
  if (isNewDeviceVerificationRequired(tokenError)) {
    return {
      kind: 'device-verification',
      pendingDeviceVerification: {
        email: normalizedEmail,
        passwordHash: derived.hash,
        masterKey: derived.masterKey,
        kdfIterations: derived.kdfIterations,
      },
    };
  }
  const providers = readTwoFactorProviders(tokenError);
  if (providers) {
    const providerType = resolvePendingTwoFactorProvider(providers);
    const availableProviders = readTwoFactorProviderTypes(providers);
    const providerDataByType = readTwoFactorProviderDataMap(tokenError);
    return {
      kind: 'totp',
      pendingTotp: {
        email: normalizedEmail,
        passwordHash: derived.hash,
        masterKey: derived.masterKey,
        kdfIterations: derived.kdfIterations,
        providerType,
        providerData: providerDataByType[providerType] ?? readTwoFactorProviderData(tokenError, providerType),
        availableProviders: availableProviders.length ? availableProviders : [providerType],
        providerDataByType,
      },
    };
  }

  return {
    kind: 'error',
    message: translateServerError(tokenError.error_description || tokenError.error, t('txt_unlock_failed')),
  };
}
