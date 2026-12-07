import { contextBridge, ipcRenderer } from 'electron';
import type {
  AppSettings,
  ClashiAPI,
  CoreType,
  FailoverEvent,
  LogEntry,
  ProxyMode,
  RuntimeState,
  TrafficTick,
} from '../shared/types';

const api: ClashiAPI = {
  getState: () => ipcRenderer.invoke('clashi:get-state'),
  getSettings: () => ipcRenderer.invoke('clashi:get-settings'),
  updateSettings: (patch: Partial<AppSettings>) =>
    ipcRenderer.invoke('clashi:update-settings', patch),

  toggleConnect: (enable?: boolean) => ipcRenderer.invoke('clashi:toggle-connect', enable),
  setMode: (mode: ProxyMode) => ipcRenderer.invoke('clashi:set-mode', mode),
  setCoreType: (coreType: CoreType) => ipcRenderer.invoke('clashi:set-core-type', coreType),
  toggleSystemProxy: (enable: boolean) => ipcRenderer.invoke('clashi:toggle-system-proxy', enable),
  toggleTun: (enable: boolean) => ipcRenderer.invoke('clashi:toggle-tun', enable),
  authorizeTun: (enableTunAfterAuth?: boolean) =>
    ipcRenderer.invoke('clashi:authorize-tun', enableTunAfterAuth),
  revokeTunAuthorization: () => ipcRenderer.invoke('clashi:revoke-tun-auth'),
  setAiNode: (nodeName: string) => ipcRenderer.invoke('clashi:set-ai-node', nodeName),
  getProxies: () => ipcRenderer.invoke('clashi:get-proxies'),
  selectProxy: (groupName: string, proxyName: string) =>
    ipcRenderer.invoke('clashi:select-proxy', groupName, proxyName),
  testProxyDelay: (proxyName: string) => ipcRenderer.invoke('clashi:test-proxy-delay', proxyName),
  testGroupDelays: (groupName: string, targetNodes?: string[]) =>
    ipcRenderer.invoke('clashi:test-group-delays', groupName, targetNodes),
  autoSelectBestProxy: (groupName?: string, targetNodes?: string[]) =>
    ipcRenderer.invoke('clashi:auto-select-best-proxy', groupName, targetNodes),

  runAiDiagnostics: () => ipcRenderer.invoke('clashi:run-ai-diagnostics'),
  checkExitIp: () => ipcRenderer.invoke('clashi:check-exit-ip'),
  getConnections: () => ipcRenderer.invoke('clashi:get-connections'),
  closeConnection: (id: string) => ipcRenderer.invoke('clashi:close-connection', id),
  closeAllConnections: () => ipcRenderer.invoke('clashi:close-all-connections'),

  listProfiles: () => ipcRenderer.invoke('clashi:list-profiles'),
  importProfileUrl: (url: string, name?: string) =>
    ipcRenderer.invoke('clashi:import-profile-url', url, name),
  importProfileFile: () => ipcRenderer.invoke('clashi:import-profile-file'),
  createSampleProfile: () => ipcRenderer.invoke('clashi:create-sample-profile'),
  updateProfile: (id: string) => ipcRenderer.invoke('clashi:update-profile', id),
  selectProfile: (id: string) => ipcRenderer.invoke('clashi:select-profile', id),
  deleteProfile: (id: string) => ipcRenderer.invoke('clashi:delete-profile', id),
  readClipboard: () => ipcRenderer.invoke('clashi:read-clipboard'),

  getCoreStatus: () => ipcRenderer.invoke('clashi:get-core-status'),
  downloadCore: (coreType?: CoreType) => ipcRenderer.invoke('clashi:download-core', coreType),
  pickCoreFile: (coreType?: CoreType) => ipcRenderer.invoke('clashi:pick-core-file', coreType),
  openCoreFolder: () => ipcRenderer.invoke('clashi:open-core-folder'),

  getLogs: () => ipcRenderer.invoke('clashi:get-logs'),
  windowMinimize: () => ipcRenderer.invoke('clashi:window-minimize'),
  windowMaximize: () => ipcRenderer.invoke('clashi:window-maximize'),
  windowClose: () => ipcRenderer.invoke('clashi:window-close'),

  onStateChange: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, state: RuntimeState) => cb(state);
    ipcRenderer.on('clashi:state-change', handler);
    return () => ipcRenderer.removeListener('clashi:state-change', handler);
  },
  onTraffic: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, tick: TrafficTick) => cb(tick);
    ipcRenderer.on('clashi:traffic', handler);
    return () => ipcRenderer.removeListener('clashi:traffic', handler);
  },
  onLog: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, entry: LogEntry) => cb(entry);
    ipcRenderer.on('clashi:log', handler);
    return () => ipcRenderer.removeListener('clashi:log', handler);
  },
  onFailover: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, ev: FailoverEvent) => cb(ev);
    ipcRenderer.on('clashi:failover', handler);
    return () => ipcRenderer.removeListener('clashi:failover', handler);
  },
  onDownloadProgress: (cb) => {
    const handler = (
      _e: Electron.IpcRendererEvent,
      progress: { percent: number; text: string }
    ) => cb(progress);
    ipcRenderer.on('clashi:download-progress', handler);
    return () => ipcRenderer.removeListener('clashi:download-progress', handler);
  },
};

contextBridge.exposeInMainWorld('clashi', api);
