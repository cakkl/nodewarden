// 设置页「数据晚到」护栏（源码文本抽取，无 DOM 依赖）：
// ① 「修改邮箱」按钮必须先占位再放开 —— 整块挂在数据就绪条件上，弱网下会留一块空白；
// ② 「接收安全通知邮件」开关必须三态 —— `!!undefined === false` 会把「还不知道」画成「关」；
// ③ 状态加载函数不能直接进 effect 依赖 —— 上层每次渲染都给新实例，会把请求反复重启。
//
// 运行方式：npm run test:webapp-lib
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

function readSource(relativePath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
}

test('「修改邮箱」按钮：数据未到先渲染并置灰，不整块省略', () => {
  const settings = readSource('webapp/src/components/SettingsPage.tsx');
  assert.doesNotMatch(
    settings,
    /props\.onLoadEmailChange && emailChange && \(/,
    '按钮块不能再以 `emailChange &&` 为渲染前提 —— 那会在慢网下留白并让按钮「跳」出来'
  );
  assert.match(
    settings,
    /disabled=\{!emailChange \|\| \(!emailChange\.canSelfService && !emailChange\.pending\)\}/,
    '状态未到（emailChange === null）时必须置灰，而不是当「不可自助」渲染成可点'
  );
});

test('「接收安全通知邮件」开关：未加载 ≠ 关闭（三态）', () => {
  const settings = readSource('webapp/src/components/SettingsPage.tsx');
  assert.match(
    settings,
    /settings-switch\$\{props\.mailPreferences \? '' : ' is-unknown'\}/,
    '偏好未到时必须落到 `.is-unknown` 占位态'
  );
  assert.match(
    settings,
    /disabled=\{!props\.mailPreferences \|\| mailOptInBusy\}/,
    '偏好未到时开关必须是禁用态，不能让人点一个未知值'
  );
});

test('邮箱变更状态：加载函数经 ref 一次性触发，不进 effect 依赖', () => {
  const settings = readSource('webapp/src/components/SettingsPage.tsx');
  assert.doesNotMatch(
    settings,
    /\}, \[props\.onLoadEmailChange\]\);/,
    '把上层传的函数写进依赖会让这条请求在弱网下被反复重启（每次丢弃上一轮结果）'
  );
  assert.match(settings, /loadEmailChangeStatusRef/, '加载函数应经 ref 取用，effect 保持只跑一次');
});

test('占位态样式：`.is-unknown` 收起滑块，避免被读成「关」', () => {
  const css = readSource('webapp/src/styles/management.css');
  assert.match(css, /\.settings-switch\.is-unknown > span::after \{[^}]*opacity: 0;/, '未知态必须隐藏滑块');
});
