// #72 的 hook 接线护栏（源码文本断言，无 DOM 依赖）。
//
// 根因是刷新竞态：列表已用本地快照铺上（按钮可点）时首屏请求还在途，它的响应比用户刚做的
// 写入更旧，落地会覆盖 `applySecretWrite` / `applyTagLocally` 的就地补丁；而写后校准带
// `skipTags: true`（标签不重取）⇒ 丢失永久化。纯逻辑见 `refresh-gate.test.ts`。
//
// 运行：`npm run test:webapp-lib`
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

function readSource(relativePath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
}

const hook = readSource('webapp/src/hooks/useSecretsManager.ts');
/** 去掉注释 —— 否则注释里提到的 `setLoading(false)` 也会被算进去。 */
const hookCode = hook.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

test('refresh 取到结果后先判序号，再写列表 / 标签 / 候选', () => {
  const gateAt = hook.indexOf('const seq = refreshGate.open();');
  const checkAt = hook.indexOf('if (superseded()) return null;\n      setOfflineState(false);');
  const listAt = hook.indexOf('setLiveSecrets(listed.secrets);', checkAt);
  assert.ok(gateAt > 0, '没找到 refresh 开头的序号（改名了就要更新这条护栏）');
  assert.ok(checkAt > gateAt, '序号判定必须排在落地之前');
  assert.ok(listAt > checkAt, '列表落地必须在判定之后 —— 三个 state 要一起丢弃，不能只丢一半');
  // 标签与候选在同一个 `if (tags)` 里、同样在判定之后
  assert.ok(hook.indexOf('if (tags) {', checkAt) > checkAt);
});

test('写成功后的就地补丁会作废在途刷新', () => {
  for (const marker of ['const applyTagLocally = useCallback((id: string, tag: string) => {', 'const applySecretWrite = useCallback((detail: SecretDetail) => {', 'const removeSecretsLocally = useCallback((ids: readonly string[]) => {']) {
    const start = hook.indexOf(marker);
    assert.ok(start > 0, `没找到 ${marker.slice(0, 30)}…`);
    const body = hook.slice(start, hook.indexOf('\n  }, ', start));
    assert.match(
      body,
      /invalidatePendingRefreshes\(\);/,
      `${marker.slice(6, 26)} 必须作废在途刷新：写成功后的本地补丁比任何在途响应都新`
    );
  }
});

test('加载态按在途计数清，不直接 setLoading(false)', () => {
  assert.match(
    hook,
    /if \(pendingRefreshes\.end\(\)\) setLoading\(false\);/,
    '并发刷新时先完成者不能把加载态提前关掉'
  );
  // 只允许这一处（绕过计数就会在其余请求还在飞时恢复可点状态）
  assert.equal(
    (hookCode.match(/setLoading\(false\)/g) ?? []).length,
    1,
    '不允许再有第二处 setLoading(false)：它必然绕过在途计数'
  );
});

test('新建机密：先补列表再写标签，标签失败不许让整次保存失败', () => {
  const start = hook.indexOf('onCreateSecret: (input, tag) =>');
  assert.ok(start > 0, '没找到 onCreateSecret');
  const body = hook.slice(start, hook.indexOf('onUpdateSecret: (id, input, tag, contentChanged) =>', start));
  const patchAt = body.indexOf('applySecretWrite(created);');
  const tagAt = body.indexOf('await saveTagIfChanged(ctx, created.id, tag);');
  assert.ok(patchAt > 0 && tagAt > patchAt, '列表补丁要排在标签写之前：标签写失败也不该让条目在列表里缺席');
  assert.match(body, /catch/, '标签写失败必须就地接住 —— 抛出去会让表单保留，用户再点一次就是第二条机密');
});

test('编辑机密：标签先写、补丁后打（标签失败时内容还没动，重试不会撞 400）', () => {
  const start = hook.indexOf('onUpdateSecret: (id, input, tag, contentChanged) =>');
  assert.ok(start > 0, '没找到 onUpdateSecret');
  const body = hook.slice(start, hook.indexOf('onDeleteSecret:', start));
  const tagAt = body.indexOf('await saveTagIfChanged(ctx, id, tag);');
  const patchTagAt = body.indexOf('applyTagLocally(id, tag);');
  const patchContentAt = body.indexOf('applySecretWrite(await updateSecret(');
  assert.ok(tagAt > 0 && patchTagAt > tagAt, '标签补丁要跟着标签写走');
  assert.ok(
    patchTagAt < patchContentAt || patchContentAt === -1,
    '标签写与标签补丁都要排在内容 PUT 之前：否则内容写成功、标签失败时又留下半截状态'
  );
});
