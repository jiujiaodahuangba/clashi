import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  ChevronRight,
  Download,
  FilePlus2,
  Gauge,
  Loader2,
  MapPin,
  Network,
  Power,
  Radio,
  ShieldCheck,
  Sparkles,
  Star,
  Stethoscope,
  Wand2,
  XCircle,
} from 'lucide-react';
import type {
  AiCheckResult,
  CoreType,
  ExitIpInfo,
  ProxiesPayload,
  ProxyMode,
  RuntimeState,
  TrafficTick,
} from '@shared/types';
import { SpeedChart, type SpeedSample } from '../components/SpeedChart';
import { formatBytes, formatSpeed } from '../utils/format';
import type { NavTab } from '../components/Sidebar';

interface HomePageProps {
  state: RuntimeState;
  traffic: TrafficTick;
  samples: SpeedSample[];
  proxies: ProxiesPayload | null;
  downloadingCore: boolean;
  downloadProgress: { percent: number; text: string } | null;
  togglingSysProxy: boolean;
  togglingTun: boolean;
  switchingCore: boolean;
  autoSelectingBest: boolean;
  aiResults: AiCheckResult[] | null;
  runningAiCheck: boolean;
  exitIp: ExitIpInfo | null;
  checkingExitIp: boolean;
  favoriteNodes: string[];
  onToggleConnect: () => void;
  onSetMode: (mode: ProxyMode) => void;
  onSetCoreType: (coreType: CoreType) => Promise<void>;
  onToggleSystemProxy: (enable: boolean) => Promise<void>;
  onToggleTun: (enable: boolean) => Promise<void>;
  onToggleAiOptimize: (enable: boolean) => Promise<void>;
  onSetAiNode: (nodeName: string) => Promise<void>;
  onQuickSelectProxy: (groupName: string, proxyName: string) => Promise<void>;
  onAutoSelectBest: () => Promise<void>;
  onRunAiCheck: () => Promise<void>;
  onCheckExitIp: () => Promise<void>;
  onTestActiveDelay: (proxyName: string) => Promise<void>;
  onDownloadCore: (coreType?: CoreType) => void;
  onCreateSample: () => void;
  onNavigate: (tab: NavTab) => void;
}

const MODES: Array<{ id: ProxyMode; title: string }> = [
  { id: 'rule', title: '规则' },
  { id: 'global', title: '全局' },
  { id: 'direct', title: '直连' },
];

const CORES: Array<{ id: CoreType; title: string }> = [
  { id: 'mihomo', title: 'Mihomo' },
  { id: 'singbox', title: 'sing-box' },
];

function formatDelayPill(delay?: number): { label: string; cls: string } {
  if (delay === undefined) {
    return {
      label: '测速',
      cls: 'text-neutral-500 border-neutral-200 dark:border-white/[0.08] dark:text-neutral-400',
    };
  }
  if (delay < 0) {
    return {
      label: '超时',
      cls: 'text-rose-600 border-rose-200 bg-rose-50/70 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400',
    };
  }
  if (delay < 200) {
    return {
      label: `${delay} ms`,
      cls: 'text-[#10a37f] border-[#10a37f]/30 bg-[#10a37f]/10',
    };
  }
  if (delay < 450) {
    return {
      label: `${delay} ms`,
      cls: 'text-amber-600 border-amber-300/60 bg-amber-50/70 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400',
    };
  }
  return {
    label: `${delay} ms`,
    cls: 'text-rose-600 border-rose-200 bg-rose-50/70 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400',
  };
}

export const HomePage: React.FC<HomePageProps> = ({
  state,
  traffic,
  samples,
  proxies,
  downloadingCore,
  downloadProgress,
  togglingSysProxy,
  togglingTun,
  switchingCore,
  autoSelectingBest,
  aiResults,
  runningAiCheck,
  exitIp,
  checkingExitIp,
  favoriteNodes,
  onToggleConnect,
  onSetMode,
  onSetCoreType,
  onToggleSystemProxy,
  onToggleTun,
  onToggleAiOptimize,
  onSetAiNode,
  onQuickSelectProxy,
  onAutoSelectBest,
  onRunAiCheck,
  onCheckExitIp,
  onTestActiveDelay,
  onDownloadCore,
  onCreateSample,
  onNavigate,
}) => {
  const [testingDelay, setTestingDelay] = useState(false);
  const {
    connected,
    connecting,
    coreStatus,
    coreType,
    activeProfileName,
    mixedPort,
    mode,
    systemProxy,
    systemProxyEnabled,
    tunEnabled,
    tunActive,
    tunAuthorized,
    aiOptimize,
  } = state;

  const statusHeadline = switchingCore
    ? '正在切换内核...'
    : connecting
      ? '正在切换代理...'
      : connected
        ? systemProxyEnabled && tunActive
          ? '系统代理 + TUN 已开启'
          : tunActive
            ? 'TUN 虚拟网卡已开启'
            : '系统代理已开启'
        : '代理已关闭';

  const activeNode = proxies?.activeNode || state.activeNode;
  const activeGroup = activeNode
    ? proxies?.groups.find((g) => g.name === activeNode.groupName) || null
    : null;
  const aiGroup = proxies?.groups.find((g) => g.name === 'AI 专用') || null;
  const aiNodeChoices = aiGroup
    ? aiGroup.all.slice(1) // index 0 is the primary group ("跟随主节点")
    : [];
  const canQuickSwitch = Boolean(
    connected && activeGroup && activeGroup.type === 'Selector' && activeGroup.all.length > 0
  );

  const delayInfo = formatDelayPill(activeNode?.delay);

  const handleTestClick = async () => {
    if (!activeNode?.resolvedName || activeNode.resolvedName === 'DIRECT' || testingDelay) return;
    setTestingDelay(true);
    try {
      await onTestActiveDelay(activeNode.resolvedName);
    } finally {
      setTestingDelay(false);
    }
  };

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 px-6 py-5">
      {/* Core missing notice */}
      {!coreStatus.installed && (
        <div className="rounded-2xl border border-amber-300/60 bg-amber-50/70 p-4 dark:border-amber-500/25 dark:bg-amber-500/10">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                需要准备 {coreType === 'singbox' ? 'sing-box' : 'Mihomo'} 内核
              </div>
              <p className="mt-0.5 text-xs text-neutral-600 dark:text-neutral-400">
                点击一键下载官方 macOS 内核，或在「设置」中手动指定可执行文件。
              </p>
            </div>
            <button
              disabled={downloadingCore}
              onClick={() => onDownloadCore(coreType)}
              className="inline-flex items-center gap-1.5 rounded-full bg-neutral-900 px-4 py-1.5 text-xs font-medium text-white transition hover:bg-neutral-800 disabled:opacity-60 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
            >
              {downloadingCore ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {downloadingCore ? '下载中...' : '一键下载内核'}
            </button>
          </div>
          {downloadProgress && (
            <div className="mt-3">
              <div className="mb-1 flex justify-between text-[11px] text-neutral-600 dark:text-neutral-300">
                <span>{downloadProgress.text}</span>
                <span className="font-mono">{downloadProgress.percent}%</span>
              </div>
              <div className="h-1 w-full overflow-hidden rounded-full bg-neutral-200 dark:bg-white/10">
                <div
                  className="h-full rounded-full bg-neutral-900 transition-all duration-300 dark:bg-white"
                  style={{ width: `${downloadProgress.percent}%` }}
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* No profile notice */}
      {!activeProfileName && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-neutral-200 bg-neutral-50/80 p-4 dark:border-white/[0.08] dark:bg-[#1d1d21]">
          <div>
            <div className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
              尚未添加订阅配置
            </div>
            <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
              导入 Clash 订阅链接即可使用，支持 Mihomo 与 sing-box 自动兼容。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={onCreateSample}
              className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-3.5 py-1.5 text-xs font-medium text-neutral-700 transition hover:bg-neutral-100 dark:border-white/[0.1] dark:bg-transparent dark:text-neutral-200 dark:hover:bg-white/[0.06]"
            >
              <Sparkles className="h-3.5 w-3.5" />
              体验配置
            </button>
            <button
              onClick={() => onNavigate('profiles')}
              className="inline-flex items-center gap-1.5 rounded-full bg-neutral-900 px-4 py-1.5 text-xs font-medium text-white transition hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
            >
              <FilePlus2 className="h-3.5 w-3.5" />
              导入订阅
            </button>
          </div>
        </div>
      )}

      {/* Hero Connection + Mode + Dual-Core Card */}
      <section className="rounded-2xl border border-neutral-200/90 bg-white p-5 dark:border-white/[0.08] dark:bg-[#1d1d21]">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <div className="flex items-center gap-2">
              <span
                className={`h-2 w-2 rounded-full ${
                  connecting || switchingCore
                    ? 'animate-pulse bg-amber-500'
                    : connected
                      ? 'bg-[#10a37f]'
                      : 'bg-neutral-300 dark:bg-neutral-600'
                }`}
              />
              <h1 className="text-lg font-semibold tracking-tight text-neutral-950 dark:text-white">
                {statusHeadline}
              </h1>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-neutral-500 dark:text-neutral-400">
              <span>
                订阅：
                <span className="text-neutral-800 dark:text-neutral-200">
                  {activeProfileName || '未选择'}
                </span>
              </span>
              <span className="text-neutral-300 dark:text-neutral-700">·</span>
              <span className="font-mono text-[11px]">127.0.0.1:{mixedPort}</span>
            </div>
          </div>

          <button
            disabled={connecting || switchingCore}
            onClick={onToggleConnect}
            className={`inline-flex h-10 min-w-[132px] items-center justify-center gap-2 rounded-full px-5 text-xs font-medium transition active:scale-[0.98] disabled:cursor-wait disabled:opacity-60 ${
              connected
                ? 'border border-neutral-200 bg-neutral-100 text-neutral-900 hover:bg-neutral-200/80 dark:border-white/[0.12] dark:bg-white/[0.08] dark:text-white dark:hover:bg-white/[0.14]'
                : 'bg-neutral-900 text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white'
            }`}
          >
            {connecting || switchingCore ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Power className="h-3.5 w-3.5" />
            )}
            <span>
              {switchingCore ? '切换中' : connecting ? '处理中' : connected ? '断开代理' : '一键开启'}
            </span>
          </button>
        </div>

        {/* Mode Switcher + Dual-Core One-Click Switcher */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-neutral-100 pt-4 dark:border-white/[0.06]">
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-neutral-400">模式</span>
            <div className="inline-flex rounded-full bg-neutral-100 p-1 dark:bg-[#131316]">
              {MODES.map((m) => {
                const active = mode === m.id;
                return (
                  <button
                    key={m.id}
                    onClick={() => onSetMode(m.id)}
                    className={`rounded-full px-3.5 py-1 text-xs font-medium transition-all ${
                      active
                        ? 'bg-white text-neutral-950 shadow-xs dark:bg-[#2a2a30] dark:text-white'
                        : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-200'
                    }`}
                  >
                    {m.title}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[11px] text-neutral-400">内核</span>
            <div className="inline-flex rounded-full bg-neutral-100 p-1 dark:bg-[#131316]">
              {CORES.map((c) => {
                const active = coreType === c.id;
                return (
                  <button
                    key={c.id}
                    disabled={switchingCore || connecting}
                    onClick={() => void onSetCoreType(c.id)}
                    className={`rounded-full px-3.5 py-1 font-mono text-[11px] font-medium transition-all disabled:opacity-50 ${
                      active
                        ? 'bg-white text-neutral-950 shadow-xs dark:bg-[#2a2a30] dark:text-white'
                        : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-200'
                    }`}
                  >
                    {c.title}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Independent Takeover Switches: System Proxy & TUN (pick either or both!) */}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {/* System Proxy Card */}
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-neutral-200/90 bg-white p-4 dark:border-white/[0.08] dark:bg-[#1d1d21]">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Power className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
              <span className="text-[13px] font-medium text-neutral-900 dark:text-neutral-100">
                系统代理
              </span>
              {systemProxyEnabled && (
                <span className="rounded-full bg-[#10a37f]/12 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#10a37f]">
                  生效中
                </span>
              )}
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-neutral-500 dark:text-neutral-400">
              浏览器与支持系统代理的应用（127.0.0.1:{mixedPort}）
            </p>
          </div>

          <button
            role="switch"
            aria-checked={systemProxyEnabled}
            disabled={togglingSysProxy || connecting}
            onClick={() => void onToggleSystemProxy(!systemProxyEnabled)}
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
              systemProxyEnabled
                ? 'bg-[#10a37f]'
                : systemProxy && !connected
                  ? 'bg-neutral-400 dark:bg-white/30'
                  : 'bg-neutral-200 dark:bg-white/15'
            }`}
            title="可单独开启，或与 TUN 同时开启"
          >
            <span
              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                systemProxyEnabled ? 'translate-x-4.5' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>

        {/* TUN Virtual NIC Card */}
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-neutral-200/90 bg-white p-4 dark:border-white/[0.08] dark:bg-[#1d1d21]">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Network className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
              <span className="text-[13px] font-medium text-neutral-900 dark:text-neutral-100">
                TUN 虚拟网卡
              </span>
              {tunActive ? (
                <span className="rounded-full bg-[#10a37f]/12 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#10a37f]">
                  生效中
                </span>
              ) : !tunAuthorized ? (
                <span className="rounded-full bg-neutral-100 px-1.5 py-0.5 text-[10px] text-neutral-500 dark:bg-white/[0.06] dark:text-neutral-400">
                  首次需授权
                </span>
              ) : null}
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-neutral-500 dark:text-neutral-400">
              全局接管 Antigravity / Codex / 终端流量
            </p>
          </div>

          <button
            role="switch"
            aria-checked={tunActive}
            disabled={togglingTun || connecting}
            onClick={() => void onToggleTun(!tunActive)}
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
              tunActive
                ? 'bg-[#10a37f]'
                : tunEnabled && !connected
                  ? 'bg-neutral-400 dark:bg-white/30'
                  : 'bg-neutral-200 dark:bg-white/15'
            }`}
            title={tunAuthorized ? '可单独开启，或与系统代理同时开启' : '首次开启需输入管理员密码为内核授权，之后免密开关'}
          >
            <span
              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                tunActive ? 'translate-x-4.5' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>
      </section>

      {/* AI Connection Optimization + Independent AI Exit Node */}
      <section className="flex flex-col justify-between gap-2.5 rounded-2xl border border-neutral-200/90 bg-white p-4 dark:border-white/[0.08] dark:bg-[#1d1d21]">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
              <span className="text-[13px] font-medium text-neutral-900 dark:text-neutral-100">
                AI 连接优化
              </span>
              {aiOptimize && (
                <span className="rounded-full bg-neutral-900 px-1.5 py-0.5 text-[10px] font-medium text-white dark:bg-neutral-100 dark:text-neutral-950">
                  {state.aiNode ? '独立出口' : '已启用'}
                </span>
              )}
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-neutral-500 dark:text-neutral-400">
              Antigravity &amp; Codex（禁 QUIC 防断流 + 独立分流）
            </p>
          </div>

          <button
            role="switch"
            aria-checked={aiOptimize}
            onClick={() => void onToggleAiOptimize(!aiOptimize)}
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
              aiOptimize ? 'bg-neutral-900 dark:bg-neutral-100' : 'bg-neutral-200 dark:bg-white/15'
            }`}
          >
            <span
              className={`inline-block h-3.5 w-3.5 transform rounded-full shadow transition-transform ${
                aiOptimize
                  ? 'translate-x-4.5 bg-white dark:bg-neutral-950'
                  : 'translate-x-0.5 bg-white dark:bg-neutral-300'
              }`}
            />
          </button>
        </div>

        {/* Dedicated Dual-Exit AI Node Selector */}
        {connected && aiOptimize && aiNodeChoices.length > 0 && (
          <div className="flex items-center gap-2 border-t border-neutral-100 pt-2.5 dark:border-white/[0.06]">
            <span className="shrink-0 text-[10px] text-neutral-400">AI 节点</span>
            <select
              value={state.aiNode && aiNodeChoices.includes(state.aiNode) ? state.aiNode : ''}
              onChange={(e) => void onSetAiNode(e.target.value)}
              className="min-w-0 flex-1 rounded-lg border border-neutral-200 bg-neutral-50 px-2 py-1 text-[11px] text-neutral-800 outline-none focus:border-neutral-400 dark:border-white/[0.08] dark:bg-[#131316] dark:text-neutral-100"
              title="单独指定 Antigravity / Codex / OpenAI 流量出口节点"
            >
              <option value="">跟随主节点（默认）</option>
              {aiNodeChoices.map((n) => {
                const star = favoriteNodes.includes(n) ? '★ ' : '';
                const d = proxies?.nodes[n]?.delay;
                const suf = d !== undefined && d > 0 ? ` (${d}ms)` : '';
                return (
                  <option key={n} value={n}>
                    {star}
                    {n}
                    {suf}
                  </option>
                );
              })}
            </select>
          </div>
        )}
      </section>

      {/* Selected Node + Auto-Best + AI Connectivity Diagnostics Card */}
      <section className="rounded-2xl border border-neutral-200/90 bg-white p-5 dark:border-white/[0.08] dark:bg-[#1d1d21]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Radio className="h-3.5 w-3.5 text-neutral-400" />
            <h2 className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
              当前节点
            </h2>
            {activeNode && (
              <span className="rounded-md bg-neutral-100 px-1.5 py-0.5 text-[11px] font-medium text-neutral-600 dark:bg-white/[0.06] dark:text-neutral-300">
                {activeNode.groupName}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {connected && (
              <>
                <button
                  disabled={autoSelectingBest}
                  onClick={() => void onAutoSelectBest()}
                  className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-white px-2.5 py-1 text-[11px] font-medium text-neutral-700 transition hover:bg-neutral-100 disabled:opacity-50 dark:border-white/[0.1] dark:bg-transparent dark:text-neutral-200 dark:hover:bg-white/[0.06]"
                  title="自动测速并切换到延迟最低的可用节点"
                >
                  {autoSelectingBest ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Wand2 className="h-3 w-3" />
                  )}
                  {autoSelectingBest ? '优选中' : '智能优选'}
                </button>

                <button
                  disabled={checkingExitIp}
                  onClick={() => void onCheckExitIp()}
                  className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-white px-2.5 py-1 text-[11px] font-medium text-neutral-700 transition hover:bg-neutral-100 disabled:opacity-50 dark:border-white/[0.1] dark:bg-transparent dark:text-neutral-200 dark:hover:bg-white/[0.06]"
                  title="检测当前真实出口 IP 与国家/地区"
                >
                  {checkingExitIp ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <MapPin className="h-3 w-3" />
                  )}
                  {checkingExitIp ? '查询中' : '出口 IP'}
                </button>

                <button
                  disabled={runningAiCheck}
                  onClick={() => void onRunAiCheck()}
                  className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-white px-2.5 py-1 text-[11px] font-medium text-neutral-700 transition hover:bg-neutral-100 disabled:opacity-50 dark:border-white/[0.1] dark:bg-transparent dark:text-neutral-200 dark:hover:bg-white/[0.06]"
                  title="实测当前节点访问 Antigravity / Codex / OpenAI / GitHub 连通性"
                >
                  {runningAiCheck ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Stethoscope className="h-3 w-3" />
                  )}
                  {runningAiCheck ? '检测中' : 'AI 体检'}
                </button>
              </>
            )}

            <button
              onClick={() => onNavigate('proxies')}
              className="inline-flex items-center gap-0.5 text-xs text-neutral-500 transition hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white"
            >
              全部节点
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {connected && activeNode ? (
          <div className="mt-3.5 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-[15px] font-semibold text-neutral-950 dark:text-white">
                    {activeNode.resolvedName}
                  </span>
                  <span className="shrink-0 rounded-md border border-neutral-200/80 px-1.5 py-0.5 font-mono text-[10px] text-neutral-500 dark:border-white/[0.08] dark:text-neutral-400">
                    {activeNode.nodeType}
                  </span>
                </div>
                {activeNode.selectedName !== activeNode.resolvedName && (
                  <div className="mt-1 flex items-center gap-1.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                    <span>策略选择：{activeNode.selectedName}</span>
                    <ArrowRight className="h-3 w-3" />
                    <span className="text-neutral-700 dark:text-neutral-300">
                      {activeNode.resolvedName}
                    </span>
                  </div>
                )}
              </div>

              {activeNode.resolvedName !== 'DIRECT' && (
                <button
                  onClick={() => void handleTestClick()}
                  disabled={testingDelay}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 font-mono text-[11px] font-medium transition hover:opacity-80 ${delayInfo.cls}`}
                  title="点击测试当前节点延迟"
                >
                  {testingDelay ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Gauge className="h-3 w-3" />
                  )}
                  {testingDelay ? '测速中' : delayInfo.label}
                </button>
              )}
            </div>

            {canQuickSwitch && activeGroup && (
              <div className="flex flex-col gap-2.5 border-t border-neutral-100 pt-3 dark:border-white/[0.06]">
                {/* Quick Favorite Nodes Strip */}
                {(() => {
                  const groupFavs = favoriteNodes.filter((n) => activeGroup.all.includes(n));
                  if (groupFavs.length === 0) return null;
                  return (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 text-[11px] text-neutral-400">
                        <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                        收藏
                      </span>
                      {groupFavs.slice(0, 6).map((favName) => {
                        const isCurr = activeGroup.now === favName;
                        const d = proxies?.nodes[favName]?.delay;
                        return (
                          <button
                            key={favName}
                            onClick={() => void onQuickSelectProxy(activeGroup.name, favName)}
                            className={`inline-flex max-w-[170px] items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] transition ${
                              isCurr
                                ? 'bg-neutral-900 font-medium text-white dark:bg-neutral-100 dark:text-neutral-950'
                                : 'border border-neutral-200/80 bg-neutral-50 text-neutral-700 hover:bg-neutral-100 dark:border-white/[0.08] dark:bg-[#131316] dark:text-neutral-300 dark:hover:bg-white/[0.08]'
                            }`}
                          >
                            <span className="truncate">{favName}</span>
                            {d !== undefined && d > 0 && (
                              <span className="shrink-0 font-mono text-[10px] opacity-75">
                                {d}ms
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  );
                })()}

                <div className="flex items-center gap-2">
                  <span className="shrink-0 text-[11px] text-neutral-400">快速切换</span>
                  <select
                    value={activeGroup.now}
                    onChange={(e) => void onQuickSelectProxy(activeGroup.name, e.target.value)}
                    className="min-w-0 flex-1 rounded-lg border border-neutral-200 bg-neutral-50 px-2.5 py-1.5 text-xs text-neutral-800 outline-none transition focus:border-neutral-400 dark:border-white/[0.08] dark:bg-[#131316] dark:text-neutral-100 dark:focus:border-white/25"
                  >
                    {activeGroup.all.map((nodeName) => {
                      const d = proxies?.nodes[nodeName]?.delay;
                      const star = favoriteNodes.includes(nodeName) ? '★ ' : '';
                      const suffix =
                        d === undefined ? '' : d < 0 ? ' (超时)' : ` (${d} ms)`;
                      return (
                        <option key={nodeName} value={nodeName}>
                          {star}
                          {nodeName}
                          {suffix}
                        </option>
                      );
                    })}
                  </select>
                </div>
              </div>
            )}

            {/* Exit IP & Geo Info Strip */}
            {exitIp && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-neutral-100 bg-neutral-50/80 px-3 py-2 text-[11px] dark:border-white/[0.06] dark:bg-[#131316]">
                <div className="flex flex-wrap items-center gap-2">
                  <MapPin className="h-3.5 w-3.5 text-[#10a37f]" />
                  <span className="font-mono font-medium text-neutral-900 dark:text-neutral-100">
                    {exitIp.ip}
                  </span>
                  <span className="text-neutral-300 dark:text-neutral-700">·</span>
                  <span className="text-neutral-700 dark:text-neutral-300">
                    {[exitIp.country, exitIp.city].filter(Boolean).join(' · ') || exitIp.countryCode || '未知地区'}
                  </span>
                </div>
                {exitIp.isp && (
                  <span className="truncate max-w-[200px] text-[10px] text-neutral-400">
                    {exitIp.isp}
                  </span>
                )}
              </div>
            )}

            {/* AI Connectivity Diagnostics Result Strip */}
            {aiResults && aiResults.length > 0 && (
              <div className="grid grid-cols-2 gap-2 border-t border-neutral-100 pt-3 sm:grid-cols-5 dark:border-white/[0.06]">
                {aiResults.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-xl border border-neutral-100 bg-neutral-50/80 px-2.5 py-2 dark:border-white/[0.06] dark:bg-[#131316]"
                    title={`${item.name} (${item.target}) - ${item.note}`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate text-[11px] font-medium text-neutral-800 dark:text-neutral-200">
                        {item.id === 'antigravity'
                          ? 'Antigravity'
                          : item.id === 'codex'
                            ? 'Codex API'
                            : item.name}
                      </span>
                      {item.ok ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#10a37f]" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
                      )}
                    </div>
                    <div className="mt-1 font-mono text-[10px] text-neutral-500 dark:text-neutral-400">
                      {item.ok ? `${item.latencyMs} ms` : item.note}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="mt-3 flex items-center justify-between rounded-xl bg-neutral-50 px-3.5 py-3 text-xs text-neutral-500 dark:bg-[#131316] dark:text-neutral-400">
            <span>
              {connected ? '正在读取当前节点信息...' : '开启系统代理后，这里将实时展示当前生效节点与 AI 体检'}
            </span>
          </div>
        )}
      </section>

      {/* Real-time Speed Card */}
      <section className="rounded-2xl border border-neutral-200/90 bg-white p-5 dark:border-white/[0.08] dark:bg-[#1d1d21]">
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
            实时网速
          </h2>
          <div className="flex items-center gap-6">
            <div className="flex items-center gap-2">
              <ArrowDown className="h-3.5 w-3.5 text-[#10a37f]" />
              <div>
                <div className="font-mono text-sm font-semibold tabular-nums text-neutral-900 dark:text-white">
                  {formatSpeed(connected ? traffic.down : 0)}
                </div>
                <div className="font-mono text-[10px] text-neutral-400">
                  累计 {formatBytes(traffic.totalDown)}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <ArrowUp className="h-3.5 w-3.5 text-neutral-400" />
              <div>
                <div className="font-mono text-sm font-semibold tabular-nums text-neutral-900 dark:text-white">
                  {formatSpeed(connected ? traffic.up : 0)}
                </div>
                <div className="font-mono text-[10px] text-neutral-400">
                  累计 {formatBytes(traffic.totalUp)}
                </div>
              </div>
            </div>
          </div>
        </div>

        <SpeedChart samples={samples} />
      </section>
    </div>
  );
};
