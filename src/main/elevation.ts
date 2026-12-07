import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { CoreType } from '../shared/types';

const execFileAsync = promisify(execFile);

/**
 * 轻量首次授权提权方案（macOS 专属）：
 * - Electron 主进程始终以普通用户权限运行，不重启 App、不破坏 .app 签名。
 * - 首次开启 TUN 时，通过 macOS 原生管理员密码弹窗（osascript）将校验过的
 *   mihomo / sing-box 内核与极简受控脚本安装到 root 属主目录 `/Library/Application Support/Clashi/`，
 *   并在 `/etc/sudoers.d/clashi-tun` 写入精确路径白名单。
 * - 之后开关 TUN、切换双内核、修改配置热重启、开机自动开启 TUN 全部免密静默执行，
 *   且可通过 `tun-ctl.sh stop <pid>` 干净停止 root 内核进程，避免 SUID 进程的 EPERM 僵尸问题。
 */
export const PRIVILEGED_ROOT_DIR = '/Library/Application Support/Clashi';
export const TUN_CTL_PATH = `${PRIVILEGED_ROOT_DIR}/tun-ctl.sh`;
export const SUDOERS_FILE = '/etc/sudoers.d/clashi-tun';
const MANIFEST_PATH = `${PRIVILEGED_ROOT_DIR}/manifest.json`;

interface PrivilegedManifest {
  version: number;
  authorizedBy: string;
  authorizedAt: number;
  cores: Partial<Record<CoreType, { sha256: string; sourcePath: string }>>;
}

export function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

export function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function escapeAppleScriptString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * 生成安装在 `/Library/Application Support/Clashi/tun-ctl.sh` 的 root 受控脚本。
 * 该脚本属主为 root:wheel (0755)，普通用户只读不可篡改，仅允许启动固定路径内核和停止对应内核进程。
 */
export const TUN_CTL_VERSION = 2;

export function buildTunControlScript(): string {
  return `#!/bin/sh
set -eu

ROOT_DIR="${PRIVILEGED_ROOT_DIR}"
PID_FILE="$ROOT_DIR/active-core.pid"
CMD="\${1:-}"

kill_matching_pid() {
  TARGET_PID="$1"
  SIG="$2"
  case "$TARGET_PID" in
    ''|*[!0-9]*) return 0 ;;
  esac
  PROC_CMD="$(/bin/ps -ww -p "$TARGET_PID" -o command= 2>/dev/null || true)"
  case "$PROC_CMD" in
    *"$ROOT_DIR/mihomo"*|*"$ROOT_DIR/sing-box"*)
      /bin/kill "-$SIG" "$TARGET_PID" 2>/dev/null || true
      ;;
  esac
}

stop_all_managed() {
  EXTRA_PID="\${1:-}"
  SIG="\${2:-TERM}"
  PIDS=""
  if [ -f "$PID_FILE" ]; then
    SAVED_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
    PIDS="$PIDS $SAVED_PID"
  fi
  if [ -n "$EXTRA_PID" ]; then
    PIDS="$PIDS $EXTRA_PID"
  fi
  FOUND_PIDS="$(/usr/bin/pgrep -f "$ROOT_DIR/(mihomo|sing-box)" 2>/dev/null || true)"
  PIDS="$PIDS $FOUND_PIDS"

  for P in $PIDS; do
    kill_matching_pid "$P" "$SIG"
  done

  # 等待最多 1.5s 让进程完全退出并释放端口；若仍存活则升级为 KILL
  I=0
  while [ "$I" -lt 15 ]; do
    ALIVE=""
    for P in $PIDS; do
      case "$P" in
        ''|*[!0-9]*) continue ;;
      esac
      if /bin/kill -0 "$P" 2>/dev/null; then
        PROC_CMD="$(/bin/ps -ww -p "$P" -o command= 2>/dev/null || true)"
        case "$PROC_CMD" in
          *"$ROOT_DIR/mihomo"*|*"$ROOT_DIR/sing-box"*)
            ALIVE="1"
            break
            ;;
        esac
      fi
    done
    [ -z "$ALIVE" ] && break
    /bin/sleep 0.1
    I=$((I + 1))
  done

  if [ -n "$ALIVE" ]; then
    for P in $PIDS; do
      kill_matching_pid "$P" "KILL"
    done
    /bin/sleep 0.1
  fi
  rm -f "$PID_FILE" 2>/dev/null || true
}

case "$CMD" in
  run)
    CORE="\${2:-}"
    HOME_DIR="\${3:-}"
    CONFIG_PATH="\${4:-}"
    # 启动新内核前先清理任何残留的旧托管内核，杜绝旧端口未释放
    stop_all_managed "" "TERM"
    printf '%s' "$$" > "$PID_FILE"
    chmod 644 "$PID_FILE" 2>/dev/null || true
    case "$CORE" in
      mihomo)
        BIN="$ROOT_DIR/mihomo"
        [ -x "$BIN" ] || { echo "mihomo privileged binary missing" >&2; exit 2; }
        exec "$BIN" -d "$HOME_DIR" -f "$CONFIG_PATH"
        ;;
      singbox)
        BIN="$ROOT_DIR/sing-box"
        [ -x "$BIN" ] || { echo "sing-box privileged binary missing" >&2; exit 2; }
        exec "$BIN" run -D "$HOME_DIR" -c "$CONFIG_PATH"
        ;;
      *)
        echo "Unsupported core: $CORE" >&2
        exit 2
        ;;
    esac
    ;;
  stop)
    PID="\${2:-}"
    SIGNAL="\${3:-TERM}"
    case "$SIGNAL" in
      TERM|KILL|INT) ;;
      *)
        echo "Invalid signal" >&2
        exit 2
        ;;
    esac
    stop_all_managed "$PID" "$SIGNAL"
    exit 0
    ;;
  ping)
    echo "ok"
    exit 0
    ;;
  *)
    echo "Usage: $0 {run|stop|ping}" >&2
    exit 2
    ;;
esac
`;
}

function readManifest(): PrivilegedManifest | null {
  try {
    if (!fs.existsSync(MANIFEST_PATH)) return null;
    const raw = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8')) as PrivilegedManifest;
    if (!raw || typeof raw !== 'object' || typeof raw.cores !== 'object') return null;
    return raw;
  } catch {
    return null;
  }
}

export function getPrivilegedBinaryPath(coreType: CoreType): string {
  return path.join(PRIVILEGED_ROOT_DIR, coreType === 'singbox' ? 'sing-box' : 'mihomo');
}

/**
 * 检查当前是否已具备免密运行 TUN 内核的权限（root 进程或已授权且哈希一致）。
 */
export async function checkTunAuthorized(
  coreType: CoreType,
  sourceCorePath: string | null
): Promise<boolean> {
  if (process.platform !== 'darwin') return false;
  if (typeof process.getuid === 'function' && process.getuid() === 0) return true;
  if (!sourceCorePath || !fs.existsSync(sourceCorePath)) return false;

  const privBin = getPrivilegedBinaryPath(coreType);
  if (!fs.existsSync(TUN_CTL_PATH) || !fs.existsSync(privBin)) return false;

  try {
    const ctlStat = fs.statSync(TUN_CTL_PATH);
    const binStat = fs.statSync(privBin);
    if (ctlStat.uid !== 0 || binStat.uid !== 0) return false;

    const manifest = readManifest();
    const expectedHash = sha256File(sourceCorePath);
    if (
      !manifest ||
      manifest.version !== TUN_CTL_VERSION ||
      !manifest.cores?.[coreType] ||
      manifest.cores[coreType]?.sha256 !== expectedHash
    ) {
      return false;
    }

    // 非交互测试 sudoers 白名单是否生效
    const { stdout } = await execFileAsync('/usr/bin/sudo', ['-n', TUN_CTL_PATH, 'ping'], {
      timeout: 3_000,
    });
    return stdout.trim() === 'ok';
  } catch {
    return false;
  }
}

async function runWithAdminPrompt(shellScript: string, promptText: string): Promise<void> {
  if (process.platform !== 'darwin') {
    throw new Error('仅 macOS 支持管理员弹窗授权');
  }
  const appleScript = `do shell script "${escapeAppleScriptString(shellScript)}" with administrator privileges with prompt "${escapeAppleScriptString(promptText)}"`;
  await execFileAsync('/usr/bin/osascript', ['-e', appleScript], {
    timeout: 60_000,
  });
}

/**
 * 首次授权提权内核：
 * 弹出一次 macOS 管理员密码/Touch ID 认证框，将当前已安装的内核（mihomo / sing-box）
 * 与受控脚本安装到 `/Library/Application Support/Clashi`，并写入精确路径 sudoers 白名单。
 */
export async function authorizeCoresForTun(
  entries: Array<{ coreType: CoreType; sourcePath: string }>
): Promise<void> {
  if (process.platform !== 'darwin') {
    throw new Error('仅 macOS 支持内核 TUN 授权');
  }
  const validEntries = entries.filter((item) => item.sourcePath && fs.existsSync(item.sourcePath));
  if (validEntries.length === 0) {
    throw new Error('未找到可授权的代理内核，请先下载或选择内核');
  }

  const username = os.userInfo().username;
  if (!/^[a-zA-Z0-9._-]+$/.test(username)) {
    throw new Error(`当前用户名包含不支持的字符：${username}`);
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clashi-auth-'));
  try {
    const ctlStage = path.join(tempDir, 'tun-ctl.sh');
    const manifestStage = path.join(tempDir, 'manifest.json');
    const sudoersStage = path.join(tempDir, 'clashi-tun.sudoers');

    fs.writeFileSync(ctlStage, buildTunControlScript(), { encoding: 'utf-8', mode: 0o755 });

    const manifest: PrivilegedManifest = {
      version: TUN_CTL_VERSION,
      authorizedBy: username,
      authorizedAt: Date.now(),
      cores: {},
    };
    const copyCommands: string[] = [];

    for (const { coreType, sourcePath } of validEntries) {
      const binName = coreType === 'singbox' ? 'sing-box' : 'mihomo';
      const targetBin = `${PRIVILEGED_ROOT_DIR}/${binName}`;
      manifest.cores[coreType] = {
        sha256: sha256File(sourcePath),
        sourcePath,
      };
      copyCommands.push(
        `cp -f ${shellQuote(sourcePath)} ${shellQuote(targetBin)}`,
        `chown root:wheel ${shellQuote(targetBin)}`,
        `chmod 755 ${shellQuote(targetBin)}`,
        `/usr/bin/xattr -d com.apple.quarantine ${shellQuote(targetBin)} 2>/dev/null || true`
      );
    }

    fs.writeFileSync(manifestStage, JSON.stringify(manifest, null, 2), { encoding: 'utf-8', mode: 0o644 });

    // sudoers 中空格必须反斜杠转义
    const escapedCtlForSudoers = TUN_CTL_PATH.replace(/ /g, '\\ ');
    const sudoersContent = `# Managed by Clashi for macOS (TUN kernel privilege)\n${username} ALL=(root) NOPASSWD: ${escapedCtlForSudoers}\n`;
    fs.writeFileSync(sudoersStage, sudoersContent, { encoding: 'utf-8', mode: 0o440 });

    const script = [
      'set -eu',
      `mkdir -p ${shellQuote(PRIVILEGED_ROOT_DIR)}`,
      `chown root:wheel ${shellQuote(PRIVILEGED_ROOT_DIR)}`,
      `chmod 755 ${shellQuote(PRIVILEGED_ROOT_DIR)}`,
      ...copyCommands,
      `cp -f ${shellQuote(ctlStage)} ${shellQuote(TUN_CTL_PATH)}`,
      `chown root:wheel ${shellQuote(TUN_CTL_PATH)}`,
      `chmod 755 ${shellQuote(TUN_CTL_PATH)}`,
      `cp -f ${shellQuote(manifestStage)} ${shellQuote(MANIFEST_PATH)}`,
      `chown root:wheel ${shellQuote(MANIFEST_PATH)}`,
      `chmod 644 ${shellQuote(MANIFEST_PATH)}`,
      `/usr/sbin/visudo -cf ${shellQuote(sudoersStage)}`,
      `cp -f ${shellQuote(sudoersStage)} ${shellQuote(SUDOERS_FILE)}`,
      `chown root:wheel ${shellQuote(SUDOERS_FILE)}`,
      `chmod 440 ${shellQuote(SUDOERS_FILE)}`,
    ].join(' && ');

    await runWithAdminPrompt(
      script,
      'Clashi 需要管理员权限为代理内核授予 TUN 虚拟网卡权限（仅首次需要，之后开关 TUN 无需再次输入密码）。'
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * 撤销已授予的内核 TUN 免密权限并清理 `/Library/Application Support/Clashi`。
 */
export async function revokeTunAuthorization(): Promise<void> {
  if (process.platform !== 'darwin') return;
  const script = [
    'set -eu',
    `rm -f ${shellQuote(SUDOERS_FILE)}`,
    `rm -rf ${shellQuote(PRIVILEGED_ROOT_DIR)}`,
  ].join(' && ');
  await runWithAdminPrompt(script, 'Clashi 需要管理员权限撤销 TUN 内核授权并清理权限配置。');
}

/**
 * 通过受控脚本安全终止由 root 运行的 TUN 内核进程。
 */
export async function stopPrivilegedCoreProcess(
  pid?: number,
  signal: 'TERM' | 'KILL' = 'TERM'
): Promise<void> {
  if (process.platform !== 'darwin') return;
  const pidArg = pid && Number.isInteger(pid) && pid > 1 ? String(pid) : '';
  await execFileAsync('/usr/bin/sudo', ['-n', TUN_CTL_PATH, 'stop', pidArg, signal], {
    timeout: 6_000,
  });
}
