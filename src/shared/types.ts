export type ProxyMode = 'rule' | 'global' | 'direct';
export type ThemeMode = 'system' | 'light' | 'dark';
export type CoreType = 'mihomo' | 'singbox';
export type NodeSortMode = 'default' | 'delay' | 'name';
export type CustomRuleType = 'DOMAIN-SUFFIX' | 'DOMAIN-KEYWORD' | 'DOMAIN' | 'IP-CIDR';
export type CustomRuleAction = 'PROXY' | 'DIRECT' | 'REJECT';

export interface CustomRule {
  id: string;
  type: CustomRuleType;
  pattern: string;
  action: CustomRuleAction;
  enabled: boolean;
  note?: string;
}

export interface AppSettings {
  coreType: CoreType;
  mixedPort: number;
  controllerPort: number;
  allowLan: boolean;
  mode: ProxyMode;
  autoLaunch: boolean;
  minimizeToTray: boolean;
  theme: ThemeMode;
  customCorePath: string;
  customSingboxPath: string;
  delayTestUrl: string;
  preferredGroup: string;
  systemProxy: boolean;
  tunEnabled: boolean;
  aiOptimize: boolean;
  aiNode: string;
  autoConnect: boolean;
  autoFailover: boolean;
  favoriteNodes: string[];
  groupOrder: string[];
  nodeSortMode: NodeSortMode;
  customRules: CustomRule[];
  autoUpdateHours: number;
}

export interface ProfileInfo {
  id: string;
  name: string;
  url?: string;
  filePath: string;
  updatedAt: number;
  proxyCount: number;
  upload?: number;
  download?: number;
  total?: number;
  expire?: number;
}

export interface CoreStatus {
  installed: boolean;
  path: string | null;
  version: string | null;
  running: boolean;
  pid: number | null;
}

export interface DualCoreStatus {
  activeCore: CoreType;
  mihomo: CoreStatus;
  singbox: CoreStatus;
}

export interface ActiveNodeSummary {
  groupName: string;
  selectedName: string;
  resolvedName: string;
  nodeType: string;
  delay?: number;
}

export interface RuntimeState {
  connected: boolean;
  connecting: boolean;
  coreRunning: boolean;
  systemProxy: boolean;
  systemProxyEnabled: boolean;
  tunEnabled: boolean;
  tunActive: boolean;
  tunAuthorized: boolean;
  aiOptimize: boolean;
  aiNode: string;
  coreType: CoreType;
  mode: ProxyMode;
  activeProfileId: string | null;
  activeProfileName: string | null;
  mixedPort: number;
  controllerPort: number;
  activeNode: ActiveNodeSummary | null;
  coreStatus: CoreStatus;
  dualCoreStatus: DualCoreStatus;
  lastError: string | null;
}

export interface TrafficTick {
  up: number;
  down: number;
  totalUp: number;
  totalDown: number;
  timestamp: number;
}

export interface ProxyNode {
  name: string;
  type: string;
  delay?: number;
  udp?: boolean;
  now?: string;
}

export interface ProxyGroup {
  name: string;
  type: string;
  now: string;
  resolvedNow: string;
  all: string[];
}

export interface ProxiesPayload {
  groups: ProxyGroup[];
  nodes: Record<string, ProxyNode>;
  activeNode: ActiveNodeSummary | null;
}

export interface AiCheckResult {
  id: string;
  name: string;
  target: string;
  ok: boolean;
  latencyMs: number;
  statusCode?: number;
  note: string;
}

export interface ExitIpInfo {
  ip: string;
  country: string;
  countryCode: string;
  city: string;
  isp: string;
  checkedAt: number;
}

export interface FailoverEvent {
  groupName: string;
  fromNode: string;
  toNode: string;
  delay: number;
}

export interface ConnectionItem {
  id: string;
  host: string;
  port: string;
  network: string;
  process: string;
  chains: string[];
  rule: string;
  upload: number;
  download: number;
  start: string;
}

export interface ConnectionsPayload {
  downloadTotal: number;
  uploadTotal: number;
  connections: ConnectionItem[];
}

export interface LogEntry {
  id: number;
  time: string;
  level: 'info' | 'warning' | 'error';
  message: string;
}

export interface ActionResult<T = void> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface ClashiAPI {
  // State & settings
  getState: () => Promise<RuntimeState>;
  getSettings: () => Promise<AppSettings>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<ActionResult<AppSettings>>;

  // Core & Proxy control
  toggleConnect: (enable?: boolean) => Promise<ActionResult<RuntimeState>>;
  setMode: (mode: ProxyMode) => Promise<ActionResult<RuntimeState>>;
  setCoreType: (coreType: CoreType) => Promise<ActionResult<RuntimeState>>;
  toggleSystemProxy: (enable: boolean) => Promise<ActionResult<RuntimeState>>;
  toggleTun: (
    enable: boolean
  ) => Promise<ActionResult<{ needsElevation?: boolean; state?: RuntimeState }>>;
  authorizeTun: (enableTunAfterAuth?: boolean) => Promise<ActionResult<RuntimeState>>;
  revokeTunAuthorization: () => Promise<ActionResult<RuntimeState>>;
  setAiNode: (nodeName: string) => Promise<ActionResult<RuntimeState>>;
  getProxies: () => Promise<ActionResult<ProxiesPayload>>;
  selectProxy: (groupName: string, proxyName: string) => Promise<ActionResult<ProxiesPayload>>;
  testProxyDelay: (proxyName: string) => Promise<ActionResult<number>>;
  testGroupDelays: (
    groupName: string,
    targetNodes?: string[]
  ) => Promise<ActionResult<Record<string, number>>>;
  autoSelectBestProxy: (
    groupName?: string,
    targetNodes?: string[]
  ) => Promise<
    ActionResult<{
      groupName: string;
      proxyName: string;
      delay: number;
      proxies: ProxiesPayload;
    }>
  >;

  // AI Diagnostics, Exit IP & Connections
  runAiDiagnostics: () => Promise<ActionResult<AiCheckResult[]>>;
  checkExitIp: () => Promise<ActionResult<ExitIpInfo>>;
  getConnections: () => Promise<ActionResult<ConnectionsPayload>>;
  closeConnection: (id: string) => Promise<ActionResult<void>>;
  closeAllConnections: () => Promise<ActionResult<void>>;

  // Profiles & Clipboard
  listProfiles: () => Promise<ProfileInfo[]>;
  importProfileUrl: (url: string, name?: string) => Promise<ActionResult<ProfileInfo>>;
  importProfileFile: () => Promise<ActionResult<ProfileInfo>>;
  createSampleProfile: () => Promise<ActionResult<ProfileInfo>>;
  updateProfile: (id: string) => Promise<ActionResult<ProfileInfo>>;
  selectProfile: (id: string) => Promise<ActionResult<RuntimeState>>;
  deleteProfile: (id: string) => Promise<ActionResult<void>>;
  readClipboard: () => Promise<string>;

  // Core management
  getCoreStatus: () => Promise<CoreStatus>;
  downloadCore: (coreType?: CoreType) => Promise<ActionResult<CoreStatus>>;
  pickCoreFile: (coreType?: CoreType) => Promise<ActionResult<CoreStatus>>;
  openCoreFolder: () => Promise<void>;

  // Logs & Window controls
  getLogs: () => Promise<LogEntry[]>;
  windowMinimize: () => Promise<void>;
  windowMaximize: () => Promise<void>;
  windowClose: () => Promise<void>;

  // Subscriptions to main events
  onStateChange: (cb: (state: RuntimeState) => void) => () => void;
  onTraffic: (cb: (tick: TrafficTick) => void) => () => void;
  onLog: (cb: (entry: LogEntry) => void) => () => void;
  onFailover: (cb: (ev: FailoverEvent) => void) => () => void;
  onDownloadProgress: (cb: (progress: { percent: number; text: string }) => void) => () => void;
}
