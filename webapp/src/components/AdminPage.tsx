import { Fragment } from 'preact';
import { useState } from 'preact/hooks';
import { ChevronLeft, ChevronRight, Clipboard, Plus, RefreshCw, Trash2, UserCheck, UserX } from 'lucide-preact';
import { copyTextToClipboard } from '@/lib/clipboard';
import ConfirmDialog from '@/components/ConfirmDialog';
import LoadingState from '@/components/LoadingState';
import type { AdminInvite, AdminUser } from '@/lib/types';
import { t } from '@/lib/i18n';
import { useDateTimeFormat } from '@/lib/datetime';

interface AdminPageProps {
  currentUserId: string;
  users: AdminUser[];
  invites: AdminInvite[];
  loading: boolean;
  error: string;
  onRefresh: () => void;
  onCreateInvite: (hours: number) => Promise<void>;
  onDeleteInvalidInvites: () => Promise<void>;
  onDeleteAllInvites: () => Promise<void>;
  onToggleUserStatus: (userId: string, currentStatus: 'active' | 'banned') => Promise<void>;
  onDeleteUser: (userId: string) => Promise<void>;
  /** 管理员预置新邮箱（**不发信**）：返回一次性码，只能当场展示。 */
  onPresetUserEmail: (userId: string, newEmail: string, masterPassword: string) => Promise<{ newEmail: string; code: string; expiresAt: string }>;
  onCancelUserEmailPreset: (userId: string) => Promise<void>;
  onDeleteInvite: (code: string) => Promise<void>;
}

export default function AdminPage(props: AdminPageProps) {
  const [inviteHours, setInviteHours] = useState(168);
  const [page, setPage] = useState(1);
  // 管理员预置邮箱：行内表单 + **一次性码**展示（服务端只存哈希，关掉就再也取不到）。
  const [presetTarget, setPresetTarget] = useState<string | null>(null);
  const [presetEmail, setPresetEmail] = useState('');
  const [presetPassword, setPresetPassword] = useState('');
  const [presetBusy, setPresetBusy] = useState(false);
  const [presetResult, setPresetResult] = useState<{ userId: string; newEmail: string; code: string; expiresAt: string } | null>(null);
  const pageSize = 20;
  const { format } = useDateTimeFormat();
  const formatExpiresAt = (x?: string) => format(x) ?? t('txt_dash');
  const totalPages = Math.max(1, Math.ceil(props.invites.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedInvites = props.invites.slice((safePage - 1) * pageSize, safePage * pageSize);

  const roleText = (role: string) => {
    const normalized = String(role || '').toLowerCase();
    if (normalized === 'admin') return t('txt_role_admin');
    if (normalized === 'user') return t('txt_role_user');
    return role || '-';
  };

  const statusText = (status: string) => {
    const normalized = String(status || '').toLowerCase();
    if (normalized === 'active') return t('txt_status_active');
    if (normalized === 'banned') return t('txt_status_banned');
    if (normalized === 'inactive') return t('txt_status_inactive');
    return status || '-';
  };

  const normalizeToggleableStatus = (status: string): 'active' | 'banned' | null => {
    const normalized = String(status || '').toLowerCase();
    if (normalized === 'active' || normalized === 'banned') return normalized;
    return null;
  };

  const submitPreset = async (userId: string) => {
    if (!presetEmail.trim() || !presetPassword) return;
    setPresetBusy(true);
    try {
      const result = await props.onPresetUserEmail(userId, presetEmail.trim(), presetPassword);
      // 明文码只在这一刻能看到：服务端只存哈希，关掉就再取不回来。
      setPresetResult({ userId, ...result });
      setPresetTarget(null);
      setPresetEmail('');
      setPresetPassword('');
    } catch {
      // hook 已提示错误；保持表单不动，方便重试
    } finally {
      setPresetBusy(false);
    }
  };

  const cancelPreset = async (userId: string) => {
    setPresetBusy(true);
    try {
      await props.onCancelUserEmailPreset(userId);
      setPresetResult(null);
    } catch {
      // 同上
    } finally {
      setPresetBusy(false);
    }
  };

  return (
    <div className="stack">
      {!!props.error && (
        <div className="local-error">
          <span>{props.error}</span>
          <button type="button" className="btn btn-secondary small" onClick={props.onRefresh}>
            <RefreshCw size={14} className="btn-icon" />
            {t('txt_refresh')}
          </button>
        </div>
      )}
      <section className="card">
        <div className="section-head admin-users-head">
          <h3>{t('txt_users')}</h3>
          <button type="button" className="btn btn-secondary small" disabled={props.loading} onClick={props.onRefresh}>
            <RefreshCw size={14} className="btn-icon" /> {t('txt_refresh')}
          </button>
        </div>
        <table className="table">
          <thead>
            <tr>
              <th>{t('txt_email')}</th>
              <th>{t('txt_name')}</th>
              <th>{t('txt_role')}</th>
              <th>{t('txt_status')}</th>
              <th>{t('txt_actions')}</th>
            </tr>
          </thead>
          <tbody>
            {props.users.map((user) => {
              const toggleableStatus = normalizeToggleableStatus(user.status);
              return (
                <Fragment key={user.id}>
                <tr>
                <td data-label={t('txt_email')}>{user.email}</td>
                <td data-label={t('txt_name')}>{user.name || t('txt_dash')}</td>
                <td data-label={t('txt_role')}>{roleText(user.role)}</td>
                <td data-label={t('txt_status')}>{statusText(user.status)}</td>
                <td data-label={t('txt_actions')}>
                  <div className="actions">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={user.id === props.currentUserId || !toggleableStatus}
                      onClick={() => {
                        if (!toggleableStatus) return;
                        void props.onToggleUserStatus(user.id, toggleableStatus);
                      }}
                    >
                      {user.status === 'active' ? <UserX size={14} className="btn-icon" /> : <UserCheck size={14} className="btn-icon" />}
                      {user.status === 'active' ? t('txt_ban') : t('txt_unban')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={presetBusy}
                      onClick={() => {
                        setPresetTarget(user.id);
                        setPresetEmail('');
                        setPresetPassword('');
                      }}
                    >
                      {t('txt_change_email')}
                    </button>
                    {user.role !== 'admin' && (
                      <button type="button" className="btn btn-danger" onClick={() => void props.onDeleteUser(user.id)}>
                        <Trash2 size={14} className="btn-icon" />
                        {t('txt_delete')}
                      </button>
                    )}
                  </div>
                </td>
                </tr>
                {presetTarget === user.id && (
                  <tr>
                    <td colSpan={5}>
                      {/* 标题带目标用户邮箱：避免误读成「改的是我自己」。
                          按钮另起一行：与带标题的输入框同排时无法真正对齐（输入框比按钮高）。 */}
                      <div className="field-help" style={{ marginBottom: '12px' }}>
                        {t('txt_admin_email_preset_title')} <strong>{user.email}</strong>
                      </div>
                      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                        <label className="field" style={{ flex: '1 1 240px' }}>
                          <span>{t('txt_new_email')}</span>
                          <input
                            className="input"
                            value={presetEmail}
                            onInput={(e) => setPresetEmail((e.currentTarget as HTMLInputElement).value)}
                          />
                        </label>
                        <label className="field" style={{ flex: '1 1 240px' }}>
                          <span>{t('txt_admin_own_master_password')}</span>
                          <input
                            className="input"
                            type="password"
                            value={presetPassword}
                            onInput={(e) => setPresetPassword((e.currentTarget as HTMLInputElement).value)}
                          />
                        </label>
                      </div>
                      <div style={{ display: 'flex', gap: '8px', marginTop: '12px' }}>
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={presetBusy}
                          onClick={() => void submitPreset(user.id)}
                        >
                          {t('txt_confirm')}
                        </button>
                        {/* ⚠️ 裸 `.btn` 的 border-color 是 transparent ⇒ 看起来像纯文字、不像按钮。
                            取消必须用 btn-secondary（有边框）才可辨。 */}
                        <button
                          type="button"
                          className="btn btn-secondary"
                          disabled={presetBusy}
                          onClick={() => setPresetTarget(null)}
                        >
                          {t('txt_cancel')}
                        </button>
                      </div>
                    </td>
                  </tr>
                )}
                </Fragment>
              );
            })}
            {props.loading && !props.users.length && (
              <tr>
                <td colSpan={5}>
                  <LoadingState lines={4} compact />
                </td>
              </tr>
            )}
            {!props.loading && !props.users.length && (
              <tr>
                <td colSpan={5}>
                  <div className="empty empty-comfortable">{t('txt_no_users_found')}</div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      <section className="card admin-invites-card">
        <div className="section-head admin-invites-head">
          <h3>{t('txt_invites')}</h3>
          <div className="actions admin-invites-head-actions">
            <button type="button" className="btn btn-secondary small" disabled={props.loading} onClick={props.onRefresh}>
              <RefreshCw size={14} className="btn-icon" /> {t('txt_refresh')}
            </button>
            <button type="button" className="btn btn-danger small" onClick={() => void props.onDeleteInvalidInvites()}>
              <Trash2 size={14} className="btn-icon" /> {t('txt_delete_invalid')}
            </button>
            <button type="button" className="btn btn-danger small" onClick={() => void props.onDeleteAllInvites()}>
              <Trash2 size={14} className="btn-icon" /> {t('txt_delete_all')}
            </button>
          </div>
        </div>
        <div className="invite-toolbar">
          <div className="invite-create-group">
            <label className="field invite-hours-field">
              <span>{t('txt_invite_validity_hours')}</span>
              <input
                className="input small"
                type="number"
                value={inviteHours}
                min={1}
                max={720}
                onInput={(e) => setInviteHours(Number((e.currentTarget as HTMLInputElement).value || 168))}
              />
            </label>
            <button type="button" className="btn btn-primary" onClick={() => void props.onCreateInvite(inviteHours)}>
              <Plus size={14} className="btn-icon" />
              {t('txt_create_timed_invite')}
            </button>
          </div>
        </div>
        <table className="table invite-table">
          <thead>
            <tr>
              <th>{t('txt_code')}</th>
              <th>{t('txt_status')}</th>
              <th>{t('txt_expires_at')}</th>
              <th className="invite-actions-head">{t('txt_actions')}</th>
            </tr>
          </thead>
          <tbody>
            {pagedInvites.map((invite) => (
              <tr key={invite.code}>
                <td data-label={t('txt_code')}>{invite.code}</td>
                <td data-label={t('txt_status')}>{statusText(invite.status)}</td>
                <td data-label={t('txt_expires_at')}>{formatExpiresAt(invite.expiresAt)}</td>
                <td data-label={t('txt_actions')}>
                  <div className="actions invite-row-actions">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => void copyTextToClipboard(invite.inviteLink || '', { successMessage: t('txt_link_copied') })}
                    >
                      <Clipboard size={14} className="btn-icon" /> {t('txt_copy_link')}
                    </button>
                    <button type="button" className="btn btn-danger" onClick={() => void props.onDeleteInvite(invite.code)}>
                      <Trash2 size={14} className="btn-icon" /> {t('txt_delete')}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {props.loading && !props.invites.length && (
              <tr>
                <td colSpan={4}>
                  <LoadingState lines={4} compact />
                </td>
              </tr>
            )}
            {!props.loading && !props.invites.length && (
              <tr>
                <td colSpan={4}>
                  <div className="empty empty-comfortable">{t('txt_no_invites_found')}</div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
        <div className="actions admin-pagination invite-pagination">
          <button type="button" className="btn btn-secondary small" disabled={safePage <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
            <ChevronLeft size={14} className="btn-icon" />
            {t('txt_prev')}
          </button>
          <span className="muted-inline">{safePage} / {totalPages}</span>
          <button type="button" className="btn btn-secondary small" disabled={safePage >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>
            {t('txt_next')}
            <ChevronRight size={14} className="btn-icon" />
          </button>
        </div>
      </section>

      {/* 一次性码弹窗：关掉后无法再查看（服务端只存哈希）⇒ 必须在关闭前抄下。 */}
      <ConfirmDialog
        open={!!presetResult}
        title={t('txt_admin_email_preset_dialog_title')}
        message={t('txt_admin_email_preset_dialog_message')}
        confirmText={t('txt_admin_email_preset_dialog_ack')}
        hideCancel
        dismissable={false}
        onConfirm={() => setPresetResult(null)}
        onCancel={() => setPresetResult(null)}
      >
        {presetResult && (
          <div className="stack" style={{ gap: '10px' }}>
            <div className="field-help" style={{ margin: 0 }}>
              {t('txt_admin_email_preset_title')} <strong>{presetResult.newEmail}</strong>
            </div>
            {/* 形态与设置页的「验证器密钥」一致：只读输入框 + 右侧图标按钮。
                用 readOnly 而不是 disabled —— 禁用的输入框选不中、也复制不了。 */}
            <label className="field" style={{ marginBottom: 0 }}>
              <span>{t('txt_verification_code')}</span>
              <div className="totp-secret-input-wrap">
                <input
                  className="input totp-secret-input"
                  aria-label={t('txt_verification_code')}
                  value={presetResult.code}
                  readOnly
                  style={{ letterSpacing: '6px', fontSize: '18px', paddingRight: '48px' }}
                  onFocus={(e) => e.currentTarget.select()}
                />
                <div className="totp-secret-actions">
                  <button
                    type="button"
                    className="btn btn-secondary small totp-secret-icon-btn"
                    title={t('txt_copy_code')}
                    aria-label={t('txt_copy_code')}
                    onClick={() => void copyTextToClipboard(presetResult.code, { successMessage: t('txt_copied') })}
                  >
                    <Clipboard size={14} className="btn-icon" />
                  </button>
                </div>
              </div>
            </label>
          </div>
        )}
        {presetResult && (
          <button
            type="button"
            className="btn btn-danger dialog-btn"
            disabled={presetBusy}
            onClick={() => {
              void cancelPreset(presetResult.userId);
            }}
          >
            {t('txt_change_email_cancel')}
          </button>
        )}
      </ConfirmDialog>
    </div>
  );
}
