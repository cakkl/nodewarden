// 首屏启动状态注入的护栏：JWT_SECRET 缺失/过短时首帧直接是警告页。
import assert from 'node:assert/strict';
import test from 'node:test';

import { LIMITS } from '../src/config/limits';
import type { Env } from '../src/types';
import {
  buildInitialBootPayload,
  injectBootState,
  injectBootStateIntoHtmlResponse,
  isHtmlNavigationPath,
  serializeBootStateScript,
} from '../src/web-boot-inject';

function envWithSecret(secret = ''): Env {
  return { JWT_SECRET: secret } as Env;
}

test('buildInitialBootPayload：JWT_SECRET 缺失 / 过短 / 正常三种状态', () => {
  assert.equal(buildInitialBootPayload(envWithSecret('')).jwtUnsafeReason, 'missing');
  assert.equal(buildInitialBootPayload(envWithSecret('   ')).jwtUnsafeReason, 'missing');
  assert.equal(buildInitialBootPayload(envWithSecret('short')).jwtUnsafeReason, 'too_short');
  assert.equal(
    buildInitialBootPayload(envWithSecret('x'.repeat(LIMITS.auth.jwtSecretMinLength))).jwtUnsafeReason,
    null
  );
  const payload = buildInitialBootPayload(envWithSecret(''));
  assert.equal(payload.defaultKdfIterations, LIMITS.auth.defaultKdfIterations);
  assert.equal(payload.jwtSecretMinLength, LIMITS.auth.jwtSecretMinLength);
  assert.equal(payload.websiteIconsEnabled, true);
});

test('injectBootState：在 </head> 前插入脚本，输出可被 JSON.parse 还原', () => {
  const html = '<html><head><title>x</title></head><body></body></html>';
  const out = injectBootState(html, envWithSecret(''));
  assert.match(out, /<script>window\.__NW_BOOT__=\{[^<]+\};<\/script><\/head>/);
  assert.ok(!serializeBootStateScript(buildInitialBootPayload(envWithSecret(''))).includes('<\/script><'), '脚本体不得提前闭合');

  const match = out.match(/<script>window\.__NW_BOOT__=(\{[\s\S]*?\});<\/script>/);
  assert.ok(match, '未找到注入脚本');
  assert.equal(JSON.parse(match![1]).jwtUnsafeReason, 'missing');

  assert.equal(
    injectBootState('<html><body></body></html>', envWithSecret('')),
    '<html><body></body></html>',
    '没有 </head> 时不得破坏原 HTML'
  );
});

test('injectBootStateIntoHtmlResponse：HTML 注入 + no-store + 去掉 ETag / 编码头', async () => {
  const response = new Response('<html><head></head><body>hi</body></html>', {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      ETag: '"abc"',
      'Last-Modified': 'Wed, 01 Jan 2026 00:00:00 GMT',
      'Content-Encoding': 'gzip',
      'Cache-Control': 'public, max-age=0, must-revalidate',
    },
  });
  const out = await injectBootStateIntoHtmlResponse(response, envWithSecret(''));
  assert.equal(out.status, 200);
  assert.equal(out.headers.get('Content-Type'), 'text/html; charset=utf-8');
  assert.equal(out.headers.get('Cache-Control'), 'no-store');
  assert.equal(out.headers.get('ETag'), null);
  assert.equal(out.headers.get('Last-Modified'), null);
  assert.equal(out.headers.get('Content-Encoding'), null);
  assert.ok((await out.text()).includes('window.__NW_BOOT__='));
});

test('injectBootStateIntoHtmlResponse：非 HTML / 非 200 响应原样返回', async () => {
  const js = new Response('console.log(1)', { status: 200, headers: { 'Content-Type': 'application/javascript' } });
  assert.equal(await injectBootStateIntoHtmlResponse(js, envWithSecret('')), js);

  const notFound = new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/html' } });
  assert.equal(await injectBootStateIntoHtmlResponse(notFound, envWithSecret('')), notFound);

  const notModified = new Response(null, { status: 304, headers: { 'Content-Type': 'text/html' } });
  assert.equal(await injectBootStateIntoHtmlResponse(notModified, envWithSecret('')), notModified);
});

test('isHtmlNavigationPath：只有 SPA 导航路径才需要绕过 304', () => {
  for (const path of ['/', '/index.html', '/vault', '/login', '/settings/account']) {
    assert.equal(isHtmlNavigationPath(path), true, `${path} 应为 HTML 导航路径`);
  }
  for (const path of ['/assets/index-abc.js', '/sw.js', '/favicon.ico', '/manifest.webmanifest', '/icons/x.com/icon.png']) {
    assert.equal(isHtmlNavigationPath(path), false, `${path} 不应为 HTML 导航路径`);
  }
});
