import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpDown,
  Check,
  Gauge,
  Globe,
  Loader2,
  Pin,
  RefreshCw,
  Search,
  Star,
  Wand2,
} from 'lucide-react';
import type { NodeSortMode, ProxiesPayload, RuntimeState } from '@shared/types';

interface ProxiesPageProps {
  state: RuntimeState;
  proxies: ProxiesPayload | null;
  autoSelectingBest: boolean;
  favoriteNodes: string[];
  groupOrder: string[];
  nodeSortMode: NodeSortMode;
  onSelectProxy: (groupName: string, proxyName: string) => Promise<void>;
  onAutoSelectBest: (groupName?: string, targetNodes?: string[]) => Promise<void>;
  onNodeDelayUpdated: (nodeName: string, delay: number) => void;
  onToggleFavorite: (nodeName: string) => Promise<void>;
  onUpdateGroupOrder: (nextOrder: string[]) => Promise<void>;
  onChangeNodeSort: (mode: NodeSortMode) => Promise<void>;
  onRefreshProxies: () => Promise<void>;
  onNotify: (type: 'success' | 'error' | 'info', text: string) => void;
}

function delayBadge(delay?: number): { text: string; cls: string } {
  if (delay === undefined) {
    return {
      text: '测速',
      cls: 'text-neutral-500 bg-neutral-100 dark:bg-white/[0.06] dark:text-neutral-400',
    };
  }
  if (delay < 0) {
    return {
      text: '超时',
      cls: 'text-rose-600 bg-rose-500/10 dark:text-rose-400',
    };
  }
  if (delay < 200) {
    return {
      text: `${delay} ms`,
      cls: 'text-[#10a37f] bg-[#10a37f]/12',
    };
  }
  if (delay < 450) {
    return {
      text: `${delay} ms`,
      cls: 'text-amber-600 bg-amber-500/12 dark:text-amber-400',
    };
  }
  return {
    text: `${delay} ms`,
    cls: 'text-rose-600 bg-rose-500/10 dark:text-rose-400',
  };
}

const REGION_DEFS: Array<{ id: string; label: string; regex: RegExp }> = [
  { id: 'HK', label: '香港', regex: /香港|HK|Hong\s*Kong|🇭🇰/i },
  { id: 'TW', label: '台湾', regex: /台湾|台灣|TW|Taiwan|台北|新北|🇹🇼/i },
  { id: 'JP', label: '日本', regex: /日本|JP|Japan|东京|東京|大阪|🇯🇵/i },
  { id: 'SG', label: '新加坡', regex: /新加坡|狮城|獅城|SG|Singapore|🇸🇬/i },
  { id: 'US', label: '美国', regex: /美国|美國|\bUS\b|USA|United\s*States|洛杉矶|硅谷|圣何塞|西雅图|纽约|芝加哥|达拉斯|🇺🇸/i },
  { id: 'KR', label: '韩国', regex: /韩国|韓國|KR|Korea|首尔|🇰🇷/i },
  { id: 'UK', label: '英国', regex: /英国|英國|\bUK\b|Britain|London|伦敦|🇬🇧/i },
  { id: 'EU', label: '欧洲', regex: /德国|德國|\bDE\b|法国|法國|\bFR\b|荷兰|荷蘭|\bNL\b|瑞士|欧洲|波兰|意大利|瑞典|芬兰|Germany|France|Netherlands|Frankfurt|🇩🇪|🇫🇷|🇳🇱/i },
  { id: 'OTHER', label: '其它地区', regex: /加拿大|澳洲|澳大利亚|印度|土耳其|俄罗斯|阿根廷|巴西|越南|泰国|马来西亚|菲律宾|Canada|Australia|India|Turkey|Russia|Brazil|🇨🇦|🇦🇺|🇮🇳|🇹🇷|🇷🇺/i },
];

export const ProxiesPage: React.FC<ProxiesPageProps> = ({
  state,
  proxies,
  autoSelectingBest,
  favoriteNodes,
  groupOrder,
  nodeSortMode,
  onSelectProxy,
  onAutoSelectBest,
  onNodeDelayUpdated,
  onToggleFavorite,
  onUpdateGroupOrder,
  onChangeNodeSort,
  onRefreshProxies,
  onNotify,
}) => {
  const [selectedGroupName, setSelectedGroupName] = useState<string>('');
  const [testingGroup, setTestingGroup] = useState(false);
  const [testingNodes, setTestingNodes] = useState<Set<string>>(() => new Set());
  const [switchingNode, setSwitchingNode] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [regionFilter, setRegionFilter] = useState<string>('ALL');
  const [delayOrderSnapshot, setDelayOrderSnapshot] = useState<string[]>([]);
  const [sortEpoch, setSortEpoch] = useState(0);

  const favSet = useMemo(() => new Set(favoriteNodes), [favoriteNodes]);

  // Apply user-saved strategy group order cleanly
  const groups = useMemo(() => {
    const raw = proxies?.groups || [];
    if (groupOrder.length === 0) return raw;
    const orderMap = new Map(groupOrder.map((name, idx) => [name, idx]));
    return [...raw].sort((a, b) => {
      const ia = orderMap.has(a.name) ? orderMap.get(a.name)! : 9999;
      const ib = orderMap.has(b.name) ? orderMap.get(b.name)! : 9999;
      if (ia !== ib) return ia - ib;
      return 0;
    });
  }, [proxies?.groups, groupOrder]);

  const activeNode = proxies?.activeNode || state.activeNode;

  useEffect(() => {
    if (groups.length === 0) return;
    if (!selectedGroupName || !groups.some((g) => g.name === selectedGroupName)) {
      const preferred =
        (activeNode?.groupName && groups.find((g) => g.name === activeNode.groupName)?.name) ||
        groups[0].name;
      setSelectedGroupName(preferred);
    }
  }, [groups, selectedGroupName, activeNode?.groupName]);

  const activeGroup = groups.find((g) => g.name === selectedGroupName) || groups[0];
  const activeGroupIndex = activeGroup
    ? groups.findIndex((g) => g.name === activeGroup.name)
    : -1;

  // Move active group left / right / pin to front
  const moveActiveGroup = async (direction: 'left' | 'right' | 'top') => {
    if (!activeGroup || activeGroupIndex < 0) return;
    const names = groups.map((g) => g.name);
    if (direction === 'top') {
      if (activeGroupIndex === 0) return;
      names.splice(activeGroupIndex, 1);
      names.unshift(activeGroup.name);
    } else if (direction === 'left') {
      if (activeGroupIndex === 0) return;
      [names[activeGroupIndex - 1], names[activeGroupIndex]] = [
        names[activeGroupIndex],
        names[activeGroupIndex - 1],
      ];
    } else {
      if (activeGroupIndex >= names.length - 1) return;
      [names[activeGroupIndex + 1], names[activeGroupIndex]] = [
        names[activeGroupIndex],
        names[activeGroupIndex + 1],
      ];
    }
    await onUpdateGroupOrder(names);
  };

  // Auto-detect regions present in the active group
  const availableRegions = useMemo(() => {
    if (!activeGroup) return [];
    return REGION_DEFS.map((r) => ({
      ...r,
      count: activeGroup.all.filter((name) => r.regex.test(name)).length,
    })).filter((r) => r.count > 0);
  }, [activeGroup]);

  useEffect(() => {
    if (
      regionFilter !== 'ALL' &&
      !availableRegions.some((r) => r.id === regionFilter)
    ) {
      setRegionFilter('ALL');
    }
  }, [availableRegions, regionFilter]);

  // Capture a stable delay-sorted order ONLY when group/region/sort mode/sortEpoch changes
  // (NOT on every single-node delay update!), so cards never teleport under the user's cursor.
  useEffect(() => {
    if (!activeGroup || nodeSortMode !== 'delay') {
      setDelayOrderSnapshot([]);
      return;
    }
    const nodesMap = proxies?.nodes || {};
    const indexMap = new Map(activeGroup.all.map((n, i) => [n, i]));
    const rank = (d?: number) => {
      if (d !== undefined && d > 0) return d;
      if (d === undefined) return 100000;
      return 200000;
    };
    const sorted = [...activeGroup.all].sort((a, b) => {
      const diff = rank(nodesMap[a]?.delay) - rank(nodesMap[b]?.delay);
      if (diff !== 0) return diff;
      return (indexMap.get(a) ?? 0) - (indexMap.get(b) ?? 0);
    });
    setDelayOrderSnapshot(sorted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGroup?.name, regionFilter, nodeSortMode, sortEpoch]);

  // Filtered + Sorted nodes (Favorites always pinned first; timed-out nodes remain visible!)
  const displayedNodes = useMemo(() => {
    if (!activeGroup) return [];
    const q = searchQuery.trim().toLowerCase();
    const activeRegionDef =
      regionFilter !== 'ALL'
        ? REGION_DEFS.find((r) => r.id === regionFilter) || null
        : null;

    const filtered = activeGroup.all.filter((name) => {
      if (onlyFavorites && !favSet.has(name)) return false;
      if (activeRegionDef && !activeRegionDef.regex.test(name)) return false;
      if (q && !name.toLowerCase().includes(q)) return false;
      return true;
    });

    const indexMap = new Map(activeGroup.all.map((n, i) => [n, i]));
    const delaySnapshotMap = new Map(delayOrderSnapshot.map((n, i) => [n, i]));

    return [...filtered].sort((a, b) => {
      const favA = favSet.has(a) ? 0 : 1;
      const favB = favSet.has(b) ? 0 : 1;
      if (favA !== favB) return favA - favB;

      if (nodeSortMode === 'delay' && delaySnapshotMap.size > 0) {
        const ra = delaySnapshotMap.has(a) ? delaySnapshotMap.get(a)! : 999999;
        const rb = delaySnapshotMap.has(b) ? delaySnapshotMap.get(b)! : 999999;
        if (ra !== rb) return ra - rb;
      } else if (nodeSortMode === 'name') {
        const cmp = a.localeCompare(b, 'zh-CN');
        if (cmp !== 0) return cmp;
      }

      return (indexMap.get(a) ?? 0) - (indexMap.get(b) ?? 0);
    });
  }, [
    activeGroup,
    searchQuery,
    onlyFavorites,
    regionFilter,
    favSet,
    nodeSortMode,
    delayOrderSnapshot,
  ]);

  const handleSelectNode = async (groupName: string, nodeName: string) => {
    if (switchingNode) return;
    setSwitchingNode(nodeName);
    try {
      await onSelectProxy(groupName, nodeName);
    } finally {
      setSwitchingNode(null);
    }
  };

  const isFiltered = Boolean(
    regionFilter !== 'ALL' || onlyFavorites || searchQuery.trim().length > 0
  );

  const handleTestAll = async () => {
    if (!activeGroup || testingGroup) return;
    setTestingGroup(true);
    try {
      const scopeNodes = isFiltered ? displayedNodes : undefined;
      const res = await window.clashi.testGroupDelays(activeGroup.name, scopeNodes);
      if (!res.ok) {
        onNotify('error', res.error || '测速失败');
      } else {
        await onRefreshProxies();
        setSortEpoch((n) => n + 1);
        onNotify(
          'success',
          isFiltered
            ? `已测速当前筛选的 ${displayedNodes.length} 个节点`
            : `「${activeGroup.name}」测速完成`
        );
      }
    } finally {
      setTestingGroup(false);
    }
  };

  const handleTestOne = async (e: React.MouseEvent, nodeName: string) => {
    e.preventDefault();
    e.stopPropagation();
    if (testingNodes.has(nodeName)) return;
    setTestingNodes((prev) => {
      const next = new Set(prev);
      next.add(nodeName);
      return next;
    });
    try {
      const res = await window.clashi.testProxyDelay(nodeName);
      if (res.ok && typeof res.data === 'number') {
        onNodeDelayUpdated(nodeName, res.data);
        onNotify(
          res.data > 0 ? 'success' : 'error',
          res.data > 0 ? `${nodeName} · ${res.data} ms` : `${nodeName} · 连接超时`
        );
      } else {
        await onRefreshProxies();
      }
    } finally {
      setTestingNodes((prev) => {
        const next = new Set(prev);
        next.delete(nodeName);
        return next;
      });
    }
  };

  if (!state.coreRunning) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-8 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-neutral-200 bg-neutral-50 text-neutral-400 dark:border-white/[0.08] dark:bg-[#1d1d21]">
          <Globe className="h-5 w-5" />
        </div>
        <h2 className="mt-4 text-sm font-semibold text-neutral-900 dark:text-neutral-100">
          代理尚未开启
        </h2>
        <p className="mt-1 max-w-xs text-xs text-neutral-500 dark:text-neutral-400">
          请先在「概览」点击一键开启系统代理，随后即可查看、收藏、排序和切换节点。
        </p>
      </div>
    );
  }

  const sortOptions: Array<{ id: NodeSortMode; label: string }> = [
    { id: 'default', label: '默认' },
    { id: 'delay', label: '延迟' },
    { id: 'name', label: '名称' },
  ];

  const groupFavCount = activeGroup
    ? activeGroup.all.filter((n) => favSet.has(n)).length
    : 0;

  return (
    <div className="flex h-full flex-col px-6 py-5">
      {/* Sticky Selected Node Summary Bar */}
      {activeGroup && (
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-neutral-200/90 bg-neutral-50/80 px-4 py-3 dark:border-white/[0.08] dark:bg-[#1d1d21]">
          <div className="flex min-w-0 items-center gap-2.5 text-xs">
            <span className="h-2 w-2 shrink-0 rounded-full bg-[#10a37f]" />
            <span className="shrink-0 text-neutral-500 dark:text-neutral-400">当前选中</span>
            <span className="truncate font-semibold text-neutral-950 dark:text-white">
              {activeGroup.now}
            </span>
            {activeGroup.resolvedNow && activeGroup.resolvedNow !== activeGroup.now && (
              <span className="flex items-center gap-1 text-neutral-500 dark:text-neutral-400">
                <ArrowRight className="h-3 w-3" />
                <span className="truncate text-neutral-800 dark:text-neutral-200">
                  {activeGroup.resolvedNow}
                </span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => void onRefreshProxies()}
              className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-3 py-1 text-xs font-medium text-neutral-700 transition hover:bg-neutral-100 dark:border-white/[0.1] dark:bg-transparent dark:text-neutral-200 dark:hover:bg-white/[0.06]"
            >
              <RefreshCw className="h-3 w-3" />
              刷新
            </button>
            {activeGroup.type === 'Selector' && (
              <button
                disabled={autoSelectingBest || testingGroup}
                onClick={() =>
                  void onAutoSelectBest(
                    activeGroup.name,
                    isFiltered ? displayedNodes : undefined
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-3 py-1 text-xs font-medium text-neutral-800 transition hover:bg-neutral-100 disabled:opacity-50 dark:border-white/[0.1] dark:bg-transparent dark:text-neutral-100 dark:hover:bg-white/[0.06]"
              >
                {autoSelectingBest ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Wand2 className="h-3 w-3" />
                )}
                {autoSelectingBest ? '优选中...' : '智能优选'}
              </button>
            )}
            <button
              disabled={testingGroup}
              onClick={handleTestAll}
              className="inline-flex items-center gap-1.5 rounded-full bg-neutral-900 px-3.5 py-1 text-xs font-medium text-white transition hover:bg-neutral-800 disabled:opacity-60 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
            >
              {testingGroup ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Gauge className="h-3 w-3" />
              )}
              {testingGroup ? '测速中...' : '一键测速'}
            </button>
          </div>
        </div>
      )}

      {/* Strategy Group Tabs + Group Ordering Controls */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {groups.map((g) => {
            const active = activeGroup?.name === g.name;
            return (
              <button
                key={g.name}
                onClick={() => setSelectedGroupName(g.name)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                  active
                    ? 'bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-950'
                    : 'border border-neutral-200/80 bg-white text-neutral-600 hover:bg-neutral-100 dark:border-white/[0.08] dark:bg-[#1d1d21] dark:text-neutral-300 dark:hover:bg-white/[0.06]'
                }`}
              >
                {g.name}
                <span className="ml-1.5 font-mono text-[10px] opacity-65">{g.all.length}</span>
              </button>
            );
          })}
        </div>

        {groups.length > 1 && activeGroup && (
          <div className="flex items-center gap-1 text-[11px] text-neutral-400">
            <span className="mr-0.5 hidden sm:inline">策略排序</span>
            <button
              disabled={activeGroupIndex <= 0}
              onClick={() => void moveActiveGroup('top')}
              title="将当前策略组置顶到第一位"
              className="flex h-6 w-6 items-center justify-center rounded-md border border-neutral-200/80 bg-white text-neutral-600 transition hover:bg-neutral-100 disabled:opacity-35 dark:border-white/[0.08] dark:bg-[#1d1d21] dark:text-neutral-300 dark:hover:bg-white/[0.08]"
            >
              <Pin className="h-3 w-3" />
            </button>
            <button
              disabled={activeGroupIndex <= 0}
              onClick={() => void moveActiveGroup('left')}
              title="向左移动当前策略组"
              className="flex h-6 w-6 items-center justify-center rounded-md border border-neutral-200/80 bg-white text-neutral-600 transition hover:bg-neutral-100 disabled:opacity-35 dark:border-white/[0.08] dark:bg-[#1d1d21] dark:text-neutral-300 dark:hover:bg-white/[0.08]"
            >
              <ArrowLeft className="h-3 w-3" />
            </button>
            <button
              disabled={activeGroupIndex >= groups.length - 1}
              onClick={() => void moveActiveGroup('right')}
              title="向右移动当前策略组"
              className="flex h-6 w-6 items-center justify-center rounded-md border border-neutral-200/80 bg-white text-neutral-600 transition hover:bg-neutral-100 disabled:opacity-35 dark:border-white/[0.08] dark:bg-[#1d1d21] dark:text-neutral-300 dark:hover:bg-white/[0.08]"
            >
              <ArrowRight className="h-3 w-3" />
            </button>
          </div>
        )}
      </div>

      {/* Search + Favorites Filter + Node Sort Toolbar */}
      {activeGroup && (
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-1 items-center gap-2">
            <div className="relative max-w-xs flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索节点（如 美国 / 日本 / 新加坡）..."
                className="w-full rounded-full border border-neutral-200 bg-neutral-50 py-1 pr-3 pl-8 text-xs text-neutral-900 outline-none focus:border-neutral-400 focus:bg-white dark:border-white/[0.08] dark:bg-[#131316] dark:text-neutral-100"
              />
            </div>

            <button
              onClick={() => setOnlyFavorites((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition ${
                onlyFavorites
                  ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                  : 'border border-neutral-200/80 bg-white text-neutral-600 hover:bg-neutral-100 dark:border-white/[0.08] dark:bg-[#1d1d21] dark:text-neutral-300 dark:hover:bg-white/[0.06]'
              }`}
            >
              <Star
                className={`h-3 w-3 ${onlyFavorites ? 'fill-amber-400 text-amber-400' : ''}`}
              />
              仅收藏
              {groupFavCount > 0 && (
                <span className="font-mono text-[10px] opacity-75">{groupFavCount}</span>
              )}
            </button>
          </div>

          <div className="flex items-center gap-1.5 text-[11px] text-neutral-400">
            <ArrowUpDown className="h-3 w-3" />
            <div className="inline-flex rounded-full bg-neutral-100 p-0.5 dark:bg-[#131316]">
              {sortOptions.map((opt) => (
                <button
                  key={opt.id}
                  onClick={() => {
                    void onChangeNodeSort(opt.id);
                    if (opt.id === 'delay') {
                      setSortEpoch((n) => n + 1);
                    }
                  }}
                  title={opt.id === 'delay' ? '按当前延迟重新排序（再次点击可重排）' : undefined}
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition ${
                    nodeSortMode === opt.id
                      ? 'bg-white text-neutral-950 shadow-xs dark:bg-[#2a2a30] dark:text-white'
                      : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Auto-detected Region Quick Filter Chips */}
      {activeGroup && availableRegions.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          <button
            onClick={() => setRegionFilter('ALL')}
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition ${
              regionFilter === 'ALL'
                ? 'bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-950'
                : 'border border-neutral-200/80 bg-white text-neutral-600 hover:bg-neutral-100 dark:border-white/[0.08] dark:bg-[#1d1d21] dark:text-neutral-300 dark:hover:bg-white/[0.06]'
            }`}
          >
            全部地区
          </button>
          {availableRegions.map((r) => (
            <button
              key={r.id}
              onClick={() => setRegionFilter(r.id)}
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition ${
                regionFilter === r.id
                  ? 'bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-950'
                  : 'border border-neutral-200/80 bg-white text-neutral-600 hover:bg-neutral-100 dark:border-white/[0.08] dark:bg-[#1d1d21] dark:text-neutral-300 dark:hover:bg-white/[0.06]'
              }`}
            >
              {r.label}
              <span className="ml-1 font-mono text-[10px] opacity-65">{r.count}</span>
            </button>
          ))}
        </div>
      )}

      {/* Nodes Grid */}
      {activeGroup ? (
        displayedNodes.length === 0 ? (
          <div className="mt-12 text-center text-xs text-neutral-400">
            {onlyFavorites
              ? '当前分组暂无收藏节点，点击节点卡片上的星标即可收藏置顶'
              : '没有匹配搜索条件的节点'}
          </div>
        ) : (
          <div className="grid flex-1 auto-rows-max grid-cols-1 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
            {displayedNodes.map((nodeName) => {
              const node = proxies?.nodes[nodeName];
              const isSelected = activeGroup.now === nodeName;
              const isFav = favSet.has(nodeName);
              const badge = delayBadge(node?.delay);
              const isSelectable = activeGroup.type === 'Selector';

              return (
                <div
                  key={`${activeGroup.name}::${nodeName}`}
                  onClick={() => {
                    if (isSelectable) void handleSelectNode(activeGroup.name, nodeName);
                  }}
                  className={`group flex flex-col justify-between rounded-xl border p-3.5 transition-all ${
                    isSelectable ? 'cursor-pointer' : 'cursor-default opacity-85'
                  } ${
                    isSelected
                      ? 'border-neutral-900 bg-neutral-50 shadow-xs dark:border-neutral-100 dark:bg-white/[0.07]'
                      : 'border-neutral-200/85 bg-white hover:border-neutral-300 dark:border-white/[0.08] dark:bg-[#1d1d21] dark:hover:border-white/[0.16]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-medium text-neutral-900 dark:text-neutral-100">
                        {nodeName}
                      </div>
                      {node?.now && node.now !== nodeName && (
                        <div className="mt-0.5 truncate text-[11px] text-neutral-400">
                          → {node.now}
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          void onToggleFavorite(nodeName);
                        }}
                        title={isFav ? '取消收藏' : '收藏并置顶该节点'}
                        className={`flex h-6 w-6 items-center justify-center rounded-md transition ${
                          isFav
                            ? 'text-amber-400 hover:bg-amber-500/10'
                            : 'text-neutral-300 opacity-0 group-hover:opacity-100 hover:bg-neutral-100 hover:text-amber-400 dark:text-neutral-600 dark:hover:bg-white/[0.06]'
                        }`}
                      >
                        <Star className={`h-3.5 w-3.5 ${isFav ? 'fill-amber-400' : ''}`} />
                      </button>

                      {switchingNode === nodeName ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-neutral-500" />
                      ) : isSelected ? (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-neutral-900 px-1.5 py-0.5 text-[10px] font-medium text-white dark:bg-neutral-100 dark:text-neutral-950">
                          <Check className="h-2.5 w-2.5" />
                          使用中
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className="mt-3 flex items-center justify-between text-[11px]">
                    <span className="font-mono text-[10px] text-neutral-400 dark:text-neutral-500">
                      {node?.type || 'Proxy'}
                    </span>

                    <button
                      type="button"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => void handleTestOne(e, nodeName)}
                      className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-medium transition hover:opacity-80 ${badge.cls}`}
                      title={`点击测试 ${nodeName} 延迟`}
                    >
                      {testingNodes.has(nodeName) ? '...' : badge.text}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : (
        <div className="mt-12 text-center text-xs text-neutral-400">
          当前配置没有可用的策略分组
        </div>
      )}
    </div>
  );
};
