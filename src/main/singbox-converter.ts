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
      // Basic IPv4 / IPv6 sanity check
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

  // Strip protocol, path/query, and port if user pasted a full URL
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

function buildTls(proxy: AnyObj, forceEnabled = false): AnyObj | undefined {
  const realityOpts = proxy['reality-opts'] as AnyObj | undefined;
  const enabled = forceEnabled || bool(proxy.tls) || Boolean(realityOpts);
  if (!enabled) return undefined;

  const tls: AnyObj = { enabled: true };
  const sni = str(proxy.servername || proxy.sni);
  if (sni) tls.server_name = sni;
  if (bool(proxy['skip-cert-verify'])) tls.insecure = true;

  if (Array.isArray(proxy.alpn) && proxy.alpn.length > 0) {
    tls.alpn = proxy.alpn.map(String);
  }

  const fp = str(proxy['client-fingerprint']);
  if (fp) {
    tls.utls = { enabled: true, fingerprint: fp };
  } else if (realityOpts) {
    tls.utls = { enabled: true, fingerprint: 'chrome' };
  }

  if (realityOpts && typeof realityOpts === 'object') {
    tls.reality = {
      enabled: true,
      public_key: str(realityOpts['public-key']),
      ...(realityOpts['short-id'] ? { short_id: str(realityOpts['short-id']) } : {}),
    };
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
    if (wsOpts.headers && typeof wsOpts.headers === 'object') {
      transport.headers = wsOpts.headers;
    }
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
      ? h2Opts.host.map(String)
      : h2Opts.host
        ? [str(h2Opts.host)]
        : undefined;
    return {
      type: 'http',
      ...(host ? { host } : {}),
      ...(h2Opts.path ? { path: Array.isArray(h2Opts.path) ? str(h2Opts.path[0]) : str(h2Opts.path) } : {}),
    };
  }

  if (network === 'httpupgrade') {
    const opts = (proxy['ws-opts'] as AnyObj) || {};
    return {
      type: 'httpupgrade',
      path: str(opts.path) || '/',
      ...(opts.headers && typeof opts.headers === 'object' ? { headers: opts.headers } : {}),
    };
  }

  return undefined;
}

function convertClashProxy(proxy: AnyObj): AnyObj | null {
  const tag = str(proxy.name).trim();
  const type = str(proxy.type).toLowerCase();
  const server = str(proxy.server).trim();
  const port = num(proxy.port);

  if (!tag || !server || !port) return null;

  switch (type) {
    case 'ss': {
      const cipher = str(proxy.cipher);
      const password = str(proxy.password);
      if (!cipher) return null;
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
      const uuid = str(proxy.uuid);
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
      const uuid = str(proxy.uuid);
      if (!uuid) return null;
      const out: AnyObj = {
        type: 'vless',
        tag,
        server,
        server_port: port,
        uuid,
      };
      if (proxy.flow) out.flow = str(proxy.flow);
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
      const uuid = str(proxy.uuid);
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
 * Converts a Clash/Mihomo YAML subscription into a modern sing-box 1.12+/1.14+ JSON config
 * with full Clash API support so Clashi UI controls both cores identically.
 */
export function buildSingboxConfig(opts: SingboxBuildOptions): {
  configPath: string;
  convertedCount: number;
} {
  const raw = fs.readFileSync(opts.profileFilePath, 'utf-8');
  const parsed = (yaml.load(raw) as AnyObj) || {};

  const outbounds: AnyObj[] = [{ type: 'direct', tag: 'DIRECT' }];
  const validTags = new Set<string>(['DIRECT']);

  // 1. Convert individual proxy nodes
  const rawProxies = Array.isArray(parsed.proxies) ? (parsed.proxies as AnyObj[]) : [];
  let convertedCount = 0;
  const unsupported: string[] = [];
  const nodeTags: string[] = [];

  for (const [index, p] of rawProxies.entries()) {
    const transport = str(p?.network).toLowerCase();
    const supported = p && typeof p === 'object' && !p['dialer-proxy'] &&
      (!p.plugin || (p.type === 'ss' && p.plugin === 'obfs' && p['plugin-opts'])) &&
      (!['vmess', 'vless', 'trojan'].includes(str(p.type).toLowerCase()) ||
        !transport || transport === 'tcp' || Boolean(buildTransport(p)));
    const converted = supported ? convertClashProxy(p) : null;
    if (converted && !validTags.has(str(converted.tag)) && !['REJECT', 'GLOBAL', AI_GROUP_NAME].includes(str(converted.tag))) {
      outbounds.push(converted);
      validTags.add(str(converted.tag));
      nodeTags.push(str(converted.tag));
      convertedCount++;
    } else {
      unsupported.push(`节点「${str(p?.name) || `#${index + 1}`}」(${str(p?.type) || '未知类型'})`);
    }
  }
  if (!rawProxies.length && Object.keys((parsed['proxy-providers'] as AnyObj) || {}).length > 0) {
    unsupported.push('proxy-providers 动态订阅节点');
  }

  // 2. Pre-register group names so nested groups can reference each other cleanly
  const rawGroups = Array.isArray(parsed['proxy-groups']) ? (parsed['proxy-groups'] as AnyObj[]) : [];
  const groupNames = new Set<string>();
  for (const g of rawGroups) {
    const name = str(g?.name).trim();
    if (name && !validTags.has(name) && !['REJECT', 'GLOBAL', AI_GROUP_NAME].includes(name)) {
      groupNames.add(name);
    }
  }

  const allResolvable = new Set<string>([...validTags, ...groupNames]);
  const createdGroupTags: string[] = [];
  let primarySelectorTag = '';

  for (const g of rawGroups) {
    const tag = str(g?.name).trim();
    if (!groupNames.has(tag) || createdGroupTags.includes(tag)) {
      unsupported.push(`代理组「${tag || '未命名'}」名称为空、重复或已保留`);
      continue;
    }
    if ((Array.isArray(g.use) && g.use.length) || g['include-all'] || g['include-all-providers'] || g['include-all-proxies']) {
      unsupported.push(`代理组「${tag}」使用动态节点选择`);
    }
    const rawMembers = Array.isArray(g.proxies) ? g.proxies.map(str) : [];
    const invalidMembers = rawMembers.filter((member) => member === tag || !allResolvable.has(member));
    if (!rawMembers.length || invalidMembers.length) {
      unsupported.push(`代理组「${tag}」${invalidMembers.length ? `包含无法转换的成员 ${invalidMembers.join('、')}` : '没有可用节点'}`);
    }
    const members = [...new Set(rawMembers)];

    const gType = str(g.type).toLowerCase();
    if (gType === 'url-test') {
      outbounds.push({
        type: 'urltest',
        tag,
        outbounds: members,
        url: str(g.url) || opts.settings.delayTestUrl,
        interval: `${num(g.interval, 300)}s`,
        tolerance: num(g.tolerance, 50),
      });
    } else if (gType === 'select') {
      outbounds.push({
        type: 'selector',
        tag,
        outbounds: members,
        default: members[0],
        interrupt_exist_connections: false,
      });
      if (!primarySelectorTag) primarySelectorTag = tag;
    } else {
      unsupported.push(`代理组「${tag}」类型 ${gType || '未知'}`);
    }
    createdGroupTags.push(tag);
  }

  // Ensure a primary selector exists even if subscription had no proxy-groups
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

  // Dedicated AI selector group (Antigravity / Codex dual-exit routing)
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

  // GLOBAL selector for Global mode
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

  // 3. Build Inbounds
  const inbounds: AnyObj[] = [
    {
      type: 'mixed',
      tag: 'mixed-in',
      listen: opts.settings.allowLan ? '0.0.0.0' : '127.0.0.1',
      listen_port: opts.settings.mixedPort,
    },
  ];

  if (opts.enableTun) {
    // macOS 下不指定非 utun 网卡名，由系统自动分配 utunN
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

  // 4. Build Route Rules (modern sing-box 1.12+ rule actions)
  const systemHostsPath = opts.hostsPath || getSystemHostsPath();
  const hostsDomains = readSystemHostsDomains(systemHostsPath);

  const routeRules: AnyObj[] = [
    { action: 'sniff' },
    { protocol: 'dns', action: 'hijack-dns' },
    { clash_mode: 'direct', outbound: 'DIRECT' },
    { clash_mode: 'global', outbound: 'GLOBAL' },
  ];

  // Prioritize Windows/system hosts resolution before routing so hosts-mapped domains
  // always resolve to their local hosts IP (matching Mihomo's default use-hosts behavior)
  if (hostsDomains.length > 0) {
    routeRules.push({
      domain: hostsDomains,
      action: 'resolve',
      server: 'hosts',
    });
  }

  // Collect custom DNS rules so DIRECT/PROXY overrides also use matching DNS servers
  const customDnsRules: AnyObj[] = [];

  // User Custom Rules (highest priority in rule mode, even above hosts / private IP / subscription rules)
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

  // Domains explicitly mapped in local hosts file automatically go DIRECT (just like Mihomo)
  if (hostsDomains.length > 0) {
    routeRules.push({ domain: hostsDomains, outbound: 'DIRECT' });
  }

  const defaultLanRuleIndex = routeRules.length;
  let hasLanRule = false;

  // Antigravity & Codex AI Optimization (routed via dedicated AI 专用 group)
  if (opts.settings.aiOptimize) {
    // Reject QUIC only for AI domains. Other applications keep their normal
    // HTTP/3 path when AI optimization is enabled.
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
    .map(tag => ({ tag, type: 'local', format: 'binary', path: path.join(opts.cacheDir, tag + '.srs') }))
    .filter(ruleSet => fs.existsSync(ruleSet.path));
  const availableTags = new Set(ruleSets.map(ruleSet => ruleSet.tag));

  // Preserve the first MATCH as the default for traffic that did not match earlier rules.
  const rawRules = Array.isArray(parsed.rules) ? parsed.rules : [];
  let addedGeoipCnRule = false;
  let matched = false;
  let finalOutbound = primarySelectorTag;
  for (const [index, line] of rawRules.entries()) {
    const [kind, value = '', target = '', ...flags] = typeof line === 'string'
      ? line.split(',').map((s) => s.trim()) : [];
    const ruleType = kind?.toUpperCase() || '未知类型';
    const ruleTarget = ruleType === 'MATCH' ? value : target;
    const dest = ruleTarget.toUpperCase() === 'REJECT' ? { action: 'reject' }
      : ruleTarget.toUpperCase() === 'DIRECT' ? { outbound: 'DIRECT' }
      : finalValidOutbounds.has(ruleTarget) ? { outbound: ruleTarget } : null;
    const ruleLabel = `规则 #${index + 1} (${ruleType})`;
    if (!dest) {
      unsupported.push(`${ruleLabel}目标「${ruleTarget || '空'}」不可用`);
      continue;
    }
    if (ruleType === 'MATCH' && !target) {
      matched = true;
      if (dest.outbound) finalOutbound = dest.outbound;
      else routeRules.push(dest);
      break;
    }
    if (flags.some((flag) => flag !== 'no-resolve')) {
      unsupported.push(`${ruleLabel}带有不支持的选项`);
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
    } else if (ruleType === 'IP-CIDR' || ruleType === 'IP-CIDR6') {
      const normalized = normalizeRulePattern('IP-CIDR', value);
      if (normalized) condition = { ip_cidr: [normalized] };
    } else if (ruleType === 'PROCESS-NAME' && value) {
      condition = { process_name: [value] };
    } else if (ruleType === 'GEOIP' || ruleType === 'GEOSITE') {
      const category = value.toLowerCase();
      const tag = ruleType === 'GEOIP' && category === 'lan'
        ? 'geoip-private' : ruleType.toLowerCase() + '-' + category;
      if (!availableTags.has(tag)) {
        unsupported.push(`${ruleLabel} 缺少可用的 ${tag} 规则集`);
        continue;
      }
      condition = { rule_set: [tag] };
      if (tag === 'geoip-cn') addedGeoipCnRule = true;
      if (tag === 'geoip-private') hasLanRule = true;
    }
    if (condition) routeRules.push({ ...condition, ...dest });
    else unsupported.push(`${ruleLabel}无法转换（类型、参数或规则集不受支持）`);
  }

  if (unsupported.length) {
    const entries = unsupported.slice(0, 10).join('；');
    const remaining = unsupported.length > 10 ? `；另有 ${unsupported.length - 10} 项` : '';
    throw new Error(`此订阅无法完整转换为 sing-box，请使用 Mihomo。${entries}${remaining}`);
  }

  if (!hasLanRule) {
    routeRules.splice(defaultLanRuleIndex, 0, { ip_is_private: true, outbound: 'DIRECT' });
  }
  if (!matched) {
    if (availableTags.has('geosite-cn')) routeRules.push({ rule_set: ['geosite-cn'], outbound: 'DIRECT' });
    if (availableTags.has('geoip-cn') && !addedGeoipCnRule) routeRules.push({ rule_set: ['geoip-cn'], outbound: 'DIRECT' });
  }

  // 5. Complete sing-box 1.12+/1.14+ JSON config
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
  return { configPath: opts.outPath, convertedCount };
}
