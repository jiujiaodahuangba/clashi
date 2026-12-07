import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { store } from './store';
import { writeFileAtomically } from './atomic-file';

const execFileAsync = promisify(execFile);

const NETWORKSETUP_BIN = '/usr/sbin/networksetup';

export const DEFAULT_BYPASS_DOMAINS = [
  '127.0.0.1',
  'localhost',
  '*.local',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '169.254.0.0/16',
  '::1',
  'fe80::/10',
];

const IGNORED_SERVICE_PATTERN = /^(Bluetooth PAN|Thunderbolt Bridge|iPhone USB)$/i;

export interface SingleProxyState {
  enabled: boolean;
  server: string;
  port: number;
}

export interface ServiceProxySnapshot {
  web: SingleProxyState;
  secureWeb: SingleProxyState;
  socks: SingleProxyState;
  bypassDomains: string[];
}

interface MacProxyJournal {
  services: Record<string, ServiceProxySnapshot>;
  port: number;
  previousPort?: number;
  installed?: boolean;
}

function journalPath(): string {
  return path.join(store.userDataDir, 'system-proxy-recovery.json');
}

function readJournal(): MacProxyJournal | null {
  if (!fs.existsSync(journalPath())) return null;
  const journal = JSON.parse(fs.readFileSync(journalPath(), 'utf8')) as MacProxyJournal;
  if (!journal || typeof journal.services !== 'object' || !Number.isInteger(journal.port)) {
    throw new Error('macOS 系统代理恢复记录损坏');
  }
  return journal;
}

/**
 * 解析 `networksetup -listallnetworkservices` 输出，返回所有启用的网络服务名。
 */
export function parseNetworkServices(stdout: string): string[] {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const enabled: string[] = [];
  for (const line of lines) {
    if (line.startsWith('An asterisk (*)')) continue;
    if (line.startsWith('*')) continue; // 已停用的网络服务
    enabled.push(line);
  }

  const preferred = enabled.filter((name) => !IGNORED_SERVICE_PATTERN.test(name));
  return preferred.length > 0 ? preferred : enabled;
}

/**
 * 解析 `networksetup -getwebproxy / -getsecurewebproxy / -getsocksfirewallproxy` 输出。
 */
export function parseProxyState(stdout: string): SingleProxyState {
  let enabled = false;
  let server = '';
  let port = 0;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    const enabledMatch = /^Enabled:\s*(Yes|No)$/i.exec(line);
    if (enabledMatch) {
      enabled = enabledMatch[1].toLowerCase() === 'yes';
      continue;
    }
    const serverMatch = /^Server:\s*(.*)$/i.exec(line);
    if (serverMatch) {
      server = serverMatch[1].trim();
      continue;
    }
    const portMatch = /^Port:\s*(\d+)$/i.exec(line);
    if (portMatch) {
      port = Number(portMatch[1]);
    }
  }

  return { enabled, server, port };
}

/**
 * 解析 `networksetup -getproxybypassdomains` 输出。
 */
export function parseBypassDomains(stdout: string): string[] {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) return [];
  if (lines.some((line) => /There aren't any bypass domains/i.test(line))) {
    return [];
  }
  return lines;
}

async function runNetworksetup(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(NETWORKSETUP_BIN, args, {
    timeout: 6_000,
  });
  return stdout;
}

async function listActiveServices(): Promise<string[]> {
  const stdout = await runNetworksetup(['-listallnetworkservices']);
  return parseNetworkServices(stdout);
}

async function readServiceProxy(service: string): Promise<ServiceProxySnapshot> {
  const [webOut, secureOut, socksOut, bypassOut] = await Promise.all([
    runNetworksetup(['-getwebproxy', service]),
    runNetworksetup(['-getsecurewebproxy', service]),
    runNetworksetup(['-getsocksfirewallproxy', service]),
    runNetworksetup(['-getproxybypassdomains', service]),
  ]);
  return {
    web: parseProxyState(webOut),
    secureWeb: parseProxyState(secureOut),
    socks: parseProxyState(socksOut),
    bypassDomains: parseBypassDomains(bypassOut),
  };
}

function isOwnedByPort(state: SingleProxyState, port: number): boolean {
  return state.enabled && (state.server === '127.0.0.1' || state.server === 'localhost') && state.port === port;
}

function isServiceOwned(snapshot: ServiceProxySnapshot, port: number, previousPort?: number): boolean {
  const ports = previousPort ? [port, previousPort] : [port];
  return ports.some(
    (p) =>
      isOwnedByPort(snapshot.web, p) ||
      isOwnedByPort(snapshot.secureWeb, p) ||
      isOwnedByPort(snapshot.socks, p)
  );
}

async function applyServiceProxy(service: string, port: number): Promise<void> {
  const portStr = String(port);
  await runNetworksetup(['-setwebproxy', service, '127.0.0.1', portStr]);
  await runNetworksetup(['-setwebproxystate', service, 'on']);
  await runNetworksetup(['-setsecurewebproxy', service, '127.0.0.1', portStr]);
  await runNetworksetup(['-setsecurewebproxystate', service, 'on']);
  await runNetworksetup(['-setsocksfirewallproxy', service, '127.0.0.1', portStr]);
  await runNetworksetup(['-setsocksfirewallproxystate', service, 'on']);
  await runNetworksetup(['-setproxybypassdomains', service, ...DEFAULT_BYPASS_DOMAINS]);
}

async function restoreSingleProxy(
  service: string,
  kind: 'web' | 'secureWeb' | 'socks',
  target: SingleProxyState
): Promise<void> {
  const setCmd =
    kind === 'web'
      ? '-setwebproxy'
      : kind === 'secureWeb'
        ? '-setsecurewebproxy'
        : '-setsocksfirewallproxy';
  const stateCmd =
    kind === 'web'
      ? '-setwebproxystate'
      : kind === 'secureWeb'
        ? '-setsecurewebproxystate'
        : '-setsocksfirewallproxystate';

  if (target.enabled && target.server && target.port > 0) {
    await runNetworksetup([setCmd, service, target.server, String(target.port)]);
    await runNetworksetup([stateCmd, service, 'on']);
  } else {
    await runNetworksetup([stateCmd, service, 'off']);
  }
}

async function restoreServiceProxy(service: string, original: ServiceProxySnapshot): Promise<void> {
  await restoreSingleProxy(service, 'web', original.web);
  await restoreSingleProxy(service, 'secureWeb', original.secureWeb);
  await restoreSingleProxy(service, 'socks', original.socks);
  if (original.bypassDomains.length > 0) {
    await runNetworksetup(['-setproxybypassdomains', service, ...original.bypassDomains]);
  } else {
    await runNetworksetup(['-setproxybypassdomains', service, 'Empty']);
  }
}

export async function enableSystemProxy(port: number): Promise<void> {
  if (process.platform !== 'darwin') return;
  const services = await listActiveServices();
  if (services.length === 0) {
    throw new Error('未检测到可用的 macOS 网络服务（如 Wi-Fi 或以太网）');
  }

  const previous = readJournal();
  const snapshots: Record<string, ServiceProxySnapshot> = {};

  for (const service of services) {
    const current = await readServiceProxy(service);
    if (previous?.services[service] && isServiceOwned(current, previous.port, previous.previousPort)) {
      snapshots[service] = previous.services[service];
    } else {
      snapshots[service] = current;
    }
  }

  const journal: MacProxyJournal = {
    services: snapshots,
    port,
    previousPort: previous?.port,
  };
  writeFileAtomically(journalPath(), JSON.stringify(journal, null, 2));

  let appliedCount = 0;
  let lastErr: unknown;
  for (const service of services) {
    try {
      await applyServiceProxy(service, port);
      appliedCount++;
    } catch (err) {
      lastErr = err;
    }
  }

  if (appliedCount === 0) {
    throw lastErr instanceof Error ? lastErr : new Error('设置 macOS 系统代理失败');
  }

  // 若旧 journal 记录了当前已不在活跃列表中的次要服务（如刚拔掉的扩展坞网卡），尝试清理其旧端口残留
  if (previous) {
    const activeSet = new Set(services);
    for (const [oldService, origSnapshot] of Object.entries(previous.services)) {
      if (activeSet.has(oldService)) continue;
      try {
        const cur = await readServiceProxy(oldService);
        if (isServiceOwned(cur, previous.port, previous.previousPort)) {
          await restoreServiceProxy(oldService, origSnapshot);
        }
      } catch {
        // ignore
      }
    }
  }

  writeFileAtomically(
    journalPath(),
    JSON.stringify({ services: snapshots, port, installed: true }, null, 2)
  );
}

/**
 * 恢复系统代理到开启 Clashi 之前的原始状态。
 * 返回值表示是否检测到外部代理程序接管了系统代理（用于启动时决定是否跳过自动连接）。
 */
export async function recoverSystemProxy(): Promise<boolean> {
  if (process.platform !== 'darwin') return false;
  const journal = readJournal();
  if (!journal) return false;

  const activeServices = new Set(await listActiveServices().catch(() => [] as string[]));
  let externalTakeover = false;

  for (const [service, original] of Object.entries(journal.services)) {
    if (activeServices.size > 0 && !activeServices.has(service)) continue;
    try {
      const current = await readServiceProxy(service);
      if (isServiceOwned(current, journal.port, journal.previousPort)) {
        await restoreServiceProxy(service, original);
      } else if (journal.installed && (current.web.enabled || current.secureWeb.enabled || current.socks.enabled)) {
        externalTakeover = true;
      }
    } catch {
      // 单个网络服务已移除或不可写时不阻断其余服务恢复
    }
  }

  try {
    fs.unlinkSync(journalPath());
  } catch {
    // ignore
  }
  return externalTakeover;
}

export async function disableSystemProxy(): Promise<void> {
  await recoverSystemProxy();
}
