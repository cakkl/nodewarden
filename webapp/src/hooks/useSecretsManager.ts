import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  cacheTrashedSecretList,
  createSecret,
  createSecretProject,
  decryptSecretDetail,
  deleteSecretProjects,
  deleteSecrets,
  ensureOfflineSecretsContext,
  resolveSecretsContext,
  getOfflineSecretDetail,
  getOfflineTrashedSecretDetail,
  getSecretsByIds,
  getTrashedSecret,
  listSecretTags,
  listSecrets,
  listTrashedSecrets,
  loadOfflineSecretDetails,
  loadOfflineSecrets,
  loadOfflineSecretTags,
  saveSecretTag,
  loadOfflineTrash,
  prefetchTrashedSecretDetails,
  purgeTrashedSecrets,
  refreshSecretsOfflineSnapshot,
  restoreTrashedSecrets,
  updateSecret,
  setSecretsProjects,
  updateSecretProject,
  type RawSecretDetail,
  type SecretDetail,
  type SecretInput,
  type SecretProject,
  type SecretSummary,
  type SecretsContext,
  type TrashedSecret,
  type TrashedSecretDetail,
} from '@/lib/api/secrets';
import type { AuthedFetch } from '@/lib/api/shared';
import { IS_DEMO_MODE } from '@/lib/demo';
import { t } from '@/lib/i18n';
import { backendUnreachable as sharedBackendUnreachable, browserReportsOffline, subscribeNetworkStatus } from '@/lib/network-status';
import { createPendingCounter, createRefreshGate } from '@/lib/refresh-gate';
import { SECRETS_DEMO_PROJECTS, SECRETS_DEMO_SECRETS, SECRETS_DEMO_TRASH } from '@/lib/secrets-demo';
import { onSecretsManagerChange } from '@/lib/secrets-realtime';
import { createSingleFlightRegistry } from '@/lib/single-flight';
import type { SessionState } from '@/lib/types';
import { useActionRunner, type AppNotify } from './useActionRunner';

interface UseSecretsManagerOptions {
  authedFetch: AuthedFetch;
  session: SessionState | null;
  onNotify: AppNotify;
  /** 离线缓存的键（`profile.id` 优先、回落邮箱）—— 与密码库同一口径，由 App 计算后传入。 */
  offlineCacheKey: string;
}

/**
 * 机密管理器的数据与操作。
 *
 * 放在 App 层而不是各页面自己取数：项目 / 机密 / 回收站三个页面共用同一份 state，
 * 且 demo 模式要能整体替换数据源（仓库里页面数据一律 props 驱动）。
 *
 * ⚠️ 组织密钥未就绪（会话未解锁）时 `ready` 为 false：此时任何读写都会失败。
 */
export interface SecretsManagerProps {
  ready: boolean;
  /** 有写操作正在进行（创建 / 保存 / 删除）。表单按钮据此置灰，防止重复提交。 */
  busy: boolean;
  loading: boolean;
  error: string;
  /** 数据来自本地缓存（离线只读）：写操作会被挡下并提示，不改变界面形态。 */
  offline: boolean;
  projects: SecretProject[];
  secrets: SecretSummary[];
  /** 机密 id → 标签明文（列表分组与详情显示用）。 */
  tags: Record<string, string>;
  /** 已用过的标签（编辑器候选；与当前筛选无关）。 */
  tagOptions: string[];
  /** 选中机密的完整内容（含值 / 备注）；列表端点是拿不到的。 */
  selectedSecret: SecretDetail | null;
  selectedSecretLoading: boolean;
  trash: TrashedSecret[];
  /** 选中条目后才拉的完整内容（含值 / 备注）。 */
  trashDetail: TrashedSecretDetail | null;
  trashLoading: boolean;
  /** 回收站是否已拿到过列表（含本地缓存）：首帧据此显示加载中还是空态。 */
  trashLoaded: boolean;
  onSelectTrash: (id: string) => void;
  onSelectSecret: (id: string) => void;
  onClearSelection: () => void;
  onRefresh: () => Promise<void>;
  /** 批量调整所属项目（逐条给各自的集合）。 */
  onSetSecretsProjects: (assignments: ReadonlyArray<{ id: string; projectIds: string[] }>) => Promise<boolean>;
  onCreateProject: (name: string) => Promise<boolean>;
  onRenameProject: (id: string, name: string) => Promise<boolean>;
  onDeleteProject: (id: string) => Promise<boolean>;
  /**
   * 新建 / 更新机密。
   * 标签**不进 `SecretInput`**（那是官方线格式的形状），作为独立参数传：空串 = 清除标签。
   * `contentChanged` = 名称 / 值 / 备注 / 项目是否有变：**只改了标签时不发官方 PUT**，
   * 否则那条 PUT 会无谓推进 `revision_date`（CLI 会以为机密变了、离线快照也会整份重拉）。
   */
  onCreateSecret: (input: SecretInput, tag: string) => Promise<boolean>;
  onUpdateSecret: (id: string, input: SecretInput, tag: string, contentChanged: boolean) => Promise<boolean>;
  onDeleteSecret: (id: string) => Promise<boolean>;
  onDeleteSecrets: (ids: string[]) => Promise<boolean>;
  onLoadTrash: () => Promise<void>;
  onRestoreTrash: (ids: string[]) => Promise<boolean>;
  onPurgeTrash: (ids: string[]) => Promise<boolean>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 写操作类型：同类互斥（防双击），异类可并行。 */
type WriteKind = 'project' | 'secret' | 'trash';

/** 写结果缓存的键：同一条机密换了 `revisionDate` 就是另一份内容（两份不能混用）。 */
function writtenDetailKey(id: string, revisionDate: string): string {
  return `${id}:${revisionDate}`;
}

export default function useSecretsManager(options: UseSecretsManagerOptions): SecretsManagerProps {
  const { authedFetch, session, onNotify, offlineCacheKey } = options;
  const demoMode = IS_DEMO_MODE;

  const [context, setContext] = useState<SecretsContext | null>(null);
  const [offline, setOffline] = useState(false);
  /** 写操作进行中（界面置灰用）。多个类型可并行 ⇒ 计数而非布尔。 */
  const [pendingWrites, setPendingWrites] = useState(0);
  const busy = pendingWrites > 0;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [liveProjects, setLiveProjects] = useState<SecretProject[]>([]);
  const [liveSecrets, setLiveSecrets] = useState<SecretSummary[]>([]);
  /** 机密 id → 标签明文（仅 Web 扩展字段）。 */
  const [tagsBySecretId, setTagsBySecretId] = useState<Record<string, string>>({});
  /** 已用过的标签（可复用给编辑器候选），去重排序。 */
  const [allTags, setAllTags] = useState<string[]>([]);
  const [liveTrash, setLiveTrash] = useState<TrashedSecret[]>([]);
  const [trashDetailId, setTrashDetailId] = useState<string | null>(null);
  const [liveTrashDetail, setLiveTrashDetail] = useState<TrashedSecretDetail | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [liveDetail, setLiveDetail] = useState<SecretDetail | null>(null);
  const [selectedSecretLoading, setSelectedSecretLoading] = useState(false);
  const [trashLoading, setTrashLoading] = useState(false);
  const [trashLoaded, setTrashLoaded] = useState(false);
  /** 回收站是否已经拿到过列表（回调里读最新值，避免变动依赖）。 */
  const trashLoadedRef = useRef(false);

  // `session` / `authedFetch` 每次 render 都是新对象，直接进依赖会让取数反复触发
  // ⇒ 只看真正影响结果的字段，其余用 ref 取最新值。
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const fetcherRef = useRef(authedFetch);
  fetcherRef.current = authedFetch;
  // `refresh` 要能读到「当前选中哪条」但又不因选中变化而换标识（否则每次点条目都会重拉列表）
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;
  // 离线只读状态：用 ref 同步一份，免得写进回调依赖后反复换标识（见下方无限重拉的教训）
  const offlineRef = useRef(offline);
  offlineRef.current = offline;
  /** 写操作门闩：按类型分开 ⇒ 同类双击被挡、异类可并行（见 `lib/single-flight.ts`）。 */
  const writeGates = useRef(createSingleFlightRegistry<WriteKind>()).current;
  const offlineCacheKeyRef = useRef(offlineCacheKey);
  offlineCacheKeyRef.current = offlineCacheKey;
  /** 「已保存的标签」得在异步动作里读到最新值（比较后才决定要不要发请求）。 */
  const tagsRef = useRef<Record<string, string>>({});
  /** 本会话是否做过本地写入：做过后失败刷新不得再用旧快照盖回。 */
  const localMutationRef = useRef(false);
  /** 刷新序号：并发的 `refresh()` 只允许最新一次的响应落地（旧响应会把写后的就地补丁抹掉）。 */
  const refreshGate = useRef(createRefreshGate()).current;
  const invalidatePendingRefreshes = useCallback(() => {
    refreshGate.invalidate();
  }, [refreshGate]);
  /** 在途刷新计数：`setLoading(false)` 要等最后一个结束，否则先完成者会把加载态提前关掉。 */
  const pendingRefreshes = useRef(createPendingCounter()).current;
  /**
   * 列表里每条机密的最新 `revisionDate`：判「内存索引 / 本地快照里那份是否落后」。
   * `liveSecrets` 是 state，同一轮异步里 set 完还没重渲染就得读到 ⇒ 与 `offlineRef` 一样同步写一份。
   */
  const revisionsRef = useRef<Record<string, string>>({});
  const rememberRevisions = useCallback((next: SecretSummary[]) => {
    const map: Record<string, string> = {};
    for (const secret of next) map[secret.id] = secret.revisionDate;
    revisionsRef.current = map;
  }, []);
  /** 内存索引：最近一次快照的**含值密文**。点条目时先查它，命中就只剩解密（同帧完成）。 */
  const rawDetailsRef = useRef<Map<string, RawSecretDetail>>(new Map());
  /** 索引来自哪个组织 —— 换过组织就不能再留（那批密文是另一把密钥加密的，解出来是乱码）。 */
  const rawDetailsOrgRef = useRef('');
  const rememberRawDetails = useCallback((ctx: SecretsContext, rows: RawSecretDetail[]) => {
    const index = new Map<string, RawSecretDetail>();
    for (const row of rows) if (row?.id) index.set(row.id, row);
    rawDetailsRef.current = index;
    rawDetailsOrgRef.current = ctx.organizationId;
  }, []);
  /**
   * 从缓存读含值密文建索引。⚠️「没读到」（`null`）时**保留旧索引**（那份密文还能用，判定靠
   * `revisionDate`）—— 清掉等于把点击全部退回网络；只有换过组织才允许丢。
   */
  const warmRawDetails = useCallback(
    async (ctx: SecretsContext): Promise<void> => {
      const cacheKey = offlineCacheKeyRef.current;
      if (!cacheKey) return;
      const rows = await loadOfflineSecretDetails(ctx, cacheKey);
      if (!rows) {
        if (rawDetailsOrgRef.current !== ctx.organizationId) rememberRawDetails(ctx, []);
        return;
      }
      rememberRawDetails(ctx, rows);
    },
    [rememberRawDetails]
  );
  /** 刚写过的那一条（`id:revisionDate` → 详情）：刚写完点开要立刻看到，而内存索引里那份密文要下次刷新才回吐。 */
  const writtenDetailsRef = useRef<Map<string, SecretDetail>>(new Map());
  /** 标签就地更新（写成功后的补丁；候选清单只加不减 —— 用过的标签留着）。 */
  const applyTagLocally = useCallback((id: string, tag: string) => {
    invalidatePendingRefreshes();
    localMutationRef.current = true;
    const next = tag.trim();
    const map = { ...tagsRef.current };
    if (next) map[id] = next;
    else delete map[id];
    tagsRef.current = map;
    setTagsBySecretId(map);
    if (!next) return;
    setAllTags((current) =>
      current.includes(next) ? current : [...current, next].sort((a, b) => a.localeCompare(b))
    );
  }, [invalidatePendingRefreshes]);
  /**
   * 写成功后**就地打补丁**：列表立刻反映这次改动（服务端已确认，不必等随后的整页刷新）。
   * 那次刷新降级为**校准** —— 标签候选、`revisionDate`、离线快照仍由它照旧维护。
   */
  const applySecretWrite = useCallback((detail: SecretDetail) => {
    invalidatePendingRefreshes();
    localMutationRef.current = true;
    setLiveSecrets((current) => {
      const summary: SecretSummary = {
        id: detail.id,
        name: detail.name,
        projectIds: detail.projectIds,
        creationDate: detail.creationDate,
        revisionDate: detail.revisionDate,
      };
      const index = current.findIndex((item) => item.id === summary.id);
      if (index < 0) return [...current, summary];
      const next = current.slice();
      next[index] = summary;
      return next;
    });
    revisionsRef.current = { ...revisionsRef.current, [detail.id]: detail.revisionDate };
    const written = writtenDetailsRef.current;
    if (written.size > 20) written.clear();
    written.set(writtenDetailKey(detail.id, detail.revisionDate), detail);
  }, [invalidatePendingRefreshes]);
  /** 软删成功后就地从列表里拿掉，并把 revision 表 / 标签映射 / 内存索引里的对应项一并清掉。 */
  const removeSecretsLocally = useCallback((ids: readonly string[]) => {
    invalidatePendingRefreshes();
    localMutationRef.current = true;
    const gone = new Set(ids);
    setLiveSecrets((current) => current.filter((item) => !gone.has(item.id)));
    const revisions = { ...revisionsRef.current };
    const tags = { ...tagsRef.current };
    for (const id of gone) {
      delete revisions[id];
      delete tags[id];
      rawDetailsRef.current.delete(id);
    }
    revisionsRef.current = revisions;
    tagsRef.current = tags;
    setTagsBySecretId(tags);
  }, [invalidatePendingRefreshes]);
  const accessToken = session?.accessToken ?? '';
  const keyMaterial = `${session?.symEncKey ?? ''}|${session?.symMacKey ?? ''}`;

  const backendUnreachable = useCallback(
    () => sharedBackendUnreachable({ hasAccessToken: !!sessionRef.current?.accessToken }),
    []
  );

  // demo 模式：数据来自静态演示集，写操作一律只读提示（不发请求、不落库）
  const demoSources = useMemo(
    () => ({
      projects: SECRETS_DEMO_PROJECTS.map(({ id, name, createdAt, revisionDate }): SecretProject => ({
        id,
        name,
        creationDate: createdAt,
        revisionDate,
      })),
      secrets: SECRETS_DEMO_SECRETS.map(({ id, name, projectIds, createdAt, revisionDate }): SecretSummary => ({
        id,
        name,
        projectIds,
        creationDate: createdAt,
        revisionDate,
      })),
      trash: SECRETS_DEMO_TRASH.map(({ id, name, projectIds, revisionDate }): TrashedSecret => ({
        id,
        name,
        projectIds,
        deletedAt: revisionDate,
      })),
    }),
    []
  );

  // demo 的回收站详情同样按选中项从演示集里取
  const demoTrashDetail = useMemo((): TrashedSecretDetail | null => {
    const found = SECRETS_DEMO_TRASH.find((item) => item.id === trashDetailId);
    if (!found) return null;
    return {
      id: found.id,
      name: found.name,
      value: found.value,
      note: found.note,
      projectIds: found.projectIds,
      deletedAt: found.revisionDate,
    };
  }, [trashDetailId]);

  /** 离线状态要同步写 ref：同一轮里后面的回调（如 `loadDetail`）也得立刻看到新值。 */
  const setOfflineState = useCallback((value: boolean) => {
    offlineRef.current = value;
    setOffline(value);
  }, []);

  /** 本页面生命周期内是否已铺过底 —— 只铺一次：之后的刷新手里已有更新的数据，不能被旧快照盖回。 */
  const snapshotSeededRef = useRef(false);

  /**
   * 取某条机密的详情（列表里根本没有 value / note，所以详情得单独取）。
   *
   * 三级，**顺序不能改** —— 取数落在同一帧内是「点开 / 切换没有中间帧」的唯一条件：
   * ① 内存索引里的含值密文（只解密）；② 本地快照（读一次 IndexedDB）；③ 网络 `get-by-ids`。
   * 三级都要求 `revisionDate` 与列表一致：编辑会推进它，而 `refresh` 先刷列表再取详情 ⇒
   * 刚改过的条目不会命中旧密文。
   * ⚠️ 加载态只能放在 ③：提到函数开头会给 ①② 也画出一帧「加载中」。
   */
  const loadDetail = useCallback(
    async (ctx: SecretsContext, id: string, showSpinner = true): Promise<void> => {
      try {
        const revision = revisionsRef.current[id];
        // ⓪ 刚写过的那一条：同步命中 ⇒ 连一帧中间态都不会有
        const written = revision ? writtenDetailsRef.current.get(writtenDetailKey(id, revision)) : undefined;
        if (written) {
          setLiveDetail(written);
          return;
        }
        const raw = revision ? rawDetailsRef.current.get(id) : undefined;
        if (raw && raw.revisionDate === revision) {
          setLiveDetail(await decryptSecretDetail(raw, ctx));
          return;
        }
        const cacheKey = offlineCacheKeyRef.current;
        const local = cacheKey ? await getOfflineSecretDetail(ctx, cacheKey, id) : null;
        // 离线时快照就是全部内容；在线时要求它与列表同一版
        if (local && (offlineRef.current || local.revisionDate === revision)) {
          setLiveDetail(local);
          return;
        }
        if (offlineRef.current) {
          setLiveDetail(null);
          onNotify('error', t('txt_sm_offline_content_unavailable'));
          return;
        }
        if (showSpinner) setSelectedSecretLoading(true);
        const details = await getSecretsByIds(fetcherRef.current, ctx, [id]);
        setLiveDetail(details[0] ?? null);
      } catch (err) {
        setLiveDetail(null);
        onNotify('error', messageOf(err));
      } finally {
        if (showSpinner) setSelectedSecretLoading(false);
      }
    },
    [onNotify]
  );

  /**
   * 用本地快照重建整套数据。`provisional` = 首屏铺底（网络仍在后台对账 ⇒ **不置离线态**）；
   * 省略 = 离线兜底（整页离线只读）。
   * ⚠️ 组织密钥从缓存里的**包裹**解出（用户密钥加密）；拿不到（没缓存 / 换过账号或主密码）
   * 就返回 `false`，让调用方把真实的联网错误透给用户。
   */
  const applyOfflineSnapshot = useCallback(
    async (currentSession: SessionState, options?: { provisional?: boolean }): Promise<boolean> => {
      const cacheKey = offlineCacheKeyRef.current;
      if (!cacheKey) return false;
      try {
        const nextContext = await ensureOfflineSecretsContext(currentSession, cacheKey);
        if (!nextContext) return false;
        const listed = await loadOfflineSecrets(nextContext, cacheKey);
        if (!listed) return false;
        // 先翻状态再取详情：`loadDetail` 据此走快照分支
        if (!options?.provisional) setOfflineState(true);
        setContext(nextContext);
        setLiveSecrets(listed.secrets);
        rememberRevisions(listed.secrets);
        void warmRawDetails(nextContext);
        setLiveProjects(listed.projects);
        // 标签与列表分开缓存（官方载荷里没有它），离线时同样要能分组
        const tags = await loadOfflineSecretTags(nextContext, cacheKey);
        setTagsBySecretId(tags.tagsBySecretId);
        setAllTags(tags.allTags);
        // 回收站列表也从缓存铺上（避免先看到空态）
        const cachedTrash = await loadOfflineTrash(nextContext, cacheKey);
        if (cachedTrash) {
          setLiveTrash(cachedTrash);
          trashLoadedRef.current = true;
          setTrashLoaded(true);
        }
        const selected = selectedIdRef.current;
        if (selected) await loadDetail(nextContext, selected, false);
        return true;
      } catch {
        return false;
      }
    },
    [loadDetail, setOfflineState, rememberRevisions, warmRawDetails]
  );

  /**
   * 重新取数。`null` = 成功；返回文案表示失败 —— 是否给反馈由调用点决定
   * （自动加载 / 实时推送不弹，手动「同步」才弹）。
   *
   * `skipTags` / `skipTrash` = 写操作之后的**轻量校准**：标签已由就地补丁维护、回收站的离线副本
   * 晚一步更新（在线打开回收站页时有自己的请求）⇒ 一次写完之后只剩「列表 + 续写快照」。
   *
   * ⚠️ 并发调用只让最新一次落地：首屏响应常比用户刚做的写入还旧。
   */
  const refresh = useCallback(async (options?: { skipTags?: boolean; skipTrash?: boolean }): Promise<string | null> => {
    const current = sessionRef.current;
    if (demoMode || !current) return null;
    const seq = refreshGate.open();
    /** 已经被更新的刷新（或写操作）超越：这次的响应一律不落地。 */
    const superseded = () => !refreshGate.isCurrent(seq);
    pendingRefreshes.begin();
    setLoading(true);
    setError('');
    try {
      // 首屏先用本地快照画上（一次 IndexedDB 读 + 解密，不等网络），网络在后台对账。
      // ⚠️ 只铺一次且**尝试即置位**：若等成功才置位，首屏无快照的会话（全新浏览器）
      // 会在写后校准刷新里被旧快照盖回刚写的列表 / 标签。放在 try 内 ⇒ 异常也能在 finally 收尾。
      if (!snapshotSeededRef.current) {
        snapshotSeededRef.current = true;
        await applyOfflineSnapshot(current, { provisional: true });
      }
      // 后端不可达（含浏览器自报离线）⇒ 不白等两个必然失败的请求
      if (backendUnreachable()) {
        if (superseded()) return null;
        if (!localMutationRef.current && (await applyOfflineSnapshot(current))) return null;
        const offlineMessage = t('txt_offline_unavailable');
        if (!superseded()) setError(offlineMessage);
        return offlineMessage;
      }
      const nextContext = await resolveSecretsContext(fetcherRef.current, current);
      // 标签与列表并行取（多一次请求，换来分组与候选；失败不影响主流程）。
      // 写后校准（`skipTags`）不取：标签已由就地补丁维护。
      const [listed, tags] = await Promise.all([
        listSecrets(fetcherRef.current, nextContext),
        options?.skipTags ? Promise.resolve(null) : listSecretTags(fetcherRef.current, nextContext).catch(() => null),
      ]);
      // ⭐ 过期响应在这里就停：列表 / 标签 / 候选一起丢弃，不能只丢一半。
      if (superseded()) return null;
      setOfflineState(false);
      setContext(nextContext);
      setLiveSecrets(listed.secrets);
      // 同步记下新版 `revisionDate`：本轮稍后的 `loadDetail` 要据此判断快照能不能用
      rememberRevisions(listed.secrets);
      setLiveProjects(listed.projects);
      // 取失败时**保留上一次的**标签：宁可分组稍旧，也不要凭空把分组抹掉（类似快照的「宁旧勿空」）。
      if (tags) {
        setTagsBySecretId(tags.tagsBySecretId);
        setAllTags(tags.allTags);
      }
      // 后台补快照：签名没变时它一次请求都不发；变了也只取变更的那几条密文
      // （见 `refreshSecretsOfflineSnapshot`）。`null` = 这次没取到标签 ⇒ 保留缓存里的旧标签，别抹掉
      void refreshSecretsOfflineSnapshot(
        fetcherRef.current,
        nextContext,
        offlineCacheKeyRef.current,
        listed.raw,
        tags?.raw ?? null,
        { skipTrash: options?.skipTrash }
      ).then((secrets) => {
        // 快照交回的那批密文直接建索引（省掉再读一遍 IndexedDB）；没交回时回退读盘
        if (secrets) rememberRawDetails(nextContext, secrets);
        else void warmRawDetails(nextContext);
      });
      // ⚠️ 选中的那条也得重取：列表里没有 value / note，而且项目 / 备注改完不重取的话，
      // 详情会一直停在旧值（要再点一次条目才更新）。静默刷新，别把面板闪成「加载中」。
      const selected = selectedIdRef.current;
      if (selected && listed.secrets.some((secret) => secret.id === selected)) {
        await loadDetail(nextContext, selected, false);
      }
      return null;
    } catch (err) {
      // 请求发出后才断网 ⇒ 回落缓存；真的没有快照才把错误透给用户
      // （连不上时 `authedFetch` 已经换成本地化的离线文案，不用在这儿再判一次）
      if (superseded()) return null;
      // 已有更新的本地补丁 ⇒ 不用旧快照盖回
      if (!localMutationRef.current && (await applyOfflineSnapshot(current))) return null;
      const message = messageOf(err);
      if (!superseded()) setError(message);
      return message;
    } finally {
      if (pendingRefreshes.end()) setLoading(false);
    }
  }, [demoMode, loadDetail, applyOfflineSnapshot, setOfflineState, backendUnreachable, rememberRevisions, warmRawDetails, rememberRawDetails, refreshGate, pendingRefreshes]);

  useEffect(() => {
    void refresh();
  }, [refresh, accessToken, keyMaterial]);

  // 网络变化：恢复 ⇒ 切回在线数据（离线时页面上挂的是旧快照）；断开 ⇒ 立即转离线只读。
  // ⚠️ 断开必须马上置位：否则 `offline` 仍是 false，点开详情 / 回收站条目会去撞必然失败的请求。
  useEffect(
    () =>
      subscribeNetworkStatus((status) => {
        if (status === 'online') void refresh();
        else setOfflineState(true);
      }),
    [refresh, setOfflineState]
  );

  // 别人（CLI / 其它设备）改了机密与项目 ⇒ 整页刷新（列表、项目与选中项详情）。
  // 自己那次由 `App.tsx` 按标签页标识挡掉。
  useEffect(
    () =>
      onSecretsManagerChange((kind) => {
        if (kind === 'machine-accounts') return;
        // 集合变更不影响标签映射（改标签 / 恢复回收站会推 `secrets-tags`）⇒ 省掉一次
        // O(条目数) 的标签请求与整批解密；`secrets-tags` 走完整刷新。
        void refresh(kind === 'secrets' ? { skipTags: true } : undefined);
      }),
    [refresh]
  );

  /** 「同步」按钮：只在手动点击时给反馈（挂载加载与实时推送的刷新不弹）。 */
  const syncNow = useCallback(async (): Promise<void> => {
    if (offlineRef.current) {
      onNotify('error', t('txt_sm_offline_readonly'));
      return;
    }
    const failure = await refresh();
    if (failure) onNotify('error', failure);
    else onNotify('success', t('txt_secrets_synced'));
  }, [refresh, onNotify]);

  const projects = demoMode ? demoSources.projects : liveProjects;
  const secrets = demoMode ? demoSources.secrets : liveSecrets;
  const trash = demoMode ? demoSources.trash : liveTrash;
  // 演示集里没有标签概念 ⇒ 演示下两组都空（分组退化成扁平列表）
  const tags = demoMode ? {} : tagsBySecretId;
  const tagOptions = demoMode ? [] : allTags;
  tagsRef.current = tags;

  // 选中的机密可能已经不在列表里（被删 / 换了筛选），清掉避免显示幽灵详情
  useEffect(() => {
    if (selectedId && !secrets.some((secret) => secret.id === selectedId)) {
      setSelectedId(null);
      setLiveDetail(null);
    }
  }, [secrets, selectedId]);

  // demo 的详情直接取自演示集（那里本来就存着明文值）
  const demoDetail = useMemo((): SecretDetail | null => {
    const found = SECRETS_DEMO_SECRETS.find((secret) => secret.id === selectedId);
    if (!found) return null;
    return {
      id: found.id,
      name: found.name,
      projectIds: found.projectIds,
      creationDate: found.createdAt,
      revisionDate: found.revisionDate,
      value: found.value,
      note: found.note,
    };
  }, [selectedId]);

  const selectedSecret = demoMode ? demoDetail : liveDetail;
  /** 组织密钥就绪（未解锁 / 还没拿到上下文时为 false）：写入口据此置灰。 */
  const ready = demoMode || !!context;

  const selectSecret = useCallback(
    (id: string) => {
      setSelectedId(id);
      if (demoMode) return;
      const current = context;
      if (!current) return;
      void loadDetail(current, id);
    },
    [context, demoMode, loadDetail]
  );

  /**
   * 统一的操作包装（成功提示 / 刷新 / 失败透出文案见 `useActionRunner`）。
   * 这里只多一层：把已就绪的组织上下文交给调用方。
   * 校准分两条：默认**轻量**（就地补丁已维护标签与回收站）；会改变「按标签分组」的动作
   * （恢复回收站条目）用完整的。
   */
  const calibrate = useCallback(() => refresh({ skipTags: true, skipTrash: true }), [refresh]);
  const run = useActionRunner({ onNotify, demoMode, reload: calibrate });
  const runWithTags = useActionRunner({ onNotify, demoMode, reload: refresh });

  /**
   * 标签只在**真的变了**时才发请求（避免每次编辑都白写一次），空串 = 清除。
   * 两端 trim：服务端不归一化，但手滑多一个空格会凭空多出一个分组。
   */
  const saveTagIfChanged = useCallback(
    async (ctx: SecretsContext, id: string, tag: string): Promise<void> => {
      const next = tag.trim();
      const current = tagsRef.current[id] ?? '';
      if (next === current) return;
      await saveSecretTag(fetcherRef.current, ctx, id, next === '' ? null : next);
    },
    []
  );
  const runAction = useCallback(
    async (
      kind: WriteKind,
      action: (ctx: SecretsContext) => Promise<unknown>,
      successText: string,
      /** 恢复回收站条目会连标签一起变（条目回到带标签的分组）⇒ 校准要完整跑一次 */
      options?: { withTags?: boolean }
    ): Promise<boolean> => {
      // 离线只读：写操作在本地拦下（按钮保留，反馈走既有 toast 机制，与密码库同一口径）
      if (offlineRef.current) {
        onNotify('error', t('txt_sm_offline_readonly'));
        return false;
      }
      const current = context;
      // 还没有组织上下文 ⇒ 静默返回（不是失败，不该弹错误）；但也没写进去，调用方不能当成功
      if (!current) return false;
      // 同类操作在途 ⇒ 丢弃（重复点击 / 连按 Enter 的第二次，不弹错误）
      const result = await writeGates.gate(kind).run(async () => {
        setPendingWrites((count) => count + 1);
        try {
          return await (options?.withTags ? runWithTags : run)(() => action(current), successText);
        } finally {
          setPendingWrites((count) => count - 1);
        }
      });
      return result ?? false;
    },
    [context, run, runWithTags, onNotify, writeGates]
  );

  return {
    ready,
    busy,
    loading: demoMode ? false : loading,
    error: demoMode ? '' : error,
    offline: demoMode ? false : offline,
    /** 机密 id → 标签明文（列表分组与详情显示）。 */
    tags,
    /** 已用过的标签（编辑器候选；不随当前筛选变化）。 */
    tagOptions,
    projects,
    secrets,
    selectedSecret,
    selectedSecretLoading: demoMode ? false : selectedSecretLoading,
    trash,
    trashDetail: demoMode ? demoTrashDetail : liveTrashDetail,
    trashLoading: demoMode ? false : trashLoading,
    trashLoaded: demoMode ? true : trashLoaded,
    onSelectSecret: selectSecret,
    onClearSelection: useCallback(() => {
      setSelectedId(null);
      setLiveDetail(null);
    }, []),
    onRefresh: syncNow,
    onSetSecretsProjects: (assignments) =>
      runAction('secret', async (ctx) => {
        // 用响应回填：每次 PUT 都会推进 `revision_date`，只改 `projectIds` 会把列表项留在旧版本上
        for (const detail of await setSecretsProjects(fetcherRef.current, ctx, assignments)) {
          applySecretWrite(detail);
        }
      }, t('txt_saved')),
    onCreateProject: (name) =>
      runAction('project', (ctx) => createSecretProject(fetcherRef.current, ctx, name), t('txt_saved')),
    onRenameProject: (id, name) =>
      runAction('project', (ctx) => updateSecretProject(fetcherRef.current, ctx, id, name), t('txt_saved')),
    onDeleteProject: (id) =>
      runAction('project', (ctx) => deleteSecretProjects(fetcherRef.current, ctx, [id]), t('txt_deleted')),
    onCreateSecret: (input, tag) =>
      runAction('secret', async (ctx) => {
        const created = await createSecret(fetcherRef.current, ctx, input);
        // 服务端已确认 ⇒ 先补列表：标签写失败也不该让这条在列表里缺席
        applySecretWrite(created);
        try {
          await saveTagIfChanged(ctx, created.id, tag);
        } catch (err) {
          // 机密已经落地 ⇒ 这里**不能**让整次保存失败（表单会保留，再点一次就是第二条）。
          // 只提示（warning，区别于随后的「已保存」）；`tagsRef` 未改 ⇒ 下次保存照样重试。
          onNotify('warning', `${t('txt_sm_tag')}: ${messageOf(err)}`);
          return;
        }
        applyTagLocally(created.id, tag);
      }, t('txt_saved')),
    onUpdateSecret: (id, input, tag, contentChanged) =>
      runAction('secret', async (ctx) => {
        // 标签先写：它失败时内容还没动，表单重试不会拿旧 `revisionDate` 去撞 400
        await saveTagIfChanged(ctx, id, tag);
        applyTagLocally(id, tag);
        // 只有内容真的变了才发官方 PUT（见 props 上的说明）
        if (contentChanged) applySecretWrite(await updateSecret(fetcherRef.current, ctx, id, input));
      }, t('txt_saved')),
    onDeleteSecret: (id) =>
      runAction('secret', async (ctx) => {
        await deleteSecrets(fetcherRef.current, ctx, [id]);
        removeSecretsLocally([id]);
        setSelectedId(null);
        setLiveDetail(null);
      }, t('txt_deleted')),
    onDeleteSecrets: (ids) =>
      runAction('secret', async (ctx) => {
        await deleteSecrets(fetcherRef.current, ctx, ids);
        removeSecretsLocally(ids);
        setSelectedId(null);
        setLiveDetail(null);
      }, t('txt_deleted')),
    onLoadTrash: useCallback(async () => {
      if (demoMode) return;
      const current = context;
      if (!current) return;
      setTrashLoading(true);
      try {
        if (offlineRef.current || browserReportsOffline()) {
          const cached = await loadOfflineTrash(current, offlineCacheKeyRef.current);
          if (cached) setLiveTrash(cached);
          return;
        }
        // 在线也先铺缓存（已有内容时不再铺，避免把新结果盖回旧快照）
        if (!trashLoadedRef.current) {
          const cached = await loadOfflineTrash(current, offlineCacheKeyRef.current);
          if (cached) setLiveTrash(cached);
        }
        const listed = await listTrashedSecrets(fetcherRef.current, current);
        setLiveTrash(listed.items);
        // 后台把列表与内容补进离线快照（不 `await`）：离线时也能列出来并看到内容
        void prefetchTrashedSecretDetails(fetcherRef.current, current, listed.raw, offlineCacheKeyRef.current);
      } catch (err) {
        onNotify('error', messageOf(err));
      } finally {
        setTrashLoading(false);
        trashLoadedRef.current = true;
        setTrashLoaded(true);
      }
    }, [context, demoMode, onNotify]),
    onSelectTrash: useCallback(
      (id: string) => {
        setTrashDetailId(id);
        setLiveTrashDetail(null);
        if (demoMode) return;
        const current = context;
        if (!current) return;
        // 与列表同一判据（`browserReportsOffline`）：离线事件可能还没传到，别为此去撞必然失败的请求
        if (offlineRef.current || browserReportsOffline()) {
          // 离线时回收站只有「在线看过 / 面板预热过」的那几条有密文
          void getOfflineTrashedSecretDetail(current, offlineCacheKeyRef.current, id)
            .then((detail) => {
              setLiveTrashDetail(detail);
              if (!detail) onNotify('error', t('txt_sm_offline_content_unavailable'));
            })
            .catch(() => setLiveTrashDetail(null));
          return;
        }
        void getTrashedSecret(fetcherRef.current, current, id, offlineCacheKeyRef.current)
          .then((detail) => setLiveTrashDetail(detail))
          .catch((err) => {
            setLiveTrashDetail(null);
            onNotify('error', messageOf(err));
          });
      },
      [context, demoMode, onNotify]
    ),
    onRestoreTrash: (ids) =>
      runAction('trash', async (ctx) => {
        await restoreTrashedSecrets(fetcherRef.current, ctx, ids);
        const listed = await listTrashedSecrets(fetcherRef.current, ctx);
        setLiveTrash(listed.items);
        // 名单变了 ⇒ 同步进快照，否则离线时还会列着已经恢复的条目
        void cacheTrashedSecretList(listed.raw, offlineCacheKeyRef.current);
      }, t('txt_restored'), { withTags: true }),
    onPurgeTrash: (ids) =>
      runAction('trash', async (ctx) => {
        await purgeTrashedSecrets(fetcherRef.current, ctx, ids);
        const listed = await listTrashedSecrets(fetcherRef.current, ctx);
        setLiveTrash(listed.items);
        void cacheTrashedSecretList(listed.raw, offlineCacheKeyRef.current);
      }, t('txt_deleted')),
  };
}
