import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, powerMonitor, shell } from 'electron';
import { store } from './store';
import { removeFileIfPresent, writeFileAtomically } from './atomic-file';
import { mihomo } from './mihomo';
import { HostsWatcher } from './hosts-watcher';
import { disableSystemProxy, enableSystemProxy, recoverSystemProxy } from './sysproxy';
import {
  authorizeCoresForTun,
  checkTunAuthorized,
  revokeTunAuthorization,
} from './elevation';
import { checkExitIp, runAiDiagnostics } from './diagnostics';
import {
  createSampleProfile,
  deleteProfileById,
  importProfileFromLocalFile,
  importProfileFromUrl,
  prepareProfileRefresh,
  pruneProfileVersions,
} from './profiles';
import { TrayManager } from './tray';
import type { ActionResult, AppSettings, CoreType, ProfileInfo, ProxyMode, RuntimeState } from '../shared/types';

const execFileAsync = promisify(execFile);

let mainWindow: BrowserWindow | null = null;
let trayManager: TrayManager | null = null;
let autoUpdateTimer: NodeJS.Timeout | null = null;
let failoverTimer: NodeJS.Timeout | null = null;
let hostsWatcher: HostsWatcher | null = null;
let isQuitting = false;

let connecting = false;
let systemProxyEnabled = false;
let tunAuthorized = false;
let lastError: string | null = null;

let pendingChange: Promise<unknown> | null = null;
let quitReady = false;
let updatingProfiles = false;
const downloadingCores = new Set<CoreType>();

const instanceLock = app.requestSingleInstanceLock();

async function refreshTunAuthorization(settings = store.getSettings()): Promise<boolean> {
  const corePath = mihomo.resolveCorePath(settings.coreType, settings);
  tunAuthorized = await checkTunAuthorized(settings.coreType, corePath);
  return tunAuthorized;
}

function shouldUseTun(settings = store.getSettings()): boolean {
  return settings.tunEnabled && tunAuthorized;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function setMacAutoLaunch(enable: boolean): void {
  if (process.platform !== 'darwin') return;
  app.setLoginItemSettings({
    openAtLogin: enable,
    openAsHidden: true,
  });
}

async function runConnectionChange<T>(change: () => Promise<T>, waitForIdle = false): Promise<T> {
  while (waitForIdle && pendingChange && !isQuitting) {
    await pendingChange.catch(() => {});
  }
  if (isQuitting || pendingChange) throw new Error('正在切换连接状态，请稍候');
  connecting = true;
  lastError = null;

  const pending = (async () => {
    try {
      await broadcastState();
      return await change();
    } catch (error) {
      lastError = errorMessage(error);
      throw error;
    } finally {
      connecting = false;
      if (!isQuitting) await broadcastState().catch(() => {});
    }
  })();
  pendingChange = pending;
  try {
    return await pending;
  } finally {
    pendingChange = null;
  }
}

interface RuntimeChange {
  // undefined keeps the current core, null stops it.
  profilePath?: string | null;
  settings: AppSettings;
  systemProxy: boolean;
}

async function configureSystemProxy(enabled: boolean, port: number): Promise<void> {
  if (enabled) await enableSystemProxy(port);
  else await disableSystemProxy();
  systemProxyEnabled = enabled;
}

async function applyRuntimeChange<T>(target: RuntimeChange, commit: () => T): Promise<T> {
  const previous = {
    pid: mihomo.getRunningPid(),
    profile: store.getActiveProfile(),
    settings: store.getSettings(),
    tun: mihomo.isTunActive(),
    systemProxy: systemProxyEnabled,
  };
  let proxyTouched = false;

  try {
    if (target.profilePath) {
      await mihomo.start(target.profilePath, target.settings, shouldUseTun(target.settings));
    }
    if (target.profilePath === null || target.systemProxy !== previous.systemProxy ||
        (target.systemProxy && target.settings.mixedPort !== previous.settings.mixedPort)) {
      proxyTouched = true;
      await configureSystemProxy(target.systemProxy, target.settings.mixedPort);
    }
    if (target.profilePath === null) await mihomo.stop();
    if (target.profilePath && !mihomo.isRunning()) throw new Error('新内核在提交前退出');
    return commit();
  } catch (error) {
    try {
      if (mihomo.getRunningPid() !== previous.pid) {
        if (previous.pid && previous.profile) {
          await mihomo.start(previous.profile.filePath, previous.settings, previous.tun);
        } else {
          await mihomo.stop();
        }
      }
      if (proxyTouched) {
        await configureSystemProxy(previous.systemProxy, previous.settings.mixedPort);
      }
    } catch (rollbackError) {
      const details = [`恢复旧连接失败：${errorMessage(rollbackError)}`];
      try {
        await configureSystemProxy(false, previous.settings.mixedPort);
      } catch (restoreError) {
        details.push(`恢复 macOS 系统代理设置失败：${errorMessage(restoreError)}`);
      }
      await mihomo.stop().catch((stopError) => details.push(errorMessage(stopError)));
      throw new Error(`${errorMessage(error)}。${details.join('；')}`);
    }
    throw error;
  }
}

function coreSettingsPatch(coreType: CoreType, filePath: string): Partial<AppSettings> {
  return coreType === 'singbox' ? { customSingboxPath: filePath } : { customCorePath: filePath };
}

async function applyCoreSettings(patch: Partial<AppSettings>, targetCore: CoreType): Promise<void> {
  const settings = { ...store.getSettings(), ...patch };
  if (!mihomo.resolveCorePath(targetCore, settings)) {
    throw new Error(`尚未安装 ${targetCore === 'singbox' ? 'sing-box' : 'Mihomo'} 内核，请先在设置中下载`);
  }
  await refreshTunAuthorization(settings);
  const profile = store.getActiveProfile();
  if (profile && settings.coreType === targetCore) {
    if (mihomo.isRunning()) {
      await applyRuntimeChange(
        { profilePath: profile.filePath, settings, systemProxy: systemProxyEnabled },
        () => store.updateSettings(patch),
      );
      return;
    }
    await mihomo.validateProfile(profile.filePath, settings, shouldUseTun(settings));
  }
  store.updateSettings(patch);
}

async function buildRuntimeState(): Promise<RuntimeState> {
  const settings = store.getSettings();
  const activeProfile = store.getActiveProfile();
  const dualCoreStatus = await mihomo.getDualCoreStatus();
  const activeCoreStatus =
    settings.coreType === 'singbox' ? dualCoreStatus.singbox : dualCoreStatus.mihomo;
  const coreRunning = mihomo.isRunning();
  const tunActive = mihomo.isTunActive();
  return {
    connected: coreRunning && (systemProxyEnabled || tunActive),
    connecting,
    coreRunning,
    systemProxy: settings.systemProxy,
    systemProxyEnabled,
    tunEnabled: settings.tunEnabled,
    tunActive,
    tunAuthorized,
    aiOptimize: settings.aiOptimize,
    aiNode: settings.aiNode || '',
    coreType: settings.coreType,
    mode: settings.mode,
    activeProfileId: activeProfile?.id ?? null,
    activeProfileName: activeProfile?.name ?? null,
    mixedPort: settings.mixedPort,
    controllerPort: mihomo.getControllerPort(),
    activeNode: coreRunning ? mihomo.getCachedActiveNode() : null,
    coreStatus: activeCoreStatus,
    dualCoreStatus,
    lastError,
  };
}

function buildTrayFavorites() {
  return (store.getSettings().favoriteNodes || []).map((name) => ({
    name,
    delay: mihomo.getCachedDelay(name),
  }));
}

async function broadcastState(): Promise<RuntimeState> {
  const state = await buildRuntimeState();
  trayManager?.update(state, buildTrayFavorites());
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('clashi:state-change', state);
  }
  return state;
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createWindow(startHidden = false): void {
  const pngPath = path.join(app.getAppPath(), 'build', 'icon.png');
  const iconPath = fs.existsSync(pngPath) ? pngPath : undefined;

  mainWindow = new BrowserWindow({
    width: 1020,
    height: 700,
    minWidth: 860,
    minHeight: 600,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 14 },
    show: false,
    backgroundColor: '#17171a',
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (!startHidden) {
      mainWindow?.show();
    }
  });

  mainWindow.on('close', (event) => {
    const { minimizeToTray } = store.getSettings();
    if (!isQuitting && minimizeToTray) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(app.getAppPath(), 'dist', 'index.html'));
  }
}

async function handleToggleConnect(forceEnable?: boolean): Promise<ActionResult<RuntimeState>> {
  try {
    await runConnectionChange(async () => {
      const connected = mihomo.isRunning() && (systemProxyEnabled || mihomo.isTunActive());
      const settings = store.getSettings();
      if (!(forceEnable ?? !connected)) {
        await applyRuntimeChange({ profilePath: null, settings, systemProxy: false }, () => {});
        return;
      }
      if (connected) return;
      const profile = store.getActiveProfile();
      if (!profile) throw new Error('请先在订阅页面导入配置');
      const wantProxy = settings.systemProxy || !shouldUseTun(settings);
      await applyRuntimeChange({ profilePath: profile.filePath, settings, systemProxy: wantProxy }, () => {
        if (wantProxy !== settings.systemProxy) store.updateSettings({ systemProxy: wantProxy });
      });
    });
    return { ok: true, data: await buildRuntimeState() };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

async function handleSetMode(mode: ProxyMode): Promise<ActionResult<RuntimeState>> {
  try {
    await runConnectionChange(async () => {
      const previous = store.getSettings().mode;
      if (previous === mode) return;
      await mihomo.setMode(mode);
      try {
        store.updateSettings({ mode });
      } catch (error) {
        await mihomo.setMode(previous).catch(() => {});
        throw error;
      }
    });
    return { ok: true, data: await buildRuntimeState() };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

async function handleSetCoreType(coreType: CoreType): Promise<ActionResult<RuntimeState>> {
  try {
    await runConnectionChange(async () => {
      if (store.getSettings().coreType !== coreType) await applyCoreSettings({ coreType }, coreType);
    });
    return { ok: true, data: await buildRuntimeState() };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

async function handleToggleSystemProxy(enable: boolean): Promise<ActionResult<RuntimeState>> {
  try {
    await runConnectionChange(async () => {
      const settings = { ...store.getSettings(), systemProxy: enable };
      let profilePath: string | null | undefined;
      if (enable && !mihomo.isRunning()) {
        profilePath = store.getActiveProfile()?.filePath;
        if (!profilePath) throw new Error('请先在订阅页面导入配置');
      } else if (!enable && !mihomo.isTunActive()) {
        profilePath = null;
      }
      await applyRuntimeChange({ profilePath, settings, systemProxy: enable }, () => store.updateSettings({ systemProxy: enable }));
    });
    return { ok: true, data: await buildRuntimeState() };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

async function handleToggleTun(
  enable: boolean
): Promise<ActionResult<{ needsElevation?: boolean; state?: RuntimeState }>> {
  if (enable) {
    await refreshTunAuthorization();
    if (!tunAuthorized) {
      return { ok: true, data: { needsElevation: true } };
    }
  }
  try {
    await runConnectionChange(async () => {
      const settings = { ...store.getSettings(), tunEnabled: enable };
      const profile = store.getActiveProfile();
      const running = mihomo.isRunning();
      if ((enable && profile) || (!enable && running)) {
        const wantProxy = enable ? settings.systemProxy : systemProxyEnabled;
        const profilePath = enable || wantProxy ? profile?.filePath : null;
        if (profilePath === undefined) throw new Error('未找到当前订阅配置');
        await applyRuntimeChange({ profilePath, settings, systemProxy: wantProxy }, () => store.updateSettings({ tunEnabled: enable }));
      } else {
        store.updateSettings({ tunEnabled: enable });
      }
    });
    return { ok: true, data: { needsElevation: false, state: await buildRuntimeState() } };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

async function handleAuthorizeTun(enableTunAfterAuth = true): Promise<ActionResult<RuntimeState>> {
  try {
    await runConnectionChange(async () => {
      const settings = store.getSettings();
      const entries: Array<{ coreType: CoreType; sourcePath: string }> = [];
      for (const ct of ['mihomo', 'singbox'] as const) {
        const resolved = mihomo.resolveCorePath(ct, settings);
        if (resolved) entries.push({ coreType: ct, sourcePath: resolved });
      }
      if (entries.length === 0) {
        throw new Error('尚未安装任何代理内核，请先下载 Mihomo 或 sing-box');
      }

      await authorizeCoresForTun(entries);
      const authorized = await refreshTunAuthorization(settings);
      if (!authorized) {
        throw new Error('内核 TUN 授权未生效，请重试');
      }

      if (enableTunAfterAuth) {
        const nextSettings = { ...settings, tunEnabled: true };
        const profile = store.getActiveProfile();
        if (profile) {
          const wantProxy = nextSettings.systemProxy;
          await applyRuntimeChange(
            { profilePath: profile.filePath, settings: nextSettings, systemProxy: wantProxy },
            () => store.updateSettings({ tunEnabled: true })
          );
        } else {
          store.updateSettings({ tunEnabled: true });
        }
      }
    });
    return { ok: true, data: await buildRuntimeState() };
  } catch (error) {
    return { ok: false, error: `管理员授权被取消或失败：${errorMessage(error)}` };
  }
}

async function handleRevokeTunAuthorization(): Promise<ActionResult<RuntimeState>> {
  try {
    await runConnectionChange(async () => {
      const settings = { ...store.getSettings(), tunEnabled: false };
      if (mihomo.isTunActive()) {
        const profile = store.getActiveProfile();
        const profilePath = systemProxyEnabled ? profile?.filePath ?? null : null;
        await applyRuntimeChange(
          { profilePath, settings, systemProxy: systemProxyEnabled },
          () => store.updateSettings({ tunEnabled: false })
        );
      } else if (store.getSettings().tunEnabled) {
        store.updateSettings({ tunEnabled: false });
      }
      await revokeTunAuthorization();
      await refreshTunAuthorization(settings);
    });
    return { ok: true, data: await buildRuntimeState() };
  } catch (error) {
    return { ok: false, error: `撤销 TUN 授权失败：${errorMessage(error)}` };
  }
}

async function refreshProfileAndApply(id: string, dueBefore?: number): Promise<ProfileInfo> {
  const { previous, updated, content } = await prepareProfileRefresh(id);
  return runConnectionChange(async () => {
    const current = store.getProfiles().find((profile) => profile.id === id);
    if (current !== previous || (dueBefore !== undefined && current.updatedAt >= dueBefore)) {
      if (current) return current;
      throw new Error('订阅已删除');
    }
    const settings = store.getSettings();
    const active = store.getActiveProfileId() === id;
    let committed = false;
    const commit = () => {
      store.upsertProfile(updated);
      committed = true;
    };
    try {
      writeFileAtomically(updated.filePath, content);
      if (active && mihomo.isRunning()) {
        await applyRuntimeChange(
          { profilePath: updated.filePath, settings, systemProxy: systemProxyEnabled },
          commit,
        );
      } else {
        if (active && mihomo.resolveCorePath(settings.coreType)) {
          await mihomo.validateProfile(updated.filePath, settings, shouldUseTun(settings));
        }
        commit();
      }
      pruneProfileVersions(id, [updated.filePath, previous.filePath]);
      return updated;
    } finally {
      if (!committed) removeFileIfPresent(updated.filePath);
    }
  }, true);
}

async function runScheduledProfileUpdates(): Promise<void> {
  const hours = store.getSettings().autoUpdateHours;
  if (!hours || hours <= 0 || updatingProfiles || isQuitting) return;
  updatingProfiles = true;
  try {
    const dueBefore = Date.now() - hours * 3600 * 1000;
    for (const profile of store.getProfiles()) {
      if (isQuitting) break;
      if (!profile.url || profile.updatedAt >= dueBefore) continue;
      await refreshProfileAndApply(profile.id, dueBefore).catch(() => {});
    }
  } finally {
    updatingProfiles = false;
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle('clashi:get-state', async () => buildRuntimeState());
  ipcMain.handle('clashi:get-settings', async () => store.getSettings());

  ipcMain.handle(
    'clashi:update-settings',
    async (_e, patch: Partial<AppSettings>): Promise<ActionResult<AppSettings>> => {
      try {
        const data = await runConnectionChange(async () => {
          const prev = store.getSettings();
          const next = { ...prev, ...patch };
          const needsRestart =
            next.mixedPort !== prev.mixedPort ||
            next.allowLan !== prev.allowLan ||
            next.controllerPort !== prev.controllerPort ||
            next.aiOptimize !== prev.aiOptimize ||
            patch.customRules !== undefined;

          for (const port of [next.mixedPort, next.controllerPort]) {
            if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口必须是 1–65535 之间的整数');
          }

          const saveSettings = () => {
            if (patch.autoLaunch !== undefined) setMacAutoLaunch(next.autoLaunch);
            try {
              return store.updateSettings(patch);
            } catch (error) {
              if (patch.autoLaunch !== undefined) {
                try { setMacAutoLaunch(prev.autoLaunch); } catch { /* Preserve the save error. */ }
              }
              throw error;
            }
          };
          const profile = store.getActiveProfile();
          return needsRestart && profile && mihomo.isRunning()
            ? await applyRuntimeChange(
              { profilePath: profile.filePath, settings: next, systemProxy: systemProxyEnabled },
              saveSettings,
            )
            : saveSettings();
        });
        return { ok: true, data };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    }
  );

  ipcMain.handle('clashi:toggle-connect', async (_e, enable?: boolean) =>
    handleToggleConnect(enable)
  );
  ipcMain.handle('clashi:set-mode', async (_e, mode: ProxyMode) => handleSetMode(mode));
  ipcMain.handle('clashi:set-core-type', async (_e, coreType: CoreType) =>
    handleSetCoreType(coreType)
  );
  ipcMain.handle('clashi:toggle-system-proxy', async (_e, enable: boolean) =>
    handleToggleSystemProxy(enable)
  );
  ipcMain.handle('clashi:toggle-tun', async (_e, enable: boolean) => handleToggleTun(enable));
  ipcMain.handle('clashi:authorize-tun', async (_e, enableTunAfterAuth?: boolean) =>
    handleAuthorizeTun(enableTunAfterAuth ?? true)
  );
  ipcMain.handle('clashi:revoke-tun-auth', async () => handleRevokeTunAuthorization());

  ipcMain.handle('clashi:set-ai-node', async (_e, nodeName: string) => {
    try {
      await runConnectionChange(() => mihomo.setAiNode(nodeName));
      const state = await broadcastState();
      return { ok: true, data: state };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('clashi:get-proxies', async () => {
    try {
      const data = await mihomo.getProxies();
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('clashi:select-proxy', async (_e, groupName: string, proxyName: string) => {
    try {
      const data = await mihomo.selectProxy(groupName, proxyName);
      await broadcastState();
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('clashi:test-proxy-delay', async (_e, proxyName: string) => {
    try {
      const delay = await mihomo.testProxyDelay(proxyName);
      // Only broadcast global state if this is the active node (prevents unnecessary full-list reloads)
      const active = mihomo.getCachedActiveNode();
      if (active && (active.resolvedName === proxyName || active.selectedName === proxyName)) {
        await broadcastState();
      }
      return { ok: true, data: delay };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle(
    'clashi:test-group-delays',
    async (_e, groupName: string, targetNodes?: string[]) => {
      try {
        const data = await mihomo.testGroupDelays(groupName, targetNodes);
        await mihomo.getProxies().catch(() => {});
        await broadcastState();
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
  );

  ipcMain.handle(
    'clashi:auto-select-best-proxy',
    async (_e, groupName?: string, targetNodes?: string[]) => {
      try {
        const data = await mihomo.autoSelectBestProxy(groupName, targetNodes);
        await broadcastState();
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
  );

  // AI Diagnostics, Exit IP & Connections
  ipcMain.handle('clashi:run-ai-diagnostics', async () => {
    try {
      if (!mihomo.isRunning()) {
        throw new Error('请先开启系统代理后再进行 AI 连通性体检');
      }
      const data = await runAiDiagnostics(store.getSettings().mixedPort);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('clashi:check-exit-ip', async () => {
    try {
      if (!mihomo.isRunning()) {
        throw new Error('请先开启代理连接后再检测出口 IP');
      }
      const data = await checkExitIp(store.getSettings().mixedPort);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('clashi:get-connections', async () => {
    try {
      const data = await mihomo.getConnections();
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('clashi:close-connection', async (_e, id: string) => {
    try {
      await mihomo.closeConnection(id);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('clashi:close-all-connections', async () => {
    try {
      await mihomo.closeAllConnections();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // Profiles & Clipboard
  ipcMain.handle('clashi:list-profiles', async () => store.getProfiles());
  ipcMain.handle('clashi:read-clipboard', async () => clipboard.readText() || '');

  ipcMain.handle('clashi:import-profile-url', async (_e, url: string, name?: string) => {
    try {
      const profile = await importProfileFromUrl(url, name);
      await broadcastState();
      return { ok: true, data: profile };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('clashi:import-profile-file', async () => {
    try {
      const win = mainWindow ?? undefined;
      const res = await dialog.showOpenDialog(win!, {
        title: '选择 Clash / Mihomo YAML 配置文件',
        filters: [{ name: 'YAML 配置文件', extensions: ['yaml', 'yml'] }],
        properties: ['openFile'],
      });
      if (res.canceled || !res.filePaths[0]) {
        return { ok: false, error: '已取消导入' };
      }
      const profile = importProfileFromLocalFile(res.filePaths[0]);
      await broadcastState();
      return { ok: true, data: profile };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('clashi:create-sample-profile', async () => {
    try {
      const profile = createSampleProfile();
      await broadcastState();
      return { ok: true, data: profile };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('clashi:update-profile', async (_e, id: string) => {
    try {
      return { ok: true, data: await refreshProfileAndApply(id) };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle('clashi:select-profile', async (_e, id: string) => {
    try {
      await runConnectionChange(async () => {
        const target = store.getProfiles().find((profile) => profile.id === id);
        if (!target) throw new Error('订阅配置不存在');
        if (id === store.getActiveProfileId()) return;
        const settings = store.getSettings();
        if (mihomo.isRunning()) {
          await applyRuntimeChange(
            { profilePath: target.filePath, settings, systemProxy: systemProxyEnabled },
            () => store.setActiveProfileId(id),
          );
        } else {
          if (mihomo.resolveCorePath(settings.coreType)) {
            await mihomo.validateProfile(target.filePath, settings, shouldUseTun(settings));
          }
          store.setActiveProfileId(id);
        }
      });
      return { ok: true, data: await buildRuntimeState() };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle('clashi:delete-profile', async (_e, id: string) => {
    try {
      await runConnectionChange(async () => {
        if (store.getActiveProfileId() !== id || !mihomo.isRunning()) {
          deleteProfileById(id);
          return;
        }
        const replacement = store.getProfiles().find((profile) => profile.id !== id);
        await applyRuntimeChange({
          profilePath: replacement?.filePath ?? null,
          settings: store.getSettings(),
          systemProxy: Boolean(replacement) && systemProxyEnabled,
        }, () => deleteProfileById(id));
      });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle('clashi:get-core-status', async () => mihomo.getCoreStatus());

  ipcMain.handle('clashi:download-core', async (_e, coreType?: CoreType) => {
    const target = coreType ?? store.getSettings().coreType;
    if (downloadingCores.has(target)) return { ok: false, error: '该内核正在下载' };
    downloadingCores.add(target);
    let downloaded: string | undefined;
    const report = (progress: { percent: number; text: string }) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('clashi:download-progress', progress);
      }
    };
    try {
      downloaded = await mihomo.downloadCore(target, report);
      const executable = downloaded;
      await runConnectionChange(async () => {
        const previous = mihomo.resolveCorePath(target);
        await applyCoreSettings(coreSettingsPatch(target, executable), target);
        try { mihomo.removeSupersededDownloads(target, [executable, previous]); } catch { /* Installation already succeeded. */ }
      }, true);
    } catch (error) {
      if (downloaded) removeFileIfPresent(downloaded);
      return { ok: false, error: errorMessage(error) };
    } finally {
      downloadingCores.delete(target);
    }

    report({ percent: 100, text: '内核安装完成' });
    return { ok: true, data: await mihomo.getCoreStatus(target) };
  });

  ipcMain.handle('clashi:pick-core-file', async (_e, coreType?: CoreType) => {
    try {
      const target = coreType ?? store.getSettings().coreType;
      const label = target === 'singbox' ? 'sing-box' : 'Mihomo';
      const res = await dialog.showOpenDialog(mainWindow!, {
        title: `选择 macOS ${label} 内核可执行文件`,
        properties: ['openFile'],
      });
      const executable = res.filePaths[0];
      if (res.canceled || !executable) return { ok: false, error: '已取消选择' };
      try {
        fs.chmodSync(executable, 0o755);
      } catch {
        // ignore if read-only volume
      }
      if (process.platform === 'darwin') {
        await execFileAsync('/usr/bin/xattr', ['-d', 'com.apple.quarantine', executable], { timeout: 3_000 }).catch(() => {});
      }
      await runConnectionChange(async () => {
        await applyCoreSettings(coreSettingsPatch(target, executable), target);
      });
      return { ok: true, data: await mihomo.getCoreStatus(target) };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle('clashi:open-core-folder', async () => {
    await shell.openPath(store.coreDir);
  });

  // Logs & Window controls
  ipcMain.handle('clashi:get-logs', async () => mihomo.getLogs());
  ipcMain.handle('clashi:window-minimize', () => mainWindow?.minimize());
  ipcMain.handle('clashi:window-maximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.handle('clashi:window-close', () => mainWindow?.close());
}

async function cleanupBeforeQuit(): Promise<void> {
  if (autoUpdateTimer) clearInterval(autoUpdateTimer);
  if (failoverTimer) clearInterval(failoverTimer);
  hostsWatcher?.stop();
  autoUpdateTimer = null;
  failoverTimer = null;
  hostsWatcher = null;
  await configureSystemProxy(false, store.getSettings().mixedPort).catch((error) => {
    console.error('恢复 macOS 系统代理设置失败', errorMessage(error));
  });
  await mihomo.stop().catch((error) => {
    console.error('停止代理内核失败', errorMessage(error));
  });
}

async function requestQuit(): Promise<void> {
  if (isQuitting) return;
  isQuitting = true;
  await pendingChange?.catch(() => {});
  await cleanupBeforeQuit();
  trayManager?.destroy();
  quitReady = true;
  app.quit();
}

let lastRecovery = 0;

async function recoverAfterCoreExit(reason: string, wasTunActive: boolean): Promise<void> {
  await pendingChange?.catch(() => {});
  if (isQuitting || mihomo.isRunning()) return;
  await runConnectionChange(async () => {
    const profile = store.getActiveProfile();
    const settings = store.getSettings();
    try {
      if (!profile || (!systemProxyEnabled && !wasTunActive) || Date.now() - lastRecovery < 15_000) {
        throw new Error(reason);
      }
      lastRecovery = Date.now();
      await mihomo.start(profile.filePath, settings, wasTunActive);
    } catch (error) {
      try {
        await configureSystemProxy(false, settings.mixedPort);
      } catch (restoreError) {
        throw new Error(`${errorMessage(error)}。恢复 macOS 系统代理设置失败：${errorMessage(restoreError)}`);
      }
      throw error;
    }
  }).catch(() => {});
}

function setupMacApplicationMenu(): void {
  if (process.platform !== 'darwin') return;
  const menu = Menu.buildFromTemplate([
    {
      label: app.name,
      submenu: [
        { role: 'about', label: '关于 Clashi' },
        { type: 'separator' },
        { role: 'hide', label: '隐藏 Clashi' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        {
          label: '退出 Clashi',
          accelerator: 'Command+Q',
          click: () => { void requestQuit(); },
        },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '拷贝' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        { role: 'close', label: '关闭窗口' },
      ],
    },
  ]);
  Menu.setApplicationMenu(menu);
}

app.whenReady().then(async () => {
  if (!instanceLock) {
    app.exit(0);
    return;
  }
  setupMacApplicationMenu();
  app.on('second-instance', showMainWindow);
  app.on('activate', showMainWindow);

  store.load();
  await mihomo.cleanupOrphanedCoreProcesses().catch(() => {});
  const externalProxy = await recoverSystemProxy().catch((error) => {
    lastError = `恢复 macOS 系统代理失败：${errorMessage(error)}`;
    return true;
  });

  await refreshTunAuthorization();
  if (!tunAuthorized && store.getSettings().tunEnabled) {
    store.updateSettings({ tunEnabled: false });
  }

  const loginItem = process.platform === 'darwin' ? app.getLoginItemSettings() : null;
  const startHidden = Boolean(loginItem?.wasOpenedAsHidden) || process.argv.includes('--silent-tray');

  registerIpcHandlers();

  mihomo.setListeners({
    onTraffic: (tick) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('clashi:traffic', tick);
      }
    },
    onLog: (entry) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('clashi:log', entry);
      }
    },
    onUnexpectedExit: (reason, wasTunActive) => {
      void recoverAfterCoreExit(reason, wasTunActive);
    },
  });

  powerMonitor.on('resume', () => {
    if (isQuitting) return;
    // Mac 从休眠唤醒后若配置了系统代理且内核意外退出，尝试自动恢复
    if (systemProxyEnabled && !mihomo.isRunning() && !connecting) {
      void recoverAfterCoreExit('系统休眠唤醒后重新建立连接', shouldUseTun());
    }
  });

  createWindow(startHidden);

  const initialState = await buildRuntimeState();
  trayManager = new TrayManager({
    onShowWindow: () => showMainWindow(),
    onToggleConnect: () => {
      void handleToggleConnect();
    },
    onToggleSystemProxy: (enable) => {
      void handleToggleSystemProxy(enable);
    },
    onToggleTun: async (enable) => {
      const res = await handleToggleTun(enable);
      if (res.ok && res.data?.needsElevation) {
        void handleAuthorizeTun(true);
      }
    },
    onSetMode: (mode) => {
      void handleSetMode(mode);
    },
    onSelectFavorite: async (nodeName) => {
      try {
        const payload = await mihomo.getProxies();
        const groupName = payload.activeNode?.groupName;
        if (groupName) {
          await mihomo.selectProxy(groupName, nodeName);
          await broadcastState();
        }
      } catch {
        // ignore
      }
    },
    onQuit: () => { void requestQuit(); },
  });
  trayManager.init(initialState, buildTrayFavorites());

  // Schedule background subscription auto-updates (checked every 30 min)
  autoUpdateTimer = setInterval(() => {
    void runScheduledProfileUpdates();
  }, 30 * 60 * 1000);
  setTimeout(() => {
    void runScheduledProfileUpdates();
  }, 15000);

  // Lightweight node health watchdog for auto-failover (every 30s)
  failoverTimer = setInterval(async () => {
    if (connecting || isQuitting) return;
    const ev = await mihomo.checkHealthAndFailover();
    if (ev) {
      await broadcastState();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('clashi:failover', ev);
      }
    }
  }, 30 * 1000);

  // Watch system hosts file changes so sing-box automatically reloads updated local hosts mappings
  hostsWatcher = new HostsWatcher({
    onChange: () => {
      if (isQuitting || !mihomo.isRunning() || mihomo.getRunningCoreType() !== 'singbox') return;
      void runConnectionChange(async () => {
        const profile = store.getActiveProfile();
        const settings = store.getSettings();
        if (!profile || !mihomo.isRunning() || mihomo.getRunningCoreType() !== 'singbox') return;
        await applyRuntimeChange(
          { profilePath: profile.filePath, settings, systemProxy: systemProxyEnabled },
          () => undefined
        );
      }, true).catch(() => {});
    },
  });
  hostsWatcher.start();

  const shouldAutoConnect =
    (process.argv.includes('--auto-connect') || store.getSettings().autoConnect) &&
    Boolean(store.getActiveProfile()) &&
    Boolean(mihomo.resolveCorePath(store.getSettings().coreType));

  if (shouldAutoConnect && !externalProxy) {
    setTimeout(() => {
      if (!mihomo.isRunning() && !connecting) {
        void handleToggleConnect(true);
      }
    }, 450);
  }
});

app.on('before-quit', (event) => {
  if (quitReady) return;
  event.preventDefault();
  void requestQuit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !store.getSettings().minimizeToTray) {
    void requestQuit();
  }
});
