import type { Env } from '../types';

/** cloudflare.config.ts 的 exports 名 → 代码里的 env 绑定名（DO 只走 ctx.exports，不走 bindings.durableObject）。 */
const EXPORTED_DURABLE_OBJECTS = {
  NotificationsHub: 'NOTIFICATIONS_HUB',
  BackupTransferRunner: 'BACKUP_TRANSFER_RUNNER',
} as const satisfies Record<string, keyof Env>;

/** `ctx.exports`（Worker 入口的 ExecutionContext）与 `state.exports`（DO 里的 DurableObjectState）同义。 */
type ExportsHolder = { readonly exports?: unknown };

/**
 * 把本 Worker 导出的 DO 命名空间注入 `env`。
 * ⚠️ DO 里的 `this.env` 没有入口那次注入，DO 里要访问 DO 时需再包：`withDurableExports(this.env, this.state)`。
 */
export function withDurableExports<T extends Env>(env: T, holder: ExportsHolder): T {
  const exported = (holder.exports ?? {}) as Record<string, DurableObjectNamespace | undefined>;
  const patched: Record<string, unknown> = { ...(env as unknown as Record<string, unknown>) };
  for (const [className, bindingName] of Object.entries(EXPORTED_DURABLE_OBJECTS)) {
    const namespace = exported[className];
    if (namespace) patched[bindingName] = namespace;
  }
  return patched as T;
}
