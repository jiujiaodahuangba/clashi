/**
 * 下载锁定版本的 macOS (arm64 / amd64) Mihomo、sing-box 内核以及地理规则数据
 * 到 resources/core/，用于本地开发或 GitHub Actions 自动打包。
 *
 * 用法：
 *   node scripts/download-core.mjs [--arch=arm64|x64] [--force]
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const coreDir = path.resolve(__dirname, '../resources/core');
const versions = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'core-versions.json'), 'utf-8')
);

function parseTargetArch() {
  const archArg = process.argv.find((a) => a.startsWith('--arch='));
  const raw = (archArg ? archArg.slice('--arch='.length) : process.env.CLASHI_ARCH || process.arch).toLowerCase();
  if (raw === 'arm64' || raw === 'aarch64') return { nodeArch: 'arm64', goArch: 'arm64' };
  if (raw === 'x64' || raw === 'amd64' || raw === 'x86_64') return { nodeArch: 'x64', goArch: 'amd64' };
  throw new Error(`不支持的目标架构: ${raw}（仅支持 arm64 或 x64）`);
}

function githubHeaders() {
  const headers = {
    'User-Agent': 'Clashi-Mac-Builder',
    Accept: 'application/vnd.github+json',
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  return headers;
}

async function fetchRelease(repo, tag) {
  const res = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${tag}`, {
    headers: githubHeaders(),
  });
  if (!res.ok) {
    throw new Error(`获取 ${repo}@${tag} 发布信息失败: HTTP ${res.status}`);
  }
  return res.json();
}

function findBinaryRecursive(dir, name) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findBinaryRecursive(full, name);
      if (found) return found;
    } else if (entry.isFile() && entry.name === name) {
      return full;
    }
  }
  return null;
}

async function downloadVerifiedBuffer(repo, tag, candidateNames) {
  const release = await fetchRelease(repo, tag);
  const assets = Array.isArray(release.assets) ? release.assets : [];

  for (const name of candidateNames) {
    const asset = assets.find((a) => a.name === name);
    if (!asset) continue;

    const url = asset.browser_download_url || `https://github.com/${repo}/releases/download/${tag}/${name}`;
    console.log(`Downloading ${name}...`);
    const res = await fetch(url, { redirect: 'follow', headers: githubHeaders() });
    if (!res.ok) continue;

    const buf = Buffer.from(await res.arrayBuffer());
    if (asset.digest && /^sha256:[0-9a-f]{64}$/i.test(asset.digest)) {
      const expected = asset.digest.slice(7).toLowerCase();
      const actual = crypto.createHash('sha256').update(buf).digest('hex');
      if (actual !== expected) {
        throw new Error(`${name} SHA-256 校验失败: expected=${expected}, actual=${actual}`);
      }
      console.log(`Verified SHA-256 for ${name}`);
    }
    return { name, buf };
  }

  throw new Error(`在 ${repo}@${tag} 中未找到匹配资源: ${candidateNames.join(', ')}`);
}

async function installMihomo(goArch, force) {
  const target = path.join(coreDir, 'mihomo');
  if (!force && fs.existsSync(target)) {
    console.log(`mihomo already present: ${target}`);
    return;
  }
  const { repo, tag } = versions.mihomo;
  const { name, buf } = await downloadVerifiedBuffer(repo, tag, [
    `mihomo-darwin-${goArch}-${tag}.gz`,
    `mihomo-darwin-${goArch}-compatible-${tag}.gz`,
  ]);
  const bin = zlib.gunzipSync(buf);
  fs.writeFileSync(target, bin, { mode: 0o755 });
  try {
    fs.chmodSync(target, 0o755);
  } catch {
    // ignore on Windows
  }
  console.log(`Installed mihomo (${name}) -> ${target}`);
}

async function installSingbox(goArch, force) {
  const target = path.join(coreDir, 'sing-box');
  if (!force && fs.existsSync(target)) {
    console.log(`sing-box already present: ${target}`);
    return;
  }
  const { repo, tag } = versions['sing-box'];
  const verNoV = tag.replace(/^v/i, '');
  const { name, buf } = await downloadVerifiedBuffer(repo, tag, [
    `sing-box-${verNoV}-darwin-${goArch}.tar.gz`,
  ]);

  const temp = fs.mkdtempSync(path.join(coreDir, 'download-'));
  try {
    const archivePath = path.join(temp, name);
    const outDir = path.join(temp, 'out');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(archivePath, buf);
    execFileSync('tar', ['-xzf', archivePath, '-C', outDir]);
    const extracted = findBinaryRecursive(outDir, 'sing-box');
    if (!extracted) {
      throw new Error(`解压 ${name} 后未找到 sing-box 可执行文件`);
    }
    fs.copyFileSync(extracted, target);
    try {
      fs.chmodSync(target, 0o755);
    } catch {
      // ignore on Windows
    }
    console.log(`Installed sing-box (${name}) -> ${target}`);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

async function installGeoAssets(force) {
  const assets = [
    {
      name: 'Country.mmdb',
      url: 'https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/country.mmdb',
    },
    {
      name: 'geoip-private.srs',
      url: 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/sing/geo/geoip/private.srs',
    },
    {
      name: 'geoip-telegram.srs',
      url: 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/sing/geo/geoip/telegram.srs',
    },
    {
      name: 'geoip-cn.srs',
      url: 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/sing/geo/geoip/cn.srs',
    },
    {
      name: 'geosite-cn.srs',
      url: 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/sing/geo/geosite/cn.srs',
    },
  ];

  for (const item of assets) {
    const dest = path.join(coreDir, item.name);
    if (!force && fs.existsSync(dest)) {
      console.log(`${item.name} already present`);
      continue;
    }
    console.log(`Downloading ${item.name}...`);
    const res = await fetch(item.url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'Clashi-Mac-Builder' },
    });
    if (!res.ok) {
      throw new Error(`下载 ${item.name} 失败: HTTP ${res.status}`);
    }
    fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
    console.log(`Installed ${item.name} -> ${dest}`);
  }
}

async function main() {
  fs.mkdirSync(coreDir, { recursive: true });
  const { nodeArch, goArch } = parseTargetArch();
  const archMarker = path.join(coreDir, '.core-arch');
  const existingArch = fs.existsSync(archMarker) ? fs.readFileSync(archMarker, 'utf-8').trim() : '';
  const forceAll = process.argv.includes('--force') || (Boolean(existingArch) && existingArch !== nodeArch);

  console.log(`Preparing macOS (${nodeArch} / ${goArch}) cores...`);
  await installMihomo(goArch, forceAll);
  await installSingbox(goArch, forceAll);
  await installGeoAssets(process.argv.includes('--force'));
  fs.writeFileSync(archMarker, `${nodeArch}\n`, 'utf-8');
  console.log(`All macOS (${nodeArch}) core assets ready.`);
}

main().catch((err) => {
  console.error('Failed to download macOS core binaries:', err.message);
  process.exit(1);
});
