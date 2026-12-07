const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

// 在纯 Node 单元测试环境中为 electron 模块提供轻量 mock
const originalLoad = Module._load;
const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'clashi-mac-test-'));
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'electron') {
    return {
      app: {
        getPath: () => tempUserData,
        getAppPath: () => path.resolve(__dirname, '..'),
        isPackaged: false,
      },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const {
  parseNetworkServices,
  parseProxyState,
  parseBypassDomains,
} = require('../dist-electron/main/sysproxy.js');
const {
  buildTunControlScript,
  shellQuote,
  escapeAppleScriptString,
  PRIVILEGED_ROOT_DIR,
} = require('../dist-electron/main/elevation.js');
const { buildSingboxConfig } = require('../dist-electron/main/singbox-converter.js');
const { computeHostsFingerprint } = require('../dist-electron/main/hosts-watcher.js');

test('parseNetworkServices 过滤首行提示、已禁用服务与非主网卡服务', () => {
  const sample = [
    'An asterisk (*) denotes that a network service is disabled.',
    'Wi-Fi',
    '*USB 10/100/1000 LAN',
    'Ethernet Adaptor',
    'Bluetooth PAN',
    'Thunderbolt Bridge',
  ].join('\n');

  assert.deepEqual(parseNetworkServices(sample), ['Wi-Fi', 'Ethernet Adaptor']);
});

test('parseNetworkServices 仅有次要服务时回退返回全部启用服务', () => {
  const sample = [
    'An asterisk (*) denotes that a network service is disabled.',
    'Thunderbolt Bridge',
    '*Wi-Fi',
  ].join('\n');

  assert.deepEqual(parseNetworkServices(sample), ['Thunderbolt Bridge']);
});

test('parseProxyState 正确解析启用与关闭状态', () => {
  const enabledOut = [
    'Enabled: Yes',
    'Server: 127.0.0.1',
    'Port: 7897',
    'Authenticated Proxy Enabled: 0',
  ].join('\n');
  assert.deepEqual(parseProxyState(enabledOut), {
    enabled: true,
    server: '127.0.0.1',
    port: 7897,
  });

  const disabledOut = ['Enabled: No', 'Server: ', 'Port: 0'].join('\n');
  assert.deepEqual(parseProxyState(disabledOut), {
    enabled: false,
    server: '',
    port: 0,
  });
});

test('parseBypassDomains 正确处理空绕过域名与多行域名', () => {
  assert.deepEqual(
    parseBypassDomains("There aren't any bypass domains set on Wi-Fi.\n"),
    []
  );
  assert.deepEqual(
    parseBypassDomains('127.0.0.1\nlocalhost\n*.local\n'),
    ['127.0.0.1', 'localhost', '*.local']
  );
});

test('elevation 受控脚本与转义函数满足安全约束', () => {
  const script = buildTunControlScript();
  assert.ok(script.includes(PRIVILEGED_ROOT_DIR));
  assert.ok(script.includes('active-core.pid'));
  assert.ok(script.includes('exec "$BIN" -d "$HOME_DIR" -f "$CONFIG_PATH"'));
  assert.ok(script.includes('exec "$BIN" run -D "$HOME_DIR" -c "$CONFIG_PATH"'));
  assert.equal(shellQuote("a'b c"), "'a'\\''b c'");
  assert.equal(escapeAppleScriptString('say "hi" \\ now'), 'say \\"hi\\" \\\\ now');
});

test('singbox-converter 在 macOS TUN 模式下不写入非法 interface_name 且支持 hosts 直连', () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clashi-sb-'));
  try {
    const profilePath = path.join(workDir, 'profile.yaml');
    const hostsPath = path.join(workDir, 'hosts');
    const outPath = path.join(workDir, 'runtime-singbox.json');

    fs.writeFileSync(
      profilePath,
      [
        'proxies:',
        '  - name: JP-Test',
        '    type: ss',
        '    server: 1.2.3.4',
        '    port: 443',
        '    cipher: aes-128-gcm',
        '    password: secret',
        'proxy-groups:',
        '  - name: Proxy',
        '    type: select',
        '    proxies:',
        '      - JP-Test',
        'rules:',
        '  - MATCH,Proxy',
      ].join('\n'),
      'utf-8'
    );
    fs.writeFileSync(hostsPath, '# comment\n127.0.0.1 internal.dev.local\n', 'utf-8');

    const result = buildSingboxConfig({
      profileFilePath: profilePath,
      settings: {
        coreType: 'singbox',
        mixedPort: 7897,
        controllerPort: 9097,
        allowLan: false,
        mode: 'rule',
        autoLaunch: false,
        minimizeToTray: true,
        theme: 'system',
        customCorePath: '',
        customSingboxPath: '',
        delayTestUrl: 'http://www.gstatic.com/generate_204',
        preferredGroup: '',
        systemProxy: true,
        tunEnabled: true,
        aiOptimize: true,
        aiNode: '',
        autoConnect: true,
        autoFailover: true,
        favoriteNodes: [],
        groupOrder: [],
        nodeSortMode: 'default',
        customRules: [],
        autoUpdateHours: 24,
      },
      controllerPort: 9097,
      secret: 'test-secret',
      enableTun: true,
      cacheDir: workDir,
      outPath,
      hostsPath,
    });

    assert.equal(result.convertedCount, 1);
    const parsed = JSON.parse(fs.readFileSync(outPath, 'utf-8'));
    const tunInbound = parsed.inbounds.find((inb) => inb.type === 'tun');
    assert.ok(tunInbound, '应包含 tun inbound');
    assert.equal(tunInbound.interface_name, undefined, 'macOS 下不应写死 ClashiTUN 网卡名');
    assert.equal(tunInbound.auto_route, true);

    const hasHostsDirect = parsed.route.rules.some(
      (r) => Array.isArray(r.domain) && r.domain.includes('internal.dev.local') && r.outbound === 'DIRECT'
    );
    assert.ok(hasHostsDirect, '本地 hosts 域名应优先直连');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('computeHostsFingerprint 忽略注释与多余空白', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clashi-hosts-'));
  try {
    const fileA = path.join(dir, 'hostsA');
    const fileB = path.join(dir, 'hostsB');
    fs.writeFileSync(fileA, '# head\n127.0.0.1   LOCAL.TEST  # inline\n\n', 'utf-8');
    fs.writeFileSync(fileB, '127.0.0.1 local.test\n', 'utf-8');
    assert.equal(computeHostsFingerprint(fileA), computeHostsFingerprint(fileB));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('macOS 图标产物完整且 icon.icns 头部合法', () => {
  const buildDir = path.resolve(__dirname, '../build');
  const requiredFiles = [
    'icon.png',
    'icon.icns',
    'tray-iconTemplate.png',
    'tray-iconTemplate@2x.png',
    'tray-active.png',
    'tray-active@2x.png',
  ];
  for (const name of requiredFiles) {
    const p = path.join(buildDir, name);
    assert.ok(fs.existsSync(p), `缺少图标文件 ${name}`);
  }
  const icnsHeader = fs.readFileSync(path.join(buildDir, 'icon.icns')).subarray(0, 4).toString('ascii');
  assert.equal(icnsHeader, 'icns');
});

test.after(() => {
  fs.rmSync(tempUserData, { recursive: true, force: true });
});
