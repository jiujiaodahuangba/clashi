import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import netMod from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { net } from 'electron';
import yaml from 'js-yaml';
import { removeFileIfPresent, writeFileAtomically } from './atomic-file';
import { store } from './store';
import { mihomo } from './mihomo';
import type { ProfileInfo } from '../shared/types';

const execFileAsync = promisify(execFile);
const SUB_USER_AGENT = 'clash-verge/v1.7.7 mihomo/1.19';

interface ParsedSubInfo {
  upload?: number;
  download?: number;
  total?: number;
  expire?: number;
}

interface SubFetchResponse {
  status: number;
  text: string;
  userInfoHeader: string | null;
  dispositionHeader: string | null;
}

function parseSubscriptionUserinfo(header: string | null): ParsedSubInfo {
  if (!header) return {};
  const info: ParsedSubInfo = {};
  for (const part of header.split(';')) {
    const [k, v] = part.trim().split('=');
    if (!k || !v) continue;
    const num = Number(v);
    if (!Number.isFinite(num)) continue;
    const key = k.toLowerCase();
    if (key === 'upload') info.upload = num;
    if (key === 'download') info.download = num;
    if (key === 'total') info.total = num;
    if (key === 'expire') info.expire = num;
  }
  return info;
}

function extractNameFromDisposition(disposition: string | null, fallbackUrl: string): string {
  if (disposition) {
    const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
    if (utf8Match?.[1]) {
      try {
        return decodeURIComponent(utf8Match[1]).replace(/\.(ya?ml)$/i, '');
      } catch {
        // ignore
      }
    }
    const plainMatch = /filename="?([^";]+)"?/i.exec(disposition);
    if (plainMatch?.[1]) {
      return plainMatch[1].replace(/\.(ya?ml)$/i, '');
    }
  }
  try {
    const u = new URL(fallbackUrl);
    return u.hostname || '远程订阅';
  } catch {
    return '远程订阅';
  }
}

const MAX_SUBSCRIPTION_BYTES = 20 * 1024 * 1024;
const MAX_SUBSCRIPTION_REDIRECTS = 5;
const SUBSCRIPTION_HEADERS = {
  'User-Agent': SUB_USER_AGENT,
  'Accept-Encoding': 'identity',
};

function parseSubscriptionUrl(value: string, previous?: URL): URL {
  const url = new URL(value, previous);
  if (!['http:', 'https:'].includes(url.protocol) || (previous?.protocol === 'https:' && url.protocol !== 'https:')) {
    throw new Error('不支持的订阅链接或重定向协议');
  }
  return url;
}

function fetchViaElectronNet(url: URL, signal: AbortSignal): Promise<SubFetchResponse> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const request = net.request({
      url: url.href,
      redirect: 'manual',
      cache: 'no-store',
      headers: SUBSCRIPTION_HEADERS,
    });
    const abort = () => {
      request.abort();
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    request.once('close', () => signal.removeEventListener('abort', abort));
    request.on('error', reject);
    let redirects = 0;
    request.on('redirect', (_status, _method, location) => {
      try {
        if (redirects++ >= MAX_SUBSCRIPTION_REDIRECTS) throw new Error('订阅重定向次数过多');
        url = parseSubscriptionUrl(location, url);
        request.followRedirect();
      } catch (error) {
        reject(error);
        request.abort();
      }
    });
    request.once('response', (response) => {
      if (Number(response.headers['content-length']) > MAX_SUBSCRIPTION_BYTES) {
        reject(new Error('订阅体积超过 20 MB'));
        request.abort();
        return;
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      response.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_SUBSCRIPTION_BYTES) {
          reject(new Error('订阅体积超过 20 MB'));
          request.abort();
        } else {
          chunks.push(chunk);
        }
      });
      response.once('error', reject);
      response.once('aborted', () => reject(new Error('订阅响应已中断')));
      response.once('end', () => resolve({
        status: response.statusCode,
        text: Buffer.concat(chunks).toString('utf-8'),
        userInfoHeader: String(response.headers['subscription-userinfo'] || '') || null,
        dispositionHeader: String(response.headers['content-disposition'] || '') || null,
      }));
    });
    request.end();
  });
}

interface SubscriptionReply extends SubFetchResponse {
  location?: string;
}

async function readNodeReply(res: http.IncomingMessage): Promise<SubscriptionReply> {
  const status = res.statusCode || 0;
  const location = res.headers.location;
  const headers = {
    status,
    location,
    userInfoHeader: String(res.headers['subscription-userinfo'] || '') || null,
    dispositionHeader: String(res.headers['content-disposition'] || '') || null,
  };
  if ((status >= 300 && status < 400 && location) || Number(res.headers['content-length']) > MAX_SUBSCRIPTION_BYTES) {
    res.destroy();
    if (status >= 300 && status < 400 && location) return { ...headers, text: '' };
    throw new Error('订阅体积超过 20 MB');
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of res as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > MAX_SUBSCRIPTION_BYTES) throw new Error('订阅体积超过 20 MB');
    chunks.push(chunk);
  }
  return { ...headers, text: Buffer.concat(chunks).toString('utf-8') };
}

function requestNode(
  url: URL,
  signal: AbortSignal,
  proxyPort?: number,
): Promise<SubscriptionReply> {
  return new Promise((resolve, reject) => {
    const onResponse = (res: http.IncomingMessage) => {
      void readNodeReply(res).then(resolve, reject);
    };
    if (proxyPort === undefined) {
      const transport = url.protocol === 'https:' ? https : http;
      const req = transport.get(url, { signal, headers: SUBSCRIPTION_HEADERS, rejectUnauthorized: true }, onResponse);
      req.on('error', reject);
      return;
    }
    if (url.protocol === 'http:') {
      const req = http.get({
        host: '127.0.0.1', port: proxyPort, path: url.href, signal,
        headers: { ...SUBSCRIPTION_HEADERS, Host: url.host },
      }, onResponse);
      req.on('error', reject);
      return;
    }

    const authority = url.host + (url.port ? '' : ':443');
    const connect = http.request({
      host: '127.0.0.1', port: proxyPort, method: 'CONNECT', path: authority, signal,
      headers: { Host: authority },
    });
    connect.on('error', reject);
    connect.on('connect', (res, socket, head) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error('本地代理无法建立隧道'));
        return;
      }
      if (head.length > 0) socket.unshift(head);
      const hostname = url.hostname.replace(/^\[|\]$/g, '');
      const secure = tls.connect({
        socket,
        rejectUnauthorized: true,
        ...(netMod.isIP(hostname) ? {} : { servername: hostname }),
        checkServerIdentity: (_host, cert) => tls.checkServerIdentity(hostname, cert),
        ALPNProtocols: ['http/1.1'],
      });
      const abort = () => {
        secure.destroy();
        reject(signal.reason);
      };
      signal.addEventListener('abort', abort, { once: true });
      secure.once('close', () => signal.removeEventListener('abort', abort));
      secure.on('error', reject);
      if (signal.aborted) {
        secure.destroy();
        reject(signal.reason);
        return;
      }
      secure.once('secureConnect', () => {
        // TLS uses the remote DNS name or IP even though the underlying socket connects to the proxy.
        const identityError = tls.checkServerIdentity(hostname, secure.getPeerCertificate());
        if (identityError) {
          secure.destroy(identityError);
          return;
        }
        const req = http.get({
          hostname, port: url.port || 443, path: url.pathname + url.search,
          createConnection: () => secure, signal,
          headers: { ...SUBSCRIPTION_HEADERS, Host: url.host, Connection: 'close' },
        }, onResponse);
        req.on('error', reject);
      });
    });
    connect.end();
  });
}

async function requestCurl(url: URL, signal: AbortSignal, proxyPort?: number): Promise<SubscriptionReply> {
  const args = [
    '--disable', '--silent', '--show-error', '--include', '--suppress-connect-headers',
    '--globoff', '--proto', '=http,https', '--max-filesize', String(MAX_SUBSCRIPTION_BYTES),
    '--user-agent', SUB_USER_AGENT,
  ];
  if (proxyPort !== undefined) {
    args.push('--proxy', 'http://127.0.0.1:' + proxyPort, '--noproxy', '');
  } else {
    args.push('--noproxy', '*');
  }
  args.push('--url', url.href);

  const curlBin = process.platform === 'darwin' ? '/usr/bin/curl' : 'curl';
  const { stdout } = await execFileAsync(curlBin, args, {
    signal,
    maxBuffer: MAX_SUBSCRIPTION_BYTES + 64 * 1024,
    encoding: 'buffer',
  });
  let response = stdout;
  while (response.length > 0) {
    const boundary = response.indexOf('\r\n\r\n');
    if (boundary < 0) break;
    const [statusLine, ...headers] = response.subarray(0, boundary).toString('utf-8').split('\r\n');
    const status = Number(/^HTTP\/\d(?:\.\d)?\s+(\d{3})\b/i.exec(statusLine)?.[1]);
    if (!status) break;
    response = response.subarray(boundary + 4);
    if (status < 200) continue;
    if (response.length > MAX_SUBSCRIPTION_BYTES) throw new Error('订阅体积超过 20 MB');
    const values = new Map(headers.map((line) => {
      const colon = line.indexOf(':');
      return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()];
    }));
    return {
      status,
      text: response.toString('utf-8'),
      location: values.get('location'),
      userInfoHeader: values.get('subscription-userinfo') ?? null,
      dispositionHeader: values.get('content-disposition') ?? null,
    };
  }
  throw new Error('订阅服务未返回有效的 HTTP 响应');
}

async function followSubscriptionRedirects(
  url: URL,
  request: (url: URL) => Promise<SubscriptionReply>,
): Promise<SubFetchResponse> {
  for (let redirects = 0; redirects <= MAX_SUBSCRIPTION_REDIRECTS; redirects++) {
    const res = await request(url);
    if (!res.location || res.status < 300 || res.status >= 400) return res;
    url = parseSubscriptionUrl(res.location, url);
  }
  throw new Error('订阅重定向次数过多');
}

function describeRequestFailure(error: unknown, signal: AbortSignal): string {
  if (signal.aborted) return '请求超时';
  const code = (error as { code?: string | number } | undefined)?.code;
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || code === 63 || (error instanceof Error && error.message === '订阅体积超过 20 MB')) {
    return '订阅体积超过 20 MB';
  }
  // Error messages from transport libraries can contain the complete URL and subscription token.
  if ((typeof code === 'string' && /CERT|TLS|SSL/.test(code)) || code === 60) return '证书校验失败';
  if (error instanceof Error && ['订阅重定向次数过多', '不支持的订阅链接或重定向协议'].includes(error.message)) {
    return error.message;
  }
  return '网络请求失败';
}

async function fetchSubscriptionResilient(value: string): Promise<SubFetchResponse> {
  let url: URL;
  try {
    url = parseSubscriptionUrl(value);
  } catch {
    throw new Error('请输入有效的 http:// 或 https:// 订阅链接');
  }
  const total = AbortSignal.timeout(35_000);
  const proxyPort = mihomo.isRunning() ? store.getSettings().mixedPort : undefined;
  const attempts: Array<{ name: string; run: (signal: AbortSignal) => Promise<SubFetchResponse> }> = [];
  if (proxyPort !== undefined) {
    if (process.platform === 'win32') {
      attempts.push({ name: 'curl 代理', run: (signal) => followSubscriptionRedirects(url, (next) => requestCurl(next, signal, proxyPort)) });
    }
    attempts.push({ name: '代理通道', run: (signal) => followSubscriptionRedirects(url, (next) => requestNode(next, signal, proxyPort)) });
  }
  attempts.push({ name: '系统网络', run: (signal) => fetchViaElectronNet(url, signal) });
  if (process.platform === 'win32') {
    attempts.push({ name: 'curl 直连', run: (signal) => followSubscriptionRedirects(url, (next) => requestCurl(next, signal)) });
  }
  attempts.push({ name: '直连通道', run: (signal) => followSubscriptionRedirects(url, (next) => requestNode(next, signal)) });

  const errors: string[] = [];
  for (const attempt of attempts) {
    if (total.aborted) break;
    const signal = AbortSignal.any([total, AbortSignal.timeout(8_000)]);
    try {
      const res = await attempt.run(signal);
      if (res.status >= 200 && res.status < 300 && res.text.trim()) return res;
      errors.push(attempt.name + ' HTTP ' + res.status);
    } catch (err) {
      errors.push(attempt.name + ' ' + describeRequestFailure(err, signal));
    }
  }
  throw new Error('无法拉取订阅（' + errors.join('；') + '）');
}

export function validateAndCountYaml(content: string): { proxyCount: number } {
  let parsed: unknown;
  try {
    parsed = yaml.load(content);
  } catch {
    // Parser excerpts can include credentials from the subscription body.
    throw new Error('订阅内容包含无效的 YAML，请检查配置格式');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('配置文件不是有效的 YAML 格式，请检查订阅链接是否正确（需 Clash / Mihomo 订阅）');
  }
  const obj = parsed as Record<string, unknown>;
  const proxies = Array.isArray(obj.proxies) ? obj.proxies : [];
  const hasProviders = obj['proxy-providers'] && typeof obj['proxy-providers'] === 'object';
  const hasGroups = Array.isArray(obj['proxy-groups']);
  const hasRules = Array.isArray(obj.rules);

  if (proxies.length === 0 && !hasProviders && !hasGroups && !hasRules) {
    throw new Error('未识别到 Clash 节点或规则字段，请确认该链接是 Clash / Mihomo 格式订阅');
  }
  return { proxyCount: proxies.length };
}

export async function importProfileFromUrl(url: string, customName?: string): Promise<ProfileInfo> {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error('请输入有效的 http:// 或 https:// 订阅链接');
  }

  const res = await fetchSubscriptionResilient(trimmed);
  const { proxyCount } = validateAndCountYaml(res.text);
  const subInfo = parseSubscriptionUserinfo(res.userInfoHeader);
  const resolvedName =
    customName?.trim() || extractNameFromDisposition(res.dispositionHeader, trimmed);

  const id = crypto.randomUUID();
  const filePath = path.join(store.profilesDir, `${id}.yaml`);
  const profile: ProfileInfo = {
    id,
    name: resolvedName,
    url: trimmed,
    filePath,
    updatedAt: Date.now(),
    proxyCount,
    ...subInfo,
  };
  saveNewProfile(profile, res.text);
  return profile;
}

export async function prepareProfileRefresh(id: string): Promise<{
  previous: ProfileInfo;
  updated: ProfileInfo;
  content: string;
}> {
  const existing = store.getProfiles().find((p) => p.id === id);
  if (!existing) throw new Error('未找到该订阅配置');
  if (!existing.url) throw new Error('本地导入的配置不支持远程更新');

  const res = await fetchSubscriptionResilient(existing.url);
  const { proxyCount } = validateAndCountYaml(res.text);
  const subInfo = parseSubscriptionUserinfo(res.userInfoHeader);

  const updated: ProfileInfo = {
    ...existing,
    filePath: path.join(store.profilesDir, `${id}.${crypto.randomUUID()}.yaml`),
    updatedAt: Date.now(),
    proxyCount,
    ...subInfo,
  };
  return { previous: existing, updated, content: res.text };
}

function saveNewProfile(profile: ProfileInfo, content: string): void {
  writeFileAtomically(profile.filePath, content);
  try {
    store.upsertProfile(profile);
  } catch (error) {
    removeFileIfPresent(profile.filePath);
    throw error;
  }
}

export function importProfileFromLocalFile(sourcePath: string): ProfileInfo {
  if (fs.statSync(sourcePath).size > MAX_SUBSCRIPTION_BYTES) throw new Error('配置文件体积超过 20 MB');
  const text = fs.readFileSync(sourcePath, 'utf-8');
  const { proxyCount } = validateAndCountYaml(text);
  const id = crypto.randomUUID();
  const filePath = path.join(store.profilesDir, `${id}.yaml`);
  const name = path.basename(sourcePath).replace(/\.(ya?ml)$/i, '') || '本地配置';
  const profile: ProfileInfo = {
    id,
    name,
    filePath,
    updatedAt: Date.now(),
    proxyCount,
  };
  saveNewProfile(profile, text);
  return profile;
}

export function createSampleProfile(): ProfileInfo {
  const sampleYaml = `# Clashi 示例配置（直连体验配置，可替换为你的订阅链接）
mixed-port: 7897
allow-lan: false
mode: rule
log-level: info

dns:
  enable: true
  enhanced-mode: fake-ip
  nameserver:
    - 223.5.5.5
    - 119.29.29.29

proxies: []

proxy-groups:
  - name: PROXY
    type: select
    proxies:
      - DIRECT

rules:
  - MATCH,PROXY
`;

  const id = crypto.randomUUID();
  const filePath = path.join(store.profilesDir, `${id}.yaml`);
  const profile: ProfileInfo = {
    id,
    name: '快速体验配置 (Direct)',
    filePath,
    updatedAt: Date.now(),
    proxyCount: 0,
  };
  saveNewProfile(profile, sampleYaml);
  return profile;
}

export function deleteProfileById(id: string): void {
  const removed = store.removeProfile(id);
  if (!removed) return;
  removeFileIfPresent(removed.filePath);
  pruneProfileVersions(id, []);
}

export function pruneProfileVersions(id: string, retained: string[]): void {
  if (!/^[a-f\d-]{36}$/i.test(id)) return;
  // Keep both the selected version and the one referenced by the store backup.
  const namePattern = new RegExp(`^${id}(?:\\.[a-f\\d-]{36})?\\.yaml$`, 'i');
  try {
    const directory = store.profilesDir;
    for (const name of fs.readdirSync(directory)) {
      if (!namePattern.test(name)) continue;
      const filePath = path.join(directory, name);
      if (!retained.includes(filePath)) removeFileIfPresent(filePath);
    }
  } catch {
    // Superseded files can be cleaned up on the next refresh.
  }
}
