/**
 * macOS 真机双内核集成测试（在 GitHub Actions macos-latest 或本地 Mac 上运行）：
 * 1. 验证复杂真实机场订阅（fallback / load-balance / REJECT 拦截组 / include-all+filter /
 *    vless-udp443 / ssr 跳过 / RULE-SET & GEOIP 降级 / listeners 清理）在 Mihomo 与 sing-box 均能正常启动；
 * 2. 验证 Mihomo 与 sing-box 换端口后，旧端口 100% 释放不再监听、新端口正常提供服务；
 * 3. 验证异常遗留的孤儿内核进程可被精准清理并释放旧端口；
 * 4. 在有免密 sudo 的 CI 环境上验证 tun-ctl.sh 受控提权脚本的 root 进程启停与换端口清理。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const Module = require('node:module');

if (process.platform !== 'darwin') {
  test('macOS 真机双内核集成测试（非 macOS 环境跳过）', { skip: true }, () => {});
  process.exit(0);
}

const repoRoot = path.resolve(__dirname, '..');
const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'clashi-mac-e2e-'));

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'electron') {
    return {
      app: {
        getPath: () => tempUserData,
        getAppPath: () => repoRoot,
        isPackaged: false,
      },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const { mihomo } = require('../dist-electron/main/mihomo.js');
const { store, DEFAULT_SETTINGS } = require('../dist-electron/main/store.js');
const {
  buildTunControlScript,
  PRIVILEGED_ROOT_DIR,
  TUN_CTL_PATH,
} = require('../dist-electron/main/elevation.js');

function canConnectTcp(port, host = '127.0.0.1', timeoutMs = 800) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ port, host });
    const timer = setTimeout(() => {
      sock.destroy();
      resolve(false);
    }, timeoutMs);
    sock.once('connect', () => {
      clearTimeout(timer);
      sock.destroy();
      resolve(true);
    });
    sock.once('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

function isPortBindable(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, host);
  });
}

const COMPLEX_AIRPORT_SUBSCRIPTION = `
port: 7890
socks-port: 7891
mixed-port: 7890
listeners:
  - name: extra-legacy-mixed
    type: mixed
    port: 17890
allow-lan: false
mode: rule
proxies:
  - name: "🇭🇰 香港 01"
    type: ss
    server: 198.51.100.10
    port: 443
    cipher: aes-256-gcm
    password: pass-hk-1
  - name: "🇯🇵 日本 VLESS"
    type: vless
    server: 198.51.100.11
    port: 443
    uuid: 11111111-2222-3333-4444-555555555555
    tls: true
    flow: xtls-rprx-vision-udp443
    servername: example.com
    client-fingerprint: chrome
    reality-opts:
      public-key: AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
      short-id: 1a2b
  - name: "🇺🇸 美国 Trojan"
    type: trojan
    server: 198.51.100.12
    port: 443
    password: trojan-secret
    sni: us.example.com
    network: ws
    ws-opts:
      path: /ws
      headers:
        Host: us.example.com
  - name: "🇸🇬 新加坡 HY2"
    type: hysteria2
    server: 198.51.100.13
    port: 443
    password: hy2-password
    sni: sg.example.com
  - name: "旧版 SSR 节点"
    type: ssr
    server: 198.51.100.14
    port: 8388
    cipher: aes-256-cfb
    password: ssr-password
    protocol: origin
    obfs: plain
proxy-groups:
  - name: "🚀 节点选择"
    type: select
    proxies:
      - "♻️ 自动选择"
      - "🔯 故障转移"
      - "⚖️ 负载均衡"
      - "🇭🇰 香港组"
      - "🇭🇰 香港 01"
      - "🇯🇵 日本 VLESS"
      - "旧版 SSR 节点"
      - DIRECT
  - name: "♻️ 自动选择"
    type: url-test
    url: http://www.gstatic.com/generate_204
    interval: 300
    proxies:
      - "🇭🇰 香港 01"
      - "🇯🇵 日本 VLESS"
  - name: "🔯 故障转移"
    type: fallback
    url: http://www.gstatic.com/generate_204
    interval: 300
    proxies:
      - "🇭🇰 香港 01"
      - "🇺🇸 美国 Trojan"
  - name: "⚖️ 负载均衡"
    type: load-balance
    url: http://www.gstatic.com/generate_204
    interval: 300
    proxies:
      - "🇭🇰 香港 01"
      - "🇸🇬 新加坡 HY2"
  - name: "🇭🇰 香港组"
    type: select
    include-all: true
    filter: "(?i)香港|HK"
  - name: "🛑 广告拦截"
    type: select
    proxies:
      - REJECT
  - name: "🎯 混合拦截"
    type: select
    proxies:
      - REJECT
      - DIRECT
      - "🚀 节点选择"
rules:
  - DOMAIN-SUFFIX,ads.example.com,🛑 广告拦截
  - DOMAIN-REGEX,^ad\\..*\\.example\\.org$,REJECT
  - DST-PORT,443,🚀 节点选择
  - GEOIP,US,🚀 节点选择,no-resolve
  - GEOIP,LAN,DIRECT,no-resolve
  - GEOIP,CN,DIRECT,no-resolve
  - MATCH,🚀 节点选择
`;

const profilePath = path.join(tempUserData, 'complex-airport.yaml');
fs.writeFileSync(profilePath, COMPLEX_AIRPORT_SUBSCRIPTION, 'utf-8');

test('真机实测：Mihomo 启动 -> 换端口后旧端口彻底释放 -> 无缝切换复杂机场订阅到 sing-box -> sing-box 换端口旧端口彻底释放', async () => {
  store.load();

  const mihomoBin = mihomo.resolveCorePath('mihomo');
  const singboxBin = mihomo.resolveCorePath('singbox');
  assert.ok(mihomoBin, '缺少 macOS mihomo 内核二进制');
  assert.ok(singboxBin, '缺少 macOS sing-box 内核二进制');

  const baseSettings = {
    ...DEFAULT_SETTINGS,
    mode: 'rule',
    allowLan: false,
    aiOptimize: true,
    controllerPort: 19097,
  };

  try {
    // 1. Mihomo 在 17897 启动
    await mihomo.start(profilePath, { ...baseSettings, coreType: 'mihomo', mixedPort: 17897 }, false);
    assert.equal(mihomo.isRunning(), true);
    assert.equal(await canConnectTcp(17897), true, 'Mihomo 应监听 17897');
    assert.equal(await canConnectTcp(17890), false, '订阅中的 legacy listeners 端口 17890 不应被监听');

    // 2. Mihomo 换端口到 17898，验证旧端口 17897 彻底释放
    await mihomo.start(profilePath, { ...baseSettings, coreType: 'mihomo', mixedPort: 17898 }, false);
    assert.equal(await canConnectTcp(17898), true, 'Mihomo 应监听新端口 17898');
    assert.equal(await canConnectTcp(17897), false, '换端口后旧端口 17897 必须停止监听');
    assert.equal(await isPortBindable(17897), true, '旧端口 17897 必须可重新绑定');

    // 3. 携带复杂真实机场订阅热切换到 sing-box（端口 17898），额外加入 RULE-SET 验证降级兼容
    const singboxOnlyProfile = path.join(tempUserData, 'complex-airport-with-ruleset.yaml');
    fs.writeFileSync(
      singboxOnlyProfile,
      COMPLEX_AIRPORT_SUBSCRIPTION.replace(
        '  - GEOIP,US,🚀 节点选择,no-resolve',
        '  - RULE-SET,apple_domain,DIRECT\n  - GEOIP,US,🚀 节点选择,no-resolve'
      ),
      'utf-8'
    );
    await mihomo.start(singboxOnlyProfile, { ...baseSettings, coreType: 'singbox', mixedPort: 17898 }, false);
    assert.equal(mihomo.getRunningCoreType(), 'singbox');
    assert.equal(await canConnectTcp(17898), true, 'sing-box 应正常监听 17898');

    const proxiesPayload = await mihomo.getProxies();
    assert.ok(proxiesPayload.groups.length >= 4, 'sing-box Clash API 应返回代理组');
    assert.ok(
      proxiesPayload.groups.some((g) => g.name === 'AI 专用'),
      'sing-box 应生成 AI 专用策略组'
    );

    // 4. sing-box 换端口到 17899，验证旧端口 17898 彻底释放
    await mihomo.start(profilePath, { ...baseSettings, coreType: 'singbox', mixedPort: 17899 }, false);
    assert.equal(await canConnectTcp(17899), true, 'sing-box 应监听新端口 17899');
    assert.equal(await canConnectTcp(17898), false, 'sing-box 换端口后旧端口 17898 必须停止监听');
    assert.equal(await isPortBindable(17898), true, '旧端口 17898 必须可重新绑定');

    // 5. 停止内核，验证 17899 也完全释放
    await mihomo.stop();
    assert.equal(await canConnectTcp(17899), false, '停止后 17899 不应继续监听');
    assert.equal(await isPortBindable(17899), true, '停止后 17899 必须可重新绑定');
  } finally {
    await mihomo.stop().catch(() => {});
  }
});

test('真机实测：异常遗留的孤儿内核进程可被精准清理并释放旧端口', async () => {
  const mihomoBin = mihomo.resolveCorePath('mihomo');
  assert.ok(mihomoBin, '缺少 mihomo 二进制');

  const orphanYaml = [
    'mixed-port: 17901',
    'allow-lan: false',
    'mode: direct',
    'log-level: silent',
  ].join('\n');
  fs.writeFileSync(store.runtimeConfigPath, orphanYaml, 'utf-8');

  const orphan = spawn(mihomoBin, ['-d', store.mihomoHomeDir, '-f', store.runtimeConfigPath], {
    stdio: 'ignore',
  });

  try {
    // 等待孤儿进程监听 17901
    let up = false;
    for (let i = 0; i < 40; i++) {
      if (await canConnectTcp(17901)) {
        up = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(up, true, '孤儿 mihomo 进程应先占住 17901');

    // 模拟重启后清理历史遗留孤儿进程
    await mihomo.cleanupOrphanedCoreProcesses();

    let released = false;
    for (let i = 0; i < 20; i++) {
      if (await isPortBindable(17901)) {
        released = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(released, true, 'cleanupOrphanedCoreProcesses 后 17901 必须彻底释放');
  } finally {
    try { orphan.kill('SIGKILL'); } catch { /* ignore */ }
  }
});

test('真机实测：tun-ctl.sh 受控提权脚本可无残留启停 root 内核并释放旧端口', async (t) => {
  // 检查当前环境是否具备免密 sudo（GitHub Actions macOS 默认具备）
  let hasPasswordlessSudo = false;
  try {
    execFileSync('/usr/bin/sudo', ['-n', 'true'], { stdio: 'ignore', timeout: 3000 });
    hasPasswordlessSudo = true;
  } catch {
    hasPasswordlessSudo = false;
  }
  if (!hasPasswordlessSudo) {
    t.skip('当前环境无免密 sudo，跳过受控提权脚本实测');
    return;
  }

  const mihomoBin = mihomo.resolveCorePath('mihomo');
  const singboxBin = mihomo.resolveCorePath('singbox');
  assert.ok(mihomoBin && singboxBin);

  const stageCtl = path.join(tempUserData, 'tun-ctl.sh');
  fs.writeFileSync(stageCtl, buildTunControlScript(), { mode: 0o755 });

  try {
    execFileSync('/usr/bin/sudo', ['-n', 'mkdir', '-p', PRIVILEGED_ROOT_DIR]);
    execFileSync('/usr/bin/sudo', ['-n', 'cp', '-f', mihomoBin, `${PRIVILEGED_ROOT_DIR}/mihomo`]);
    execFileSync('/usr/bin/sudo', ['-n', 'cp', '-f', singboxBin, `${PRIVILEGED_ROOT_DIR}/sing-box`]);
    execFileSync('/usr/bin/sudo', ['-n', 'cp', '-f', stageCtl, TUN_CTL_PATH]);
    execFileSync('/usr/bin/sudo', ['-n', 'chmod', '755', `${PRIVILEGED_ROOT_DIR}/mihomo`, `${PRIVILEGED_ROOT_DIR}/sing-box`, TUN_CTL_PATH]);

    const cfg1 = path.join(tempUserData, 'priv-17905.yaml');
    const cfg2 = path.join(tempUserData, 'priv-17906.yaml');
    fs.writeFileSync(cfg1, 'mixed-port: 17905\nallow-lan: false\nmode: direct\n', 'utf-8');
    fs.writeFileSync(cfg2, 'mixed-port: 17906\nallow-lan: false\nmode: direct\n', 'utf-8');

    // 启动第一个受控 root 内核（端口 17905）
    const p1 = spawn('/usr/bin/sudo', ['-n', TUN_CTL_PATH, 'run', 'mihomo', store.mihomoHomeDir, cfg1], {
      stdio: 'ignore',
    });
    let listening1 = false;
    for (let i = 0; i < 40; i++) {
      if (await canConnectTcp(17905)) { listening1 = true; break; }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(listening1, true, '受控 root 内核应监听 17905');

    // 直接通过 tun-ctl.sh run 切到新端口 17906，验证 run 自动清理旧内核并释放 17905
    const p2 = spawn('/usr/bin/sudo', ['-n', TUN_CTL_PATH, 'run', 'mihomo', store.mihomoHomeDir, cfg2], {
      stdio: 'ignore',
    });
    let listening2 = false;
    for (let i = 0; i < 40; i++) {
      if (await canConnectTcp(17906)) { listening2 = true; break; }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(listening2, true, '受控 root 新内核应监听 17906');
    assert.equal(await canConnectTcp(17905), false, '受控切换端口后旧端口 17905 必须立即停止');
    assert.equal(await isPortBindable(17905), true, '旧端口 17905 必须可重新绑定');

    // 调用 tun-ctl.sh stop 彻底停止
    execFileSync('/usr/bin/sudo', ['-n', TUN_CTL_PATH, 'stop', String(p2.pid || ''), 'TERM'], { timeout: 6000 });
    assert.equal(await canConnectTcp(17906), false, 'stop 后 17906 不应继续监听');
    assert.equal(await isPortBindable(17906), true, 'stop 后 17906 必须可重新绑定');
    try { p1.kill('SIGKILL'); } catch { /* ignore */ }
    try { p2.kill('SIGKILL'); } catch { /* ignore */ }
  } finally {
    try {
      execFileSync('/usr/bin/sudo', ['-n', TUN_CTL_PATH, 'stop', '', 'KILL'], { stdio: 'ignore', timeout: 5000 });
    } catch { /* ignore */ }
    try {
      execFileSync('/usr/bin/sudo', ['-n', 'rm', '-rf', PRIVILEGED_ROOT_DIR], { stdio: 'ignore', timeout: 5000 });
    } catch { /* ignore */ }
  }
});

test.after(() => {
  fs.rmSync(tempUserData, { recursive: true, force: true });
});
