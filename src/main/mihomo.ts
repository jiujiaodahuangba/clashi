import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { app } from 'electron';
import yaml from 'js-yaml';
import { removeFileIfPresent, writeFileAtomically } from './atomic-file';
import { store } from './store';
import { AI_DELAY_TEST_URL, AI_GROUP_NAME, AI_OPTIMIZE_DOMAINS } from './ai-rules';
import { buildSingboxConfig, normalizeRulePattern } from './singbox-converter';
import { selectConnectionIds, type ConnScope, type RawChainConn } from './conn-scope';
import { stopPrivilegedCoreProcess, TUN_CTL_PATH } from './elevation';
import type {
  ActiveNodeSummary,
  AppSettings,
  ConnectionItem,
  ConnectionsPayload,
  CoreStatus,
  CoreType,
  DualCoreStatus,
  FailoverEvent,
  LogEntry,
  ProxiesPayload,
  ProxyGroup,
  ProxyMode,
  ProxyNode,
  TrafficTick,
} from '../shared/types';

const execFileAsync = promisify(execFile);

const GROUP_TYPES = new Set([
  'Selector',
  'URLTest',
  'Fallback',
  'LoadBalance',
  'Relay',
]);

function redactUrls(message: string): string {
  return message.replace(/https?:\/\/[^\s"'<>]+/gi, '[链接已隐藏]');
}

async function isPortFree(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => {
      srv.close(() => resolve(true));
    });
    srv.listen(port, host);
  });
}

async function waitForPortFree(port: number, host = '127.0.0.1', timeoutMs = 2500): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isPortFree(port, host)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return isPortFree(port, host);
}

async function findAvailablePort(preferred: number, excluded: number, reusable?: number): Promise<number> {
  for (let offset = 0; offset < 30; offset++) {
    const candidate = preferred + offset;
    if (candidate <= 65535 && candidate !== excluded && (candidate === reusable || await isPortFree(candidate))) {
      return candidate;
    }
  }
  throw new Error('没有可用的控制器端口，请在设置中更换控制器端口');
}

function findBinaryRecursive(dir: string, coreType: CoreType): string | null {
  const matcher =
    coreType === 'singbox'
      ? /^sing-box(?:-.*)?$/i
      : /^mihomo(?:-.*)?$/i;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findBinaryRecursive(full, coreType);
      if (found) return found;
    } else if (
      entry.isFile() &&
      matcher.test(entry.name) &&
      !/\.(txt|md|json|yaml|yml|gz|tar|zip|sig|sha256)$/i.test(entry.name)
    ) {
      return full;
    }
  }
  return null;
}

function getDarwinArch(): 'arm64' | 'amd64' {
  return process.arch === 'arm64' ? 'arm64' : 'amd64';
}

/**
 * Unified Dual-Core Proxy Engine Manager.
 * Controls both Mihomo (Clash.Meta) and sing-box seamlessly via their Clash REST API.
 */
export class CoreEngineManager {
  private proc: ChildProcess | null = null;
  private runningCoreType: CoreType = 'mihomo';
  private secret = crypto.randomBytes(12).toString('hex');
  private activeControllerPort = 9097;
  private activeMixedPort: number | null = null;
  private activeListenHost = '127.0.0.1';
  private trafficReq: http.ClientRequest | null = null;
  private trafficReconnectTimer: NodeJS.Timeout | null = null;
  private totalUp = 0;
  private totalDown = 0;
  private logs: LogEntry[] = [];
  private logSeq = 1;
  private readonly cachedVersions = new Map<string, string>();
  private delayCache = new Map<string, number>();
  private cachedActiveNode: ActiveNodeSummary | null = null;
  private stoppingIntentionally = false;
  private tunActive = false;
  private runningPrivileged = false;
  private consecutiveHealthFailures = 0;
  private consecutiveAiHealthFailures = 0;
  private failoverBusy = false;
  private selectionRevision = 0;

  private onTrafficCb?: (tick: TrafficTick) => void;
  private onLogCb?: (entry: LogEntry) => void;
  private onUnexpectedExitCb?: (reason: string, wasTunActive: boolean) => void;

  setListeners(cbs: {
    onTraffic?: (tick: TrafficTick) => void;
    onLog?: (entry: LogEntry) => void;
    onUnexpectedExit?: (reason: string, wasTunActive: boolean) => void;
  }): void {
    this.onTrafficCb = cbs.onTraffic;
    this.onLogCb = cbs.onLog;
    this.onUnexpectedExitCb = cbs.onUnexpectedExit;
  }

  getControllerPort(): number {
    return this.activeControllerPort;
  }

  getRunningPid(): number | undefined {
    return this.isRunning() ? this.proc?.pid : undefined;
  }

  getRunningCoreType(): CoreType {
    return this.isRunning() ? this.runningCoreType : store.getSettings().coreType;
  }

  isTunActive(): boolean {
    return this.isRunning() && this.tunActive;
  }

  getCachedActiveNode(): ActiveNodeSummary | null {
    return this.cachedActiveNode;
  }

  private pushLog(level: LogEntry['level'], message: string): void {
    const clean = redactUrls(message.trim());
    if (!clean) return;
    const now = new Date();
    const time = now.toTimeString().slice(0, 8);
    const entry: LogEntry = { id: this.logSeq++, time, level, message: clean };
    this.logs.push(entry);
    if (this.logs.length > 250) {
      this.logs.shift();
    }
    this.onLogCb?.(entry);
  }

  getLogs(): LogEntry[] {
    return [...this.logs];
  }

  private getPidFilePath(): string {
    return path.join(store.userDataDir, 'active-core.pid.json');
  }

  private writePidFile(info: { pid: number; coreType: CoreType; mixedPort: number; privileged: boolean }): void {
    try {
      writeFileAtomically(this.getPidFilePath(), JSON.stringify(info));
    } catch {
      // ignore
    }
  }

  private clearPidFile(): void {
    removeFileIfPresent(this.getPidFilePath());
  }

  /**
   * 清理上次异常退出遗留或残留的 Clashi 自家内核进程（严格校验命令行包含 Clashi 配置文件路径，
   * 绝不误杀用户其他代理程序），确保换端口或重启后旧端口彻底释放。
   */
  async cleanupOrphanedCoreProcesses(excludePid?: number): Promise<void> {
    if (process.platform !== 'darwin') return;

    const candidatePids = new Set<number>();
    let hadPrivilegedRecord = false;
    try {
      if (fs.existsSync(this.getPidFilePath())) {
        const saved = JSON.parse(fs.readFileSync(this.getPidFilePath(), 'utf-8')) as {
          pid?: number;
          privileged?: boolean;
        };
        if (saved?.pid && Number.isInteger(saved.pid) && saved.pid !== excludePid) {
          candidatePids.add(saved.pid);
        }
        if (saved?.privileged) hadPrivilegedRecord = true;
      }
    } catch {
      // ignore
    }

    const markers = [store.runtimeConfigPath, store.singboxConfigPath].filter(Boolean);
    const privilegedCandidates = new Set<number>();
    try {
      const { stdout } = await execFileAsync('/bin/ps', ['-ww', '-ax', '-o', 'pid=,command='], {
        timeout: 4_000,
      });
      for (const rawLine of stdout.split(/\r?\n/)) {
        const match = /^\s*(\d+)\s+(.+)$/.exec(rawLine);
        if (!match) continue;
        const pid = Number(match[1]);
        const cmd = match[2];
        if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid || pid === excludePid) continue;
        const isOurConfig = markers.some((m) => cmd.includes(m));
        const isCoreBin = /\b(mihomo|sing-box)\b/.test(cmd);
        if (!isOurConfig || !isCoreBin) continue;
        if (cmd.includes('/Library/Application Support/Clashi/')) {
          privilegedCandidates.add(pid);
        } else {
          candidatePids.add(pid);
        }
      }
    } catch {
      // ignore
    }

    if (hadPrivilegedRecord || privilegedCandidates.size > 0) {
      await stopPrivilegedCoreProcess(undefined, 'TERM').catch(() => {});
    }

    for (const pid of candidatePids) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        continue;
      }
    }

    if (candidatePids.size > 0) {
      const deadline = Date.now() + 1500;
      while (Date.now() < deadline) {
        let anyAlive = false;
        for (const pid of candidatePids) {
          try {
            process.kill(pid, 0);
            anyAlive = true;
          } catch {
            // already exited
          }
        }
        if (!anyAlive) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      for (const pid of candidatePids) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // ignore
        }
      }
    }

    if (!excludePid) {
      this.clearPidFile();
    }
  }

  private getCoreSearchDirs(): string[] {
    const dirs: string[] = [];
    if (process.resourcesPath) {
      dirs.push(path.join(process.resourcesPath, 'core'));
    }
    dirs.push(path.join(app.getAppPath(), 'resources', 'core'));
    dirs.push(path.resolve(process.cwd(), 'resources', 'core'));
    dirs.push(store.coreDir);
    return dirs;
  }

  resolveCorePath(coreType: CoreType = store.getSettings().coreType, settings = store.getSettings()): string | null {
    const candidates: string[] = [];
    const binName = coreType === 'singbox' ? 'sing-box' : 'mihomo';
    const customPath =
      coreType === 'singbox' ? settings.customSingboxPath : settings.customCorePath;

    if (customPath?.trim()) {
      candidates.push(customPath.trim());
    }
    for (const dir of this.getCoreSearchDirs()) {
      candidates.push(path.join(dir, binName));
    }

    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // ignore
      }
    }
    return null;
  }

  private ensureGeoDataAssets(): void {
    const assetNames = [
      'Country.mmdb',
      'geoip.metadb',
      'geoip.dat',
      'geosite.dat',
      'geoip-cn.srs',
      'geoip-private.srs',
      'geoip-telegram.srs',
      'geosite-cn.srs',
    ];
    const targetDir = store.mihomoHomeDir;
    for (const asset of assetNames) {
      const dest = path.join(targetDir, asset);
      if (fs.existsSync(dest)) continue;
      for (const dir of this.getCoreSearchDirs()) {
        const src = path.join(dir, asset);
        if (fs.existsSync(src)) {
          try {
            fs.copyFileSync(src, dest);
            break;
          } catch {
            // ignore
          }
        }
      }
    }
  }

  async getCoreStatus(coreType: CoreType = store.getSettings().coreType): Promise<CoreStatus> {
    const corePath = this.resolveCorePath(coreType);
    let version = corePath ? this.cachedVersions.get(corePath) ?? null : null;

    if (corePath && !version) {
      try {
        const args = coreType === 'singbox' ? ['version'] : ['-v'];
        const { stdout } = await execFileAsync(corePath, args, {
          windowsHide: true,
          timeout: 3000,
        });
        if (coreType === 'singbox') {
          const match = /sing-box\s+version\s+([^\s]+)/i.exec(stdout);
          version = match ? `v${match[1].replace(/^v/i, '')}` : stdout.split(/\r?\n/)[0]?.trim() || null;
        } else {
          const match = /Mihomo\s+Meta\s+([^\s]+)|v\d+\.\d+\.\d+[^\s]*/i.exec(stdout);
          version = match ? match[0].trim() : stdout.split(/\r?\n/)[0]?.trim() || null;
        }
        if (version) this.cachedVersions.set(corePath, version);
      } catch {
        version = null;
      }
    }

    const isThisRunning = this.isRunning() && this.runningCoreType === coreType;
    return {
      installed: Boolean(corePath),
      path: corePath,
      version,
      running: isThisRunning,
      pid: isThisRunning ? (this.proc?.pid ?? null) : null,
    };
  }

  async getDualCoreStatus(): Promise<DualCoreStatus> {
    const [mihomoStatus, singboxStatus] = await Promise.all([
      this.getCoreStatus('mihomo'),
      this.getCoreStatus('singbox'),
    ]);
    return {
      activeCore: store.getSettings().coreType,
      mihomo: mihomoStatus,
      singbox: singboxStatus,
    };
  }

  isRunning(): boolean {
    return Boolean(this.proc?.pid && this.proc.exitCode === null && this.proc.signalCode === null);
  }

  /**
   * Direct loopback HTTP request via node:http.
   * Never affected by Windows system proxy or HTTP_PROXY environment variables.
   */
  private apiRequest<T = unknown>(
    method: string,
    endpoint: string,
    body?: unknown,
    timeoutMs = 8000
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const payload = body !== undefined ? JSON.stringify(body) : undefined;
      const headers: Record<string, string | number> = {
        Authorization: `Bearer ${this.secret}`,
      };
      if (payload !== undefined) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }

      const req = http.request(
        {
          host: '127.0.0.1',
          port: this.activeControllerPort,
          path: endpoint,
          method,
          headers,
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf-8');
            const status = res.statusCode || 0;
            if (status < 200 || status >= 300) {
              reject(new Error(`Core API ${status}: ${raw || res.statusMessage || 'error'}`));
              return;
            }
            if (status === 204 || !raw.trim()) {
              resolve(undefined as T);
              return;
            }
            try {
              resolve(JSON.parse(raw) as T);
            } catch (err) {
              reject(err);
            }
          });
        }
      );

      req.on('timeout', () => {
        req.destroy(new Error(`Core API timeout (${endpoint})`));
      });
      req.on('error', (err) => reject(err));

      if (payload !== undefined) {
        req.write(payload);
      }
      req.end();
    });
  }

  private pickPrimaryProxyGroup(parsed: Record<string, unknown>): string | null {
    const rawGroups = parsed['proxy-groups'];
    if (!Array.isArray(rawGroups) || rawGroups.length === 0) return null;

    const groups = rawGroups
      .filter((g): g is Record<string, unknown> => Boolean(g && typeof g === 'object'))
      .map((g) => ({
        name: String(g.name || ''),
        type: String(g.type || '').toLowerCase(),
      }))
      .filter(
        (g) =>
          g.name &&
          g.name !== 'GLOBAL' &&
          g.name !== 'DIRECT' &&
          g.name !== 'REJECT' &&
          g.name !== AI_GROUP_NAME
      );

    if (groups.length === 0) return null;

    const preferred = store.getSettings().preferredGroup;
    if (preferred && groups.some((g) => g.name === preferred)) {
      return preferred;
    }

    const firstSelector = groups.find((g) => g.type === 'select');
    return firstSelector?.name || groups[0].name;
  }

  private buildMihomoYaml(
    profileFilePath: string,
    controllerPort: number,
    enableTun: boolean,
    settings: AppSettings,
    outPath: string
  ): string {
    const raw = fs.readFileSync(profileFilePath, 'utf-8');
    const parsed = (yaml.load(raw) as Record<string, unknown>) || {};

    delete parsed['port'];
    delete parsed['socks-port'];
    delete parsed['redir-port'];
    delete parsed['tproxy-port'];
    delete parsed['listeners'];

    parsed['mixed-port'] = settings.mixedPort;
    parsed['allow-lan'] = settings.allowLan;
    parsed['bind-address'] = settings.allowLan ? '*' : '127.0.0.1';
    parsed['mode'] = settings.mode;
    parsed['log-level'] = 'info';
    parsed['external-controller'] = `127.0.0.1:${controllerPort}`;
    parsed['secret'] = this.secret;

    parsed['unified-delay'] = true;
    parsed['tcp-concurrent'] = true;
    parsed['keep-alive-interval'] = 15;
    parsed['keep-alive-idle'] = 15;
    if (parsed['ipv6'] === undefined) {
      parsed['ipv6'] = false;
    }

    const profileSection =
      parsed['profile'] && typeof parsed['profile'] === 'object'
        ? { ...(parsed['profile'] as Record<string, unknown>) }
        : {};
    profileSection['store-selected'] = true;
    profileSection['store-fake-ip'] = true;
    parsed['profile'] = profileSection;

    const defaultFakeIpFilters = [
      '*.lan',
      '*.local',
      'localhost.ptlogin2.qq.com',
      'dns.msftncsi.com',
      '*.msftconnecttest.com',
      '*.msftncsi.com',
      'time.*.com',
      'ntp.*.com',
    ];

    // Custom DIRECT domain rules should also bypass FakeIP so internal/local domains resolve natively
    const customDirectFakeIpFilters: string[] = [];
    for (const r of settings.customRules || []) {
      if (!r.enabled || r.action !== 'DIRECT') continue;
      const pat = normalizeRulePattern(r.type, r.pattern);
      if (!pat) continue;
      if (r.type === 'DOMAIN-SUFFIX') {
        customDirectFakeIpFilters.push(`+.${pat}`);
      } else if (r.type === 'DOMAIN') {
        customDirectFakeIpFilters.push(pat);
      }
    }

    if (enableTun || !parsed['dns'] || typeof parsed['dns'] !== 'object') {
      const existingDns =
        parsed['dns'] && typeof parsed['dns'] === 'object'
          ? (parsed['dns'] as Record<string, unknown>)
          : {};
      const existingFilters = Array.isArray(existingDns['fake-ip-filter'])
        ? (existingDns['fake-ip-filter'] as string[])
        : [];
      const mergedFilters = Array.from(
        new Set([...defaultFakeIpFilters, ...customDirectFakeIpFilters, ...existingFilters])
      );

      parsed['dns'] = {
        ...existingDns,
        enable: true,
        ipv6: false,
        'enhanced-mode': 'fake-ip',
        'fake-ip-range': (existingDns['fake-ip-range'] as string) || '198.18.0.1/16',
        'fake-ip-filter': mergedFilters,
        'default-nameserver': Array.isArray(existingDns['default-nameserver'])
          ? existingDns['default-nameserver']
          : ['223.5.5.5', '119.29.29.29'],
        nameserver: Array.isArray(existingDns['nameserver'])
          ? existingDns['nameserver']
          : ['https://doh.pub/dns-query', 'https://dns.alidns.com/dns-query'],
        fallback: Array.isArray(existingDns['fallback'])
          ? existingDns['fallback']
          : ['https://1.1.1.1/dns-query', 'https://8.8.8.8/dns-query'],
      };
    }

    if (enableTun || settings.aiOptimize) {
      parsed['sniffer'] = {
        enable: true,
        'force-dns-mapping': true,
        'parse-pure-ip': true,
        'override-destination': true,
        sniff: {
          HTTP: { ports: [80, '8080-8880'], 'override-destination': true },
          TLS: { ports: [443, 8443] },
          QUIC: { ports: [443, 8443] },
        },
        'skip-domain': ['Mijia Cloud', '+.push.apple.com'],
      };
    }

    // Build prepended rules: Custom Rules (highest, never skipped) -> AI Optimization -> Existing Rules
    const targetGroup = this.pickPrimaryProxyGroup(parsed);
    const existingRules = Array.isArray(parsed['rules']) ? (parsed['rules'] as string[]) : [];
    const customPrepended: string[] = [];
    const aiPrepended: string[] = [];

    for (const r of settings.customRules || []) {
      if (!r.enabled || !r.pattern.trim()) continue;
      const pat = normalizeRulePattern(r.type, r.pattern);
      if (!pat) continue;
      const actionTarget =
        r.action === 'PROXY' ? targetGroup || 'DIRECT' : r.action;
      if (r.type === 'IP-CIDR') {
        const cidrType = pat.includes(':') ? 'IP-CIDR6' : 'IP-CIDR';
        customPrepended.push(`${cidrType},${pat},${actionTarget},no-resolve`);
      } else {
        customPrepended.push(`${r.type},${pat},${actionTarget}`);
      }
    }

    if (settings.aiOptimize) {
      // Reject QUIC only for AI domains. A global UDP/443 rule would also
      // downgrade unrelated websites and applications to TCP.
      for (const domain of AI_OPTIMIZE_DOMAINS) {
        aiPrepended.push(`AND,((NETWORK,UDP),(DST-PORT,443),(DOMAIN-SUFFIX,${domain})),REJECT`);
      }
      if (targetGroup) {
        // Inject dedicated AI 专用 selector group so Antigravity/Codex can use an independent exit node
        const rawProxies = Array.isArray(parsed['proxies'])
          ? (parsed['proxies'] as Array<Record<string, unknown>>)
          : [];
        const nodeNames = rawProxies
          .map((p) => (p && typeof p === 'object' ? String(p.name || '').trim() : ''))
          .filter(Boolean);
        const aiMembers = Array.from(new Set([targetGroup, ...nodeNames]));

        const existingGroups = Array.isArray(parsed['proxy-groups'])
          ? (parsed['proxy-groups'] as Array<Record<string, unknown>>).filter(
              (g) => String(g?.name || '') !== AI_GROUP_NAME
            )
          : [];
        existingGroups.push({
          name: AI_GROUP_NAME,
          type: 'select',
          proxies: aiMembers,
        });
        parsed['proxy-groups'] = existingGroups;

        for (const domain of AI_OPTIMIZE_DOMAINS) {
          aiPrepended.push(`DOMAIN-SUFFIX,${domain},${AI_GROUP_NAME}`);
        }
      }
    }

    if (customPrepended.length > 0 || aiPrepended.length > 0) {
      const existingSet = new Set(existingRules.map((r) => String(r).trim()));
      const uniqueAi = aiPrepended.filter((r) => !existingSet.has(r));
      // User custom rules ALWAYS stay at the very top even if a similar rule exists later in the subscription
      parsed['rules'] = [...customPrepended, ...uniqueAi, ...existingRules];
    }

    if (enableTun) {
      // macOS 要求 TUN 网卡名为 utun[0-9]* 或省略由系统自动分配，不可写死非 utun 名称
      parsed['tun'] = {
        enable: true,
        stack: 'mixed',
        'auto-route': true,
        'auto-detect-interface': true,
        'strict-route': false,
        'dns-hijack': ['any:53', 'tcp://any:53'],
        mtu: 9000,
      };
    } else if (parsed['tun'] && typeof parsed['tun'] === 'object') {
      (parsed['tun'] as Record<string, unknown>)['enable'] = false;
    }

    const outYaml = yaml.dump(parsed, { lineWidth: -1, noRefs: true });
    fs.writeFileSync(outPath, outYaml, 'utf-8');
    return outPath;
  }

  private async prepareConfig(
    profileFilePath: string, settings: AppSettings, enableTun: boolean, checkPort: boolean
  ): Promise<{ corePath: string; candidatePath: string; runtimePath: string; controllerPort: number }> {
    const coreType = settings.coreType;
    const corePath = this.resolveCorePath(coreType, settings);
    if (!corePath) {
      const label = coreType === 'singbox' ? 'sing-box' : 'Mihomo';
      throw new Error(`未检测到 ${label} 内核，请在设置中下载或选择内核`);
    }
    for (const port of [settings.mixedPort, settings.controllerPort]) {
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口必须是 1–65535 之间的整数');
    }
    if (checkPort && (!this.isRunning() || this.activeMixedPort !== settings.mixedPort)) {
      const host = settings.allowLan ? '0.0.0.0' : '127.0.0.1';
      if (!await isPortFree(settings.mixedPort, host)) {
        throw new Error(`代理端口 ${settings.mixedPort} 已被其他程序占用，请更换端口`);
      }
    }
    const controllerPort = await findAvailablePort(
      settings.controllerPort, settings.mixedPort, this.isRunning() ? this.activeControllerPort : undefined
    );
    this.ensureGeoDataAssets();
    const runtimePath = coreType === 'singbox' ? store.singboxConfigPath : store.runtimeConfigPath;
    const candidatePath = `${runtimePath}.${crypto.randomUUID()}${path.extname(runtimePath)}`;
    try {
      if (coreType === 'singbox') {
        const converted = buildSingboxConfig({
          profileFilePath, settings, controllerPort, secret: this.secret, enableTun,
          cacheDir: store.mihomoHomeDir, outPath: candidatePath,
        });
        this.pushLog('info', `已转换 ${converted.convertedCount} 个 sing-box 节点`);
        for (const warn of converted.warnings) {
          this.pushLog('warning', warn);
        }
      } else {
        this.buildMihomoYaml(profileFilePath, controllerPort, enableTun, settings, candidatePath);
      }
      const args = coreType === 'singbox'
        ? ['check', '--disable-color', '-D', store.mihomoHomeDir, '-c', candidatePath]
        : ['-t', '-d', store.mihomoHomeDir, '-f', candidatePath];
      try {
        await execFileAsync(corePath, args, { windowsHide: true, timeout: 15_000 });
      } catch (error) {
        const details = error as { stdout?: string; stderr?: string; killed?: boolean };
        const lines = [details.stdout, details.stderr].filter(Boolean).join('\n')
          .split(/\r?\n/).filter((line) => /error|fatal|fail|invalid/i.test(line));
        const hint = redactUrls(lines.slice(-2).join(' | '));
        throw new Error(details.killed ? '内核配置校验超时' : `内核配置校验失败${hint ? '：' + hint.slice(0, 400) : '，请检查内核或订阅配置'}`);
      }
      return { corePath, candidatePath, runtimePath, controllerPort };
    } catch (error) {
      removeFileIfPresent(candidatePath);
      throw error;
    }
  }

  async validateProfile(profileFilePath: string, settings: AppSettings, enableTun: boolean): Promise<void> {
    const prepared = await this.prepareConfig(profileFilePath, settings, enableTun, false);
    removeFileIfPresent(prepared.candidatePath);
  }

  async start(profileFilePath: string, settings: AppSettings, enableTun: boolean): Promise<void> {
    this.selectionRevision++;
    const prepared = await this.prepareConfig(profileFilePath, settings, enableTun, true);
    try {
      await this.stop();
      const host = settings.allowLan ? '0.0.0.0' : '127.0.0.1';
      if (!await isPortFree(settings.mixedPort, host)) {
        throw new Error(`代理端口 ${settings.mixedPort} 已被其他程序占用，请更换端口`);
      }
      fs.renameSync(prepared.candidatePath, prepared.runtimePath);
    } finally {
      removeFileIfPresent(prepared.candidatePath);
    }

    const { coreType, mixedPort } = settings;
    this.activeControllerPort = prepared.controllerPort;
    this.activeMixedPort = mixedPort;
    this.activeListenHost = settings.allowLan ? '0.0.0.0' : '127.0.0.1';
    this.totalUp = 0;
    this.totalDown = 0;
    this.delayCache.clear();
    this.cachedActiveNode = null;
    this.stoppingIntentionally = false;
    this.consecutiveHealthFailures = 0;
    this.consecutiveAiHealthFailures = 0;
    this.tunActive = enableTun;
    this.runningCoreType = coreType;

    const label = coreType === 'singbox' ? 'sing-box' : 'Mihomo';
    const spawnArgs = coreType === 'singbox'
      ? ['run', '-D', store.mihomoHomeDir, '-c', prepared.runtimePath]
      : ['-d', store.mihomoHomeDir, '-f', prepared.runtimePath];
    const usePrivilegedHelper =
      enableTun &&
      process.platform === 'darwin' &&
      (typeof process.getuid !== 'function' || process.getuid() !== 0);
    this.runningPrivileged = usePrivilegedHelper;
    this.pushLog(
      'info',
      `正在启动 ${label} 内核 (代理端口 ${mixedPort}，TUN=${enableTun ? '开启' : '关闭'}${usePrivilegedHelper ? '，受控提权' : ''})...`
    );
    const child = usePrivilegedHelper
      ? spawn('/usr/bin/sudo', ['-n', TUN_CTL_PATH, 'run', coreType, store.mihomoHomeDir, prepared.runtimePath], {
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      : spawn(prepared.corePath, spawnArgs, {
          stdio: ['ignore', 'pipe', 'pipe'],
        });
    this.proc = child;
    if (child.pid) {
      this.writePidFile({
        pid: child.pid,
        coreType,
        mixedPort,
        privileged: usePrivilegedHelper,
      });
    }
    let ready = false;
    let spawnError: Error | undefined;
    child.on('error', (error) => { spawnError = error; });

    const startupErrors: string[] = [];

    child.stdout?.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf-8').split(/\r?\n/)) {
        const clean = line.trim();
        if (!clean) continue;
        const level = /level=(error|fatal)|\b(ERROR|FATAL)\b/i.test(clean)
          ? 'error'
          : /level=warning|\bWARN\b/i.test(clean)
            ? 'warning'
            : 'info';
        if (!ready && level === 'error') {
          startupErrors.push(clean);
          if (startupErrors.length > 4) startupErrors.shift();
        }
        this.pushLog(level, clean);
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf-8').split(/\r?\n/)) {
        const clean = line.trim();
        if (!clean) continue;
        const isWarn = /\bWARN\b|level=warning/i.test(clean);
        const isInfo = /\bINFO\b|level=info/i.test(clean);
        if (!ready && !isWarn && !isInfo) {
          startupErrors.push(clean);
          if (startupErrors.length > 4) startupErrors.shift();
        }
        this.pushLog(isInfo ? 'info' : isWarn ? 'warning' : 'error', clean);
      }
    });

    child.on('exit', (code, signal) => {
      const wasCurrent = this.proc === child;
      if (wasCurrent) {
        const wasTunActive = this.tunActive;
        this.proc = null;
        this.stopTrafficStream();
        this.cachedActiveNode = null;
        this.tunActive = false;
        this.runningPrivileged = false;
        this.activeMixedPort = null;
        const reason = `${label} 内核已退出 (code=${code ?? 'null'}, signal=${signal ?? 'none'})`;
        this.pushLog(this.stoppingIntentionally ? 'info' : 'warning', reason);
        if (ready && !this.stoppingIntentionally) {
          this.onUnexpectedExitCb?.(reason, wasTunActive);
        }
      }
    });

    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      if (spawnError || this.proc !== child || !this.isRunning()) {
        const errHint = redactUrls(spawnError?.message || startupErrors.slice(-2).join(' | '));
        await this.stop();
        throw new Error(`${label} 内核启动失败${errHint ? `：${errHint}` : '，请检查订阅配置是否有效'}`);
      }
      try {
        const ver = await this.apiRequest<{ version?: string }>('GET', '/version', undefined, 1000);
        if (ver?.version) {
          this.cachedVersions.set(prepared.corePath, ver.version);
        }
        await this.applySavedAiNode(settings).catch(() => {});
        await this.getProxies().catch(() => {});
        if (this.proc !== child || !this.isRunning()) continue;
        ready = true;
        this.pushLog('info', `${label} 内核已就绪，监听 127.0.0.1:${mixedPort}`);
        this.startTrafficStream();
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 250));
      }
    }

    await this.stop();
    throw new Error('内核启动超时，请检查配置文件或查看「设置 -> 内核日志」');
  }

  async stop(): Promise<void> {
    this.selectionRevision++;
    this.stoppingIntentionally = true;
    this.stopTrafficStream();
    this.cachedActiveNode = null;
    const child = this.proc;
    const wasPrivileged = this.runningPrivileged;
    const previousPort = this.activeMixedPort;
    const previousHost = this.activeListenHost;
    if (!child || !this.isRunning()) {
      this.proc = null;
      this.tunActive = false;
      this.runningPrivileged = false;
      this.activeMixedPort = null;
      await this.cleanupOrphanedCoreProcesses();
      if (previousPort) {
        await waitForPortFree(previousPort, previousHost, 2000);
      }
      return;
    }

    try {
      await new Promise<void>((resolve, reject) => {
        const force = setTimeout(() => sendSignal('SIGKILL'), 1500);
        const deadline = setTimeout(() => {
          child.removeListener('exit', done);
          clearTimeout(force);
          reject(new Error('停止代理内核超时'));
        }, 5000);
        const done = () => {
          clearTimeout(force);
          clearTimeout(deadline);
          resolve();
        };
        function sendSignal(signal: NodeJS.Signals): void {
          if (wasPrivileged && child?.pid) {
            const sigName = signal === 'SIGKILL' ? 'KILL' : 'TERM';
            void stopPrivilegedCoreProcess(child.pid, sigName).catch(() => {
              try { child?.kill(signal); } catch { /* ignore */ }
            });
            return;
          }
          try { child?.kill(signal); } catch { /* Wait for exit or the stop deadline. */ }
        }
        child.once('exit', done);
        sendSignal('SIGTERM');
      });
    } catch (error) {
      this.stoppingIntentionally = false;
      this.startTrafficStream();
      throw error;
    }
    this.clearPidFile();
    await this.cleanupOrphanedCoreProcesses();
    if (previousPort) {
      const released = await waitForPortFree(previousPort, previousHost, 2500);
      if (!released) {
        this.pushLog('warning', `旧端口 ${previousPort} 释放耗时较长，请检查是否有其他程序占用`);
      }
    }
    this.consecutiveAiHealthFailures = 0;
    this.pushLog('info', '代理内核已停止');
  }

  private startTrafficStream(): void {
    this.stopTrafficStream();
    if (!this.isRunning()) return;

    const req = http.request(
      {
        host: '127.0.0.1',
        port: this.activeControllerPort,
        path: '/traffic',
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.secret}`,
        },
      },
      (res) => {
        let buffer = '';
        res.setEncoding('utf-8');
        res.on('data', (chunk: string) => {
          buffer += chunk;
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
              const parsed = JSON.parse(trimmed) as { up?: number; down?: number };
              const up = Number(parsed.up) || 0;
              const down = Number(parsed.down) || 0;
              this.totalUp += up;
              this.totalDown += down;
              this.onTrafficCb?.({
                up,
                down,
                totalUp: this.totalUp,
                totalDown: this.totalDown,
                timestamp: Date.now(),
              });
            } catch {
              // ignore
            }
          }
        });
        res.on('end', () => this.scheduleTrafficReconnect());
      }
    );

    req.on('error', () => this.scheduleTrafficReconnect());
    req.end();
    this.trafficReq = req;
  }

  private scheduleTrafficReconnect(): void {
    if (!this.isRunning()) return;
    if (this.trafficReconnectTimer) clearTimeout(this.trafficReconnectTimer);
    this.trafficReconnectTimer = setTimeout(() => {
      if (this.isRunning()) this.startTrafficStream();
    }, 1500);
  }

  private stopTrafficStream(): void {
    if (this.trafficReconnectTimer) {
      clearTimeout(this.trafficReconnectTimer);
      this.trafficReconnectTimer = null;
    }
    if (this.trafficReq) {
      try {
        this.trafficReq.destroy();
      } catch {
        // ignore
      }
      this.trafficReq = null;
    }
  }

  async getConnections(): Promise<ConnectionsPayload> {
    if (!this.isRunning()) {
      return { downloadTotal: 0, uploadTotal: 0, connections: [] };
    }
    interface RawConn {
      id: string;
      upload?: number;
      download?: number;
      start?: string;
      chains?: string[];
      rule?: string;
      rulePayload?: string;
      metadata?: {
        host?: string;
        destinationIP?: string;
        destinationPort?: string | number;
        network?: string;
        process?: string;
        processPath?: string;
      };
    }
    const resp = await this.apiRequest<{
      downloadTotal?: number;
      uploadTotal?: number;
      connections?: RawConn[];
    }>('GET', '/connections', undefined, 4000);

    const list: ConnectionItem[] = (resp?.connections || []).map((c) => {
      const m = c.metadata || {};
      const host = m.host || m.destinationIP || 'unknown';
      const procRaw = m.process || (m.processPath ? path.basename(m.processPath) : '');
      const ruleText = c.rulePayload ? `${c.rule}(${c.rulePayload})` : c.rule || '-';
      return {
        id: c.id,
        host,
        port: String(m.destinationPort || ''),
        network: (m.network || 'tcp').toUpperCase(),
        process: procRaw,
        chains: Array.isArray(c.chains) ? [...c.chains].reverse() : [],
        rule: ruleText,
        upload: Number(c.upload) || 0,
        download: Number(c.download) || 0,
        start: c.start || '',
      };
    });

    return {
      downloadTotal: Number(resp?.downloadTotal) || 0,
      uploadTotal: Number(resp?.uploadTotal) || 0,
      connections: list,
    };
  }

  async closeConnection(id: string): Promise<void> {
    if (!this.isRunning()) return;
    await this.apiRequest('DELETE', `/connections/${encodeURIComponent(id)}`, undefined, 3000);
  }

  async closeAllConnections(): Promise<void> {
    if (!this.isRunning()) return;
    try {
      await this.apiRequest('DELETE', '/connections', undefined, 2500);
    } catch {
      // non-fatal
    }
  }

  /**
   * Close only a subset of connections so in-flight AI streams (Codex SSE / WebSocket)
   * are not cut when the user or auto-failover switches an unrelated node.
   */
  async closeConnectionsByScope(scope: ConnScope): Promise<number> {
    if (!this.isRunning()) return 0;
    try {
      const resp = await this.apiRequest<{ connections?: RawChainConn[] }>(
        'GET',
        '/connections',
        undefined,
        3000
      );
      const ids = selectConnectionIds(resp?.connections || [], scope);
      await Promise.all(
        ids.map((id) =>
          this.apiRequest('DELETE', `/connections/${encodeURIComponent(id)}`, undefined, 2000).catch(
            () => undefined
          )
        )
      );
      return ids.length;
    } catch {
      return 0;
    }
  }

  async setMode(mode: ProxyMode): Promise<void> {
    this.selectionRevision++;
    if (!this.isRunning()) return;
    await this.apiRequest('PATCH', '/configs', { mode });
    // Keep Codex / AI long-lived streams alive while the routing mode changes.
    // New connections follow the new mode, while existing AI streams drain on
    // the route they were already using.
    const closed = await this.closeConnectionsByScope('non-ai');
    await this.getProxies().catch(() => {});
    this.pushLog('info', `已切换运行模式：${mode}（已回收 ${closed} 条普通连接，AI 长连接保持）`);
  }

  private resolveChainTarget(
    startName: string,
    rawMap: Record<string, { type: string; now?: string }>
  ): string {
    let curr = startName;
    const visited = new Set<string>();
    while (curr && !visited.has(curr)) {
      visited.add(curr);
      const item = rawMap[curr];
      if (!item || !GROUP_TYPES.has(item.type) || !item.now) {
        break;
      }
      curr = item.now;
    }
    return curr;
  }

  private computeActiveNode(
    groups: ProxyGroup[],
    nodes: Record<string, ProxyNode>
  ): ActiveNodeSummary | null {
    const settings = store.getSettings();

    if (settings.mode === 'direct') {
      return {
        groupName: '直连模式',
        selectedName: 'DIRECT',
        resolvedName: 'DIRECT',
        nodeType: 'Direct',
      };
    }

    if (groups.length === 0) return null;

    let targetGroup: ProxyGroup | undefined;
    if (settings.mode === 'global') {
      targetGroup = groups.find((g) => g.name === 'GLOBAL') || groups[0];
    } else {
      if (settings.preferredGroup) {
        targetGroup = groups.find(
          (g) =>
            g.name === settings.preferredGroup &&
            g.name !== 'GLOBAL' &&
            g.name !== AI_GROUP_NAME
        );
      }
      if (!targetGroup) {
        targetGroup =
          groups.find(
            (g) => g.type === 'Selector' && g.name !== 'GLOBAL' && g.name !== AI_GROUP_NAME
          ) ||
          groups.find((g) => g.name !== 'GLOBAL' && g.name !== AI_GROUP_NAME) ||
          groups[0];
      }
    }

    if (!targetGroup) return null;

    const resolvedName = targetGroup.resolvedNow || targetGroup.now;
    const leafNode = nodes[resolvedName] || nodes[targetGroup.now];

    return {
      groupName: targetGroup.name,
      selectedName: targetGroup.now,
      resolvedName,
      nodeType: leafNode?.type || 'Proxy',
      delay: leafNode?.delay,
    };
  }

  async getProxies(): Promise<ProxiesPayload> {
    if (!this.isRunning()) {
      this.cachedActiveNode = null;
      return { groups: [], nodes: {}, activeNode: null };
    }
    interface RawProxy {
      name: string;
      type: string;
      now?: string;
      all?: string[];
      udp?: boolean;
      history?: Array<{ delay: number }>;
    }
    const resp = await this.apiRequest<{ proxies: Record<string, RawProxy> }>('GET', '/proxies');
    const rawMap = resp?.proxies || {};

    const groups: ProxyGroup[] = [];
    const nodes: Record<string, ProxyNode> = {};

    for (const [name, item] of Object.entries(rawMap)) {
      const lastHistoryDelay =
        Array.isArray(item.history) && item.history.length > 0
          ? item.history[item.history.length - 1]?.delay
          : undefined;
      const delay = this.delayCache.has(name)
        ? this.delayCache.get(name)
        : typeof lastHistoryDelay === 'number' && lastHistoryDelay > 0
          ? lastHistoryDelay
          : undefined;

      nodes[name] = {
        name,
        type: item.type,
        delay,
        udp: item.udp,
        now: item.now,
      };

      if (GROUP_TYPES.has(item.type) && Array.isArray(item.all)) {
        const now = item.now || item.all[0] || '';
        groups.push({
          name,
          type: item.type,
          now,
          resolvedNow: this.resolveChainTarget(now, rawMap),
          all: item.all,
        });
      }
    }

    groups.sort((a, b) => {
      if (a.name === 'GLOBAL') return 1;
      if (b.name === 'GLOBAL') return -1;
      if (a.name === AI_GROUP_NAME) return 1;
      if (b.name === AI_GROUP_NAME) return -1;
      if (a.type === 'Selector' && b.type !== 'Selector') return -1;
      if (b.type === 'Selector' && a.type !== 'Selector') return 1;
      return 0;
    });

    const activeNode = this.computeActiveNode(groups, nodes);
    this.cachedActiveNode = activeNode;
    return { groups, nodes, activeNode };
  }

  async selectProxy(groupName: string, proxyName: string): Promise<ProxiesPayload> {
    this.selectionRevision++;
    if (!this.isRunning()) throw new Error('内核未运行，请先点击连接');
    await this.apiRequest('PUT', `/proxies/${encodeURIComponent(groupName)}`, {
      name: proxyName,
    });
    if (groupName === AI_GROUP_NAME) {
      // If user picked the primary group inside AI 专用, clear aiNode (= follow main)
      const payload = await this.getProxies();
      const mainGroup = payload.activeNode?.groupName;
      store.updateSettings({ aiNode: proxyName === mainGroup ? '' : proxyName });
    } else if (groupName !== 'GLOBAL') {
      store.updateSettings({ preferredGroup: groupName });
    }
    // Existing connections keep their current outbound path. New connections
    // use the selected node, which avoids interrupting an in-flight Codex stream.
    const closed =
      groupName === AI_GROUP_NAME ? 0 : await this.closeConnectionsByScope('non-ai');
    if (groupName === AI_GROUP_NAME) {
      this.consecutiveAiHealthFailures = 0;
    } else {
      this.consecutiveHealthFailures = 0;
    }
    this.pushLog(
      'info',
      `节点切换：[${groupName}] -> ${proxyName}（已回收 ${closed} 条普通连接，AI 长连接保持）`
    );
    return this.getProxies();
  }

  getCachedDelay(nodeName: string): number | undefined {
    return this.delayCache.get(nodeName);
  }

  async applySavedAiNode(settings = store.getSettings()): Promise<void> {
    if (!this.isRunning()) return;
    if (!settings.aiOptimize) return;
    const payload = await this.getProxies();
    const aiGroup = payload.groups.find((g) => g.name === AI_GROUP_NAME);
    if (!aiGroup) return;

    const target =
      settings.aiNode && aiGroup.all.includes(settings.aiNode)
        ? settings.aiNode
        : aiGroup.all[0]; // default follow primary group

    if (target && aiGroup.now !== target) {
      await this.apiRequest('PUT', `/proxies/${encodeURIComponent(AI_GROUP_NAME)}`, {
        name: target,
      });
    }
  }

  async setAiNode(nodeName: string): Promise<void> {
    this.selectionRevision++;
    if (!this.isRunning()) {
      store.updateSettings({ aiNode: nodeName });
      return;
    }
    const payload = await this.getProxies();
    const group = payload.groups.find((entry) => entry.name === AI_GROUP_NAME);
    const target = nodeName || group?.all[0];
    if (!group || !target || !group.all.includes(target)) throw new Error('当前 AI 策略组没有所选节点');
    const endpoint = '/proxies/' + encodeURIComponent(AI_GROUP_NAME);
    if (target !== group.now) await this.apiRequest('PUT', endpoint, { name: target });
    try {
      store.updateSettings({ aiNode: nodeName });
    } catch (error) {
      if (target !== group.now) await this.apiRequest('PUT', endpoint, { name: group.now });
      throw error;
    }
    this.consecutiveAiHealthFailures = 0;
    this.pushLog(
      'info',
      nodeName
        ? `AI 独立出口已切换为：${target}（已有连接继续使用旧出口）`
        : `AI 出口已切换为跟随主节点：${target}（已有连接继续使用旧出口）`
    );
  }

  async testProxyDelay(proxyName: string, customUrl?: string): Promise<number> {
    if (!this.isRunning()) throw new Error('内核未运行');
    const processAtStart = this.proc;
    const url = encodeURIComponent(customUrl || store.getSettings().delayTestUrl);
    try {
      const res = await this.apiRequest<{ delay?: number }>(
        'GET',
        `/proxies/${encodeURIComponent(proxyName)}/delay?timeout=5000&url=${url}`,
        undefined,
        6500
      );
      const delay = typeof res?.delay === 'number' && res.delay > 0 ? res.delay : -1;
      if (this.proc !== processAtStart) return -1;
      this.delayCache.set(proxyName, delay);
      if (this.cachedActiveNode?.resolvedName === proxyName) {
        this.cachedActiveNode = { ...this.cachedActiveNode, delay };
      }
      return delay;
    } catch {
      if (this.proc === processAtStart) this.delayCache.set(proxyName, -1);
      return -1;
    }
  }

  async testGroupDelays(
    groupName: string,
    targetNodes?: string[]
  ): Promise<Record<string, number>> {
    const payload = await this.getProxies();
    const group = payload.groups.find((g) => g.name === groupName);
    if (!group) return {};

    const baseList =
      Array.isArray(targetNodes) && targetNodes.length > 0
        ? targetNodes.filter((n) => group.all.includes(n))
        : group.all;
    const targets = baseList.filter((n) => n !== 'DIRECT' && n !== 'REJECT');
    const probeUrl = groupName === AI_GROUP_NAME ? AI_DELAY_TEST_URL : undefined;
    const results: Record<string, number> = {};
    const concurrency = 6;
    let index = 0;

    const workers = Array.from({ length: Math.min(concurrency, targets.length) }, async () => {
      while (index < targets.length) {
        const current = targets[index++];
        results[current] = await this.testProxyDelay(current, probeUrl);
      }
    });
    await Promise.all(workers);
    return results;
  }

  async autoSelectBestProxy(
    groupName?: string,
    targetNodes?: string[]
  ): Promise<{
    groupName: string;
    proxyName: string;
    delay: number;
    proxies: ProxiesPayload;
  }> {
    if (!this.isRunning()) throw new Error('请先开启代理连接后再执行智能优选');
    const revision = ++this.selectionRevision;
    const payload = await this.getProxies();
    const targetGroup =
      (groupName && payload.groups.find((g) => g.name === groupName && g.type === 'Selector')) ||
      (payload.activeNode?.groupName &&
        payload.groups.find(
          (g) => g.name === payload.activeNode?.groupName && g.type === 'Selector'
        )) ||
      payload.groups.find((g) => g.type === 'Selector' && g.name !== 'GLOBAL') ||
      payload.groups.find((g) => g.type === 'Selector');

    if (!targetGroup) {
      throw new Error('当前配置没有可手动切换的策略组');
    }

    const scopeList =
      Array.isArray(targetNodes) && targetNodes.length > 0
        ? targetNodes.filter((n) => targetGroup.all.includes(n))
        : targetGroup.all;

    // Prefer testing actual leaf proxy nodes (skip DIRECT/REJECT and nested groups if leaf nodes exist)
    const nonSpecial = scopeList.filter((n) => n !== 'DIRECT' && n !== 'REJECT');
    const leafCandidates = nonSpecial.filter((n) => {
      const t = payload.nodes[n]?.type || '';
      return !GROUP_TYPES.has(t);
    });
    const candidates = leafCandidates.length > 0 ? leafCandidates : nonSpecial;

    if (candidates.length === 0) {
      throw new Error(`策略组「${targetGroup.name}」中没有可测速的节点`);
    }

    const results: Array<{ name: string; delay: number }> = [];
    const probeUrl = targetGroup.name === AI_GROUP_NAME ? AI_DELAY_TEST_URL : undefined;
    const concurrency = 6;
    let idx = 0;
    const workers = Array.from({ length: Math.min(concurrency, candidates.length) }, async () => {
      while (revision === this.selectionRevision && idx < candidates.length) {
        const name = candidates[idx++];
        const delay = await this.testProxyDelay(name, probeUrl);
        if (delay > 0) {
          results.push({ name, delay });
        }
      }
    });
    await Promise.all(workers);

    if (revision !== this.selectionRevision) throw new Error('连接或节点已变更，测速结果已取消');
    if (results.length === 0) {
      throw new Error('所有节点均测速超时，请检查网络或更新订阅');
    }

    results.sort((a, b) => a.delay - b.delay);
    const best = results[0];
    if (!await this.selectionStillCurrent(revision, targetGroup, best.name) || revision !== this.selectionRevision) {
      throw new Error('策略组或节点已变更，测速结果已取消');
    }
    const updatedProxies = await this.selectProxy(targetGroup.name, best.name);
    this.pushLog('info', `智能优选完成：[${targetGroup.name}] -> ${best.name} (${best.delay} ms)`);
    return {
      groupName: targetGroup.name,
      proxyName: best.name,
      delay: best.delay,
      proxies: updatedProxies,
    };
  }

  private async selectionStillCurrent(revision: number, group: ProxyGroup, candidate: string): Promise<boolean> {
    if (!this.isRunning() || revision !== this.selectionRevision) return false;
    const current = (await this.getProxies()).groups.find((entry) => entry.name === group.name);
    return current?.type === 'Selector' && current.now === group.now &&
      current.resolvedNow === group.resolvedNow && current.all.includes(candidate);
  }

  /**
   * Lightweight health check for auto-failover.
   * Requires 2 consecutive timeouts before switching, and prioritizes favorite nodes first.
   * Independently monitors both the primary selector group (default test URL) and
   * the dedicated AI 专用 group (probed against OpenAI API).
   */
  async checkHealthAndFailover(): Promise<FailoverEvent | null> {
    if (!this.isRunning() || this.failoverBusy) return null;
    const settings = store.getSettings();
    if (!settings.autoFailover || settings.mode === 'direct') {
      this.consecutiveHealthFailures = 0;
      this.consecutiveAiHealthFailures = 0;
      return null;
    }

    const revision = this.selectionRevision;
    this.failoverBusy = true;
    try {
      const payload = await this.getProxies();
      const favSet = new Set(settings.favoriteNodes || []);

      const probeBatch = async (
        list: string[],
        probeUrl?: string
      ): Promise<{ name: string; delay: number } | null> => {
        if (list.length === 0) return null;
        const okList: Array<{ name: string; delay: number }> = [];
        let idx = 0;
        const workers = Array.from({ length: Math.min(6, list.length) }, async () => {
          while (revision === this.selectionRevision && idx < list.length) {
            const name = list[idx++];
            const d = await this.testProxyDelay(name, probeUrl);
            if (d > 0) okList.push({ name, delay: d });
          }
        });
        await Promise.all(workers);
        if (okList.length === 0) return null;
        okList.sort((a, b) => a.delay - b.delay);
        return okList[0];
      };

      // 1. Primary selector group health check
      const active = payload.activeNode;
      if (!active || active.resolvedName === 'DIRECT' || active.resolvedName === 'REJECT') {
        this.consecutiveHealthFailures = 0;
      } else {
        const group = payload.groups.find(
          (g) => g.name === active.groupName && g.type === 'Selector'
        );
        if (group) {
          const currentDelay = await this.testProxyDelay(active.resolvedName);
          if (this.selectionRevision !== revision) return null;
          if (currentDelay > 0) {
            this.consecutiveHealthFailures = 0;
          } else {
            this.consecutiveHealthFailures += 1;
            this.pushLog(
              'warning',
              `当前节点「${active.resolvedName}」探测超时 (${this.consecutiveHealthFailures}/2)`
            );
            if (this.consecutiveHealthFailures >= 2) {
              const allCandidates = group.all.filter(
                (n) =>
                  n !== active.selectedName &&
                  n !== active.resolvedName &&
                  n !== 'DIRECT' &&
                  n !== 'REJECT' &&
                  !GROUP_TYPES.has(payload.nodes[n]?.type || '')
              );
              const favCandidates = allCandidates.filter((n) => favSet.has(n));
              const otherCandidates = allCandidates.filter((n) => !favSet.has(n));

              const winner =
                (await probeBatch(favCandidates)) || (await probeBatch(otherCandidates));
              if (!winner) {
                this.consecutiveHealthFailures = 0;
              } else {
                if (
                  !(await this.selectionStillCurrent(revision, group, winner.name)) ||
                  revision !== this.selectionRevision ||
                  !store.getSettings().autoFailover
                ) {
                  return null;
                }
                await this.selectProxy(group.name, winner.name);
                this.consecutiveHealthFailures = 0;
                const ev: FailoverEvent = {
                  groupName: group.name,
                  fromNode: active.resolvedName,
                  toNode: winner.name,
                  delay: winner.delay,
                };
                this.pushLog(
                  'info',
                  `自动故障切换：[${group.name}] ${ev.fromNode} -> ${ev.toNode} (${ev.delay} ms)`
                );
                return ev;
              }
            }
          }
        }
      }

      // 2. Dedicated AI 专用 group health check (OpenAI reachability probe)
      if (!settings.aiOptimize || this.selectionRevision !== revision) {
        this.consecutiveAiHealthFailures = 0;
        return null;
      }

      const aiGroup = payload.groups.find(
        (g) => g.name === AI_GROUP_NAME && g.type === 'Selector'
      );
      if (!aiGroup) {
        this.consecutiveAiHealthFailures = 0;
        return null;
      }

      const aiResolved = aiGroup.resolvedNow || aiGroup.now;
      if (!aiResolved || aiResolved === 'DIRECT' || aiResolved === 'REJECT') {
        this.consecutiveAiHealthFailures = 0;
        return null;
      }

      const aiDelay = await this.testProxyDelay(aiResolved, AI_DELAY_TEST_URL);
      if (this.selectionRevision !== revision) return null;
      if (aiDelay > 0) {
        this.consecutiveAiHealthFailures = 0;
        return null;
      }

      this.consecutiveAiHealthFailures += 1;
      this.pushLog(
        'warning',
        `AI 专用节点「${aiResolved}」OpenAI 探测超时 (${this.consecutiveAiHealthFailures}/2)`
      );
      if (this.consecutiveAiHealthFailures < 2) {
        return null;
      }

      const aiCandidates = aiGroup.all.filter(
        (n) =>
          n !== aiGroup.now &&
          n !== aiResolved &&
          n !== 'DIRECT' &&
          n !== 'REJECT' &&
          !GROUP_TYPES.has(payload.nodes[n]?.type || '')
      );
      const aiFavCandidates = aiCandidates.filter((n) => favSet.has(n));
      const aiOtherCandidates = aiCandidates.filter((n) => !favSet.has(n));

      const aiWinner =
        (await probeBatch(aiFavCandidates, AI_DELAY_TEST_URL)) ||
        (await probeBatch(aiOtherCandidates, AI_DELAY_TEST_URL));
      if (!aiWinner) {
        this.consecutiveAiHealthFailures = 0;
        return null;
      }

      if (
        !(await this.selectionStillCurrent(revision, aiGroup, aiWinner.name)) ||
        revision !== this.selectionRevision ||
        !store.getSettings().autoFailover
      ) {
        return null;
      }
      await this.selectProxy(AI_GROUP_NAME, aiWinner.name);
      this.consecutiveAiHealthFailures = 0;
      const aiEv: FailoverEvent = {
        groupName: AI_GROUP_NAME,
        fromNode: aiResolved,
        toNode: aiWinner.name,
        delay: aiWinner.delay,
      };
      this.pushLog(
        'info',
        `AI 专用自动故障切换：[${AI_GROUP_NAME}] ${aiEv.fromNode} -> ${aiEv.toNode} (${aiEv.delay} ms)`
      );
      return aiEv;
    } catch {
      return null;
    } finally {
      this.failoverBusy = false;
    }
  }

  async downloadCore(
    coreType: CoreType = store.getSettings().coreType,
    onProgress?: (progress: { percent: number; text: string }) => void
  ): Promise<string> {
    const signal = AbortSignal.timeout(120_000);
    const repo = coreType === 'singbox' ? 'SagerNet/sing-box' : 'MetaCubeX/mihomo';
    const label = coreType === 'singbox' ? 'sing-box' : 'Mihomo';

    onProgress?.({ percent: 5, text: `正在获取最新 ${label} 版本信息...` });

    const releaseRes = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      signal, headers: { 'User-Agent': 'Clashi', Accept: 'application/vnd.github+json' },
    });
    if (!releaseRes.ok) throw new Error(`获取官方发布信息失败：HTTP ${releaseRes.status}`);
    const release = await releaseRes.json() as {
      tag_name: string;
      assets: Array<{ name: string; digest?: string | null }>;
    };
    const tag = release.tag_name;
    if (!tag || !/^v?[\w.-]+$/.test(tag) || !Array.isArray(release.assets)) throw new Error('官方发布信息无效');
    const verNoV = tag.replace(/^v/i, '');
    const arch = getDarwinArch();
    const candidates =
      coreType === 'singbox'
        ? [`sing-box-${verNoV}-darwin-${arch}.tar.gz`]
        : [
            `mihomo-darwin-${arch}-${tag}.gz`,
            `mihomo-darwin-${arch}-compatible-${tag}.gz`,
          ];

    let dlRes: Response | null = null;
    let chosenName = '';
    let expectedDigest = '';
    for (const name of candidates) {
      const asset = release.assets.find((entry) => entry.name === name);
      if (!asset?.digest || !/^sha256:[0-9a-f]{64}$/i.test(asset.digest)) continue;
      onProgress?.({ percent: 15, text: `正在下载 ${name}...` });
      const url = `https://github.com/${repo}/releases/download/${tag}/${name}`;
      const res = await fetch(url, {
        redirect: 'follow', signal,
        headers: { 'User-Agent': 'Clashi-Mac' },
      });
      if (res.ok && res.body) {
        dlRes = res;
        chosenName = name;
        expectedDigest = asset.digest.slice(7).toLowerCase();
        break;
      }
    }

    if (!dlRes || !dlRes.body) {
      throw new Error(`未取得附有官方 SHA-256 摘要的 ${label} macOS (${arch}) 下载包（${tag}）`);
    }

    const totalBytes = Number(dlRes.headers.get('content-length')) || 0;
    const coreDir = store.coreDir;
    const staging = fs.mkdtempSync(path.join(coreDir, 'download-'));
    const archivePath = path.join(staging, chosenName);
    const targetBin = path.join(coreDir, `${coreType}-${crypto.randomUUID()}`);
    let received = 0;
    let lastPercent = 14;
    const digest = crypto.createHash('sha256');

    try {
      await pipeline(
        Readable.from(dlRes.body as unknown as AsyncIterable<Uint8Array>),
        async function* reportProgress(chunks: AsyncIterable<Uint8Array>) {
          for await (const chunk of chunks) {
            received += chunk.length;
            digest.update(chunk);
            if (received > 256 * 1024 * 1024) throw new Error('内核压缩包体积异常');
            const percent = totalBytes > 0
              ? Math.min(85, 15 + Math.round(received * 70 / totalBytes))
              : 15;
            if (percent !== lastPercent) {
              onProgress?.({ percent, text: `正在下载 ${chosenName} (${(received / 1024 / 1024).toFixed(1)} MB)` });
              lastPercent = percent;
            }
            yield chunk;
          }
        },
        fs.createWriteStream(archivePath, { flags: 'wx' }),
        { signal },
      );

      if (digest.digest('hex') !== expectedDigest) throw new Error('内核下载包 SHA-256 校验失败');
      onProgress?.({ percent: 90, text: `正在解压并检查 ${label}...` });
      const payloadDir = path.join(staging, 'payload');
      fs.mkdirSync(payloadDir, { recursive: true });

      let extracted: string | null = null;
      if (chosenName.endsWith('.tar.gz') || chosenName.endsWith('.tgz')) {
        await execFileAsync(
          '/usr/bin/tar',
          ['-xzf', archivePath, '-C', payloadDir],
          { signal, timeout: 45_000 },
        );
        extracted = findBinaryRecursive(payloadDir, coreType);
      } else if (chosenName.endsWith('.gz')) {
        const outFile = path.join(payloadDir, coreType === 'singbox' ? 'sing-box' : 'mihomo');
        await pipeline(
          fs.createReadStream(archivePath),
          zlib.createGunzip(),
          fs.createWriteStream(outFile, { flags: 'wx' }),
          { signal },
        );
        extracted = outFile;
      }

      if (!extracted) throw new Error(`压缩包中未找到 ${label} 可执行文件`);
      fs.chmodSync(extracted, 0o755);
      if (process.platform === 'darwin') {
        await execFileAsync('/usr/bin/xattr', ['-d', 'com.apple.quarantine', extracted], { timeout: 3_000 }).catch(() => {});
      }
      const { stdout } = await execFileAsync(extracted, coreType === 'singbox' ? ['version'] : ['-v'], {
        signal, timeout: 5_000,
      });
      const match = (coreType === 'singbox' ? /sing-box\s+version\s+(\S+)/i : /Mihomo\s+Meta\s+(\S+)|Mihomo\s+(v\S+)/i).exec(stdout);
      const version = match?.[1] || match?.[2];
      if (!version || version.replace(/^v/i, '') !== tag.replace(/^v/i, '')) {
        throw new Error(`${label} 可执行文件版本与下载版本不匹配`);
      }
      await fs.promises.copyFile(extracted, targetBin, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(targetBin, 0o755);
      this.cachedVersions.set(targetBin, tag);
      onProgress?.({ percent: 95, text: `${label} 下载完成，正在应用内核...` });
      return targetBin;
    } catch (error) {
      removeFileIfPresent(targetBin);
      throw error;
    } finally {
      if (path.dirname(path.resolve(staging)) === path.resolve(coreDir)) {
        await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  removeSupersededDownloads(coreType: CoreType, retained: Array<string | null>): void {
    const directory = store.coreDir;
    const keep = new Set(retained.filter((file): file is string => Boolean(file)).map((file) => path.resolve(file)));
    const managedName = new RegExp(`^${coreType}-[0-9a-f-]{36}$`, 'i');
    for (const name of fs.readdirSync(directory)) {
      const file = path.join(directory, name);
      if (managedName.test(name) && !keep.has(file)) {
        removeFileIfPresent(file);
        this.cachedVersions.delete(file);
      }
    }
  }

}

export const mihomo = new CoreEngineManager();
