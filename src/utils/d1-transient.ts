/** D1 连接重置 / 后端瞬态内部错误（只能按文本判定）。 */
export const TRANSIENT_D1_ERROR = /network connection lost|connection closed|no longer active|internal error/i;

const TRANSIENT_D1_RETRY_ATTEMPTS = 3;
const TRANSIENT_D1_RETRY_DELAY_MS = 200;

export function isTransientD1Error(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return TRANSIENT_D1_ERROR.test(message);
}

/** 对瞬态 D1 错误重试；非瞬态错误或重试耗尽时抛出最后一次错误。 */
export async function withTransientD1Retry<T>(
  label: string,
  run: () => Promise<T>,
  options?: { attempts?: number; delayMs?: number }
): Promise<T> {
  const attempts = Math.max(1, Math.floor(options?.attempts ?? TRANSIENT_D1_RETRY_ATTEMPTS));
  const delayMs = Math.max(0, Math.floor(options?.delayMs ?? TRANSIENT_D1_RETRY_DELAY_MS));
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      lastError = error;
      if (attempt >= attempts || !isTransientD1Error(error)) break;
      console.warn('Transient D1 error; retrying:', label, attempt, error);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw lastError;
}
