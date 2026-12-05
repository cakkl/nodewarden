// 回收站标签（#71）：`tag` 密文必须被解密进 `TrashedSecret.tag`。
// 只测这一层是因为字段名写错 / 忘解密时界面只表现为「没标签」，与「本来就没有」无法区分（静默失败）。
// 服务端侧（响应必须带密文 tag）见 `scripts/secrets-trash.test.ts`。
//
// 运行方式：npm run test:webapp-lib
import assert from 'node:assert/strict';
import test from 'node:test';

import { getTrashedSecret, listTrashedSecrets, type SecretsContext } from '../../webapp/src/lib/api/secrets';
import type { AuthedFetch } from '../../webapp/src/lib/api/shared';
import { requireWebCrypto } from '../../webapp/src/lib/crypto';
import { encryptField, type SmKeyPair } from '../../webapp/src/lib/secrets-crypto';

const ORG_ID = 'org-1';

function randomKeyPair(): SmKeyPair {
  const webCrypto = requireWebCrypto();
  return { encKey: webCrypto.getRandomValues(new Uint8Array(32)), macKey: webCrypto.getRandomValues(new Uint8Array(32)) };
}

function contextFor(keyPair: SmKeyPair): SecretsContext {
  return { organizationId: ORG_ID, orgKey: new Uint8Array(64), keyPair, wrappedOrgKey: 'wrapped' };
}

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
}

/** 只应答回收站两个端点，其余一律 404（打错 URL 会立刻暴露）。 */
function trashServer(payload: { list?: unknown; detail?: unknown }): AuthedFetch {
  return async (input) => {
    if (input === '/api/secrets/trash') return jsonResponse(payload.list);
    if (String(input).startsWith('/api/secrets/trash/')) return jsonResponse(payload.detail);
    return new Response('{}', { status: 404 });
  };
}

test('回收站列表：`tag` 密文解成明文放进 TrashedSecret.tag', async () => {
  const keyPair = randomKeyPair();
  const ctx = contextFor(keyPair);
  const encTag = await encryptField('production', keyPair);
  const encName = await encryptField('DATABASE_URL', keyPair);

  const listed = await listTrashedSecrets(
    trashServer({
      list: {
        object: 'trash',
        secrets: [{ id: 's1', key: encName, deletedAt: '2026-12-01T00:00:00.000Z', projectIds: [], tag: encTag }],
      },
    }),
    ctx
  );

  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].tag, 'production');
  // 原始密文仍要原样留着：离线快照存的是这一份，下次离线启动还要自己解
  assert.equal(listed.raw[0].tag, encTag);
});

test('回收站：没有标签时 tag 是空串（不返回 undefined，界面才不会画出空 chip）', async () => {
  const keyPair = randomKeyPair();
  const ctx = contextFor(keyPair);
  const encName = await encryptField('PLAIN', keyPair);

  const listed = await listTrashedSecrets(
    trashServer({
      list: {
        object: 'trash',
        secrets: [
          { id: 's1', key: encName, deletedAt: '2026-12-01T00:00:00.000Z', projectIds: [], tag: null },
          { id: 's2', key: encName, deletedAt: '2026-12-01T00:00:00.000Z', projectIds: [] },
        ],
      },
    }),
    ctx
  );

  // `null` 与「字段缺失」（老快照 / 老服务端）都要落到同一个空值口径
  assert.deepEqual(
    listed.items.map((item) => item.tag),
    ['', '']
  );
});

test('回收站单取：详情也带解密后的 tag', async () => {
  const keyPair = randomKeyPair();
  const ctx = contextFor(keyPair);
  const encTag = await encryptField('staging', keyPair);

  const detail = await getTrashedSecret(
    trashServer({
      detail: {
        object: 'secret',
        id: 's1',
        key: await encryptField('OLD_KEY', keyPair),
        value: await encryptField('v', keyPair),
        note: '',
        deletedAt: '2026-12-01T00:00:00.000Z',
        projectIds: [],
        tag: encTag,
      },
    }),
    ctx,
    's1'
  );

  assert.equal(detail?.tag, 'staging');
  assert.equal(detail?.name, 'OLD_KEY');
});
