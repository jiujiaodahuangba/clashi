import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { AI_GROUP_NAME, AI_OPTIMIZE_DOMAINS } from './ai-rules';
import type { AppSettings } from '../shared/types';

type AnyObj = Record<string, unknown>;

function str(v: unknown): string {
  return typeof v === 'string' ? v : v !== undefined && v !== null ? String(v) : '';
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function bool(v: unknown): boolean {
  return v === true || v === 'true';
}

export function getSystemHostsPath(): string {
  if (process.platform === 'win32') {
    const sysRoot = process.env.SystemRoot || 'C:\\Windows';
    return path.join(sysRoot, 'System32', 'drivers', 'etc', 'hosts');
  }
  return '/etc/hosts';
}

export function readSystemHostsDomains(hostsPath = getSystemHostsPath()): string[] {
  try {
    if (!fs.existsSync(hostsPath)) return [];
    const content = fs.readFileSync(hostsPath, 'utf-8');
    const domains = new Set<string>();
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.replace(/#.*$/, '').trim();
      if (!line) continue;
      const parts = line.split(/\s+/);
      if (parts.length < 2) continue;
      const ip = parts[0];
      if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip) && !ip.includes(':')) continue;
      for (let i = 1; i < parts.length; i++) {
        const host = parts[i].trim().toLowerCase().replace(/\.+$/, '');
        if (!host || host === 'localhost' || host === 'localhost.localdomain' || host === 'broadcasthost') {
          continue;
        }
        domains.add(host);
      }
    }
    return Array.from(domains);
  } catch {
    return [];
  }
}

export function normalizeRulePattern(
  type: 'DOMAIN' | 'DOMAIN-SUFFIX' | 'DOMAIN-KEYWORD' | 'IP-CIDR',
  raw: string
): string {
  let pat = raw.trim();
  if (!pat) return '';

  if (type === 'IP-CIDR') {
    pat = pat.replace(/^\[|\]$/g, '').trim();
    if (!pat.includes('/')) {
      if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(pat)) {
        return `${pat}/32`;
      }
      if (pat.includes(':')) {
        return `${pat}/128`;
      }
    }
    return pat;
  }

  pat = pat
    .replace(/^[a-z]+:\/\//i, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '')
    .trim()
    .toLowerCase();

  if (type === 'DOMAIN-SUFFIX' || type === 'DOMAIN') {
    pat = pat.replace(/^(\*\.|\+\.|\.)+/, '').replace(/\.+$/, '');
  }

  return pat;
}

const VALID_UTLS_FINGERPRINTS = new Set([
  'chrome',
  'firefox',
  'edge',
  'safari',
  '360',
  'qq',
  'ios',
  'android',
  'random',
  'randomized',
]);

function normalizeHeaders(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const result: Record<string, string> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!key) continue;
    if (Array.isArray(val)) {
      const first = str(val[0]).trim();
      if (first) result[key] = first;
    } else {
      const s = str(val).trim();
      if (s) result[key] = s;
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function buildTls(proxy: AnyObj, forceEnabled = false): AnyObj | undefined {
  const realityOpts = proxy['reality-opts'] as AnyObj | undefined;
  const enabled = forceEnabled || bool(proxy.tls) || Boolean(realityOpts);
  if (!enabled) return undefined;

  const tls: AnyObj = { enabled: true };
  const sni = str(proxy.servername || proxy.sni).trim();
  if (sni) tls.server_name = sni;
  if (bool(proxy['skip-cert-verify'])) tls.insecure = true;

  if (Array.isArray(proxy.alpn) && proxy.alpn.length > 0) {
    tls.alpn = proxy.alpn.map(String).filter(Boolean);
  } else if (typeof proxy.alpn === 'string' && proxy.alpn.trim()) {
    tls.alpn = proxy.alpn.split(',').map((s) => s.trim()).filter(Boolean);
  }

  const rawFp = str(proxy['client-fingerprint']).trim().toLowerCase();
  if (rawFp && VALID_UTLS_FINGERPRINTS.has(rawFp)) {
    tls.utls = { enabled: true, fingerprint: rawFp };
  } else if (realityOpts) {
    tls.utls = { enabled: true, fingerprint: 'chrome' };
  }

  if (realityOpts && typeof realityOpts === 'object') {
    const publicKey = str(realityOpts['public-key']).trim();
    if (publicKey) {
      tls.reality = {
        enabled: true,
        public_key: publicKey,
        ...(realityOpts['short-id'] ? { short_id: str(realityOpts['short-id']).trim() } : {}),
      };
    }
  }

  return tls;
}

function buildTransport(proxy: AnyObj): AnyObj | undefined {
  const network = str(proxy.network).toLowerCase();
  if (!network || network === 'tcp') return undefined;

  if (network === 'ws') {
    const wsOpts = (proxy['ws-opts'] as AnyObj) || {};
    const transport: AnyObj = {
      type: 'ws',
      path: str(wsOpts.path) || '/',
    };
    const headers = normalizeHeaders(wsOpts.headers);
    if (headers) transport.headers = headers;
    if (wsOpts['max-early-data']) {
      transport.max_early_data = num(wsOpts['max-early-data']);
    }
    if (wsOpts['early-data-header-name']) {
      transport.early_data_header_name = str(wsOpts['early-data-header-name']);
    }
    return transport;
  }

  if (network === 'grpc') {
    const grpcOpts = (proxy['grpc-opts'] as AnyObj) || {};
    return {
      type: 'grpc',
      service_name: str(grpcOpts['grpc-service-name']) || '',
    };
  }

  if (network === 'h2' || network === 'http') {
    const h2Opts = (proxy['h2-opts'] as AnyObj) || (proxy['http-opts'] as AnyObj) || {};
    const host = Array.isArray(h2Opts.host)
      ? h2Opts.host.map(String).filter(Boolean)
      : h2Opts.host
        ? [str(h2Opts.host)]
        : undefined;
    const headers = normalizeHeaders(h2Opts.headers);
    return {
      type: 'http',
      ...(host && host.length > 0 ? { host } : {}),
      ...(h2Opts.path ? { path: Array.isArray(h2Opts.path) ? str(h2Opts.path[0]) : str(h2Opts.path) } : {}),
      ...(headers ? { headers } : {}),
    };
  }

  if (network === 'httpupgrade') {
    const opts = (proxy['ws-opts'] as AnyObj) || {};
    const headers = normalizeHeaders(opts.headers);
    return {
      type: 'httpupgrade',
      path: str(opts.path) || '/',
      ...(headers ? { headers } : {}),
    };
  }

  return undefined;
}

const VALID_SS_METHODS = new Set([
  '2022-blake3-aes-128-gcm',
  '2022-blake3-aes-256-gcm',
  '2022-blake3-chacha20-poly1305',
  'none',
  'aes-128-gcm',
  'aes-192-gcm',
  'aes-256-gcm',
  'chacha20-ietf-poly1305',
  'xchacha20-ietf-poly1305',
  'aes-128-ctr',
  'aes-192-ctr',
  'aes-256-ctr',
  'aes-128-cfb',
  'aes-192-cfb',
  'aes-256-cfb',
  'rc4-md5',
  'chacha20-ietf',
  'xchacha20',
]);

function convertClashProxy(proxy: AnyObj): AnyObj | null {
  const tag = str(proxy.name).trim();
  const type = str(proxy.type).toLowerCase();
  const server = str(proxy.server).trim();
  const port = num(proxy.port);

  if (!tag || !server || !Number.isInteger(port) || port < 1 || port > 65535) return null;

  switch (type) {
    case 'ss': {
      const cipher = str(proxy.cipher).trim().toLowerCase();
      const password = str(proxy.password);
      if (!cipher || !VALID_SS_METHODS.has(cipher)) return null;
      const out: AnyObj = {
        type: 'shadowsocks',
        tag,
        server,
        server_port: port,
        method: cipher,
        password,
      };
      if (proxy.plugin === 'obfs' && proxy['plugin-opts']) {
        const opts = proxy['plugin-opts'] as AnyObj;
        out.plugin = 'obfs-local';
        out.plugin_opts = `obfs=${str(opts.mode || 'http')};obfs-host=${str(opts.host || '')}`;
      }
      return out;
    }

    case 'vmess': {
      const uuid = str(proxy.uuid).trim();
      if (!uuid) return null;
      const out: AnyObj = {
        type: 'vmess',
        tag,
        server,
        server_port: port,
        uuid,
        security: str(proxy.cipher) || 'auto',
        alter_id: num(proxy.alterId, 0),
      };
      const tls = buildTls(proxy, false);
      if (tls) out.tls = tls;
      const transport = buildTransport(proxy);
      if (transport) out.transport = transport;
      return out;
    }

    case 'vless': {
      const uuid = str(proxy.uuid).trim();
      if (!uuid) return null;
      const out: AnyObj = {
        type: 'vless',
        tag,
        server,
        server_port: port,
        uuid,
      };
      if (proxy.flow) {
        const flow = str(proxy.flow).trim().replace(/-udp443$/i, '');
        if (flow === 'xtls-rprx-vision') {
          out.flow = flow;
        }
      }
      const tls = buildTls(proxy, false);
      if (tls) out.tls = tls;
      const transport = buildTransport(proxy);
      if (transport) out.transport = transport;
      return out;
    }

    case 'trojan': {
      const password = str(proxy.password);
      if (!password) return null;
      const out: AnyObj = {
        type: 'trojan',
        tag,
        server,
        server_port: port,
        password,
        tls: buildTls(proxy, true),
      };
      const transport = buildTransport(proxy);
      if (transport) out.transport = transport;
      return out;
    }

    case 'hysteria2': {
      const password = str(proxy.password);
      if (!password) return null;
      const out: AnyObj = {
        type: 'hysteria2',
        tag,
        server,
        server_port: port,
        password,
        tls: buildTls(proxy, true),
      };
      if (proxy.obfs && proxy['obfs-password']) {
        out.obfs = {
          type: str(proxy.obfs),
          password: str(proxy['obfs-password']),
        };
      }
      return out;
    }

    case 'tuic': {
      const uuid = str(proxy.uuid).trim();
      const password = str(proxy.password);
      if (!uuid) return null;
      return {
        type: 'tuic',
        tag,
        server,
        server_port: port,
        uuid,
        password,
        congestion_control: str(proxy['congestion-controller'] || 'bbr'),
        tls: buildTls(proxy, true),
      };
    }

    case 'anytls': {
      const password = str(proxy.password);
      if (!password) return null;
      return {
        type: 'anytls',
        tag,
        server,
        server_port: port,
        password,
        tls: buildTls(proxy, true),
      };
    }

    case 'socks5': {
      const out: AnyObj = {
        type: 'socks',
        tag,
        server,
        server_port: port,
      };
      if (proxy.username) out.username = str(proxy.username);
      if (proxy.password) out.password = str(proxy.password);
      return out;
    }

    case 'http': {
      const out: AnyObj = {
        type: 'http',
        tag,
        server,
        server_port: port,
      };
      if (proxy.username) out.username = str(proxy.username);
      if (proxy.password) out.password = str(proxy.password);
      const tls = buildTls(proxy, false);
      if (tls) out.tls = tls;
      return out;
    }

    default:
      return null;
  }
}

function compileOptionalRegex(pattern: unknown): RegExp | null {
  const raw = str(pattern).trim();
  if (!raw) return null;
  try {
    // 兼容 Clash 常见的 (?i) 大小写不敏感前缀
    const caseInsensitive = raw.startsWith('(?i)');
    const cleaned = caseInsensitive ? raw.slice(4) : raw;
    return new RegExp(cleaned, caseInsensitive ? 'i' : undefined);
  } catch {
    return null;
  }
}

function parsePortCondition(field: 'port' | 'source_port', raw: string): AnyObj | undefined {
  const cleaned = raw.trim();
  if (!cleaned) return undefined;
  const single = Number(cleaned);
  if (Number.isInteger(single) && single >= 1 && single <= 65535) {
    return { [field]: [single] };
  }
  const rangeMatch = /^(\d+)[-:](\d+)$/.exec(cleaned);
  if (rangeMatch) {
    const start = Number(rangeMatch[1]);
    const end = Number(rangeMatch[2]);
    if (start >= 1 && end <= 65535 && start <= end) {
      const rangeField = field === 'port' ? 'port_range' : 'source_port_range';
      return { [rangeField]: [`${start}:${end}`] };
    }
  }
  return undefined;
}

export interface SingboxBuildOptions {
  profileFilePath: string;
  settings: AppSettings;
  controllerPort: number;
  secret: string;
  enableTun: boolean;
  cacheDir: string;
  outPath: string;
  hostsPath?: string;
}

/**
 * 将 Clash / Mihomo YAML 订阅转换为现代 sing-box 1.12+/1.14+ JSON 配置。
 * 对真实机场订阅中的常见扩展语法（fallback / load-balance / REJECT 拦截组 /
 * include-all + filter / DST-PORT / 缺失的冷门规则集等）采用优雅兼容或安全降级跳过，
 * 确保切换 sing-box 稳定可用。
 */
export function buildSingboxConfig(opts: SingboxBuildOptions): {
  configPath: string;
  convertedCount: number;
  warnings: string[];
} {
  const raw = fs.readFileSync(opts.profileFilePath, 'utf-8');
  const parsed = (yaml.load(raw) as AnyObj) || {};

  const outbounds: AnyObj[] = [{ type: 'direct', tag: 'DIRECT' }];
  const validTags = new Set<string>(['DIRECT']);
  const warnings: string[] = [];

  // 1. 转换静态代理节点（个别不支持的节点跳过并记录警告，不阻断整份订阅）
  const rawProxies = Array.isArray(parsed.proxies) ? (parsed.proxies as AnyObj[]) : [];
  let convertedCount = 0;
  let skippedProxyCount = 0;
  const nodeTags: string[] = [];

  for (const p of rawProxies) {
    if (!p || typeof p !== 'object') {
      skippedProxyCount++;
      continue;
    }
    const transport = str(p.network).toLowerCase();
    const supported =
      !p['dialer-proxy'] &&
      (!p.plugin || (str(p.type).toLowerCase() === 'ss' && p.plugin === 'obfs' && Boolean(p['plugin-opts']))) &&
      (!['vmess', 'vless', 'trojan'].includes(str(p.type).toLowerCase()) ||
        !transport ||
        transport === 'tcp' ||
        Boolean(buildTransport(p)));
    const converted = supported ? convertClashProxy(p) : null;
    if (
      converted &&
      !validTags.has(str(converted.tag)) &&
      !['REJECT', 'REJECT-DROP', 'PASS', 'GLOBAL', AI_GROUP_NAME].includes(str(converted.tag))
    ) {
      outbounds.push(converted);
      validTags.add(str(converted.tag));
      nodeTags.push(str(converted.tag));
      convertedCount++;
    } else {
      skippedProxyCount++;
    }
  }

  if (skippedProxyCount > 0) {
    warnings.push(`已跳过 ${skippedProxyCount} 个 sing-box 暂不支持或重复的节点`);
  }

  if (convertedCount === 0) {
    const hasProviders = Object.keys((parsed['proxy-providers'] as AnyObj) || {}).length > 0;
    throw new Error(
      hasProviders
        ? '当前订阅仅包含动态 proxy-providers 节点，sing-box 暂不支持直接加载，请切回 Mihomo 内核'
        : '当前订阅没有可转换为 sing-box 的有效代理节点，请检查订阅内容或切回 Mihomo 内核'
    );
  }

  // 2. 预分析代理组（识别纯 REJECT 拦截组，避免把废弃的 block outbound 写入 sing-box 1.14）
  const rawGroups = Array.isArray(parsed['proxy-groups']) ? (parsed['proxy-groups'] as AnyObj[]) : [];
  const rejectTokens = new Set(['REJECT', 'REJECT-DROP']);
  const rejectGroupTags = new Set<string>();

  for (const g of rawGroups) {
    const name = str(g?.name).trim();
    if (!name) continue;
    const rawMembers = Array.isArray(g.proxies) ? g.proxies.map(str).map((s) => s.trim()).filter(Boolean) : [];
    const usesDynamic =
      (Array.isArray(g.use) && g.use.length > 0) ||
      Boolean(g['include-all'] || g['include-all-proxies'] || g['include-all-providers']);
    if (!usesDynamic && rawMembers.length > 0 && rawMembers.every((m) => rejectTokens.has(m.toUpperCase()))) {
      rejectGroupTags.add(name);
    }
  }

  const groupNames = new Set<string>();
  for (const g of rawGroups) {
    const name = str(g?.name).trim();
    if (
      name &&
      !validTags.has(name) &&
      !rejectGroupTags.has(name) &&
      !['REJECT', 'REJECT-DROP', 'PASS', 'GLOBAL', AI_GROUP_NAME].includes(name)
    ) {
      groupNames.add(name);
    }
  }

  const allResolvable = new Set<string>([...validTags, ...groupNames]);
  const createdGroupTags: string[] = [];
  let primarySelectorTag = '';
  let fallbackConvertedCount = 0;

  for (const g of rawGroups) {
    const tag = str(g?.name).trim();
    if (!groupNames.has(tag) || createdGroupTags.includes(tag)) {
      continue;
    }

    const rawMembers = Array.isArray(g.proxies)
      ? g.proxies.map(str).map((s) => s.trim()).filter(Boolean)
      : [];

    // 兼容 Clash / Mihomo 常见的 include-all / include-all-proxies + filter / exclude-filter
    let expandedDynamic: string[] = [];
    if (g['include-all'] || g['include-all-proxies']) {
      const includeRe = compileOptionalRegex(g.filter);
      const excludeRe = compileOptionalRegex(g['exclude-filter']);
      expandedDynamic = nodeTags.filter((node) => {
        if (includeRe && !includeRe.test(node)) return false;
        if (excludeRe && excludeRe.test(node)) return false;
        return true;
      });
    }

    const members = Array.from(
      new Set(
        [...rawMembers, ...expandedDynamic].filter(
          (member) =>
            member !== tag &&
            !rejectTokens.has(member.toUpperCase()) &&
            !rejectGroupTags.has(member) &&
            allResolvable.has(member)
        )
      )
    );

    if (members.length === 0) {
      // 防止空代理组导致 sing-box 校验报错
      members.push(nodeTags[0] || 'DIRECT');
    }

    const gType = str(g.type).toLowerCase();
    if (gType === 'url-test' || gType === 'fallback' || gType === 'load-balance') {
      if (gType !== 'url-test') fallbackConvertedCount++;
      outbounds.push({
        type: 'urltest',
        tag,
        outbounds: members,
        url: str(g.url) || opts.settings.delayTestUrl,
        interval: `${Math.max(30, num(g.interval, 300))}s`,
        tolerance: gType === 'fallback' ? 0 : num(g.tolerance, 50),
      });
    } else {
      // select 及其他自定义组统一映射为 selector
      outbounds.push({
        type: 'selector',
        tag,
        outbounds: members,
        default: members[0],
        interrupt_exist_connections: false,
      });
      if (!primarySelectorTag) primarySelectorTag = tag;
    }
    createdGroupTags.push(tag);
  }

  if (fallbackConvertedCount > 0) {
    warnings.push(`已将 ${fallbackConvertedCount} 个 fallback / load-balance 组自动适配为 urltest`);
  }

  // 若订阅没有 select 组，自动创建主选择器
  if (!primarySelectorTag) {
    primarySelectorTag = 'PROXY';
    while (allResolvable.has(primarySelectorTag)) primarySelectorTag += '-';
    const members = nodeTags.length > 0 ? [...nodeTags, 'DIRECT'] : ['DIRECT'];
    outbounds.push({
      type: 'selector',
      tag: primarySelectorTag,
      outbounds: members,
      default: members[0],
      interrupt_exist_connections: false,
    });
    createdGroupTags.unshift(primarySelectorTag);
  }

  if (
    opts.settings.preferredGroup &&
    createdGroupTags.includes(opts.settings.preferredGroup)
  ) {
    primarySelectorTag = opts.settings.preferredGroup;
  }

  // AI 专用策略组
  const aiMembers = Array.from(new Set([primarySelectorTag, ...nodeTags]));
  const aiDefault =
    opts.settings.aiNode && aiMembers.includes(opts.settings.aiNode)
      ? opts.settings.aiNode
      : primarySelectorTag;

  if (opts.settings.aiOptimize) {
    outbounds.push({
      type: 'selector',
      tag: AI_GROUP_NAME,
      outbounds: aiMembers,
      default: aiDefault,
      interrupt_exist_connections: false,
    });
  }

  // GLOBAL 选择器
  const globalMembers = Array.from(
    new Set([...createdGroupTags, ...nodeTags, 'DIRECT'])
  );
  outbounds.push({
    type: 'selector',
    tag: 'GLOBAL',
    outbounds: globalMembers,
    default: primarySelectorTag,
    interrupt_exist_connections: false,
  });

  const finalValidOutbounds = new Set<string>(outbounds.map((o) => str(o.tag)));

  // 3. 构建入站（macOS TUN 不写死非 utun 网卡名）
  const inbounds: AnyObj[] = [
    {
      type: 'mixed',
      tag: 'mixed-in',
      listen: opts.settings.allowLan ? '0.0.0.0' : '127.0.0.1',
      listen_port: opts.settings.mixedPort,
    },
  ];

  if (opts.enableTun) {
    inbounds.push({
      type: 'tun',
      tag: 'tun-in',
      address: ['172.19.0.1/30'],
      auto_route: true,
      strict_route: false,
      stack: 'mixed',
      mtu: 9000,
    });
  }

  // 4. 构建路由规则（sing-box 1.12+/1.14+ rule actions）
  const systemHostsPath = opts.hostsPath || getSystemHostsPath();
  const hostsDomains = readSystemHostsDomains(systemHostsPath);

  const routeRules: AnyObj[] = [
    { action: 'sniff' },
    { protocol: 'dns', action: 'hijack-dns' },
    { clash_mode: 'direct', outbound: 'DIRECT' },
    { clash_mode: 'global', outbound: 'GLOBAL' },
  ];

  if (hostsDomains.length > 0) {
    routeRules.push({
      domain: hostsDomains,
      action: 'resolve',
      server: 'hosts',
    });
  }

  const customDnsRules: AnyObj[] = [];

  for (const r of opts.settings.customRules || []) {
    if (!r.enabled || !r.pattern.trim()) continue;
    const pat = normalizeRulePattern(r.type, r.pattern);
    if (!pat) continue;

    if (r.type === 'IP-CIDR') {
      if (r.action === 'REJECT') {
        routeRules.push({ ip_cidr: [pat], action: 'reject' });
      } else {
        routeRules.push({
          ip_cidr: [pat],
          outbound: r.action === 'DIRECT' ? 'DIRECT' : primarySelectorTag,
        });
      }
      continue;
    }

    const key =
      r.type === 'DOMAIN'
        ? 'domain'
        : r.type === 'DOMAIN-KEYWORD'
          ? 'domain_keyword'
          : 'domain_suffix';
    if (r.action === 'REJECT') {
      routeRules.push({ [key]: [pat], action: 'reject' });
    } else {
      routeRules.push({
        [key]: [pat],
        outbound: r.action === 'DIRECT' ? 'DIRECT' : primarySelectorTag,
      });
      customDnsRules.push({
        [key]: [pat],
        server: r.action === 'DIRECT' ? 'local' : 'remote',
      });
    }
  }

  if (hostsDomains.length > 0) {
    routeRules.push({ domain: hostsDomains, outbound: 'DIRECT' });
  }

  const defaultLanRuleIndex = routeRules.length;
  let hasLanRule = false;

  if (opts.settings.aiOptimize) {
    routeRules.push({
      protocol: 'quic',
      domain_suffix: AI_OPTIMIZE_DOMAINS,
      action: 'reject',
    });
    routeRules.push({
      domain_suffix: AI_OPTIMIZE_DOMAINS,
      outbound: AI_GROUP_NAME,
    });
  }

  const ruleSets = ['geoip-cn', 'geosite-cn', 'geoip-private', 'geoip-telegram']
    .map((tag) => ({ tag, type: 'local', format: 'binary', path: path.join(opts.cacheDir, tag + '.srs') }))
    .filter((ruleSet) => fs.existsSync(ruleSet.path));
  const availableTags = new Set(ruleSets.map((ruleSet) => ruleSet.tag));

  const rawRules = Array.isArray(parsed.rules) ? parsed.rules : [];
  let addedGeoipCnRule = false;
  let matched = false;
  let finalOutbound = primarySelectorTag;
  let skippedRuleCount = 0;

  for (const line of rawRules) {
    if (typeof line !== 'string') {
      skippedRuleCount++;
      continue;
    }
    const [kind, value = '', target = '', ...flags] = line.split(',').map((s) => s.trim());
    const ruleType = kind?.toUpperCase() || '';
    const ruleTarget = ruleType === 'MATCH' ? value : target;
    const upperTarget = ruleTarget.toUpperCase();

    const dest: AnyObj | null =
      upperTarget === 'REJECT' || upperTarget === 'REJECT-DROP' || rejectGroupTags.has(ruleTarget)
        ? { action: 'reject' }
        : upperTarget === 'DIRECT' || upperTarget === 'PASS'
          ? { outbound: 'DIRECT' }
          : finalValidOutbounds.has(ruleTarget)
            ? { outbound: ruleTarget }
            : null;

    if (!dest) {
      skippedRuleCount++;
      continue;
    }
    if (ruleType === 'MATCH' && !target) {
      matched = true;
      if (dest.outbound) finalOutbound = str(dest.outbound);
      else routeRules.push(dest);
      break;
    }
    if (flags.some((flag) => flag && flag.toLowerCase() !== 'no-resolve')) {
      skippedRuleCount++;
      continue;
    }

    let condition: AnyObj | undefined;
    if (ruleType === 'DOMAIN') {
      const normalized = normalizeRulePattern('DOMAIN', value);
      if (normalized) condition = { domain: [normalized] };
    } else if (ruleType === 'DOMAIN-SUFFIX') {
      const normalized = normalizeRulePattern('DOMAIN-SUFFIX', value);
      if (normalized) condition = { domain_suffix: [normalized] };
    } else if (ruleType === 'DOMAIN-KEYWORD') {
      const normalized = normalizeRulePattern('DOMAIN-KEYWORD', value);
      if (normalized) condition = { domain_keyword: [normalized] };
    } else if (ruleType === 'DOMAIN-REGEX' && value) {
      condition = { domain_regex: [value] };
    } else if (ruleType === 'IP-CIDR' || ruleType === 'IP-CIDR6') {
      const normalized = normalizeRulePattern('IP-CIDR', value);
      if (normalized) condition = { ip_cidr: [normalized] };
    } else if (ruleType === 'SRC-IP-CIDR') {
      const normalized = normalizeRulePattern('IP-CIDR', value);
      if (normalized) condition = { source_ip_cidr: [normalized] };
    } else if (ruleType === 'DST-PORT') {
      condition = parsePortCondition('port', value);
    } else if (ruleType === 'SRC-PORT') {
      condition = parsePortCondition('source_port', value);
    } else if (ruleType === 'NETWORK') {
      const net = value.toLowerCase();
      if (net === 'tcp' || net === 'udp') condition = { network: [net] };
    } else if (ruleType === 'PROCESS-NAME' && value) {
      condition = { process_name: [value] };
    } else if (ruleType === 'PROCESS-PATH' && value) {
      condition = { process_path: [value] };
    } else if (ruleType === 'GEOIP' || ruleType === 'GEOSITE') {
      const category = value.toLowerCase();
      const tag =
        ruleType === 'GEOIP' && (category === 'lan' || category === 'private')
          ? 'geoip-private'
          : `${ruleType.toLowerCase()}-${category}`;
      if (availableTags.has(tag)) {
        condition = { rule_set: [tag] };
        if (tag === 'geoip-cn') addedGeoipCnRule = true;
        if (tag === 'geoip-private') hasLanRule = true;
      }
    }

    if (condition) {
      routeRules.push({ ...condition, ...dest });
    } else {
      skippedRuleCount++;
    }
  }

  if (skippedRuleCount > 0) {
    warnings.push(`已跳过 ${skippedRuleCount} 条 sing-box 暂不支持的订阅规则（如 RULE-SET / 冷门 GEOIP），其余规则正常生效`);
  }

  if (!hasLanRule) {
    routeRules.splice(defaultLanRuleIndex, 0, { ip_is_private: true, outbound: 'DIRECT' });
  }
  if (!matched) {
    if (availableTags.has('geosite-cn')) routeRules.push({ rule_set: ['geosite-cn'], outbound: 'DIRECT' });
    if (availableTags.has('geoip-cn') && !addedGeoipCnRule) routeRules.push({ rule_set: ['geoip-cn'], outbound: 'DIRECT' });
  }

  // 5. 构建 sing-box 1.12+/1.14+ 完整配置
  const dnsServers: AnyObj[] = [];
  if (hostsDomains.length > 0) {
    dnsServers.push({
      tag: 'hosts',
      type: 'hosts',
      path: [systemHostsPath],
    });
  }
  dnsServers.push(
    {
      tag: 'local',
      type: 'udp',
      server: '223.5.5.5',
    },
    {
      tag: 'remote',
      type: 'https',
      server: '1.1.1.1',
      detour: primarySelectorTag,
    }
  );

  const dnsRules: AnyObj[] = [];
  if (hostsDomains.length > 0) {
    dnsRules.push({
      domain: hostsDomains,
      server: 'hosts',
    });
  }
  dnsRules.push(
    {
      clash_mode: 'direct',
      server: 'local',
    },
    ...customDnsRules,
    {
      domain_suffix: ['cn', 'lan', 'local'],
      server: 'local',
    }
  );
  if (availableTags.has('geosite-cn')) {
    dnsRules.push({
      rule_set: ['geosite-cn'],
      server: 'local',
    });
  }

  const config: AnyObj = {
    log: {
      level: 'info',
      timestamp: true,
    },
    dns: {
      servers: dnsServers,
      rules: dnsRules,
      final: 'remote',
      strategy: 'ipv4_only',
    },
    inbounds,
    outbounds,
    route: {
      rules: routeRules,
      ...(ruleSets.length > 0 ? { rule_set: ruleSets } : {}),
      final: finalOutbound,
      auto_detect_interface: true,
      default_domain_resolver: 'local',
    },
    experimental: {
      cache_file: {
        enabled: true,
        path: path.join(opts.cacheDir, 'singbox-cache.db'),
      },
      clash_api: {
        external_controller: `127.0.0.1:${opts.controllerPort}`,
        secret: opts.secret,
        default_mode: opts.settings.mode,
      },
    },
  };

  fs.writeFileSync(opts.outPath, JSON.stringify(config, null, 2), 'utf-8');
  return { configPath: opts.outPath, convertedCount, warnings };
}
