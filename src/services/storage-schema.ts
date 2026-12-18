// IMPORTANT:
// This is the runtime D1 schema bootstrap. Keep it in sync with
// migrations/0001_init.sql. Any new table/column/index must be added to both
// places together.
//
// WHEN CHANGING THIS:
// - Bump STORAGE_SCHEMA_VERSION in src/services/storage.ts so existing installs
//   rerun these idempotent statements.
// - If the new table stores persistent data, update the backup export/import
//   contract in src/services/backup-archive.ts and backup-import.ts.
// - Keep statements idempotent; D1 may execute them again on later requests.
import { generateUUID } from '../utils/uuid';

// 导出供工具使用：scripts/migration-upgrade.test.ts 需要据此机械推导出「哪些列是后来
// 加的」，才能构造出「老库」形态并验证 bootstrap 能补齐 —— 这样测试不会随代码演进失效。
export const SCHEMA_STATEMENTS: readonly string[] = [
  'CREATE TABLE IF NOT EXISTS users (' +
  'id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT, master_password_hint TEXT, master_password_hash TEXT NOT NULL, ' +
  'key TEXT NOT NULL, private_key TEXT, public_key TEXT, kdf_type INTEGER NOT NULL, ' +
  'kdf_iterations INTEGER NOT NULL, kdf_memory INTEGER, kdf_parallelism INTEGER, ' +
  'security_stamp TEXT NOT NULL, role TEXT NOT NULL DEFAULT \'user\', status TEXT NOT NULL DEFAULT \'active\', verify_devices INTEGER NOT NULL DEFAULT 0, totp_secret TEXT, totp_recovery_code TEXT, yubikey_key1 TEXT, yubikey_key2 TEXT, yubikey_key3 TEXT, yubikey_key4 TEXT, yubikey_key5 TEXT, yubikey_nfc INTEGER NOT NULL DEFAULT 0, api_key TEXT, user_key_id TEXT, email_verified INTEGER NOT NULL DEFAULT 0, locale TEXT, auto_locale INTEGER NOT NULL DEFAULT 0, timezone TEXT, auto_timezone INTEGER NOT NULL DEFAULT 0, mail_opt_in INTEGER NOT NULL DEFAULT 0, two_factor_email_enabled INTEGER NOT NULL DEFAULT 0, two_factor_default_provider INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)',
  'ALTER TABLE users ADD COLUMN master_password_hint TEXT',
  'ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT \'user\'',
  'ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT \'active\'',
  'ALTER TABLE users ADD COLUMN verify_devices INTEGER NOT NULL DEFAULT 1',
  'ALTER TABLE users ADD COLUMN totp_secret TEXT',
  'ALTER TABLE users ADD COLUMN totp_recovery_code TEXT',
  'ALTER TABLE users ADD COLUMN yubikey_key1 TEXT',
  'ALTER TABLE users ADD COLUMN yubikey_key2 TEXT',
  'ALTER TABLE users ADD COLUMN yubikey_key3 TEXT',
  'ALTER TABLE users ADD COLUMN yubikey_key4 TEXT',
  'ALTER TABLE users ADD COLUMN yubikey_key5 TEXT',
  'ALTER TABLE users ADD COLUMN yubikey_nfc INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE users ADD COLUMN api_key TEXT',
  'ALTER TABLE users ADD COLUMN user_key_id TEXT',

  // 邮箱是否已由用户自己验证。默认 0：未验证的邮箱不接收任何通知邮件。
  'ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0',

  // 用户级「语言 / 时区」偏好。
  // auto_* = 1 是自动检测来的（登录时可按浏览器刷新）；0 = 用户自己选定，永不被自动改写。
  'ALTER TABLE users ADD COLUMN locale TEXT',
  'ALTER TABLE users ADD COLUMN auto_locale INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE users ADD COLUMN timezone TEXT',
  'ALTER TABLE users ADD COLUMN auto_timezone INTEGER NOT NULL DEFAULT 0',
  // 是否允许本服务向该用户发送**通知类**邮件（安全通知等）；默认 0 = 关闭。
  // 只约束服务端主动发送的通知，用户主动请求的验证码不受影响。
  'ALTER TABLE users ADD COLUMN mail_opt_in INTEGER NOT NULL DEFAULT 0',
  // 邮件两步登录（2FA provider 1）是否启用；默认 0 = 关闭。
  // 启用前置：邮箱已验证 **且** 服务端能发信。
  'ALTER TABLE users ADD COLUMN two_factor_email_enabled INTEGER NOT NULL DEFAULT 0',
  // 用户选定的**默认**两步登录提供程序（provider 数字）；NULL = 未选定。
  // 只存偏好，不允许它决定「能不能登录」：读取时若该提供程序已不可用会回退到其它已启用项。
  'ALTER TABLE users ADD COLUMN two_factor_default_provider INTEGER',

  // 邮箱验证码。`user_id` 作主键 ⇒ 每个用户同时只有一个待用码（新码覆盖旧码）。
  // 存 `email` 是为了让「发码后用户改了邮箱」的旧码立即失效。
  'CREATE TABLE IF NOT EXISTS email_verification_tokens (' +
    'user_id TEXT PRIMARY KEY, email TEXT NOT NULL, code_hash TEXT NOT NULL, ' +
    'expires_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, ' +
    'FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)',

  // 邮箱地址变更的待确认记录。user_id 作主键 ⇒ 每用户同时只有一个待确认的新地址。
  // 'self' = 自助（发码到新地址，15 分钟）；'admin' = 管理员预置（不发信，72 小时，用户凭原密码确认）。
  // 哈希混了 user_id + new_email ⇒ 防止跨用户重放、也防止发码后改目标地址。
  'CREATE TABLE IF NOT EXISTS email_changes (' +
    'user_id TEXT PRIMARY KEY, kind TEXT NOT NULL, new_email TEXT NOT NULL, code_hash TEXT NOT NULL, ' +
    'expires_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, created_by TEXT, created_at TEXT NOT NULL, ' +
    'FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)',

  // 邮件两步登录的登录挑战码。与 email_verification_tokens **分开存**：
  // 后者表示「验证邮箱归属」，本表表示「登录挑战」，复用会互相覆盖。
  'CREATE TABLE IF NOT EXISTS two_factor_email_tokens (' +
    'user_id TEXT PRIMARY KEY, code_hash TEXT NOT NULL, ' +
    'expires_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, ' +
    'FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)',

  // Send 邮箱 OTP：打开「仅特定邮箱可用」的 Send 时的验证码。
  // 主键是 (send_id, email) ⇒ 同一 Send 的同一邮箱同时只有一枚待用码；
  // 收件人可能不是本站用户，所以**不能**按 user_id 存。
  // ⚠️ 访问判据是 `sends.emails` 是否非 null（官方同款），不是 `auth_type`。
  'CREATE TABLE IF NOT EXISTS send_email_otps (' +
    'send_id TEXT NOT NULL, email TEXT NOT NULL, code_hash TEXT NOT NULL, ' +
    'expires_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, ' +
    'PRIMARY KEY (send_id, email), ' +
    'FOREIGN KEY (send_id) REFERENCES sends(id) ON DELETE CASCADE)',

  // 新设备验证（NDV）的验证码。
  // 主键是 (user_id, device_identifier)：码**绑定设备**（哈希里也混了 device_identifier），
  // 所以不能复用上面两张以 user_id 为主键的码表（同时只能存一枚码，绑设备会互相覆盖）。
  // ⚠️ 只有「已验证邮箱 + 服务器能发信 + 用户未关闭」的用户才会进到这张表（见 new-device-otp.ts）。
  'CREATE TABLE IF NOT EXISTS new_device_otps (' +
    'user_id TEXT NOT NULL, device_identifier TEXT NOT NULL, code_hash TEXT NOT NULL, ' +
    'expires_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, ' +
    'PRIMARY KEY (user_id, device_identifier), ' +
    'FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)',

  'CREATE TABLE IF NOT EXISTS domain_settings (' +
  'user_id TEXT PRIMARY KEY, equivalent_domains TEXT NOT NULL DEFAULT \'[]\', custom_equivalent_domains TEXT NOT NULL DEFAULT \'[]\', excluded_global_equivalent_domains TEXT NOT NULL DEFAULT \'[]\', updated_at TEXT NOT NULL, ' +
  'FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)',
  'ALTER TABLE domain_settings ADD COLUMN custom_equivalent_domains TEXT NOT NULL DEFAULT \'[]\'',

  'CREATE TABLE IF NOT EXISTS user_revisions (' +
  'user_id TEXT PRIMARY KEY, revision_date TEXT NOT NULL, ' +
  'FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)',

  'CREATE TABLE IF NOT EXISTS ciphers (' +
  'id TEXT PRIMARY KEY, user_id TEXT NOT NULL, type INTEGER NOT NULL, folder_id TEXT, name TEXT, notes TEXT, ' +
  'favorite INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL, reprompt INTEGER, key TEXT, ' +
  'created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT, ' +
  'FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)',
  'ALTER TABLE ciphers ADD COLUMN archived_at TEXT',
  'CREATE INDEX IF NOT EXISTS idx_ciphers_user_updated ON ciphers(user_id, updated_at)',
  'CREATE INDEX IF NOT EXISTS idx_ciphers_user_archived ON ciphers(user_id, archived_at)',
  'CREATE INDEX IF NOT EXISTS idx_ciphers_user_deleted ON ciphers(user_id, deleted_at)',
  'CREATE INDEX IF NOT EXISTS idx_ciphers_user_deleted_updated ON ciphers(user_id, deleted_at, updated_at)',
  'CREATE INDEX IF NOT EXISTS idx_ciphers_user_folder ON ciphers(user_id, folder_id)',

  'CREATE TABLE IF NOT EXISTS folders (' +
  'id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, ' +
  'FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)',
  'CREATE INDEX IF NOT EXISTS idx_folders_user_updated ON folders(user_id, updated_at)',

  'CREATE TABLE IF NOT EXISTS attachments (' +
  'id TEXT PRIMARY KEY, cipher_id TEXT NOT NULL, file_name TEXT NOT NULL, size INTEGER NOT NULL, ' +
  'size_name TEXT NOT NULL, key TEXT, ' +
  'FOREIGN KEY (cipher_id) REFERENCES ciphers(id) ON DELETE CASCADE)',
  'CREATE INDEX IF NOT EXISTS idx_attachments_cipher ON attachments(cipher_id)',

  'CREATE TABLE IF NOT EXISTS sends (' +
  'id TEXT PRIMARY KEY, user_id TEXT NOT NULL, type INTEGER NOT NULL, name TEXT NOT NULL, notes TEXT, data TEXT NOT NULL, ' +
  'key TEXT NOT NULL, password_hash TEXT, password_salt TEXT, password_iterations INTEGER, auth_type INTEGER NOT NULL DEFAULT 2, emails TEXT, ' +
  'max_access_count INTEGER, access_count INTEGER NOT NULL DEFAULT 0, disabled INTEGER NOT NULL DEFAULT 0, hide_email INTEGER, ' +
  'created_at TEXT NOT NULL, updated_at TEXT NOT NULL, expiration_date TEXT, deletion_date TEXT NOT NULL, ' +
  'FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)',
  'CREATE INDEX IF NOT EXISTS idx_sends_user_updated ON sends(user_id, updated_at)',
  'CREATE INDEX IF NOT EXISTS idx_sends_user_deletion ON sends(user_id, deletion_date)',
  'CREATE INDEX IF NOT EXISTS idx_sends_user_updated_id ON sends(user_id, updated_at, id)',
  'ALTER TABLE sends ADD COLUMN auth_type INTEGER NOT NULL DEFAULT 2',
  'ALTER TABLE sends ADD COLUMN emails TEXT',

  'CREATE TABLE IF NOT EXISTS refresh_tokens (' +
  'token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL, device_identifier TEXT, device_session_stamp TEXT, security_stamp TEXT, created_at INTEGER, last_used_at INTEGER, absolute_expires_at INTEGER, client_type TEXT, ' +
  'FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)',
  'CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id)',
  // 清理用：`DELETE FROM refresh_tokens WHERE expires_at < ?` 是周期性全表跑的，
  // 只按 expires_at 过滤，所以 idx_refresh_tokens_user 帮不上忙（最左列是 user_id）。
  'CREATE INDEX IF NOT EXISTS idx_refresh_tokens_expires ON refresh_tokens(expires_at)',
  'ALTER TABLE refresh_tokens ADD COLUMN device_identifier TEXT',
  'ALTER TABLE refresh_tokens ADD COLUMN device_session_stamp TEXT',
  'ALTER TABLE refresh_tokens ADD COLUMN security_stamp TEXT',
  'ALTER TABLE refresh_tokens ADD COLUMN created_at INTEGER',
  'ALTER TABLE refresh_tokens ADD COLUMN last_used_at INTEGER',
  'ALTER TABLE refresh_tokens ADD COLUMN absolute_expires_at INTEGER',
  'ALTER TABLE refresh_tokens ADD COLUMN client_type TEXT',
  "UPDATE refresh_tokens SET security_stamp = (SELECT users.security_stamp FROM users WHERE users.id = refresh_tokens.user_id) WHERE security_stamp IS NULL OR security_stamp = ''",
  "UPDATE refresh_tokens SET created_at = CAST(strftime('%s','now') AS INTEGER) * 1000 WHERE created_at IS NULL",
  "UPDATE refresh_tokens SET last_used_at = created_at WHERE last_used_at IS NULL",
  'UPDATE refresh_tokens SET absolute_expires_at = expires_at WHERE absolute_expires_at IS NULL',

  'CREATE TABLE IF NOT EXISTS invites (' +
  'code TEXT PRIMARY KEY, created_by TEXT NOT NULL, used_by TEXT, expires_at TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, ' +
  'FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE, ' +
  'FOREIGN KEY (used_by) REFERENCES users(id) ON DELETE SET NULL)',
  'ALTER TABLE invites ADD COLUMN used_by TEXT',
  'CREATE INDEX IF NOT EXISTS idx_invites_status_expires ON invites(status, expires_at)',
  'CREATE INDEX IF NOT EXISTS idx_invites_created_by ON invites(created_by, created_at)',

  'CREATE TABLE IF NOT EXISTS audit_logs (' +
  'id TEXT PRIMARY KEY, actor_user_id TEXT, action TEXT NOT NULL, category TEXT NOT NULL DEFAULT \'system\', level TEXT NOT NULL DEFAULT \'info\', target_type TEXT, target_id TEXT, metadata TEXT, created_at TEXT NOT NULL, actor_email TEXT, ' +
  'FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL)',
  'ALTER TABLE audit_logs ADD COLUMN category TEXT NOT NULL DEFAULT \'system\'',
  'ALTER TABLE audit_logs ADD COLUMN level TEXT NOT NULL DEFAULT \'info\'',
  // actor_email：操作者邮箱的**行内快照**（写入日志时就把邮箱抄进那一行）。
  //
  // 为什么必须抄一份：actor_user_id 挂着 `ON DELETE SET NULL` 外键，而 `DELETE FROM users` 不止恢复
  // 时会跑（管理端删除用户也会），那一刻该用户**所有历史日志**的 actor_user_id 都被置成 NULL，且
  // **不会自愈** —— 即便 id 随后被原样写回（恢复流程就是这样），也没代码把它算回来。后果是日志中心的
  // 「操作者」永久显示 `—`、按邮箱搜索永久失效。
  //
  // 有了快照后被置空的只剩「编号」这一列，邮箱仍留在同一行，读取端用
  // COALESCE(actor_email, JOIN) 照常显示。target 侧早就在用同样做法（metadata.targetEmail）。
  'ALTER TABLE audit_logs ADD COLUMN actor_email TEXT',
  'UPDATE audit_logs SET category = json_extract(metadata, \'$.category\') WHERE json_valid(metadata) AND json_extract(metadata, \'$.category\') IN (\'auth\', \'security\', \'device\', \'data\', \'system\')',
  'UPDATE audit_logs SET level = json_extract(metadata, \'$.level\') WHERE json_valid(metadata) AND json_extract(metadata, \'$.level\') IN (\'info\', \'warn\', \'error\', \'security\')',
  // 回填历史行：趁 actor_user_id 还有效，把邮箱抄到快照列里。
  //
  // - 幂等：只处理 actor_email IS NULL 的行，重复执行安全（第二次是空转）。
  // - 时序硬约束：**必须在任何一次恢复（或删除用户）之前跑过**。
  //   一旦 actor_user_id 已被置空，就没有回填依据了，那批日志永久丢失。
  // - 量大时可分批（D1 单查询 30s 上限），此处 502 行级别单条语句即可。
  'UPDATE audit_logs SET actor_email = (SELECT users.email FROM users WHERE users.id = audit_logs.actor_user_id) WHERE actor_email IS NULL AND actor_user_id IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at)',
  'CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_created ON audit_logs(actor_user_id, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_audit_logs_category_created ON audit_logs(category, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_audit_logs_level_created ON audit_logs(level, created_at)',

  'CREATE TABLE IF NOT EXISTS devices (' +
  'user_id TEXT NOT NULL, device_identifier TEXT NOT NULL, name TEXT NOT NULL, type INTEGER NOT NULL, session_stamp TEXT, encrypted_user_key TEXT, encrypted_public_key TEXT, encrypted_private_key TEXT, push_uuid TEXT, push_token TEXT, banned INTEGER NOT NULL DEFAULT 0, banned_at TEXT, device_note TEXT, last_seen_at TEXT, ' +
  'created_at TEXT NOT NULL, updated_at TEXT NOT NULL, ' +
  'PRIMARY KEY (user_id, device_identifier), ' +
  'FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)',
  'CREATE INDEX IF NOT EXISTS idx_devices_user_updated ON devices(user_id, updated_at)',
  'ALTER TABLE devices ADD COLUMN session_stamp TEXT',
  'ALTER TABLE devices ADD COLUMN encrypted_user_key TEXT',
  'ALTER TABLE devices ADD COLUMN encrypted_public_key TEXT',
  'ALTER TABLE devices ADD COLUMN encrypted_private_key TEXT',
  'ALTER TABLE devices ADD COLUMN push_uuid TEXT',
  'ALTER TABLE devices ADD COLUMN push_token TEXT',
  'ALTER TABLE devices ADD COLUMN banned INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE devices ADD COLUMN banned_at TEXT',
  'ALTER TABLE devices ADD COLUMN device_note TEXT',
  'ALTER TABLE devices ADD COLUMN last_seen_at TEXT',
  'CREATE INDEX IF NOT EXISTS idx_devices_user_last_seen ON devices(user_id, last_seen_at)',
  'CREATE INDEX IF NOT EXISTS idx_devices_user_push ON devices(user_id, push_token)',
  "UPDATE refresh_tokens SET device_session_stamp = (SELECT devices.session_stamp FROM devices WHERE devices.user_id = refresh_tokens.user_id AND devices.device_identifier = refresh_tokens.device_identifier) WHERE device_identifier IS NOT NULL AND (device_session_stamp IS NULL OR device_session_stamp = '') AND EXISTS (SELECT 1 FROM devices WHERE devices.user_id = refresh_tokens.user_id AND devices.device_identifier = refresh_tokens.device_identifier)",
  "UPDATE refresh_tokens SET client_type = CASE WHEN EXISTS (SELECT 1 FROM devices WHERE devices.user_id = refresh_tokens.user_id AND devices.device_identifier = refresh_tokens.device_identifier AND devices.type IN (0, 1)) THEN 'mobile' WHEN EXISTS (SELECT 1 FROM devices WHERE devices.user_id = refresh_tokens.user_id AND devices.device_identifier = refresh_tokens.device_identifier AND devices.type = 14) THEN 'web' ELSE 'other' END WHERE client_type IS NULL OR client_type = ''",

  'CREATE TABLE IF NOT EXISTS auth_requests (' +
  'id TEXT PRIMARY KEY, user_id TEXT NOT NULL, organization_id TEXT, type INTEGER NOT NULL, request_device_identifier TEXT NOT NULL, request_device_type INTEGER NOT NULL, ' +
  'request_ip_address TEXT, request_country_name TEXT, response_device_identifier TEXT, access_code TEXT NOT NULL, public_key TEXT NOT NULL, key TEXT, master_password_hash TEXT, ' +
  'approved INTEGER, creation_date TEXT NOT NULL, response_date TEXT, authentication_date TEXT, ' +
  'FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)',
  'CREATE INDEX IF NOT EXISTS idx_auth_requests_user_created ON auth_requests(user_id, creation_date)',
  'CREATE INDEX IF NOT EXISTS idx_auth_requests_user_pending ON auth_requests(user_id, approved, response_date, authentication_date, creation_date)',
  'CREATE INDEX IF NOT EXISTS idx_auth_requests_device_pending ON auth_requests(user_id, request_device_identifier, creation_date)',
  // 清理用：`DELETE FROM auth_requests WHERE creation_date < ?` 不带 user_id，
  // 上面三个索引的最左列都是 user_id，因此都用不上。
  'CREATE INDEX IF NOT EXISTS idx_auth_requests_creation_date ON auth_requests(creation_date)',

  'CREATE TABLE IF NOT EXISTS trusted_two_factor_device_tokens (' +
  'token TEXT PRIMARY KEY, user_id TEXT NOT NULL, device_identifier TEXT NOT NULL, expires_at INTEGER NOT NULL, ' +
  'FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)',
  'CREATE INDEX IF NOT EXISTS idx_trusted_two_factor_device_tokens_user_device ON trusted_two_factor_device_tokens(user_id, device_identifier)',
  // 清理用：`DELETE FROM trusted_two_factor_device_tokens WHERE expires_at < ?`
  // 只按 expires_at 过滤（同样用不上以 user_id 开头的索引）。
  'CREATE INDEX IF NOT EXISTS idx_trusted_two_factor_device_tokens_expires ON trusted_two_factor_device_tokens(expires_at)',

  'CREATE TABLE IF NOT EXISTS totp_login_replays (' +
  'user_id TEXT NOT NULL, time_counter INTEGER NOT NULL, consumed_at INTEGER NOT NULL, ' +
  'PRIMARY KEY (user_id, time_counter), ' +
  'FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)',
  'CREATE INDEX IF NOT EXISTS idx_totp_login_replays_consumed_at ON totp_login_replays(consumed_at)',

  'CREATE TABLE IF NOT EXISTS webauthn_credentials (' +
  'id TEXT PRIMARY KEY, user_id TEXT NOT NULL, purpose TEXT NOT NULL DEFAULT \'login\', name TEXT NOT NULL, public_key TEXT NOT NULL, credential_id TEXT NOT NULL, counter INTEGER NOT NULL DEFAULT 0, ' +
  'type TEXT, aa_guid TEXT, transports TEXT, encrypted_user_key TEXT, encrypted_public_key TEXT, encrypted_private_key TEXT, supports_prf INTEGER NOT NULL DEFAULT 0, ' +
  'created_at TEXT NOT NULL, updated_at TEXT NOT NULL, ' +
  'FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)',
  'ALTER TABLE webauthn_credentials ADD COLUMN purpose TEXT NOT NULL DEFAULT \'login\'',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_webauthn_credentials_credential_id ON webauthn_credentials(credential_id)',
  'CREATE INDEX IF NOT EXISTS idx_webauthn_credentials_user ON webauthn_credentials(user_id)',
  'CREATE INDEX IF NOT EXISTS idx_webauthn_credentials_user_updated ON webauthn_credentials(user_id, updated_at)',

  'CREATE TABLE IF NOT EXISTS webauthn_challenges (' +
  'challenge_hash TEXT PRIMARY KEY, scope TEXT NOT NULL, user_id TEXT, expires_at INTEGER NOT NULL, used_at INTEGER, created_at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS idx_webauthn_challenges_expires ON webauthn_challenges(expires_at)',
  'CREATE INDEX IF NOT EXISTS idx_webauthn_challenges_user_scope ON webauthn_challenges(user_id, scope)',
  // 清理用的语句原来是 `WHERE expires_at < ? OR used_at IS NOT NULL`（单条）。
  // 实测：只要 OR 里有一侧没有可用索引，SQLite 就整个退化成全表扫 ——
  // 连上面那个 expires_at 索引都白建了。已改成两条 DELETE（见
  // storage-account-passkey-repo.ts），因此这里补上第二侧所需的索引。
  'CREATE INDEX IF NOT EXISTS idx_webauthn_challenges_used_at ON webauthn_challenges(used_at)',

  'CREATE TABLE IF NOT EXISTS login_attempts_ip (' +
  'ip TEXT PRIMARY KEY, attempts INTEGER NOT NULL, locked_until INTEGER, updated_at INTEGER NOT NULL)',
  // 清理用：`DELETE FROM login_attempts_ip WHERE updated_at < ? AND (locked_until IS NULL OR locked_until < ?)`
  // 只按 updated_at 过滤，主键（ip）帮不上忙。
  'CREATE INDEX IF NOT EXISTS idx_login_attempts_ip_updated_at ON login_attempts_ip(updated_at)',

  'CREATE TABLE IF NOT EXISTS used_attachment_download_tokens (' +
  'jti TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)',
  // 清理用：`DELETE FROM used_attachment_download_tokens WHERE expires_at < ?`
  'CREATE INDEX IF NOT EXISTS idx_used_attachment_download_tokens_expires ON used_attachment_download_tokens(expires_at)',

  // ── 机密管理器（Secrets Manager，独立产品）────────────────────────────────
  // 组织是**隐式**的：每个用户一个，只为满足「SM 是组织级产品」的契约形态
  // —— 组织 id 要进 JWT 与 URL 路径。
  'CREATE TABLE IF NOT EXISTS sm_organizations (' +
    'id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, ' +
    'FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE)',

  // 组织密钥的用户侧包裹：用密码库已有的 user key 包住组织密钥（没有组织 RSA 密钥对）。
  // 主键只用 `org_id`：本仓**没有多租户**（组织与用户 1:1，见 `ensureImplicitOrganization`），
  // 每人一份的 `(org_id, user_id)` 复合主键是为共享预留的，已移除（2026-10-10）。
  'CREATE TABLE IF NOT EXISTS sm_org_keys (' +
    'org_id TEXT PRIMARY KEY, wrapped_org_key TEXT NOT NULL, created_at TEXT NOT NULL, ' +
    'FOREIGN KEY (org_id) REFERENCES sm_organizations(id) ON DELETE CASCADE)',

  // project 是**授权单位**（不是分组标签）；名称按官方线格式加密。
  'CREATE TABLE IF NOT EXISTS sm_projects (' +
    'id TEXT PRIMARY KEY, org_id TEXT NOT NULL, name_encrypted TEXT NOT NULL, ' +
    'created_at TEXT NOT NULL, revision_date TEXT NOT NULL, ' +
    'FOREIGN KEY (org_id) REFERENCES sm_organizations(id) ON DELETE CASCADE)',
  'CREATE INDEX IF NOT EXISTS idx_sm_projects_org ON sm_projects(org_id)',

  // secret：key/value/note 三个字段**都用同一把组织密钥**加密（没有每密文 DEK）。
  // ⚠️ secret ↔ project 是**多对多**（官方线格式是 `projectIds[]` / 内层 `projects[]`），
  // 关联放 sm_secret_projects，本表上**没有** project 列。
  // `deleted_at` 非空 = 在 Trash 里（保留 30 天，由已有的每 5 分钟 scheduled 清理）。
  // `tag_encrypted` 是**本站 Web 扩展**（官方线格式里没有这个字段）：一个机密至多一个标签，
  // 与 key/value/note 同用组织密钥加密。⚠️ 改标签**不推进 `revision_date`** —— 否则官方 `sync`
  // 会把它当机密变更推给所有客户端（详见 repo 层的 updateSecretTag）。
  'CREATE TABLE IF NOT EXISTS sm_secrets (' +
    'id TEXT PRIMARY KEY, org_id TEXT NOT NULL, ' +
    'key_encrypted TEXT NOT NULL, value_encrypted TEXT NOT NULL, note_encrypted TEXT NOT NULL, ' +
    'tag_encrypted TEXT, ' +
    'created_at TEXT NOT NULL, revision_date TEXT NOT NULL, deleted_at TEXT, ' +
    'FOREIGN KEY (org_id) REFERENCES sm_organizations(id) ON DELETE CASCADE)',
  'CREATE INDEX IF NOT EXISTS idx_sm_secrets_org_deleted ON sm_secrets(org_id, deleted_at)',
  // secret ↔ project 关联。删 project 只断开关联（CASCADE 删关联行），secret 本体留下。
  'CREATE TABLE IF NOT EXISTS sm_secret_projects (' +
    'secret_id TEXT NOT NULL, project_id TEXT NOT NULL, ' +
    'PRIMARY KEY (secret_id, project_id), ' +
    'FOREIGN KEY (secret_id) REFERENCES sm_secrets(id) ON DELETE CASCADE, ' +
    'FOREIGN KEY (project_id) REFERENCES sm_projects(id) ON DELETE CASCADE)',
  'CREATE INDEX IF NOT EXISTS idx_sm_secret_projects_project ON sm_secret_projects(project_id)',
  // Trash 清理是**纯 deleted_at** 过滤，(org_id, deleted_at) 用不上
  // —— 同 login_attempts_ip 的教训：过滤侧没索引就退化成全表扫。
  'CREATE INDEX IF NOT EXISTS idx_sm_secrets_deleted_at ON sm_secrets(deleted_at)',
  // Web 扩展的标签列（老库补列；新库已含在 CREATE 里）。重复列名由执行器吞掉 ⇒ 幂等。
  'ALTER TABLE sm_secrets ADD COLUMN tag_encrypted TEXT',

  // 机器账号（非人类用户）。名称是明文（官方同款），凭据走 access token。
  // `revision_date` = 名称 / 项目授权的最后变更时间（详情卡片展示用）。
  'CREATE TABLE IF NOT EXISTS sm_machine_accounts (' +
    'id TEXT PRIMARY KEY, org_id TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL, revision_date TEXT, ' +
    'FOREIGN KEY (org_id) REFERENCES sm_organizations(id) ON DELETE CASCADE)',
  'CREATE INDEX IF NOT EXISTS idx_sm_machine_accounts_org ON sm_machine_accounts(org_id)',
  'ALTER TABLE sm_machine_accounts ADD COLUMN revision_date TEXT',

  // 机器账号 × project 的授权，两档（read / write）—— 这是程序侧唯一的权限来源。
  'CREATE TABLE IF NOT EXISTS sm_machine_account_projects (' +
    'machine_account_id TEXT NOT NULL, project_id TEXT NOT NULL, permission TEXT NOT NULL, ' +
    'PRIMARY KEY (machine_account_id, project_id), ' +
    'FOREIGN KEY (machine_account_id) REFERENCES sm_machine_accounts(id) ON DELETE CASCADE, ' +
    'FOREIGN KEY (project_id) REFERENCES sm_projects(id) ON DELETE CASCADE)',
  'CREATE INDEX IF NOT EXISTS idx_sm_machine_account_projects_project ON sm_machine_account_projects(project_id)',

  // secret 级的直接授权曾预留 `sm_secret_access`（principal_type / permission）—— 本仓没有多租户，
  // 该表**从未被读写**（只出现在 schema 清单里），已移除（2026-10-10）。
  // DROP 让老库一并清掉；新装不建（`STORAGE_SCHEMA_VERSION` 已 bump，老库会重跑一遍这些语句）。
  'DROP TABLE IF EXISTS sm_secret_access',

  // access token：只存 SHA-256(client_secret)，不存明文；encrypted_payload 换令牌时原样回吐。
  'CREATE TABLE IF NOT EXISTS sm_access_tokens (' +
    'id TEXT PRIMARY KEY, machine_account_id TEXT NOT NULL, org_id TEXT NOT NULL, name TEXT NOT NULL, ' +
    'secret_hash TEXT NOT NULL, encrypted_payload TEXT NOT NULL, ' +
    'expires_at TEXT, revoked_at TEXT, last_used_at TEXT, created_at TEXT NOT NULL, ' +
    'FOREIGN KEY (machine_account_id) REFERENCES sm_machine_accounts(id) ON DELETE CASCADE, ' +
    'FOREIGN KEY (org_id) REFERENCES sm_organizations(id) ON DELETE CASCADE)',
  'CREATE INDEX IF NOT EXISTS idx_sm_access_tokens_machine ON sm_access_tokens(machine_account_id)',

  // 事件日志：用官方的**数字类型码**（2100–2105 机密、2200–2203 项目、2304/2305 机器账号），
  // 而不是自定字符串 —— 将来接 Public API / 导出 CSV 不必再映射一次。
  // `actor_type`/`actor_id` = **谁**干的；`machine_account_id` = 事件**所属**的机器账号
  // （机器账号自己操作时两者相同，用户对该账号的操作则只有后者）。
  'CREATE TABLE IF NOT EXISTS sm_events (' +
    'id TEXT PRIMARY KEY, org_id TEXT NOT NULL, actor_type TEXT NOT NULL, actor_id TEXT, ' +
    'type_code INTEGER NOT NULL, secret_id TEXT, project_id TEXT, machine_account_id TEXT, ip TEXT, created_at TEXT NOT NULL, ' +
    'FOREIGN KEY (org_id) REFERENCES sm_organizations(id) ON DELETE CASCADE)',
  'CREATE INDEX IF NOT EXISTS idx_sm_events_org_created ON sm_events(org_id, created_at)',
  'ALTER TABLE sm_events ADD COLUMN project_id TEXT',
  // 机器账号详情的「事件日志」按这一列取
  'CREATE INDEX IF NOT EXISTS idx_sm_events_machine_created ON sm_events(machine_account_id, created_at)',

  // ── 一次性数据迁移（必须放在所有 ALTER 之后）────────────────────────────────
  // 把管理员真实设定过的全局邮件语言/时区落到已有用户行（兼顾从未登录过的用户）。
  // `EXISTS` 是关键：只有 config 里确实存在该键时才迁移，否则会把「未设定」变成
  // 「已设定成 en/UTC」，让自动设定与邮件提示句永久失效。
  // 迁移值标 auto_* = 1（只是兜底，不是用户的选择）⇒ 一登录就按浏览器刷新。
  "UPDATE users SET locale = (SELECT value FROM config WHERE key = 'globalSettings__mail__locale'), auto_locale = 1 WHERE locale IS NULL AND EXISTS (SELECT 1 FROM config WHERE key = 'globalSettings__mail__locale')",
  "UPDATE users SET timezone = (SELECT value FROM config WHERE key = 'globalSettings__mail__timezone'), auto_timezone = 1 WHERE timezone IS NULL AND EXISTS (SELECT 1 FROM config WHERE key = 'globalSettings__mail__timezone')",
  // 删掉全局键，避免以后再次生效（此后 `EXISTS` 恒为假，天然幂等）。
  "DELETE FROM config WHERE key IN ('globalSettings__mail__locale', 'globalSettings__mail__timezone')",

  // 新设备验证：该列历史上建库时默认 0（= 关闭），而我们要「默认开启」。
  // 新设备验证：历史上建库默认 0（= 关闭），这里要翻转成「默认开启」。
  // ⚠️ 条件必须是「版本号**早于**本次翻转」。用 `<> '<本次版本>'` 会随
  //    STORAGE_SCHEMA_VERSION 往后走而把每个库都判成「还没翻过」，于是强制重建 schema
  //    时会重新打开用户手动关掉的开关（new-device 测试抓到过）。下面的串是历史分界，永远冻结。
  "UPDATE users SET verify_devices = 1 WHERE verify_devices = 0 AND (SELECT value FROM config WHERE key = 'schema.version') < '2026-09-29-new-device-verification'",
];

async function executeSchemaStatement(db: D1Database, statement: string): Promise<void> {
  try {
    await db.prepare(statement).run();
  } catch (error) {
    const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
    if (msg.includes('already exists') || msg.includes('duplicate column name')) {
      return;
    }
    throw error;
  }
}

// 兜底提权时补写审计事件。
// 注意：此处运行在 schema 初始化阶段，只有裸 D1Database，无法通过
// writeAuditEvent 写入（需要 StorageService，且会造成模块循环依赖），
// 因此直接插入 audit_logs。审计写入失败不得中断数据库初始化。
async function writeBootstrapAdminAuditEvent(db: D1Database, userId: string): Promise<void> {
  try {
    await db
      .prepare(
        'INSERT INTO audit_logs (id, actor_user_id, action, category, level, target_type, target_id, metadata, created_at) ' +
        'VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(
        generateUUID(),
        'user.bootstrap.admin_promoted',
        'security',
        'security',
        'user',
        userId,
        JSON.stringify({ reason: 'no_admin_present' }),
        new Date().toISOString(),
      )
      .run();
  } catch (error) {
    console.error('bootstrap admin audit log write failed', error);
  }
}

async function ensureAdminUserExists(db: D1Database): Promise<void> {
  // 口径必须与 handlers/admin.ts 的 isAdmin() 一致：role='admin' **且** status='active'。
  // 只查 role 会漏掉两种状态，而且后果都是**永久**的（只能手工改库）：
  //   ① 唯一的管理员被 ban 了 ⇒ 这里以为"已经有管理员"而直接返回；
  //   ② 只查 role 还会把 banned 用户当成提权对象 ⇒ 提权后 isAdmin() 仍为 false，
  //      于是下一次运行又走到 ① 分支。
  const admin = await db
    .prepare("SELECT id FROM users WHERE role = 'admin' AND status = 'active' LIMIT 1")
    .first<{ id: string }>();
  if (admin?.id) return;

  // 同样只在**可登录**的用户里挑候选人：把一个 banned 用户提权成管理员毫无意义
  // （isAdmin() 要求 status='active'），只会制造 ② 那个状态。
  const firstUser = await db
    .prepare("SELECT id FROM users WHERE status = 'active' ORDER BY created_at ASC LIMIT 1")
    .first<{ id: string }>();
  if (!firstUser?.id) return;

  await db
    .prepare("UPDATE users SET role = 'admin', updated_at = ? WHERE id = ?")
    .bind(new Date().toISOString(), firstUser.id)
    .run();

  await writeBootstrapAdminAuditEvent(db, firstUser.id);
}

/**
 * 老库的 `sm_org_keys` 带 `(org_id, user_id)` 复合主键 + `user_id NOT NULL`（多成员预留）；本仓无多租户
 * ⇒ 简化为 `org_id` 主键。SQLite 改不了主键只能重建，而 `CREATE TABLE IF NOT EXISTS` 会跳过已存在的表
 * ⇒ 老库留着 `user_id NOT NULL`、新代码不再写它 —— 实测「组织已建、密钥行未写」时 `INSERT OR IGNORE`
 * 会**静默丢弃**（NOT NULL 冲突被吞）⇒ 首次进入机密管理器报错。`batch()` 事务性、守卫 `user_id` 幂等。
 */
async function migrateSecretsOrgKeysToImplicitOrg(db: D1Database): Promise<void> {
  const columns = await db.prepare('PRAGMA table_info(sm_org_keys)').all<{ name: string }>();
  const rows = columns.results ?? [];
  if (rows.length === 0) return; // 表还没有（首次建库会由 SCHEMA_STATEMENTS 建成新形状）
  if (!rows.some((column) => column.name === 'user_id')) return; // 已是新形状

  await db.batch([
    db.prepare(
      'CREATE TABLE sm_org_keys_v2 (' +
        'org_id TEXT PRIMARY KEY, wrapped_org_key TEXT NOT NULL, created_at TEXT NOT NULL, ' +
        'FOREIGN KEY (org_id) REFERENCES sm_organizations(id) ON DELETE CASCADE)'
    ),
    db.prepare(
      'INSERT OR IGNORE INTO sm_org_keys_v2(org_id, wrapped_org_key, created_at) ' +
        'SELECT org_id, wrapped_org_key, created_at FROM sm_org_keys'
    ),
    db.prepare('DROP TABLE sm_org_keys'),
    db.prepare('ALTER TABLE sm_org_keys_v2 RENAME TO sm_org_keys'),
  ]);
}

function isAlterTableStatement(statement: string): boolean {
  return /^ALTER TABLE\b/i.test(statement.trim());
}

export async function ensureStorageSchema(db: D1Database): Promise<void> {
  await db.prepare('PRAGMA foreign_keys = ON').run();

  // `users` 由第一条建表语句创建：它不存在 ⇒ 全新库。
  const existingUsersColumns = await db.prepare('PRAGMA table_info(users)').all<{ name: string }>();
  const isFreshDatabase = (existingUsersColumns.results?.length ?? 0) === 0;
  const createConfigStatement = 'CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT NOT NULL)';

  if (isFreshDatabase) {
    // 建表语句已含全部列，逐条 ALTER 只会报 duplicate column；一次 batch 建完（单次往返）。
    const freshStatements = SCHEMA_STATEMENTS.filter((statement) => !isAlterTableStatement(statement));
    await db.batch([
      db.prepare(createConfigStatement),
      ...freshStatements.map((statement) => db.prepare(statement)),
    ]);
    return; // 新库无用户，无需老库迁移与管理员兜底
  }

  await db.prepare(createConfigStatement).run();
  for (const stmt of SCHEMA_STATEMENTS) {
    await executeSchemaStatement(db, stmt);
  }
  await migrateSecretsOrgKeysToImplicitOrg(db);
  await ensureAdminUserExists(db);
}
