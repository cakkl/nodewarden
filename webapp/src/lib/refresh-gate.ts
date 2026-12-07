/**
 * 「只允许最新一次的结果落地」的序号闸门。
 *
 * 场景：列表可用本地快照先铺上（按钮立刻就点得动），而首屏那次网络请求往往还在途；
 * 用户此刻新建 / 编辑并写成功，就地补丁已进列表与标签映射。那次**更旧**的请求若随后落地，
 * 会把补丁整份覆盖 —— 表现就是「刚写的标签过一会儿不见了」。
 *
 * 用法：发起取数时 `open()` 拿代号，`await` 回来先问 `isCurrent(token)`；写成功后 `invalidate()`。
 */
export interface RefreshGate {
  /** 开一次新的取数，返回它的代号（同时作废此前所有在途的）。 */
  open(): number;
  /** 该代号是否仍是最新的（不是 ⇒ 结果必须整份丢弃）。 */
  isCurrent(token: number): boolean;
  /** 让所有在途取数作废（写操作落地后调用）。 */
  invalidate(): void;
}

export function createRefreshGate(): RefreshGate {
  let seq = 0;
  return {
    open: () => (seq += 1),
    isCurrent: (token) => token === seq,
    invalidate: () => {
      seq += 1;
    },
  };
}

/**
 * 在途计数：多个刷新可以并行，`loading` 只在最后一个结束时关（`end()` 归零时返回 true）。
 * 直接 `setLoading(false)` 会被先完成者提前关，界面在其余请求还在飞时就恢复了可点状态。
 */
export interface PendingCounter {
  begin(): void;
  /** 返回「是否应清理加载态」—— 只有归零时才为真。 */
  end(): boolean;
  readonly active: number;
}

export function createPendingCounter(): PendingCounter {
  let active = 0;
  return {
    begin: () => {
      active += 1;
    },
    end: () => {
      active -= 1;
      return active <= 0;
    },
    get active() {
      return active;
    },
  };
}
