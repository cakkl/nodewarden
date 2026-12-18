import { LIMITS } from './config/limits';
import type { Env } from './types';
import { jwtSecretUnsafeReason } from './utils/jwt-secret';

export interface InitialBootPayload {
  defaultKdfIterations: number;
  jwtUnsafeReason: 'missing' | 'too_short' | null;
  jwtSecretMinLength: number;
  websiteIconsEnabled: boolean;
}

/** 首屏 HTML 里内联的启动状态：只放不需要查库的字段（避免给静态资源请求加 D1 往返）。 */
export function buildInitialBootPayload(env: Env): InitialBootPayload {
  return {
    defaultKdfIterations: LIMITS.auth.defaultKdfIterations,
    jwtUnsafeReason: jwtSecretUnsafeReason(env),
    jwtSecretMinLength: LIMITS.auth.jwtSecretMinLength,
    websiteIconsEnabled: true,
  };
}

/** 写成 `window.__NW_BOOT__ = {...}` 脚本；`<` 转义防止提前闭合 script 标签。 */
export function serializeBootStateScript(payload: InitialBootPayload): string {
  const json = JSON.stringify(payload).replace(/</g, '\\u003c');
  return `<script>window.__NW_BOOT__=${json};</script>`;
}

export function injectBootState(html: string, env: Env): string {
  const script = serializeBootStateScript(buildInitialBootPayload(env));
  const headClose = html.search(/<\/head>/i);
  if (headClose < 0) return html;
  return html.slice(0, headClose) + script + html.slice(headClose);
}

/** SPA 导航路径（根路径或最后一段无扩展名）会回 index.html —— 304 拿不到正文。 */
export function isHtmlNavigationPath(pathname: string): boolean {
  if (pathname === '/' || pathname === '/index.html') return true;
  const lastSegment = pathname.slice(pathname.lastIndexOf('/') + 1);
  return !lastSegment.includes('.');
}

/** 注入首屏启动状态；内容随配置变化 ⇒ 改为 `no-store` 并去掉 ETag / 编码头。 */
export async function injectBootStateIntoHtmlResponse(response: Response, env: Env): Promise<Response> {
  const contentType = String(response.headers.get('Content-Type') || '').toLowerCase();
  if (response.status !== 200 || !contentType.includes('text/html')) return response;
  const html = await response.text();
  const injected = injectBootState(html, env);
  if (injected === html) return response;

  const headers = new Headers(response.headers);
  headers.delete('ETag');
  headers.delete('Last-Modified');
  headers.delete('Content-Length');
  headers.delete('Content-Encoding');
  headers.set('Cache-Control', 'no-store');
  return new Response(injected, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
