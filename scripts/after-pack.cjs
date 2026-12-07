const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// electron-builder Arch enum: 1 = x64, 3 = arm64
function resolveArchName(arch) {
  if (arch === 3 || arch === 'arm64') return 'arm64';
  if (arch === 1 || arch === 'x64') return 'x64';
  return String(arch);
}

/**
 * macOS afterPack 钩子：
 * 1. 验证打包产物中已包含 mihomo 与 sing-box 二进制；
 * 2. 确保二进制具有 0755 可执行权限；
 * 3. 在 macOS 构建机上核对 Mach-O 架构与目标架构一致，防止 arm64 / x64 错配。
 */
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;

  const targetArch = resolveArchName(context.arch);
  const productFilename = context.packager.appInfo.productFilename;
  const coreOutDir = path.join(
    context.appOutDir,
    `${productFilename}.app`,
    'Contents',
    'Resources',
    'core'
  );

  for (const binName of ['mihomo', 'sing-box']) {
    const binPath = path.join(coreOutDir, binName);
    if (!fs.existsSync(binPath)) {
      throw new Error(`afterPack: 缺少内置内核文件 ${binPath}，请先执行 npm run download:core -- --arch=${targetArch}`);
    }
    fs.chmodSync(binPath, 0o755);

    if (process.platform === 'darwin') {
      const info = execFileSync('/usr/bin/file', [binPath], { encoding: 'utf-8' });
      const expectedToken = targetArch === 'arm64' ? 'arm64' : 'x86_64';
      if (!info.includes(expectedToken)) {
        throw new Error(
          `afterPack: ${binName} 架构不匹配！目标=${targetArch} (${expectedToken})，实际=${info.trim()}`
        );
      }
      console.log(`  • verified macOS binary ${binName} (${expectedToken})`);
    }
  }
};
