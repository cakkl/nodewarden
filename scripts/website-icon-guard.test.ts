// 图标代理：内网 / 保留地址必须**零出站**（不发子请求，直接给兜底图标）。
//
// 代理只把主机名拼给两家公网上游（`favicon.im`、`icons.bitwarden.net`）。内网地址它们必然拿不到，
// 发出去只是白跑两次出站，还把内网主机名外泄给第三方。
//
// 运行方式：npm run test:website-icon-guard
import assert from 'node:assert/strict';
import test from 'node:test';

import { handlePublicRoute } from '../src/router-public';
import type { Env } from '../src/types';

const noRateLimit = async () => null;
/** 图标路由用不到 env（`isWebsiteIconProxyEnabled` 恒为 true），空对象即可。 */
const env = {} as unknown as Env;

interface IconCall {
  status: number;
  contentType: string | null;
  /** 上游被请求的 URL（按顺序）。 */
  upstream: string[];
}

/** 打一次图标端点，并把 `fetch` 换成一个记录器（返回 404）。 */
async function requestIcon(host: string, fallback404 = true): Promise<IconCall> {
  const upstream: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const target = input instanceof Request ? input.url : String(input);
    upstream.push(target);
    return new Response(null, { status: 404 });
  }) as typeof fetch;

  try {
    const path = `/icons/${encodeURIComponent(host)}/icon.png`;
    const request = new Request(`https://vault.example.test${path}${fallback404 ? '?fallback=404' : ''}`);
    const response = await handlePublicRoute(request, env, path, 'GET', noRateLimit);
    assert.ok(response, '图标端点应当被处理');
    return { status: response.status, contentType: response.headers.get('Content-Type'), upstream };
  } finally {
    globalThis.fetch = original;
  }
}

const NON_ROUTABLE_HOSTS = [
  '192.168.1.1',
  '10.0.0.1',
  '172.16.0.1',
  '127.0.0.1',
  '169.254.1.1',
  '100.64.0.1',
  '0.0.0.0',
  '192.0.2.1',
  '198.51.100.7',
  '203.0.113.9',
  '224.0.0.1',
  '255.255.255.255',
  '[::1]',
  '[::]',
  '[fd00::1]',
  '[fe80::1]',
  '[::ffff:10.0.0.1]',
  'localhost',
  'printer.local',
  'nas.internal',
  'router.home.arpa',
  'printer',
];

const ROUTABLE_HOSTS = ['example.com', '8.8.8.8', '1.1.1.1', 'sub.example.co.uk'];

test('内网 / 保留地址：直接给兜底，且一次上游请求都不发', async () => {
  for (const host of NON_ROUTABLE_HOSTS) {
    const { status, upstream } = await requestIcon(host);
    assert.equal(upstream.length, 0, `${host} 不应发起任何上游子请求（实际：${upstream.join(', ')}）`);
    assert.equal(status, 404, `${host} 带 ?fallback=404 时应回 404`);
  }
});

test('内网 / 保留地址：不带 fallback 时回内置 SVG（同样零出站）', async () => {
  const { status, contentType, upstream } = await requestIcon('localhost', false);
  assert.equal(upstream.length, 0);
  assert.equal(status, 200);
  assert.match(String(contentType), /image\/svg\+xml/);
});

test('公网地址行为不变：照常走两家中游（回归）', async () => {
  for (const host of ROUTABLE_HOSTS) {
    const { upstream } = await requestIcon(host);
    assert.equal(upstream.length, 2, `${host} 应依次请求两家上游`);
    assert.match(upstream[0], /^https:\/\/favicon\.im\//);
    assert.match(upstream[1], /^https:\/\/icons\.bitwarden\.net\//);
  }
});
