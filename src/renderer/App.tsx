import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AiCheckResult,
  AppSettings,
  CoreType,
  CustomRule,
  ExitIpInfo,
  LogEntry,
  NodeSortMode,
  ProfileInfo,
  ProxiesPayload,
  ProxyMode,
  RuntimeState,
  TrafficTick,
} from '@shared/types';
import { TitleBar } from './components/TitleBar';
import { Sidebar, type NavTab } from './components/Sidebar';
import { Toast, type ToastMessage } from './components/Toast';
import type { SpeedSample } from './components/SpeedChart';
import { HomePage } from './pages/HomePage';
import { ProxiesPage } from './pages/ProxiesPage';
import { ConnectionsPage } from './pages/ConnectionsPage';
import { RulesPage } from './pages/RulesPage';
import { ProfilesPage } from './pages/ProfilesPage';
import { SettingsPage } from './pages/SettingsPage';

const INITIAL_SAMPLES: SpeedSample[] = Array.from({ length: 32 }, () => ({ up: 0, down: 0 }));

const EMPTY_TRAFFIC: TrafficTick = {
  up: 0,
  down: 0,
  totalUp: 0,
  totalDown: 0,
  timestamp: 0,
};

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<NavTab>('home');
  const [state, setState] = useState<RuntimeState | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [profiles, setProfiles] = useState<ProfileInfo[]>([]);
  const [proxies, setProxies] = useState<ProxiesPayload | null>(null);
  const [traffic, setTraffic] = useState<TrafficTick>(EMPTY_TRAFFIC);
  const [samples, setSamples] = useState<SpeedSample[]>(INITIAL_SAMPLES);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [downloadingCore, setDownloadingCore] = useState(false);
  const [togglingSysProxy, setTogglingSysProxy] = useState(false);
  const [togglingTun, setTogglingTun] = useState(false);
  const [configuringTunAuth, setConfiguringTunAuth] = useState(false);
  const [switchingCore, setSwitchingCore] = useState(false);
  const [autoSelectingBest, setAutoSelectingBest] = useState(false);
  const [runningAiCheck, setRunningAiCheck] = useState(false);
  const [aiResults, setAiResults] = useState<AiCheckResult[] | null>(null);
  const [exitIp, setExitIp] = useState<ExitIpInfo | null>(null);
  const [checkingExitIp, setCheckingExitIp] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<{
    percent: number;
    text: string;
  } | null>(null);

  const toastTimer = useRef<number | null>(null);

  const notify = useCallback((type: ToastMessage['type'], text: string) => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ id: Date.now(), type, text });
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const refreshProfiles = useCallback(async () => {
    const list = await window.clashi.listProfiles();
    setProfiles(list);
  }, []);

  const refreshProxies = useCallback(async (retryIfEmpty = false) => {
    const res = await window.clashi.getProxies();
    if (res.ok && res.data) {
      setProxies(res.data);
      if (retryIfEmpty && res.data.groups.length === 0) {
        window.setTimeout(async () => {
          const retry = await window.clashi.getProxies();
          if (retry.ok && retry.data) setProxies(retry.data);
        }, 800);
      }
    }
  }, []);

  useEffect(() => {
    const theme = settings?.theme || 'system';
    const media = window.matchMedia('(prefers-color-scheme: dark)');

    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && media.matches);
      document.documentElement.classList.toggle('dark', dark);
    };

    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [settings?.theme]);

  useEffect(() => {
    const init = async () => {
      const [s, cfg, profs, initLogs] = await Promise.all([
        window.clashi.getState(),
        window.clashi.getSettings(),
        window.clashi.listProfiles(),
        window.clashi.getLogs(),
      ]);
      setState(s);
      setSettings(cfg);
      setProfiles(profs);
      setLogs(initLogs);
      if (s.coreRunning) {
        void refreshProxies(true);
      }
    };
    void init();

    const offState = window.clashi.onStateChange((next) => {
      setState(next);
      if (next.coreRunning) {
        void refreshProxies(true);
      } else {
        setProxies(null);
        setAiResults(null);
        setExitIp(null);
        setTraffic(EMPTY_TRAFFIC);
        setSamples(INITIAL_SAMPLES);
      }
    });

    const offTraffic = window.clashi.onTraffic((tick) => {
      setTraffic(tick);
      setSamples((prev) => [...prev.slice(1), { up: tick.up, down: tick.down }]);
    });

    const offLog = window.clashi.onLog((entry) => {
      setLogs((prev) => [...prev.slice(-199), entry]);
    });

    const offFailover = window.clashi.onFailover((ev) => {
      setExitIp(null);
      void refreshProxies(false);
      notify(
        'info',
        `节点「${ev.fromNode}」超时，已自动切至「${ev.toNode}」(${ev.delay} ms)`
      );
    });

    const offProgress = window.clashi.onDownloadProgress((prog) => {
      setDownloadProgress(prog);
    });

    return () => {
      offState();
      offTraffic();
      offLog();
      offFailover();
      offProgress();
    };
  }, [refreshProxies, notify]);

  useEffect(() => {
    if (state?.coreRunning && (activeTab === 'home' || activeTab === 'proxies')) {
      void refreshProxies(false);
    }
  }, [activeTab, state?.coreRunning, refreshProxies]);

  const handleToggleConnect = async () => {
    const res = await window.clashi.toggleConnect();
    if (!res.ok) {
      notify('error', res.error || '切换代理状态失败');
    } else if (res.data?.connected) {
      notify('success', '系统代理已开启');
      void refreshProxies(true);
    } else {
      notify('info', '系统代理已关闭');
    }
  };

  const handleSetMode = async (mode: ProxyMode) => {
    const res = await window.clashi.setMode(mode);
    if (!res.ok) {
      notify('error', res.error || '切换模式失败');
      return;
    }
    if (state?.coreRunning) {
      void refreshProxies(false);
    }
    const label = mode === 'rule' ? '规则模式' : mode === 'global' ? '全局模式' : '直连模式';
    notify('success', `已切换为${label}`);
  };

  const handleSetCoreType = async (coreType: CoreType) => {
    if (switchingCore || state?.coreType === coreType) return;
    setSwitchingCore(true);
    try {
      const res = await window.clashi.setCoreType(coreType);
      if (!res.ok) {
        notify('error', res.error || '切换内核失败');
        return;
      }
      const nextSettings = await window.clashi.getSettings();
      setSettings(nextSettings);
      setAiResults(null);
      if (res.data?.coreRunning) {
        void refreshProxies(true);
      }
      notify('success', `已切换内核为 ${coreType === 'singbox' ? 'sing-box' : 'Mihomo'}`);
    } finally {
      setSwitchingCore(false);
    }
  };

  const handleSelectProxy = async (groupName: string, proxyName: string) => {
    const res = await window.clashi.selectProxy(groupName, proxyName);
    if (!res.ok) {
      notify('error', res.error || '切换节点失败');
      return;
    }
    if (res.data) {
      setProxies(res.data);
    } else {
      await refreshProxies(false);
    }
    setExitIp(null);
    notify('success', `已切换节点：${proxyName}`);
  };

  const handleCheckExitIp = async () => {
    if (checkingExitIp) return;
    setCheckingExitIp(true);
    try {
      const res = await window.clashi.checkExitIp();
      if (!res.ok || !res.data) {
        notify('error', res.error || '查询出口 IP 失败');
        return;
      }
      setExitIp(res.data);
      const loc = [res.data.country, res.data.city].filter(Boolean).join(' · ') || res.data.countryCode;
      notify('success', `当前出口：${res.data.ip}${loc ? ` (${loc})` : ''}`);
    } finally {
      setCheckingExitIp(false);
    }
  };

  const handleToggleFavorite = async (nodeName: string) => {
    if (!settings) return;
    const exists = settings.favoriteNodes.includes(nodeName);
    const next = exists
      ? settings.favoriteNodes.filter((n) => n !== nodeName)
      : [nodeName, ...settings.favoriteNodes];
    await handleUpdateSettings({ favoriteNodes: next });
    notify(exists ? 'info' : 'success', exists ? `已取消收藏「${nodeName}」` : `已收藏置顶「${nodeName}」`);
  };

  const handleUpdateGroupOrder = async (nextOrder: string[]) => {
    await handleUpdateSettings({ groupOrder: nextOrder });
  };

  const handleChangeNodeSort = async (mode: NodeSortMode) => {
    await handleUpdateSettings({ nodeSortMode: mode });
  };

  const handleAutoSelectBest = async (groupName?: string, targetNodes?: string[]) => {
    if (autoSelectingBest) return;
    setAutoSelectingBest(true);
    notify('info', '正在并发测速，寻找最低延迟节点...');
    try {
      const res = await window.clashi.autoSelectBestProxy(groupName, targetNodes);
      if (!res.ok || !res.data) {
        notify('error', res.error || '智能优选失败');
        return;
      }
      setProxies(res.data.proxies);
      notify('success', `已优选最快节点：${res.data.proxyName} (${res.data.delay} ms)`);
    } finally {
      setAutoSelectingBest(false);
    }
  };

  const handleNodeDelayUpdated = useCallback((nodeName: string, delay: number) => {
    setProxies((prev) => {
      if (!prev || !prev.nodes[nodeName]) return prev;
      return {
        ...prev,
        nodes: {
          ...prev.nodes,
          [nodeName]: {
            ...prev.nodes[nodeName],
            delay,
          },
        },
        activeNode:
          prev.activeNode && prev.activeNode.resolvedName === nodeName
            ? { ...prev.activeNode, delay }
            : prev.activeNode,
      };
    });
  }, []);

  const handleRunAiCheck = async () => {
    if (runningAiCheck) return;
    setRunningAiCheck(true);
    try {
      const res = await window.clashi.runAiDiagnostics();
      if (!res.ok || !res.data) {
        notify('error', res.error || 'AI 体检失败');
        return;
      }
      setAiResults(res.data);
      const okCount = res.data.filter((r) => r.ok).length;
      notify(
        okCount === res.data.length ? 'success' : 'info',
        `AI 连通性体检完成：${okCount}/${res.data.length} 项服务畅通`
      );
    } finally {
      setRunningAiCheck(false);
    }
  };

  const handleTestActiveDelay = async (proxyName: string) => {
    const res = await window.clashi.testProxyDelay(proxyName);
    await refreshProxies(false);
    if (res.ok && typeof res.data === 'number') {
      if (res.data > 0) {
        notify('success', `${proxyName} 延迟 ${res.data} ms`);
      } else {
        notify('error', `${proxyName} 连接超时`);
      }
    }
  };

  const handleToggleSystemProxy = async (enable: boolean) => {
    if (togglingSysProxy) return;
    setTogglingSysProxy(true);
    try {
      const res = await window.clashi.toggleSystemProxy(enable);
      if (!res.ok) {
        notify('error', res.error || '切换系统代理失败');
        return;
      }
      const nextSettings = await window.clashi.getSettings();
      setSettings(nextSettings);
      notify(enable ? 'success' : 'info', enable ? '系统代理已开启' : '系统代理已关闭');
    } finally {
      setTogglingSysProxy(false);
    }
  };

  const handleToggleTun = async (enable: boolean) => {
    if (togglingTun) return;
    setTogglingTun(true);
    try {
      const res = await window.clashi.toggleTun(enable);
      if (!res.ok) {
        notify('error', res.error || '切换 TUN 虚拟网卡失败');
        return;
      }
      if (res.data?.needsElevation) {
        notify('info', '首次启用 TUN 需要一次管理员授权（授权后无需再次输入密码）...');
        const auth = await window.clashi.authorizeTun(true);
        if (!auth.ok) {
          notify('error', auth.error || '需要管理员授权才能启用 TUN 虚拟网卡');
          return;
        }
        const nextSettings = await window.clashi.getSettings();
        setSettings(nextSettings);
        notify('success', '内核授权完成，TUN 虚拟网卡已开启');
        return;
      }
      const nextSettings = await window.clashi.getSettings();
      setSettings(nextSettings);
      notify('success', enable ? 'TUN 虚拟网卡已开启（全局接管）' : 'TUN 虚拟网卡已关闭');
    } finally {
      setTogglingTun(false);
    }
  };

  const handleToggleAiOptimize = async (enable: boolean) => {
    const res = await window.clashi.updateSettings({ aiOptimize: enable });
    if (!res.ok) {
      notify('error', res.error || '更新 AI 优化设置失败');
      return;
    }
    if (res.data) setSettings(res.data);
    notify(
      'success',
      enable ? '已开启 Antigravity / Codex 专属连接优化' : '已关闭 AI 连接优化'
    );
  };

  const handleSetAiNode = async (nodeName: string) => {
    const res = await window.clashi.setAiNode(nodeName);
    if (!res.ok) {
      notify('error', res.error || '设置 AI 独立节点失败');
      return;
    }
    const nextSettings = await window.clashi.getSettings();
    setSettings(nextSettings);
    await refreshProxies(false);
    notify(
      'success',
      nodeName
        ? `Antigravity / Codex 已独立走节点：${nodeName}`
        : 'AI 流量已恢复跟随主节点'
    );
  };

  const handleAuthorizeTun = async () => {
    if (configuringTunAuth) return;
    setConfiguringTunAuth(true);
    notify('info', '正在请求 macOS 管理员授权内核 TUN 权限...');
    try {
      const res = await window.clashi.authorizeTun(false);
      if (!res.ok) {
        notify('error', res.error || '内核 TUN 授权失败');
        return;
      }
      const nextSettings = await window.clashi.getSettings();
      setSettings(nextSettings);
      notify('success', '已完成内核 TUN 授权，之后开关 TUN 均免密静默生效');
    } finally {
      setConfiguringTunAuth(false);
    }
  };

  const handleRevokeTunAuth = async () => {
    if (configuringTunAuth) return;
    setConfiguringTunAuth(true);
    notify('info', '正在撤销内核 TUN 权限...');
    try {
      const res = await window.clashi.revokeTunAuthorization();
      if (!res.ok) {
        notify('error', res.error || '撤销内核 TUN 授权失败');
        return;
      }
      const nextSettings = await window.clashi.getSettings();
      setSettings(nextSettings);
      notify('info', '已撤销内核 TUN 授权并清理权限配置');
    } finally {
      setConfiguringTunAuth(false);
    }
  };

  const handleSaveCustomRules = async (customRules: CustomRule[]): Promise<boolean> => {
    const res = await window.clashi.updateSettings({ customRules });
    if (!res.ok) {
      notify('error', res.error || '保存分流规则失败');
      return false;
    }
    if (res.data) setSettings(res.data);
    return true;
  };

  const handleUpdateSettings = async (patch: Partial<AppSettings>) => {
    try {
      const res = await window.clashi.updateSettings(patch);
      if (!res.ok || !res.data) throw new Error(res.error || '保存设置失败');
      setSettings(res.data);
      if (patch.mixedPort !== undefined) {
        notify('success', `代理端口已切换为 ${res.data.mixedPort}，旧端口已停止`);
      }
      return res.data;
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '保存设置失败');
      const current = await window.clashi.getSettings().catch(() => null);
      if (current) setSettings(current);
      return current;
    }
  };

  const handleDownloadCore = async (coreType?: CoreType) => {
    if (downloadingCore) return;
    const target = coreType || state?.coreType || 'mihomo';
    const label = target === 'singbox' ? 'sing-box' : 'Mihomo';
    setDownloadingCore(true);
    setDownloadProgress({ percent: 2, text: `准备下载 ${label} 内核...` });
    try {
      const res = await window.clashi.downloadCore(target);
      if (!res.ok) {
        notify('error', res.error || `下载 ${label} 内核失败`);
      } else {
        notify('success', `${label} 内核已安装完成`);
      }
    } finally {
      setDownloadingCore(false);
      setTimeout(() => setDownloadProgress(null), 2000);
    }
  };

  const handlePickCoreFile = async (coreType?: CoreType) => {
    const target = coreType || state?.coreType || 'mihomo';
    const res = await window.clashi.pickCoreFile(target);
    if (!res.ok) {
      if (res.error !== '已取消选择') notify('error', res.error || '选择内核失败');
      return;
    }
    notify('success', `已设置自定义 ${target === 'singbox' ? 'sing-box' : 'Mihomo'} 内核`);
  };

  const handleCreateSample = async () => {
    const res = await window.clashi.createSampleProfile();
    if (!res.ok) {
      notify('error', res.error || '生成配置失败');
      return;
    }
    await refreshProfiles();
    notify('success', '已生成体验配置，可点击一键开启');
  };

  if (!state || !settings) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-white text-xs text-neutral-400 dark:bg-[#17171a]">
        正在加载 Clashi...
      </div>
    );
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-white text-neutral-900 dark:bg-[#17171a] dark:text-neutral-100">
      <Sidebar
        activeTab={activeTab}
        onChange={setActiveTab}
        profileCount={profiles.length}
        ruleCount={settings.customRules.filter((r) => r.enabled).length}
        state={state}
        traffic={traffic}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <TitleBar state={state} activeTab={activeTab} />

        <main className="min-h-0 flex-1 overflow-y-auto">
          {activeTab === 'home' && (
            <HomePage
              state={state}
              traffic={traffic}
              samples={samples}
              proxies={proxies}
              downloadingCore={downloadingCore}
              downloadProgress={downloadProgress}
              togglingSysProxy={togglingSysProxy}
              togglingTun={togglingTun}
              switchingCore={switchingCore}
              autoSelectingBest={autoSelectingBest}
              aiResults={aiResults}
              runningAiCheck={runningAiCheck}
              exitIp={exitIp}
              checkingExitIp={checkingExitIp}
              favoriteNodes={settings.favoriteNodes}
              onToggleConnect={handleToggleConnect}
              onSetMode={handleSetMode}
              onSetCoreType={handleSetCoreType}
              onToggleSystemProxy={handleToggleSystemProxy}
              onToggleTun={handleToggleTun}
              onToggleAiOptimize={handleToggleAiOptimize}
              onSetAiNode={handleSetAiNode}
              onQuickSelectProxy={handleSelectProxy}
              onAutoSelectBest={() => handleAutoSelectBest()}
              onRunAiCheck={handleRunAiCheck}
              onCheckExitIp={handleCheckExitIp}
              onTestActiveDelay={handleTestActiveDelay}
              onDownloadCore={handleDownloadCore}
              onCreateSample={handleCreateSample}
              onNavigate={setActiveTab}
            />
          )}

          {activeTab === 'proxies' && (
            <ProxiesPage
              state={state}
              proxies={proxies}
              autoSelectingBest={autoSelectingBest}
              favoriteNodes={settings.favoriteNodes}
              groupOrder={settings.groupOrder}
              nodeSortMode={settings.nodeSortMode}
              onSelectProxy={handleSelectProxy}
              onAutoSelectBest={handleAutoSelectBest}
              onNodeDelayUpdated={handleNodeDelayUpdated}
              onToggleFavorite={handleToggleFavorite}
              onUpdateGroupOrder={handleUpdateGroupOrder}
              onChangeNodeSort={handleChangeNodeSort}
              onRefreshProxies={() => refreshProxies(false)}
              onNotify={notify}
            />
          )}

          {activeTab === 'connections' && (
            <ConnectionsPage state={state} onNotify={notify} />
          )}

          {activeTab === 'rules' && (
            <RulesPage
              rules={settings.customRules}
              mode={state.mode}
              coreRunning={state.coreRunning}
              onSetMode={handleSetMode}
              onSaveRules={handleSaveCustomRules}
              onNotify={notify}
            />
          )}

          {activeTab === 'profiles' && (
            <ProfilesPage
              profiles={profiles}
              activeProfileId={state.activeProfileId}
              autoUpdateHours={settings.autoUpdateHours}
              onChangeAutoUpdateHours={async (hours) => {
                await handleUpdateSettings({ autoUpdateHours: hours });
                notify('info', hours > 0 ? `已设为每 ${hours} 小时自动更新订阅` : '已关闭定时更新');
              }}
              onRefreshProfiles={refreshProfiles}
              onNotify={notify}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsPage
              settings={settings}
              state={state}
              logs={logs}
              downloadingCore={downloadingCore}
              downloadProgress={downloadProgress}
              togglingTun={togglingTun}
              switchingCore={switchingCore}
              configuringTunAuth={configuringTunAuth}
              onSetCoreType={handleSetCoreType}
              onToggleTun={handleToggleTun}
              onAuthorizeTun={handleAuthorizeTun}
              onRevokeTunAuth={handleRevokeTunAuth}
              onToggleAiOptimize={handleToggleAiOptimize}
              onUpdateSettings={handleUpdateSettings}
              onDownloadCore={handleDownloadCore}
              onPickCoreFile={handlePickCoreFile}
            />
          )}
        </main>
      </div>

      <Toast toast={toast} />
    </div>
  );
};
