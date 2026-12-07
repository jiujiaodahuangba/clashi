import React from 'react';
import type { RuntimeState } from '@shared/types';
import type { NavTab } from './Sidebar';

interface TitleBarProps {
  state: RuntimeState | null;
  activeTab: NavTab;
}

const TAB_TITLES: Record<NavTab, string> = {
  home: '概览',
  proxies: '节点',
  connections: '实时连接',
  rules: '自定义分流',
  profiles: '订阅',
  settings: '设置',
};

export const TitleBar: React.FC<TitleBarProps> = ({ state, activeTab }) => {
  const connected = Boolean(state?.connected);
  const activeNodeName = state?.activeNode?.resolvedName;
  const coreLabel = state?.coreType === 'singbox' ? 'sing-box' : 'Mihomo';

  return (
    <header className="app-drag flex h-11 shrink-0 items-center justify-between border-b border-neutral-200/80 bg-white px-4 dark:border-white/[0.07] dark:bg-[#17171a]">
      <div className="flex items-center gap-2 text-xs">
        <span className="font-medium text-neutral-900 dark:text-neutral-100">
          {TAB_TITLES[activeTab]}
        </span>
        {connected && activeNodeName && (
          <>
            <span className="text-neutral-300 dark:text-neutral-700">/</span>
            <span className="inline-flex max-w-[260px] items-center gap-1.5 truncate rounded-full border border-neutral-200/80 bg-neutral-50 px-2.5 py-0.5 text-[11px] text-neutral-600 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-neutral-300">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#10a37f]" />
              <span className="truncate">{activeNodeName}</span>
            </span>
          </>
        )}
        <span className="rounded-full border border-neutral-200/80 px-2 py-0.5 font-mono text-[10px] text-neutral-500 dark:border-white/[0.08] dark:text-neutral-400">
          {coreLabel}
        </span>
        {state?.systemProxyEnabled && (
          <span className="rounded-full border border-neutral-300/80 bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-700 dark:border-white/[0.12] dark:bg-white/[0.08] dark:text-neutral-200">
            系统代理
          </span>
        )}
        {state?.tunActive && (
          <span className="rounded-full border border-[#10a37f]/30 bg-[#10a37f]/10 px-2 py-0.5 font-mono text-[10px] font-medium text-[#10a37f]">
            TUN
          </span>
        )}
      </div>

      <span className="font-mono text-[10px] text-neutral-400 dark:text-neutral-500">
        macOS
      </span>
    </header>
  );
};
