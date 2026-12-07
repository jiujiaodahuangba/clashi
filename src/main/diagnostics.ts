import http from 'node:http';
import tls from 'node:tls';
import type { AiCheckResult, ExitIpInfo } from '../shared/types';

interface ProbeTarget {
  id: string;
  name: string;
  host: string;
  port: number;
  path: string;
  acceptStatuses?: number[];
}

const AI_TARGETS: ProbeTarget[] = [
  {
    id: 'antigravity',
    name: 'Antigravity / Google AI',
    host: 'generativelanguage.googleapis.com',
    port: 443,
    path: '/',
    acceptStatuses: [200, 301, 302, 400, 401, 403, 404],
  },
  {
    id: 'codex',
    name: 'Codex / OpenAI API',
    host: 'api.openai.com',
    port: 443,
    path: '/v1/models',
    acceptStatuses: [200, 401, 403],
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    host: 'chatgpt.com',
    port: 443,
    path: '/',
    acceptStatuses: [200, 301, 302, 307, 403],
  },
  {
    id: 'google',
    name: 'Google',
    host: 'www.google.com',
    port: 443,
    path: '/generate_204',
    acceptStatuses: [200, 204, 301, 302],
  },
  {
    id: 'github',
    name: 'GitHub',
    host: 'api.github.com',
    port: 443,
    path: '/',
    acceptStatuses: [200, 301, 302, 403],
  },
];

/**
 * Probes an HTTPS endpoint strictly through Clashi's local HTTP proxy
 * (127.0.0.1:<proxyPort>) using HTTP CONNECT + TLS, measuring real end-to-end latency.
 */
function probeViaProxy(target: ProbeTarget, proxyPort: number, timeoutMs = 6000): Promise<AiCheckResult> {
  const started = Date.now();

  return new Promise((resolve) => {
    let settled = false;
    const done = (res: AiCheckResult) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    const timer = setTimeout(() => {
      connectReq.destroy();
      done({
        id: target.id,
        name: target.name,
        target: target.host,
        ok: false,
        latencyMs: -1,
        note: '连接超时',
      });
    }, timeoutMs);

    const connectReq = http.request({
      host: '127.0.0.1',
      port: proxyPort,
      method: 'CONNECT',
      path: `${target.host}:${target.port}`,
    });

    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        clearTimeout(timer);
        socket.destroy();
        done({
          id: target.id,
          name: target.name,
          target: target.host,
          ok: false,
          latencyMs: -1,
          statusCode: res.statusCode,
          note: `代理隧道拒绝 (${res.statusCode})`,
        });
        return;
      }

      const tlsSocket = tls.connect(
        {
          socket,
          servername: target.host,
          rejectUnauthorized: true,
        },
        () => {
          const reqLines = [
            `HEAD ${target.path} HTTP/1.1`,
            `Host: ${target.host}`,
            'User-Agent: Clashi-Diagnostics/1.3',
            'Connection: close',
            '',
            '',
          ].join('\r\n');
          tlsSocket.write(reqLines);
        }
      );

      let rawHead = '';
      tlsSocket.on('data', (chunk: Buffer) => {
        rawHead += chunk.toString('utf-8');
        const firstLine = rawHead.split('\r\n')[0] || '';
        const match = /^HTTP\/\d\.\d\s+(\d{3})/i.exec(firstLine);
        if (match) {
          const code = Number(match[1]);
          const latencyMs = Date.now() - started;
          clearTimeout(timer);
          tlsSocket.destroy();

          const ok =
            target.acceptStatuses?.includes(code) ?? (code >= 200 && code < 500);

          let note = '畅通';
          if (code === 451) note = '地区受限 (451)';
          else if (!ok) note = `HTTP ${code}`;
          else if (code === 403 && target.id === 'codex') note = '可直连 (可能需换区)';
          else if (code === 401 && target.id === 'codex') note = 'API 畅通';

          done({
            id: target.id,
            name: target.name,
            target: target.host,
            ok: code !== 451 && ok,
            latencyMs,
            statusCode: code,
            note,
          });
        }
      });

      tlsSocket.on('error', (err) => {
        clearTimeout(timer);
        tlsSocket.destroy();
        done({
          id: target.id,
          name: target.name,
          target: target.host,
          ok: false,
          latencyMs: -1,
          note: err.message.slice(0, 42) || 'TLS 握手失败',
        });
      });

      tlsSocket.on('end', () => {
        clearTimeout(timer);
        done({
          id: target.id,
          name: target.name,
          target: target.host,
          ok: false,
          latencyMs: -1,
          note: '连接被重置',
        });
      });
    });

    connectReq.on('error', (err) => {
      clearTimeout(timer);
      done({
        id: target.id,
        name: target.name,
        target: target.host,
        ok: false,
        latencyMs: -1,
        note: err.message.slice(0, 42) || '本地代理未就绪',
      });
    });

    connectReq.end();
  });
}

export async function runAiDiagnostics(proxyPort: number): Promise<AiCheckResult[]> {
  return Promise.all(AI_TARGETS.map((t) => probeViaProxy(t, proxyPort)));
}

function decodeChunkedBody(raw: string): string {
  let out = '';
  let pos = 0;
  while (pos < raw.length) {
    const crlf = raw.indexOf('\r\n', pos);
    if (crlf === -1) break;
    const sizeHex = raw.slice(pos, crlf).split(';')[0].trim();
    const size = parseInt(sizeHex, 16);
    if (!Number.isFinite(size) || size <= 0) break;
    const start = crlf + 2;
    out += raw.slice(start, start + size);
    pos = start + size + 2;
  }
  return out || raw;
}

function fetchJsonViaProxy<T>(
  host: string,
  reqPath: string,
  proxyPort: number,
  timeoutMs = 6000
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (err: Error | null, data?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(data as T);
    };

    const timer = setTimeout(() => {
      connectReq.destroy();
      finish(new Error('请求超时'));
    }, timeoutMs);

    const connectReq = http.request({
      host: '127.0.0.1',
      port: proxyPort,
      method: 'CONNECT',
      path: `${host}:443`,
    });

    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        finish(new Error(`代理拒绝连接 (${res.statusCode})`));
        return;
      }

      const tlsSocket = tls.connect(
        { socket, servername: host, rejectUnauthorized: true },
        () => {
          tlsSocket.write(
            [
              `GET ${reqPath} HTTP/1.1`,
              `Host: ${host}`,
              'User-Agent: Clashi/1.4',
              'Accept: application/json',
              'Accept-Encoding: identity',
              'Connection: close',
              '',
              '',
            ].join('\r\n')
          );
        }
      );

      const chunks: Buffer[] = [];
      tlsSocket.on('data', (c: Buffer) => chunks.push(c));
      tlsSocket.on('error', (err) => {
        tlsSocket.destroy();
        finish(err);
      });
      tlsSocket.on('end', () => {
        const full = Buffer.concat(chunks).toString('utf-8');
        const splitIdx = full.indexOf('\r\n\r\n');
        if (splitIdx === -1) {
          finish(new Error('无效响应'));
          return;
        }
        const headerPart = full.slice(0, splitIdx);
        let bodyPart = full.slice(splitIdx + 4);
        if (/transfer-encoding:\s*chunked/i.test(headerPart)) {
          bodyPart = decodeChunkedBody(bodyPart);
        }
        try {
          resolveJson(bodyPart);
        } catch (err) {
          finish(err instanceof Error ? err : new Error('解析 JSON 失败'));
        }
      });

      const resolveJson = (body: string) => {
        const parsed = JSON.parse(body.trim()) as T;
        finish(null, parsed);
      };
    });

    connectReq.on('error', (err) => finish(err));
    connectReq.end();
  });
}

export async function checkExitIp(proxyPort: number): Promise<ExitIpInfo> {
  // Primary: ipwho.is
  try {
    const data = await fetchJsonViaProxy<{
      success?: boolean;
      ip?: string;
      country?: string;
      country_code?: string;
      city?: string;
      connection?: { isp?: string; org?: string };
    }>('ipwho.is', '/', proxyPort, 6000);
    if (data?.ip && data.success !== false) {
      return {
        ip: data.ip,
        country: data.country || '',
        countryCode: data.country_code || '',
        city: data.city || '',
        isp: data.connection?.isp || data.connection?.org || '',
        checkedAt: Date.now(),
      };
    }
  } catch {
    // try fallback
  }

  // Fallback 1: ipinfo.io
  try {
    const data = await fetchJsonViaProxy<{
      ip?: string;
      country?: string;
      city?: string;
      org?: string;
    }>('ipinfo.io', '/json', proxyPort, 6000);
    if (data?.ip) {
      return {
        ip: data.ip,
        country: data.country || '',
        countryCode: data.country || '',
        city: data.city || '',
        isp: data.org || '',
        checkedAt: Date.now(),
      };
    }
  } catch {
    // try fallback 2
  }

  // Fallback 2: api.ip.sb
  const data = await fetchJsonViaProxy<{
    ip?: string;
    country?: string;
    country_code?: string;
    city?: string;
    isp?: string;
  }>('api.ip.sb', '/geoip', proxyPort, 6000);

  if (!data?.ip) {
    throw new Error('无法获取出口 IP，请检查当前节点是否畅通');
  }

  return {
    ip: data.ip,
    country: data.country || '',
    countryCode: data.country_code || '',
    city: data.city || '',
    isp: data.isp || '',
    checkedAt: Date.now(),
  };
}
