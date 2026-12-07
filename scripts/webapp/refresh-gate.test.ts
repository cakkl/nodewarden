// #72 的两条竞态防护：
// ① 刷新序号闸门 —— 只有最新一次取数的结果能落地（旧响应不得覆盖写后的就地补丁）；
// ② 在途计数 —— 并发刷新时 `loading` 只在最后一个结束时关。
//
// 这里测纯逻辑；hook 里的接线由 `secrets-refresh-race-guards.test.ts` 的源码断言钉住。
// 运行：`npm run test:webapp-lib`
import assert from 'node:assert/strict';
import test from 'node:test';

import { createPendingCounter, createRefreshGate } from '../../webapp/src/lib/refresh-gate';

test('序号闸门：后发的取数作废先发的，先发的回来也不许落地', () => {
  const gate = createRefreshGate();
  const first = gate.open(); // 首屏那次，慢
  const second = gate.open(); // 用户操作触发的校准，快

  assert.equal(gate.isCurrent(second), true, '最新一次的结果必须能用');
  assert.equal(gate.isCurrent(first), false, '被超越的那次结果必须丢弃 —— 否则它会盖掉就地补丁');
});

test('序号闸门：写操作成功后让所有在途取数作废', () => {
  const gate = createRefreshGate();
  const inflight = gate.open();
  gate.invalidate();
  assert.equal(gate.isCurrent(inflight), false, '写成功后在途的都是旧数据（比本地补丁旧）');
  const afterWrite = gate.open();
  assert.equal(gate.isCurrent(afterWrite), true, '写后那次校准仍要能落地');
});

test('序号闸门：重复 invalidate 不会让新的取数意外失效', () => {
  const gate = createRefreshGate();
  gate.invalidate();
  gate.invalidate();
  const token = gate.open();
  assert.equal(gate.isCurrent(token), true);
});

test('在途计数：只有最后一个结束才该清加载态', () => {
  const counter = createPendingCounter();
  counter.begin();
  counter.begin();
  assert.equal(counter.active, 2);
  assert.equal(counter.end(), false, '第一个结束时不清理 —— 否则其余请求还在飞，按钮就恢复了可点');
  assert.equal(counter.end(), true, '归零才清');
  assert.equal(counter.active, 0);
});

test('在途计数：抛错路径同样走 end（finally），不会把计数卡住', () => {
  const counter = createPendingCounter();
  counter.begin();
  assert.equal(counter.end(), true);
  // 再开一轮仍能正常归零（计数没有变成负数卡死）
  counter.begin();
  assert.equal(counter.end(), true);
});
