import { bindings, defineConfig, exports, triggers } from 'cf/config';

/**
 * Cloudflare CLI（cf）配置。变体（`--mode`）：
 * - 默认（production）：R2 存附件；`kv`：KV 存附件；`demo`：纯静态体验版（assets-only Worker）
 */

// 运行时行为版本：改它属于运行时行为变更，改动后需本地冒烟 + 预览部署。
const COMPATIBILITY_DATE = '2026-12-10';

// 生产资源只写名称：`cf deploy` 按名字解析，找不到才会新建并打印 🌀 Creating new …。
const D1_DATABASE_NAME = 'nodewarden-db';
const R2_BUCKET_NAME = 'nodewarden-attachments';
// 预览用独立桶（不能读写生产对象）：预览不做 provisioning，需先手工建好。
const R2_PREVIEW_BUCKET_NAME = 'nodewarden-attachments-preview';

// DO 只走 `ctx.exports`（入口用 withDurableExports 注入）：bindings.durableObject() 指向已部署
// Worker 的命名空间，预览会读写生产数据。
const WORKER_EXPORTS = {
  NotificationsHub: exports.durableObject({ storage: 'sqlite' }),
  BackupTransferRunner: exports.durableObject({ storage: 'sqlite' }),
} as const;

// 预览必须带资源 ID（cf previews deploy 不做 provisioning，缺 ID 的绑定会被静默丢弃）；ID 不进仓库。
function previewResourceId(envKey: string, label: string): string {
  const value = process.env[envKey]?.trim();
  if (!value) {
    throw new Error(
      `Missing preview resource ID: set ${envKey} to the ${label} for Preview deployments before running cf previews deploy`
    );
  }
  return value;
}

export default defineConfig(({ isPreview, mode }) => {
  // 纯静态体验版（无 Worker 入口）：`build:demo` 出 dist/ 后 `cf deploy ./dist --mode demo`。
  // 不要写 `_redirects`：Workers 静态资源不支持 404 重写，且 `/* /index.html 200` 会被判循环拒部署；
  // SPA 回退靠 notFoundHandling。
  if (mode === 'demo') {
    return {
      worker: {
        name: 'nodewarden-demo',
        compatibilityDate: COMPATIBILITY_DATE,
        // demo 只有 workers.dev 入口（不挂自定义域名），所以明确开 workersDev、关预览 URL。
        workersDev: true,
        previewUrls: false,
        assets: {
          htmlHandling: 'none',
          notFoundHandling: 'single-page-application',
        },
        observability: { enabled: true },
      },
    };
  }

  const isKvStorage = mode === 'kv';
  const previewDbId = isPreview
    ? previewResourceId('NODEWARDEN_PREVIEW_D1_ID', 'D1 database')
    : undefined;
  const previewKvId = isPreview && isKvStorage
    ? previewResourceId('NODEWARDEN_PREVIEW_KV_ID', 'KV namespace')
    : undefined;

  return {
    worker: {
      name: 'nodewarden',
      entrypoint: 'src/index.ts',
      compatibilityDate: COMPATIBILITY_DATE,
      // 关掉自带的 workers.dev 与版本预览地址，只走自定义域名。
      workersDev: false,
      previewUrls: false,
      observability: isPreview
        ? {
            enabled: true,
            logs: { enabled: true, invocationLogs: true, persist: true },
            // 预览日志少，全留方便查（指南 §2）。
            traces: { enabled: true, headSamplingRate: 1, persist: true },
            issues: { enabled: true },
          }
        : {
            enabled: true,
            // 不采样：日志几乎全在错误路径（正常请求只有 1 条 invocation log），漏掉错日志代价更大。
            logs: { enabled: true, invocationLogs: true, headSamplingRate: 1 },
            // 一次 /api/sync 就有十几个 span ⇒ 0.1 仍能覆盖每 5 分钟的 cron。
            traces: { enabled: true, headSamplingRate: 0.1 },
            issues: { enabled: true },
          },
      assets: {
        // 让 Worker 先处理请求，再由 `env.ASSETS.fetch` 决定怎么出静态资源（见 src/index.ts 的 maybeServeAsset）。
        runWorkerFirst: true,
        htmlHandling: 'none',
        notFoundHandling: 'single-page-application',
      },
      // 定时任务只对生产生效：Preview 不触发 cron。
      triggers: isPreview ? [] : [triggers.scheduled({ schedule: '*/5 * * * *' })],
      env: {
        DB: bindings.d1(
          isPreview ? { id: previewDbId, name: 'nodewarden-db-preview' } : { name: D1_DATABASE_NAME }
        ),
        ...(isKvStorage
          ? // KV 只接受 id；不写 id 时继承已部署 Worker 的同名绑定（没有同名绑定时由 cf 自动开通）。
            { ATTACHMENTS_KV: bindings.kv(isPreview ? { id: previewKvId } : {}) }
          : {
              ATTACHMENTS: bindings.r2({
                name: isPreview ? R2_PREVIEW_BUCKET_NAME : R2_BUCKET_NAME,
              }),
            }),
        ASSETS: bindings.assets(),
        CF_VERSION_METADATA: bindings.versionMetadata(),
        // 必需的 secret：值在控制台/`--secrets-file` 设置，不入库。
        JWT_SECRET: bindings.secret(),
        // ⚠️ 可选变量（HIDE_WEB_VAULT / WEBAUTHN_* / YUBICO_*）**不在这里声明**：cf 没有「可选 secret」，
        // 声明成 secret 会让没设的人部署失败，声明成 text 则把值写死。它们留在控制台并必须设成
        // Secret（明文变量会被下次 `cf deploy` 按这里的 env 替换掉）。
      },
      exports: WORKER_EXPORTS,
    },
  };
});
