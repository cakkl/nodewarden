// 机密详情三级取数：**内存索引（只解密）→ 本地快照（读一次 IndexedDB）→ 网络 `get-by-ids`**。
// 顺序与「加载态放在哪」都不能改：一次 IndexedDB 读就是一个宏任务、够浏览器画出一帧，
// 那是「切换条目先闪一帧加载中」的成因（密码库数据本来就在内存里）。
// 另外：**首屏先用本地快照铺底**（零等待可见），对账完成前写入口保持禁用（避免用旧内容覆盖服务端）。
// 运行：`npm run test:webapp-lib`
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

function readSource(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
}

const HOOK = 'webapp/src/hooks/useSecretsManager.ts';
const API = 'webapp/src/lib/api/secrets.ts';

/** `loadDetail` 里各关键调用的位置（`await` 形态，避开顶部的 import）。 */
function positions(source: string) {
  return {
    written: source.indexOf('writtenDetailsRef.current.get('),
    memory: source.indexOf('rawDetailsRef.current.get(id)'),
    snapshot: source.indexOf('await getOfflineSecretDetail('),
    loading: source.indexOf('setSelectedSecretLoading(true)'),
    network: source.indexOf('await getSecretsByIds('),
  };
}

const hookSource = readSource(HOOK);
const apiSource = readSource(API);
const at = positions(hookSource);

/** 四级齐备、顺序正确、且加载态落在网络那一支里。缺任何一项都算不合格。 */
function orderIsCorrect(source: string): boolean {
  const p = positions(source);
  return (
    p.written > 0 &&
    p.memory > 0 &&
    p.snapshot > 0 &&
    p.loading > 0 &&
    p.network > 0 &&
    p.written < p.memory &&
    p.memory < p.snapshot &&
    p.snapshot < p.loading &&
    p.loading < p.network
  );
}

test('loadDetail 四级顺序：刚写的 → 内存索引 → 本地快照 → 网络', () => {
  assert.ok(at.written > 0, `没在 ${HOOK} 里找到「刚写过那一条」的读取`);
  assert.ok(at.memory > 0, `没在 ${HOOK} 里找到内存索引的读取（改名了就要更新这条护栏）`);
  assert.ok(at.snapshot > 0, `没在 ${HOOK} 里找到本地快照的读取`);
  assert.ok(at.network > 0, `没在 ${HOOK} 里找到 getSecretsByIds 的调用`);
  assert.ok(at.written < at.memory, '刚写过的那条要排在内存索引前（它的密文要下次刷新才回吐）');
  assert.ok(at.memory < at.snapshot, '内存索引要排在本地快照前：命中它就不必再读一次 IndexedDB');
  assert.ok(at.snapshot < at.network, '本地快照要排在网络前：命中它就不该有等待');
});

test('加载态只在真要走网络时才点亮', () => {
  assert.ok(at.loading > 0, '没找到 setSelectedSecretLoading(true)');
  assert.ok(
    at.snapshot < at.loading && at.loading < at.network,
    'setSelectedSecretLoading(true) 必须留在网络那一支里：提到函数开头会让每次' +
      '「内存 / 快照命中」也先画一帧「加载中」（密码库不是这样的）'
  );
});

test('三级都用「与列表同一版 revisionDate」卡一致性', () => {
  assert.match(hookSource, /raw\.revisionDate === revision/, '内存索引那条要与列表的 revisionDate 一致');
  assert.match(hookSource, /local\.revisionDate === revision/, '本地快照那条同样要一致');
});

test('重拉与就地补丁两条路都要维护 revision 表，且索引在快照之后预热', () => {
  const reloadWrites = hookSource.match(/setLiveSecrets\(listed\.secrets\)/g) ?? [];
  const remembers = hookSource.match(/rememberRevisions\(listed\.secrets\)/g) ?? [];
  assert.ok(reloadWrites.length > 0, '没找到整页重拉写列表的地方');
  assert.equal(
    remembers.length,
    reloadWrites.length,
    '每个重拉写列表的地方都要同步记住 revisionDate（`liveSecrets` 是 state，' +
      'set 完到重渲染之间读到的还是旧值）'
  );
  // 就地补丁那条路：写入 / 删除都会让某些条目的 `revisionDate` 变（或消失），
  // 不同步这张表，详情就会拿旧值去比对，直接退化成走网络。
  const patched = hookSource.match(/revisionsRef\.current = /g) ?? [];
  assert.ok(patched.length >= 3, '就地补丁（新增 / 更新 / 删除）也必须维护 revision 表');
  const warms = hookSource.match(/void warmRawDetails\(/g) ?? [];
  assert.ok(warms.length >= 2, '在线刷新与离线快照两条路都不能缺预热（刷新路优先用交回的那批）');
});

test('六个写动作都就地打补丁（列表不必等整页刷新）', () => {
  assert.match(
    hookSource,
    /applySecretWrite\(created\)/,
    '新增成功后要先把响应补进列表，否则又要等到校准刷新回来才看得到'
  );
  assert.match(hookSource, /applySecretWrite\(await updateSecret\(/, '更新成功后同样就地补进列表');
  assert.match(hookSource, /removeSecretsLocally\(\[id\]\)/, '单条删除后要就地从列表拿掉');
  assert.match(hookSource, /removeSecretsLocally\(ids\)/, '批量删除同理');
  assert.match(
    hookSource,
    /for \(const detail of await setSecretsProjects\(/,
    '批量调项目要用响应回填：每次 PUT 都会推进 `revision_date`，只改 `projectIds` 会让下一次编辑拿旧版本去比'
  );
  assert.match(hookSource, /applyTagLocally\(created\.id, tag\)/, '新增后的标签也要写进本地映射（否则分组等下次刷新才变）');
});

test('写后校准走轻量路径：组织上下文复用缓存、不重拉标签与回收站', () => {
  assert.match(
    hookSource,
    /const calibrate = useCallback\(\(\) => refresh\(\{ skipTags: true, skipTrash: true \}\)/,
    '写动作的校准要跳过「标签」与「回收站」两次请求（标签由就地补丁维护，回收站的离线副本晚一步更新）'
  );
  assert.match(hookSource, /reload: calibrate \}\)/, '写动作默认走轻量校准');
  assert.match(hookSource, /reload: refresh \}\)/, '会改变「按标签分组」的动作（恢复回收站条目）仍走完整刷新');
  assert.match(hookSource, /\{ withTags: true \}\)/, '恢复回收站条目要带标签一起校准');
  assert.match(hookSource, /const nextContext = await resolveSecretsContext\(fetcherRef\.current, current\)/, '刷新要经共享的组织上下文缓存取上下文');
  assert.equal(
    (hookSource.match(/await ensureSecretsContext\(/g) ?? []).length,
    0,
    '机密 hook 不再直调 `ensureSecretsContext`（那 2 个请求每次刷新都白花）'
  );
  assert.equal(
    (readSource('webapp/src/hooks/useMachineAccounts.ts').match(/await ensureSecretsContext\(/g) ?? []).length,
    0,
    '机器账号 hook 同样要用共享缓存（否则首次加载 / 手动刷新又各花 2 个请求）'
  );
});

test('组织上下文缓存按会话键命中、并发只解析一次，且非解锁态会清掉（解密后的组织密钥不留在模块作用域）', () => {
  assert.match(apiSource, /let secretsContextCache: \{ key: string; task: Promise<SecretsContext> \} \| null = null/, '缓存放在 API 层 ⇒ 两个 hook 共用一份');
  assert.match(apiSource, /if \(cached\?\.key === key\) return cached\.task/, '按「令牌 + 用户密钥」命中：换会话自动失效');
  assert.match(apiSource, /const task = ensureSecretsContext\(authedFetch, session\);/, '先存 Promise 再 await ⇒ 并发的第二方拿到同一份在飞请求');
  assert.match(apiSource, /task\.catch\(\(\) => \{[\s\S]{0,120}secretsContextCache = null;/, '失败不缓存：一次网络抖动不该钉死整个会话');
  assert.match(apiSource, /export function clearSecretsContextCache\(\): void \{\s*secretsContextCache = null;/, '要提供清理入口');
  const appSource = readSource('webapp/src/App.tsx');
  assert.match(appSource, /if \(phase !== 'app'\) \{[\s\S]{0,200}clearSecretsContextCache\(\);/, '锁屏 / 退出（非 app 阶段）要清掉缓存的组织密钥');
});

test('预热「没读到」时保留旧索引，且优先用快照交回的那批密文', () => {
  assert.match(
    hookSource,
    /rawDetailsOrgRef\.current !== ctx\.organizationId/,
    '读不到缓存时要把旧索引留着（那份密文还能用，判定仍靠 revisionDate）；只有换了组织才允许丢'
  );
  assert.match(
    hookSource,
    /if \(secrets\) rememberRawDetails\(nextContext, secrets\)/,
    '刷新路要直接拿快照函数交回的密文建索引，否则又要多读一遍 IndexedDB'
  );
});

test('两份缓存读出都只认自己组织的那一份', () => {
  for (const name of ['getOfflineSecretDetail', 'loadOfflineSecretDetails']) {
    assert.ok(
      apiSource.indexOf(`export async function ${name}(`) > 0,
      `没在 ${API} 里找到 ${name}（改名了就要更新这条护栏）`
    );
  }
  const guards = apiSource.match(/record\.organizationId !== ctx\.organizationId/g) ?? [];
  assert.equal(guards.length, 2, '两个读出都要卡组织：别家的密文不是这把密钥加密的，解出来是乱码');
});

test('首屏先用本地快照铺底：零等待可见，写入口不因对账而禁用', () => {
  const seedAt = hookSource.indexOf('await applyOfflineSnapshot(current, { provisional: true })');
  const networkAt = hookSource.indexOf('const nextContext = await resolveSecretsContext(');
  assert.ok(seedAt > 0, `没在 ${HOOK} 里找到首屏铺底（改名了就要更新这条护栏）`);
  assert.ok(networkAt > 0, `没在 ${HOOK} 里找到联网取列表`);
  assert.ok(seedAt < networkAt, '铺底要排在网络请求之前 —— 这是「零等待可见」的全部意义');
  assert.match(
    hookSource,
    /if \(!snapshotSeededRef\.current\) \{\s*snapshotSeededRef\.current = true;\s*await applyOfflineSnapshot\(current, \{ provisional: true \}\);\s*\}/,
    '只铺一次且尝试即置位：否则首屏无快照的会话会在写后校准刷新里被旧快照盖回'
  );
  assert.match(
    hookSource,
    /if \(!options\?\.provisional\) setOfflineState\(true\);/,
    '铺底不置离线态（网络仍在后台对账），只有真走离线兜底才置 —— 后者会让整页变只读'
  );
  assert.match(
    hookSource,
    /const ready = demoMode \|\| !!context/,
    '`ready` 只表示「组织密钥就绪」：版本一致由服务端 `revisionDate` 兜底，不再另设对账状态拦写'
  );
  assert.match(
    hookSource,
    /finally \{\s*if \(pendingRefreshes\.end\(\)\) setLoading\(false\);\s*\}/,
    '加载态必须在 `finally` 里按在途计数清：只在最后一个结束才关，否则并发刷新会被先完成者提前收尾'
  );
  assert.doesNotMatch(
    hookSource,
    /calibrating/,
    '对账期不留兜底状态：版本一致完全由服务端 `revisionDate` 判定，前端不必再拦'
  );
  assert.ok(
    (hookSource.match(/txt_sm_offline_readonly/g) ?? []).length >= 2,
    '「后端不可达」那条拦截（`runAction` + `syncNow`）必须保留 —— 首屏铺底不能把它挤掉'
  );
  const page = readSource('webapp/src/components/SecretsPage.tsx');
  const guarded = (page.match(/disabled=\{!manager\.ready\}/g) ?? []).length;
  assert.ok(guarded >= 8, `写入口都要挂上 ready（现在 ${guarded} 处）—— 少挂一处就会让对账期写入口失效`);
});

test('判据能识破「先点亮加载态 / 先走网络」的负例', () => {
  assert.ok(orderIsCorrect(hookSource), '真源码本该合格');
  // 修复前就是这个形状：一进函数就点亮加载态，内存索引反而排在最后
  const negative = [
    'if (showSpinner) setSelectedSecretLoading(true);',
    'const local = await getOfflineSecretDetail(ctx, cacheKey, id);',
    'const details = await getSecretsByIds(fetcherRef.current, ctx, [id]);',
    'const raw = rawDetailsRef.current.get(id);',
  ].join('\n');
  assert.equal(orderIsCorrect(negative), false, '负例本该被拦下 —— 拦不下说明判据失效');
});

test('回收站预热：列表先渲染，内容再后台补进快照', () => {
  const loadTrashAt = hookSource.indexOf('onLoadTrash: useCallback');
  assert.ok(loadTrashAt > 0, `没找到 onLoadTrash（改名了就要更新这条护栏）`);
  const loadTrash = hookSource.slice(loadTrashAt, hookSource.indexOf('onSelectTrash:', loadTrashAt));

  const listedAt = loadTrash.indexOf('setLiveTrash(listed.items)');
  const prefetchAt = loadTrash.indexOf('prefetchTrashedSecretDetails(');
  assert.ok(listedAt > 0, '列表要先落到 state');
  assert.ok(prefetchAt > listedAt, '预重要排在列表之后 —— 它是补内容，不该挡着列表出现');
  assert.match(
    loadTrash,
    /void prefetchTrashedSecretDetails\(/,
    '必须不 `await`：预热失败/慢不能拖住面板'
  );
  // 离线分支在上面就 return 了 ⇒ 断网时不会去打注定失败的预热请求
  const offlineBranchAt = loadTrash.indexOf('browserReportsOffline()');
  assert.ok(offlineBranchAt > 0 && offlineBranchAt < prefetchAt, '离线分支要早于预热（离线时不该发这个请求）');
});

test('回收站列表也走本地快照铺底，且自带加载态（不先闪空态）', () => {
  // 快照铺底也会铺回收站列表
  const snapshotBody = hookSource.slice(
    hookSource.indexOf('const applyOfflineSnapshot = useCallback('),
    hookSource.indexOf('const refresh = useCallback(')
  );
  assert.match(
    snapshotBody,
    /const cachedTrash = await loadOfflineTrash\(nextContext, cacheKey\);\s*if \(cachedTrash\) \{\s*setLiveTrash\(cachedTrash\);/,
    'applyOfflineSnapshot 要把回收站列表也从缓存铺上：打开回收站不必等网络'
  );
  // onLoadTrash：在线也先铺缓存；加载态由 trashLoading / trashLoaded 驱动
  const loadTrashAt = hookSource.indexOf('onLoadTrash: useCallback');
  const loadTrash = hookSource.slice(loadTrashAt, hookSource.indexOf('onSelectTrash:', loadTrashAt));
  assert.match(loadTrash, /trashLoadedRef\.current/, '已有内容时不再用旧快照盖回');
  assert.match(loadTrash, /setTrashLoaded\(true\)/, '加载结束后要标记「已加载过」，否则永远停在加载态');
  assert.match(hookSource, /trashLoaded: demoMode \? true : trashLoaded,/, '要对外暴露 trashLoaded');

  const page = readSource('webapp/src/components/SecretsPage.tsx');
  assert.match(page, /manager\.trashLoading \|\| !manager\.trashLoaded/, '回收站首帧未加载时要显示加载态而不是空态');
  assert.match(
    page,
    /awaitingTrash \|\| \(manager\.loading && !listItems\.length\) \? \(\s*<div className="empty">\{t\('txt_loading'\)\}<\/div>/,
    '列表加载占位要包含回收站的 awaitingTrash'
  );
});

test('离线要在断网当下就生效，别等到下次联网动作', () => {
  assert.match(
    hookSource,
    /subscribeNetworkStatus\(\(status\) => \{\s*if \(status === 'online'\) void refresh\(\);\s*else setOfflineState\(true\);/,
    '断网时要立刻转离线态：否则 `offline` 仍是 false，点开详情 / 回收站条目会去撞必然失败的请求，而不是读本地快照'
  );
  assert.ok(
    (hookSource.match(/offlineRef\.current \|\| browserReportsOffline\(\)/g) ?? []).length >= 2,
    '回收站列表与单条内容要用同一判据 —— 离线事件可能还没传到'
  );
});
