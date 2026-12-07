import React, { useEffect, useState } from 'react';
import {
  Check,
  Cpu,
  Download,
  FolderOpen,
  HardDrive,
  Loader2,
  Monitor,
  Moon,
  Sun,
  Terminal,
} from 'lucide-react';
import type {
  AppSettings,
  CoreStatus,
  CoreType,
  LogEntry,
  RuntimeState,
  ThemeMode,
} from '@shared/types';

interface SettingsPageProps {
  settings: AppSettings;
  state: RuntimeState;
  logs: LogEntry[];
  downloadingCore: boolean;
  downloadProgress: { percent: number; text: string } | null;
  togglingTun: boolean;
  switchingCore: boolean;
  configuringTunAuth: boolean;
  onSetCoreType: (coreType: CoreType) => Promise<void>;
  onToggleTun: (enable: boolean) => Promise<void>;
  onAuthorizeTun: () => Promise<void>;
  onRevokeTunAuth: () => Promise<void>;
  onToggleAiOptimize: (enable: boolean) => Promise<void>;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings | null>;
  onDownloadCore: (coreType: CoreType) => Promise<void>;
  onPickCoreFile: (coreType: CoreType) => Promise<void>;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({
  settings,
  state,
  logs,
  downloadingCore,
  downloadProgress,
  togglingTun,
  switchingCore,
  configuringTunAuth,
  onSetCoreType,
  onToggleTun,
  onAuthorizeTun,
  onRevokeTunAuth,
  onToggleAiOptimize,
  onUpdateSettings,
  onDownloadCore,
  onPickCoreFile,
}) => {
  const [portDraft, setPortDraft] = useState(String(settings.mixedPort));
  const [showLogs, setShowLogs] = useState(false);

  const [savingPort, setSavingPort] = useState(false);
  useEffect(() => setPortDraft(String(settings.mixedPort)), [settings.mixedPort]);

  const commitPort = async () => {
    const num = Number(portDraft);
    if (!Number.isInteger(num) || num < 1024 || num > 65535 || num === settings.mixedPort) {
      setPortDraft(String(settings.mixedPort));
      return;
    }
    setSavingPort(true);
    try {
      const saved = await onUpdateSettings({ mixedPort: num });
      setPortDraft(String(saved?.mixedPort ?? settings.mixedPort));
    } finally {
      setSavingPort(false);
    }
  };

  const themes: Array<{
    id: ThemeMode;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'system', label: '系统', icon: Monitor },
    { id: 'light', label: '浅色', icon: Sun },
    { id: 'dark', label: '深色', icon: Moon },
  ];

  const coreEntries: Array<{
    type: CoreType;
    title: string;
    desc: string;
    status: CoreStatus;
  }> = [
    {
      type: 'mihomo',
      title: 'Mihomo (Clash.Meta)',
      desc: '原生兼容全部 Clash YAML 规则，生态最成熟',
      status: state.dualCoreStatus.mihomo,
    },
    {
      type: 'singbox',
      title: 'sing-box',
      desc: '新一代轻量内核，自动转换 Clash 订阅，TUN 性能优秀',
      status: state.dualCoreStatus.singbox,
    },
  ];

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 px-6 py-6">
      {/* General Settings */}
      <section className="rounded-2xl border border-neutral-200/90 bg-white p-5 dark:border-white/[0.08] dark:bg-[#1d1d21]">
        <h2 className="mb-2 text-xs font-medium text-neutral-500 dark:text-neutral-400">
          常规与代理
        </h2>

        <div className="divide-y divide-neutral-100 dark:divide-white/[0.06]">
          <div className="flex items-center justify-between py-3">
            <div>
              <div className="text-[13px] font-medium text-neutral-900 dark:text-neutral-100">
                混合代理端口 (HTTP / SOCKS5)
              </div>
              <div className="text-xs text-neutral-400">默认 7897，修改后自动生效</div>
            </div>
            <input
              type="number"
              min={1024}
              max={65535}
              value={portDraft}
              disabled={savingPort}
              onChange={(e) => setPortDraft(e.target.value)}
              onBlur={commitPort}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className="w-24 rounded-lg border border-neutral-200 bg-neutral-50 px-2.5 py-1 text-right font-mono text-xs text-neutral-900 outline-none focus:border-neutral-400 dark:border-white/[0.08] dark:bg-[#131316] dark:text-neutral-100"
            />
          </div>

          <ToggleRow
            title="TUN 虚拟网卡模式（utun）"
            desc={
              state.tunAuthorized
                ? '内核已获得免密授权，可透明接管 Antigravity、Codex、终端等所有应用流量'
                : '首次开启将弹出 macOS 管理员密码授权内核，授权后无需重启即可免密开关'
            }
            checked={settings.tunEnabled}
            disabled={togglingTun}
            onChange={(v) => void onToggleTun(v)}
          />

          <div className="flex items-center justify-between gap-4 py-3">
            <div>
              <div className="flex items-center gap-2 text-[13px] font-medium text-neutral-900 dark:text-neutral-100">
                <span>TUN 内核免密授权</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                    state.tunAuthorized
                      ? 'bg-[#10a37f]/12 text-[#10a37f]'
                      : 'bg-neutral-100 text-neutral-500 dark:bg-white/[0.06] dark:text-neutral-400'
                  }`}
                >
                  {state.tunAuthorized ? '已授权' : '未授权'}
                </span>
              </div>
              <div className="text-xs text-neutral-400">
                {state.tunAuthorized
                  ? '已为当前内核配置受控提权脚本，升级或更换内核后需重新授权'
                  : '仅授权 Mihomo / sing-box 内核创建 utun 网卡，主程序保持普通用户权限运行'}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                disabled={configuringTunAuth || state.connecting}
                onClick={() => void onAuthorizeTun()}
                className="rounded-full border border-neutral-200 bg-white px-3 py-1 text-[11px] font-medium text-neutral-700 transition hover:bg-neutral-100 disabled:opacity-45 dark:border-white/[0.1] dark:bg-transparent dark:text-neutral-200 dark:hover:bg-white/[0.06]"
              >
                {state.tunAuthorized ? '重新授权' : '立即授权'}
              </button>
              {state.tunAuthorized && (
                <button
                  disabled={configuringTunAuth || state.connecting}
                  onClick={() => void onRevokeTunAuth()}
                  className="rounded-full border border-rose-200 bg-rose-50/70 px-3 py-1 text-[11px] font-medium text-rose-600 transition hover:bg-rose-100 disabled:opacity-45 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-400 dark:hover:bg-rose-500/20"
                >
                  撤销授权
                </button>
              )}
            </div>
          </div>

          <ToggleRow
            title="AI 工具连接优化（Antigravity / Codex）"
            desc="自动禁用 QUIC (UDP:443) 防止 gRPC/SSE 断流，启用域名嗅探并优先代理 AI 域名"
            checked={settings.aiOptimize}
            onChange={(v) => void onToggleAiOptimize(v)}
          />

          <ToggleRow
            title="节点异常自动故障切换"
            desc="后台定时轻探测当前节点，连续超时自动切换到最快收藏或可用节点"
            checked={settings.autoFailover}
            onChange={(v) => void onUpdateSettings({ autoFailover: v })}
          />

          <ToggleRow
            title="允许局域网连接"
            desc="允许同一局域网下的其他设备共享本机代理"
            checked={settings.allowLan}
            onChange={(v) => void onUpdateSettings({ allowLan: v })}
          />

          <ToggleRow
            title="启动时自动开启代理"
            desc="打开 Clashi 后自动恢复连接，无需再手动点击一键开启"
            checked={settings.autoConnect}
            onChange={(v) => void onUpdateSettings({ autoConnect: v })}
          />

          <ToggleRow
            title="登录时自动启动"
            desc="macOS 登录时在后台启动 Clashi，配合「启动时自动开启代理」可直接静默接管"
            checked={settings.autoLaunch}
            disabled={configuringTunAuth || state.connecting}
            onChange={(v) => void onUpdateSettings({ autoLaunch: v })}
          />

          <ToggleRow
            title="关闭窗口时隐藏到菜单栏"
            desc="保持代理在后台运行，可随时从顶部菜单栏或 Dock 重新打开"
            checked={settings.minimizeToTray}
            onChange={(v) => void onUpdateSettings({ minimizeToTray: v })}
          />

          <div className="flex items-center justify-between pt-3">
            <div>
              <div className="text-[13px] font-medium text-neutral-900 dark:text-neutral-100">
                外观主题
              </div>
              <div className="text-xs text-neutral-400">切换界面明暗风格</div>
            </div>
            <div className="inline-flex rounded-full bg-neutral-100 p-1 dark:bg-[#131316]">
              {themes.map((t) => {
                const Icon = t.icon;
                const active = settings.theme === t.id;
                return (
                  <button
                    key={t.id}
                    onClick={() => void onUpdateSettings({ theme: t.id })}
                    className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition ${
                      active
                        ? 'bg-white text-neutral-950 shadow-xs dark:bg-[#2a2a30] dark:text-white'
                        : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-200'
                    }`}
                  >
                    <Icon className="h-3 w-3" />
                    {t.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Dual-Core Management */}
      <section className="rounded-2xl border border-neutral-200/90 bg-white p-5 dark:border-white/[0.08] dark:bg-[#1d1d21]">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Cpu className="h-3.5 w-3.5 text-neutral-400" />
            <h2 className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
              双内核管理（Mihomo / sing-box）
            </h2>
          </div>
          <button
            onClick={() => void window.clashi.openCoreFolder()}
            className="inline-flex items-center gap-1 text-[11px] text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white"
          >
            <FolderOpen className="h-3 w-3" />
            打开目录
          </button>
        </div>

        {downloadProgress && (
          <div className="mb-3 rounded-xl border border-neutral-100 bg-neutral-50 p-3 dark:border-white/[0.06] dark:bg-[#131316]">
            <div className="mb-1 flex justify-between text-xs text-neutral-600 dark:text-neutral-300">
              <span>{downloadProgress.text}</span>
              <span className="font-mono">{downloadProgress.percent}%</span>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-neutral-200 dark:bg-white/10">
              <div
                className="h-full rounded-full bg-neutral-900 transition-all duration-300 dark:bg-white"
                style={{ width: `${downloadProgress.percent}%` }}
              />
            </div>
          </div>
        )}

        <div className="flex flex-col gap-3">
          {coreEntries.map((c) => {
            const isActive = state.coreType === c.type;
            return (
              <div
                key={c.type}
                className={`rounded-xl border p-3.5 transition ${
                  isActive
                    ? 'border-neutral-900 bg-neutral-50/70 dark:border-neutral-100 dark:bg-white/[0.05]'
                    : 'border-neutral-200/80 bg-white dark:border-white/[0.07] dark:bg-[#161619]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-semibold text-neutral-900 dark:text-neutral-100">
                        {c.title}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-medium ${
                          c.status.installed
                            ? 'bg-[#10a37f]/12 text-[#10a37f]'
                            : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {c.status.installed ? c.status.version || '已安装' : '未安装'}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                      {c.desc}
                    </p>
                  </div>

                  {isActive ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-neutral-900 px-2.5 py-1 text-[11px] font-medium text-white dark:bg-neutral-100 dark:text-neutral-950">
                      <Check className="h-3 w-3" />
                      当前使用
                    </span>
                  ) : (
                    <button
                      disabled={switchingCore || !c.status.installed}
                      onClick={() => void onSetCoreType(c.type)}
                      className="rounded-full border border-neutral-200 bg-white px-3 py-1 text-[11px] font-medium text-neutral-700 transition hover:bg-neutral-100 disabled:opacity-45 dark:border-white/[0.1] dark:bg-transparent dark:text-neutral-200 dark:hover:bg-white/[0.06]"
                    >
                      切换使用
                    </button>
                  )}
                </div>

                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <button
                    disabled={downloadingCore}
                    onClick={() => void onDownloadCore(c.type)}
                    className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-white px-2.5 py-1 text-[11px] font-medium text-neutral-700 transition hover:bg-neutral-100 disabled:opacity-50 dark:border-white/[0.1] dark:bg-transparent dark:text-neutral-300 dark:hover:bg-white/[0.06]"
                  >
                    {downloadingCore ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Download className="h-3 w-3" />
                    )}
                    {c.status.installed ? '更新内核' : '一键下载'}
                  </button>

                  <button
                    onClick={() => void onPickCoreFile(c.type)}
                    className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-white px-2.5 py-1 text-[11px] font-medium text-neutral-700 transition hover:bg-neutral-100 dark:border-white/[0.1] dark:bg-transparent dark:text-neutral-300 dark:hover:bg-white/[0.06]"
                  >
                    <HardDrive className="h-3 w-3" />
                    手动选择
                  </button>

                  {c.status.path && (
                    <span className="truncate font-mono text-[10px] text-neutral-400">
                      {c.status.path}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Kernel Logs */}
      <section className="rounded-2xl border border-neutral-200/90 bg-white p-5 dark:border-white/[0.08] dark:bg-[#1d1d21]">
        <button
          onClick={() => setShowLogs((s) => !s)}
          className="flex w-full items-center justify-between text-left"
        >
          <span className="flex items-center gap-2 text-xs font-medium text-neutral-500 dark:text-neutral-400">
            <Terminal className="h-3.5 w-3.5" />
            内核运行日志 ({logs.length})
          </span>
          <span className="text-xs text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white">
            {showLogs ? '收起' : '展开'}
          </span>
        </button>

        {showLogs && (
          <div className="mt-3 max-h-48 overflow-y-auto rounded-xl border border-neutral-200/70 bg-[#111113] p-3 font-mono text-[11px] leading-relaxed text-neutral-300 dark:border-white/[0.06]">
            {logs.length === 0 ? (
              <div className="text-neutral-500">暂无日志</div>
            ) : (
              logs.slice(-80).map((l) => (
                <div key={l.id} className="truncate">
                  <span className="mr-2 text-neutral-500">{l.time}</span>
                  <span
                    className={
                      l.level === 'error'
                        ? 'text-rose-400'
                        : l.level === 'warning'
                          ? 'text-amber-400'
                          : 'text-neutral-200'
                    }
                  >
                    {l.message}
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </section>
    </div>
  );
};

interface ToggleRowProps {
  title: string;
  desc: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}

const ToggleRow: React.FC<ToggleRowProps> = ({ title, desc, checked, disabled, onChange }) => (
  <div className="flex items-center justify-between gap-4 py-3">
    <div>
      <div className="text-[13px] font-medium text-neutral-900 dark:text-neutral-100">{title}</div>
      <div className="text-xs text-neutral-400">{desc}</div>
    </div>
    <button
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
        checked ? 'bg-neutral-900 dark:bg-neutral-100' : 'bg-neutral-200 dark:bg-white/15'
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 transform rounded-full shadow transition-transform ${
          checked
            ? 'translate-x-4.5 bg-white dark:bg-neutral-950'
            : 'translate-x-0.5 bg-white dark:bg-neutral-300'
        }`}
      />
    </button>
  </div>
);
