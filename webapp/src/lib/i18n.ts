// CONTRACT:
// Locale bundles are standalone and loaded on demand. Adding a locale requires
// updating Locale, AVAILABLE_LOCALES, browser-language detection, localeLoaders,
// scripts/i18n-utils.cjs, webapp/vite.config.ts (offline fallback messages), and
// the locale file itself.
//
// Do not call t() at module scope for exported arrays/constants; async init can
// otherwise leave raw txt_* keys in the rendered UI.
// 这里用**相对路径**而不是 webapp 惯用的 `@shared` 别名：本模块会被几个后端测试在 Node 下间接加载，
// 而那条链用的是根 tsconfig —— 它没有 `@shared` 别名，运行时（tsx）会报 ERR_MODULE_NOT_FOUND。
import { REMOTE_TIMEOUT_MESSAGE_PATTERN } from '../../../shared/backup-timeout-message';

export type Locale =
  | 'en'
  | 'zh-CN'
  | 'zh-TW'
  | 'ru'
  | 'es'
  | 'fi'
  | 'de'
  | 'fr'
  | 'it'
  | 'sv'
  | 'ja'
  | 'ar';

const LOCALE_STORAGE_KEY = 'nodewarden.locale';

type MessageTable = Record<string, string>;

export const AVAILABLE_LOCALES: readonly { value: Locale; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'zh-CN', label: '简体中文' },
  { value: 'zh-TW', label: '繁體中文' },
  { value: 'ru', label: 'Русский' },
  { value: 'es', label: 'Español' },
  { value: 'fi', label: 'Suomi' },
  { value: 'de', label: 'Deutsch' },
  { value: 'fr', label: 'Français' },
  { value: 'it', label: 'Italiano' },
  { value: 'sv', label: 'Svenska' },
  { value: 'ja', label: '日本語' },
  { value: 'ar', label: 'العربية' },
];

let locale: Locale = resolveInitialLocale();
// 初始为空：文案表由 `initI18n()` 填入（英文也按需加载，见 `localeLoaders`）。
// ⚠️ 因此**不得在模块作用域调 `t()`** —— 那时只会拿到 `txt_*` 键。
let activeMessages: MessageTable = {};
const loadedMessages = new Map<Locale, MessageTable>();

type I18nListener = () => void;

const i18nListeners = new Set<I18nListener>();
/** `useSyncExternalStore` 的快照：语言 / 文案表每变一次自增 */
let i18nRevision = 0;

/**
 * 订阅「当前语言或文案表变化」。
 *
 * `t()` 是渲染期直接读模块级 `activeMessages` 的纯函数（文案没进 context），
 * 所以热切换语言必须由**订阅者重渲染整棵树** —— 根组件订阅一次即可。
 * ⚠️ `memo` 包裹的组件不会跟着更新，用到 `t()` 的要自己订阅（如 `CipherListItem`）。
 */
export function subscribeI18n(listener: I18nListener): () => void {
  i18nListeners.add(listener);
  return () => {
    i18nListeners.delete(listener);
  };
}

export function getI18nRevision(): number {
  return i18nRevision;
}

function notifyI18nChanged(): void {
  i18nRevision += 1;
  for (const listener of i18nListeners) listener();
}

function isLocale(value: unknown): value is Locale {
  return AVAILABLE_LOCALES.some((item) => item.value === value);
}

function resolveInitialLocale(): Locale {
  try {
    const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (isLocale(saved)) return saved;
  } catch {
    // ignore storage errors
  }
  return detectBrowserLocale();
}

function browserLanguageTags(): string[] {
  if (typeof navigator === 'undefined') return [];
  return Array.isArray(navigator.languages) ? navigator.languages : [navigator.language];
}

/** 单个语言标签 → 受支持语言；认不出来返回 null。 */
function localeFromLanguageTag(tag: string): Locale | null {
  const normalized = String(tag || '').toLowerCase();
  if (normalized === 'zh-tw' || normalized === 'zh-hk' || normalized === 'zh-mo' || normalized.includes('hant')) return 'zh-TW';
  if (normalized.startsWith('zh')) return 'zh-CN';
  if (normalized.startsWith('ru')) return 'ru';
  if (normalized.startsWith('es')) return 'es';
  if (normalized.startsWith('fi')) return 'fi';
  if (normalized.startsWith('de')) return 'de';
  if (normalized.startsWith('fr')) return 'fr';
  if (normalized.startsWith('it')) return 'it';
  if (normalized.startsWith('sv')) return 'sv';
  if (normalized.startsWith('ja')) return 'ja';
  if (normalized.startsWith('ar')) return 'ar';
  if (normalized.startsWith('en')) return 'en';
  return null;
}

/**
 * 按浏览器语言偏好选一个受支持的语言（**不看 localStorage**）。
 * 用于「自动（按浏览器）」档与登录时的自动填充：要的是这台设备当前用什么语言。
 */
export function detectBrowserLocale(): Locale {
  for (const tag of browserLanguageTags()) {
    const match = localeFromLanguageTag(tag);
    // 英文不在这里返回：偏好列表里「en 在前、非 en 在后」时应选后者（英文是最终兜底）。
    if (match && match !== 'en') return match;
  }
  return 'en';
}

/** 浏览器语言偏好里**所有**受支持的语言（按偏好顺序去重）；用于登录后空闲补取离线语言包。 */
export function detectPreferredLocales(): Locale[] {
  const result: Locale[] = [];
  for (const tag of browserLanguageTags()) {
    const match = localeFromLanguageTag(tag);
    if (match && !result.includes(match)) result.push(match);
  }
  return result;
}

const localeLoaders: Record<Locale, () => Promise<{ default: MessageTable }>> = {
  // 英文也走动态：它是兜底表，只有英文用户 / 加载失败时才需要。
  // 静态打包进来会让首屏白下 24.4 KB gzip。
  en: () => import('./i18n/locales/en'),
  'zh-CN': () => import('./i18n/locales/zh-CN'),
  'zh-TW': () => import('./i18n/locales/zh-TW'),
  ru: () => import('./i18n/locales/ru'),
  es: () => import('./i18n/locales/es'),
  fi: () => import('./i18n/locales/fi'),
  de: () => import('./i18n/locales/de'),
  fr: () => import('./i18n/locales/fr'),
  it: () => import('./i18n/locales/it'),
  sv: () => import('./i18n/locales/sv'),
  ja: () => import('./i18n/locales/ja'),
  ar: () => import('./i18n/locales/ar'),
};

const RTL_LOCALES: ReadonlySet<Locale> = new Set<Locale>(['ar']);

function localeToHtmlLang(value: Locale): string {
  return value;
}

/** 实际生效的文案语言：加载失败时是兜底的 `en`，用户的选择 `locale` 不变（`<html lang>` 跟它走）。 */
let activeLocale: Locale | null = null;

function syncDocumentLanguage(): void {
  if (typeof document === 'undefined') return;
  // `dir` 按**实际生效**的语言算：文案包加载失败会兜底成英文，那时不该还停在 RTL。
  document.documentElement.lang = localeToHtmlLang(activeLocale ?? locale);
  document.documentElement.dir = RTL_LOCALES.has(activeLocale ?? locale) ? 'rtl' : 'ltr';
}

async function loadLocaleMessages(next: Locale): Promise<MessageTable> {
  const cached = loadedMessages.get(next);
  if (cached) return cached;
  const mod = await localeLoaders[next]();
  loadedMessages.set(next, mod.default);
  return mod.default;
}

/** 预取某语言的文案（进内存表，并经 SW 的 cacheFirst 落进 runtime 缓存）。 */
export async function preloadLocaleMessages(next: Locale): Promise<void> {
  await loadLocaleMessages(next);
}

/** 兜底文案表（英文）。连它也加载不到就只能显示 `txt_*` 键 —— 那时整包都没下来，界面本就不可用。 */
async function loadFallbackMessages(): Promise<MessageTable> {
  try {
    return await loadLocaleMessages('en');
  } catch {
    return {};
  }
}

export type I18nParams = Record<string, string | number | null | undefined>;

export async function initI18n(): Promise<void> {
  try {
    activeMessages = await loadLocaleMessages(locale);
    activeLocale = locale;
  } catch (error) {
    // ⚠️ 失败只影响**本次渲染**：不改写用户的选择，下次加载会重新按 `locale` 尝试。
    console.error('Failed to load locale, falling back to English:', error);
    activeLocale = 'en';
    activeMessages = await loadFallbackMessages();
  } finally {
    syncDocumentLanguage();
    // 文案表可能刚被换上（含兜底到英文），通知订阅者重渲染。
    notifyI18nChanged();
  }
}

export function t(key: string, params?: I18nParams): string {
  const template = activeMessages[key] ?? key;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? ''));
}

export function translateServerError(message: string | null | undefined, fallback: string): string {
  const normalized = String(message || '').trim();
  if (!normalized) return fallback;

  const rateLimitMatch = normalized.match(/^Rate limit exceeded\. Try again in (\d+) seconds\.$/i);
  if (rateLimitMatch) {
    return t('txt_rate_limit_try_again_seconds', { seconds: rateLimitMatch[1] });
  }

  // 机密接口的时间戳字段（`lastSyncedDate` / `revisionDate`）格式非法：只可能是调用方写错了参数，
  // 归入既有的「参数错误」文案，别让用户看到英文原文。两种措辞：`an RFC3339` / `a valid RFC3339`。
  if (/^\w+ must be (?:an|a valid) RFC3339 timestamp$/i.test(normalized)) {
    return t('txt_server_error_parameter_error');
  }

  const backupDestinationLimitMatch = normalized.match(/^You can save up to (\d+) backup destinations$/i);
  if (backupDestinationLimitMatch) {
    return t('txt_backup_error_destination_limit', { count: backupDestinationLimitMatch[1] });
  }

  const backupArchiveVerificationMatch = normalized.match(/^Backup archive upload verification failed after (\d+) attempts: (.+)$/i);
  if (backupArchiveVerificationMatch) {
    return t('txt_backup_error_archive_upload_verification_failed_attempts', {
      count: backupArchiveVerificationMatch[1],
      reason: translateServerError(backupArchiveVerificationMatch[2], backupArchiveVerificationMatch[2]),
    });
  }

  // 该文案带具体字节数，无法用「英文原文 → 键」的精确查表，故用前缀 + 数字正则（
  // 后端见 backup-archive.ts 的 TOO_LARGE_TO_EXPORT_MESSAGE_PREFIX）；改动前缀时必须同步更新本正则。
  const backupArchiveExportTooLargeMatch = normalized.match(
    /^Backup archive is too large to export: (\d+) database bytes plus (\d+) attachment bytes exceed the (\d+) byte budget$/i
  );
  if (backupArchiveExportTooLargeMatch) {
    // 后端给的是字节数，直接展示可读性太差，这里统一换算成 MB。
    const toMegabytes = (bytes: string): string => (Number(bytes) / (1024 * 1024)).toFixed(1);
    return t('txt_backup_error_archive_export_too_large', {
      database: toMegabytes(backupArchiveExportTooLargeMatch[1]),
      attachments: toMegabytes(backupArchiveExportTooLargeMatch[2]),
      limit: toMegabytes(backupArchiveExportTooLargeMatch[3]),
    });
  }

  // 同上：文案带具体字节数，只能用「前缀 + 数字」正则。后端见 backup-archive.ts 的
  // TOO_LARGE_DB_PAYLOAD_MESSAGE_PREFIX；改动前缀时必须同步更新本正则。
  const backupArchiveDbPayloadTooLargeMatch = normalized.match(
    /^Backup database payload is too large to restore: (\d+) database bytes exceed the (\d+) byte limit$/i
  );
  if (backupArchiveDbPayloadTooLargeMatch) {
    const toMegabytes = (bytes: string): string => (Number(bytes) / (1024 * 1024)).toFixed(1);
    return t('txt_backup_error_archive_db_payload_too_large', {
      database: toMegabytes(backupArchiveDbPayloadTooLargeMatch[1]),
      limit: toMegabytes(backupArchiveDbPayloadTooLargeMatch[2]),
    });
  }

  // 远端请求超时：消息形状的唯一定义在 `shared/backup-timeout-message.ts`
  //（后端 `RemoteRequestTimeoutError` 与 `isRemoteRequestTimeoutMessage()` 同源）。
  // 那里还负责“这算不算超时”的判定，两边共用一份 ⇒ 改措辞会同时反映到两边。
  // provider / action 只用于锚定正则，不进文案（把动作名译准的收益远低于成本，
  // 而且管理员点的是哪个按钮自己清楚）；毫秒在这里换算成秒，避免界面出现「15000 秒」。
  const remoteTimeoutMatch = normalized.match(REMOTE_TIMEOUT_MESSAGE_PATTERN);
  if (remoteTimeoutMatch) {
    const seconds = Number(remoteTimeoutMatch[1]) / 1000;
    return t('txt_backup_error_remote_request_timeout', {
      seconds: seconds >= 10 ? String(Math.round(seconds)) : String(Number(seconds.toFixed(1))),
    });
  }

  const remoteAttachmentStatusMatch = normalized.match(/^Remote attachment (download|batch download) failed: (\d+)$/i);
  if (remoteAttachmentStatusMatch) {
    return t(
      remoteAttachmentStatusMatch[1].toLowerCase() === 'batch download'
        ? 'txt_backup_error_remote_attachment_batch_download_failed_status'
        : 'txt_backup_error_remote_attachment_download_failed_status',
      { status: remoteAttachmentStatusMatch[2] }
    );
  }

  const providerStatusMatch = normalized.match(/^(WebDAV|S3) (directory creation|upload|listing|download|delete|existence check) failed: (\d+)$/i);
  if (providerStatusMatch) {
    const provider = providerStatusMatch[1].toLowerCase() === 'webdav' ? 'webdav' : 's3';
    const actionKey = providerStatusMatch[2].toLowerCase().replace(/\s+/g, '_');
    return t(`txt_backup_error_${provider}_${actionKey}_failed_status`, { status: providerStatusMatch[3] });
  }

  const key = {
    'Account is disabled': 'txt_server_error_account_disabled',
    'The client copy of this cipher is out of date. Resync the client and try again.': 'txt_item_changed_elsewhere',
    'The client copy of this secret is out of date. Resync the client and try again.': 'txt_item_changed_elsewhere',
    'Another backup or restore run is already in progress': 'txt_backup_error_another_backup_or_restore_running',
    'Another backup run is already in progress': 'txt_backup_error_another_backup_running',
    'Backup archive has no attachment files; restore it from the remote destination instead':
      'txt_backup_error_archive_missing_attachment_files',
    'Backup archive upload failed': 'txt_backup_error_archive_upload_failed',
    'Backup attachment blob is invalid': 'txt_backup_error_attachment_blob_invalid',
    'Backup attachment blob is required': 'txt_backup_error_attachment_blob_required',
    'Backup attachment blob not found': 'txt_backup_error_attachment_blob_not_found',
    'Backup attachment download failed': 'txt_backup_error_attachment_download_failed',
    'Backup destination is invalid': 'txt_backup_error_destination_invalid',
    'Backup destination not found': 'txt_backup_error_destination_not_found',
    'Backup destination ids must be unique': 'txt_backup_error_destination_ids_unique',
    'Backup destination type is invalid': 'txt_backup_error_destination_type_invalid',
    'Backup destinations are invalid': 'txt_backup_error_destinations_invalid',
    'Backup export payload is invalid': 'txt_backup_error_export_payload_invalid',
    'Backup file checksum does not match its filename': 'txt_backup_error_file_checksum_mismatch',
    'Backup file is required': 'txt_backup_error_file_required',
    'Backup interval hours must be between 1 and 99': 'txt_backup_error_interval_hours_range',
    'Backup retention count must be between 1 and 1000': 'txt_backup_error_retention_count_range',
    'Backup run failed': 'txt_backup_error_run_failed',
    'Backup run payload is invalid': 'txt_backup_error_run_payload_invalid',
    'Backup run response is invalid': 'txt_backup_error_run_response_invalid',
    'Backup settings are invalid': 'txt_backup_error_settings_invalid',
    'Backup settings could not be loaded': 'txt_backup_error_settings_load_failed',
    'Backup settings envelope is invalid': 'txt_backup_error_settings_envelope_invalid',
    'Backup settings need administrator reactivation after restore': 'txt_backup_error_settings_need_reactivation',
    'Backup settings payload is invalid': 'txt_backup_error_settings_payload_invalid',
    'Backup settings repair payload is invalid': 'txt_backup_error_settings_repair_payload_invalid',
    'Backup settings repair state could not be loaded': 'txt_backup_error_settings_repair_state_load_failed',
    'Backup start time must be in HH:mm format': 'txt_backup_error_start_time_format',
    'Client IP is required': 'txt_server_error_client_ip_required',
    'ClientId or clientSecret is incorrect. Try again': 'txt_server_error_client_credentials_incorrect',
    'Content-Type must be multipart/form-data': 'txt_backup_error_multipart_required',
    'Email already registered': 'txt_server_error_email_already_registered',
    'Email and password are required': 'txt_server_error_email_password_required',
    'Email is required': 'txt_server_error_email_required',
    'Forbidden': 'txt_server_error_forbidden',
    'Invite code is invalid or expired': 'txt_server_error_invite_invalid_or_expired',
    'Invite code is required': 'txt_server_error_invite_required',
    'Invite not found': 'txt_server_error_invite_not_found',
    'Invalid backup timezone': 'txt_backup_error_timezone_invalid',
    // 新设备验证（NDV）输错码；服务端文案逐字见 src/handlers/identity-new-device.ts
    'Invalid New Device OTP': 'txt_new_device_verification_invalid_code',
    'Invalid password': 'txt_server_error_invalid_password',
    'Invalid refresh token': 'txt_server_error_invalid_refresh_token',
    'Invalid remote backup path': 'txt_backup_error_remote_path_invalid',
    'Invalid request payload': 'txt_server_error_invalid_request_payload',
    'Invalid user verification token': 'txt_server_error_invalid_user_verification_token',
    'JWT_SECRET is not set': 'txt_server_error_jwt_secret_missing',
    'JWT_SECRET is using the default/sample value. Please change it.': 'txt_server_error_jwt_secret_default',
    'JWT_SECRET must be at least 32 characters': 'txt_server_error_jwt_secret_too_short',
    'Server configuration error: JWT_SECRET is not set or too weak': 'txt_server_error_jwt_secret_unsafe',
    'Parameter error': 'txt_server_error_parameter_error',
    'Please select a backup file': 'txt_backup_error_select_backup_file',
    'Please select a backup ZIP file': 'txt_backup_error_select_backup_zip_file',
    // 发码类的三种限流原因（邮件 2FA / 邮箱验证 / 用户验证码共用同一套措辞）。
    // 剩余秒数不走文案而是响应头 `Retry-After` ⇒ 界面把倒计时显示在按钮上。
    'Please wait before requesting another code': 'txt_code_send_too_frequent',
    'Please wait before requesting another verification code': 'txt_code_send_too_frequent',
    'Too many codes were requested this hour': 'txt_code_hourly_limit_reached',
    'Too many verification emails were requested this hour': 'txt_code_hourly_limit_reached',
    'The daily code limit has been reached': 'txt_code_daily_limit_reached',
    'The daily verification email limit has been reached': 'txt_code_daily_limit_reached',
    'Sending test emails is limited to once every 10 seconds': 'txt_mail_test_too_frequent',
    'Refresh token is required': 'txt_server_error_refresh_token_required',
    'Remote backup ZIP checksum verification failed': 'txt_backup_error_remote_zip_checksum_failed',
    'Remote backup ZIP size verification failed': 'txt_backup_error_remote_zip_size_failed',
    'Remote backup delete failed': 'txt_backup_error_remote_delete_failed',
    'Remote backup download failed': 'txt_backup_error_remote_download_failed',
    'Remote backup download payload is invalid': 'txt_backup_error_remote_download_payload_invalid',
    'Remote backup integrity inspection failed': 'txt_backup_error_remote_integrity_failed',
    'Remote backup listing failed': 'txt_backup_error_remote_listing_failed',
    'Remote restore payload is invalid': 'txt_backup_error_remote_restore_payload_invalid',
    'Registration is temporarily unavailable, retry once': 'txt_server_error_registration_retry',
    'S3 access key is required': 'txt_backup_error_s3_access_key_required',
    'S3 bucket is required': 'txt_backup_error_s3_bucket_required',
    'S3 endpoint is required': 'txt_backup_error_s3_endpoint_required',
    'S3 endpoint must start with http:// or https://': 'txt_backup_error_s3_endpoint_protocol',
    'S3 secret key is required': 'txt_backup_error_s3_secret_key_required',
    'The cipher key sent by the client is not a valid encrypted string. Update the client and try again.': 'txt_server_error_cipher_key_invalid',
    'This is the last active administrator. Promote another user first.': 'txt_server_error_last_active_admin',
    'TOTP token is required': 'txt_server_error_totp_token_required',
    'Two factor required.': 'txt_server_error_two_factor_required',
    'Two-step token is invalid. Try again.': 'txt_server_error_two_factor_invalid',
    'Unable to read backup file': 'txt_backup_error_read_backup_file_failed',
    'Unsupported backup destination type': 'txt_backup_error_destination_type_unsupported',
    'User not found': 'txt_server_error_user_not_found',
    'Username or password is incorrect. Try again': 'txt_server_error_username_password_incorrect',
    'WebDAV password is required': 'txt_backup_error_webdav_password_required',
    'WebDAV remote backup path is too deep for safe attachment batching': 'txt_backup_error_webdav_path_too_deep',
    'WebDAV server URL is required': 'txt_backup_error_webdav_url_required',
    'WebDAV server URL must start with http:// or https://': 'txt_backup_error_webdav_url_protocol',
    'WebDAV username is required': 'txt_backup_error_webdav_username_required',
    'You cannot ban yourself': 'txt_server_error_cannot_ban_self',
    'You cannot delete yourself': 'txt_server_error_cannot_delete_self',
    'Secure browser cryptography is unavailable. Open NodeWarden over HTTPS in a supported browser.': 'txt_web_crypto_unavailable',
    'status must be active or banned': 'txt_server_error_invalid_user_status',
    'masterPasswordHash is required': 'txt_server_error_master_password_hash_required',
    'masterPasswordHash or userVerificationToken is required': 'txt_server_error_master_password_or_verification_required',
  }[normalized];
  return key ? t(key) : normalized;
}

export function getLocale(): Locale {
  return locale;
}

/** 持久化用户的选择。加载失败时也要写 —— 下次加载才能重新尝试，而不是钉死在兜底语言上。 */
function persistLocale(value: Locale): void {
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, value);
  } catch {
    // ignore storage errors
  }
}

export async function setLocale(next: Locale): Promise<void> {
  let nextMessages: MessageTable;
  try {
    nextMessages = await loadLocaleMessages(next);
  } catch (error) {
    // ⚠️ 加载失败 ≠ 用户改选：只把**本次渲染**兜底成英文，选择照旧落盘 —— 改成 'en' 再持久化
    // 会让一次网络抖动把语言永久钉死在英文（同页面内该语言包已被浏览器标记失败，再 import 只会同步抛错）。
    locale = next;
    activeLocale = 'en';
    activeMessages = await loadFallbackMessages();
    syncDocumentLanguage();
    persistLocale(next);
    notifyI18nChanged();
    return;
  }
  locale = next;
  activeLocale = next;
  activeMessages = nextMessages;
  syncDocumentLanguage();
  persistLocale(next);
  // 通知订阅者重渲染 —— 调用方不需要再整页重载（后者会连带要求重新解锁）。
  notifyI18nChanged();
}
