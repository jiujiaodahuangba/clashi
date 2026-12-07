import React from 'react';
import {
  Activity,
  Globe,
  Home,
  Layers,
  ListFilter,
  Settings,
  Zap,
} from 'lucide-react';
import type { RuntimeState, TrafficTick } from '@shared/types';
import { version } from '../../../package.json';
import { formatSpeed } from '../utils/format';

export type NavTab = 'home' | 'proxies' | 'connections' | 'rules' | 'profiles' | 'settings';

interface SidebarProps {
  activeTab: NavTab;
  onChange: (tab: NavTab) => void;
  profileCount: number;
  ruleCount: number;
  state: RuntimeState;
  traffic: TrafficTick;
}

const ITEMS: Array<{
  id: NavTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'home', label: '概览', icon: Home },
  { id: 'proxies', label: '节点', icon: Globe },
  { id: 'connections', label: '连接', icon: Activity },
  { id: 'rules', label: '分流', icon: ListFilter },
  { id: 'profiles', label: '订阅', icon: Layers },
  { id: 'settings', label: '设置', icon: Settings },
];

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onChange,
  profileCount,
  ruleCount,
  state,
  traffic,
}) => {
  const { connected, activeNode, coreStatus, coreType } = state;
  const coreLabel = coreType === 'singbox' ? 'sing-box' : 'Mihomo';

  return (
    <aside className="flex w-52 shrink-0 flex-col justify-between border-r border-neutral-200/80 bg-[#f9f9fa] dark:border-white/[0.07] dark:bg-[#111113]">
      <div>
        {/* macOS 原生红绿灯按钮安全拖拽区 */}
        <div className="app-drag h-9 w-full" />

        <div className="app-drag flex h-9 items-center gap-2.5 px-4">
          <div className="flex h-6 w-6 items-center justify-center rounded-md border border-neutral-200/90 bg-white text-neutral-900 shadow-2xs dark:border-white/[0.15] dark:bg-neutral-100 dark:text-neutral-950">
            <Zap className="h-3.5 w-3.5 fill-current" />
          </div>
          <span className="text-[13px] font-semibold tracking-tight text-neutral-900 dark:text-neutral-100">
            Clashi
          </span>
          <span className="ml-auto font-mono text-[10px] text-neutral-400 dark:text-neutral-500">
            v{version}
          </span>
        </div>

        <nav className="mt-2 flex flex-col gap-0.5 px-2.5">
          {ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => onChange(item.id)}
                className={`flex items-center justify-between rounded-lg px-3 py-2 text-[13px] transition-colors ${
                  active
                    ? 'bg-neutral-200/75 font-medium text-neutral-950 dark:bg-white/[0.09] dark:text-white'
                    : 'text-neutral-600 hover:bg-neutral-200/45 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.05] dark:hover:text-neutral-100'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4 stroke-[1.75]" />
                  {item.label}
                </span>
                {item.id === 'profiles' && profileCount > 0 && (
                  <span className="font-mono text-[11px] text-neutral-400 dark:text-neutral-500">
                    {profileCount}
                  </span>
                )}
                {item.id === 'rules' && ruleCount > 0 && (
                  <span className="font-mono text-[11px] text-neutral-400 dark:text-neutral-500">
                    {ruleCount}
                  </span>
                )}
                {item.id === 'settings' && !coreStatus.installed && (
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500" title="未检测到内核" />
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Bottom Live Node & Core Status Card */}
      <div className="p-2.5">
        <button
          onClick={() => onChange(connected ? 'proxies' : 'home')}
          className="w-full rounded-xl border border-neutral-200/80 bg-white p-3 text-left transition hover:border-neutral-300 dark:border-white/[0.07] dark:bg-[#19191d] dark:hover:border-white/[0.14]"
        >
          <div className="flex items-center justify-between gap-1">
            <span className="flex items-center gap-1.5 text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  connected ? 'bg-[#10a37f]' : 'bg-neutral-300 dark:bg-neutral-600'
                }`}
              />
              {connected
                ? state.systemProxyEnabled && state.tunActive
                  ? '代理 + TUN'
                  : state.tunActive
                    ? '仅 TUN'
                    : '仅系统代理'
                : '未连接'}
            </span>
            <span className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-[9px] text-neutral-500 dark:bg-white/[0.06] dark:text-neutral-400">
              {coreLabel}
            </span>
          </div>

          <div className="mt-1.5 flex items-center justify-between gap-1.5">
            <span className="truncate text-xs font-medium text-neutral-900 dark:text-neutral-100">
              {connected
                ? activeNode?.resolvedName || '正在加载节点...'
                : state.activeProfileName || '暂未选择订阅'}
            </span>
            {connected && activeNode?.delay !== undefined && activeNode.delay > 0 && (
              <span className="shrink-0 font-mono text-[10px] text-[#10a37f]">
                {activeNode.delay}ms
              </span>
            )}
          </div>

          {connected && (
            <div className="mt-2 flex items-center justify-between border-t border-neutral-100 pt-2 font-mono text-[10px] text-neutral-500 tabular-nums dark:border-white/[0.06] dark:text-neutral-400">
              <span>↓ {formatSpeed(traffic.down)}</span>
              <span>↑ {formatSpeed(traffic.up)}</span>
            </div>
          )}
        </button>
      </div>
    </aside>
  );
};
