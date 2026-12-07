import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Search, Trash2, X } from 'lucide-react';
import type { ConnectionItem, ConnectionsPayload, RuntimeState } from '@shared/types';
import { formatBytes } from '../utils/format';

interface ConnectionsPageProps {
  state: RuntimeState;
  onNotify: (type: 'success' | 'error' | 'info', text: string) => void;
}

type ConnFilter = 'all' | 'ai' | 'proxy' | 'direct';

const EMPTY_CONNECTIONS: ConnectionsPayload = { downloadTotal: 0, uploadTotal: 0, connections: [] };

const AI_KEYWORDS = [
  'googleapis.com',
  'antigravity',
  'google.com',
  'deepmind',
  'openai.com',
  'chatgpt.com',
  'oaistatic.com',
  'oaiusercontent.com',
  'anthropic.com',
  'claude.ai',
  'github.com',
  'githubusercontent.com',
  'codex',
];

function isAiConn(c: ConnectionItem): boolean {
  const hay = `${c.host} ${c.process}`.toLowerCase();
  return AI_KEYWORDS.some((k) => hay.includes(k));
}

function isDirectConn(c: ConnectionItem): boolean {
  const last = c.chains[c.chains.length - 1]?.toUpperCase() || '';
  return last === 'DIRECT' || c.chains.every((ch) => ch.toUpperCase() === 'DIRECT');
}

export const ConnectionsPage: React.FC<ConnectionsPageProps> = ({ state, onNotify }) => {
  const [payload, setPayload] = useState(EMPTY_CONNECTIONS);
  const [filter, setFilter] = useState<ConnFilter>('all');
  const [query, setQuery] = useState('');

  const inFlight = useRef<Promise<unknown> | null>(null);
  const refreshConnections = useRef<() => void>(() => {});

  useEffect(() => {
    setPayload(EMPTY_CONNECTIONS);
    if (!state.coreRunning) return;

    let timer: number | undefined;
    let disposed = false;
    let refreshQueued = false;
    const canPoll = () => !disposed && !document.hidden;

    function schedule(delay: number): void {
      window.clearTimeout(timer);
      if (canPoll()) timer = window.setTimeout(() => void poll(), delay);
    }

    async function poll(): Promise<void> {
      if (!canPoll()) return;
      if (inFlight.current) {
        await inFlight.current.catch(() => {});
        schedule(0);
        return;
      }
      refreshQueued = false;
      const request = window.clashi.getConnections();
      inFlight.current = request;
      try {
        const response = await request;
        if (canPoll() && response.ok && response.data) setPayload(response.data);
      } catch {
        // Retry on the next poll if IPC is temporarily unavailable.
      } finally {
        inFlight.current = null;
        schedule(refreshQueued ? 0 : 1500);
      }
    }

    function refresh(): void {
      if (canPoll() && inFlight.current) refreshQueued = true;
      schedule(0);
    }

    refreshConnections.current = refresh;
    document.addEventListener('visibilitychange', refresh);
    refresh();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      refreshConnections.current = () => {};
    };
  }, [state.coreRunning, state.coreStatus.pid]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return payload.connections.filter((c) => {
      if (filter === 'ai' && !isAiConn(c)) return false;
      if (filter === 'direct' && !isDirectConn(c)) return false;
      if (filter === 'proxy' && isDirectConn(c)) return false;
      if (!q) return true;
      return (
        c.host.toLowerCase().includes(q) ||
        c.process.toLowerCase().includes(q) ||
        c.chains.join(' ').toLowerCase().includes(q) ||
        c.rule.toLowerCase().includes(q)
      );
    });
  }, [payload.connections, filter, query]);

  const handleCloseOne = async (id: string) => {
    const res = await window.clashi.closeConnection(id);
    if (!res.ok) {
      onNotify('error', res.error || '断开连接失败');
      return;
    }
    refreshConnections.current();
  };

  const handleCloseAll = async () => {
    const res = await window.clashi.closeAllConnections();
    if (!res.ok) {
      onNotify('error', res.error || '断开全部连接失败');
      return;
    }
    onNotify('info', '已断开全部活跃连接');
    refreshConnections.current();
  };

  if (!state.coreRunning) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-8 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-neutral-200 bg-neutral-50 text-neutral-400 dark:border-white/[0.08] dark:bg-[#1d1d21]">
          <Activity className="h-5 w-5" />
        </div>
        <h2 className="mt-4 text-sm font-semibold text-neutral-900 dark:text-neutral-100">
          代理尚未开启
        </h2>
        <p className="mt-1 max-w-xs text-xs text-neutral-500 dark:text-neutral-400">
          开启连接后，可在这里实时查看 Antigravity、Codex 及其他应用的真实节点路由。
        </p>
      </div>
    );
  }

  const filterButtons: Array<{ id: ConnFilter; label: string }> = [
    { id: 'all', label: `全部 (${payload.connections.length})` },
    { id: 'ai', label: 'AI 流量' },
    { id: 'proxy', label: '走代理' },
    { id: 'direct', label: '直连' },
  ];

  return (
    <div className="flex h-full flex-col px-6 py-5">
      {/* Top Toolbar */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {filterButtons.map((f) => (
            <button
              key={f.id}
              onClick={() => setFilter(f.id)}
              className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                filter === f.id
                  ? 'bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-950'
                  : 'border border-neutral-200/80 bg-white text-neutral-600 hover:bg-neutral-100 dark:border-white/[0.08] dark:bg-[#1d1d21] dark:text-neutral-300 dark:hover:bg-white/[0.06]'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选域名 / 进程 / 节点..."
              className="w-48 rounded-full border border-neutral-200 bg-neutral-50 py-1 pr-3 pl-8 text-xs text-neutral-900 outline-none focus:border-neutral-400 dark:border-white/[0.08] dark:bg-[#131316] dark:text-neutral-100"
            />
          </div>

          <button
            onClick={() => void handleCloseAll()}
            className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-3 py-1 text-xs font-medium text-neutral-700 transition hover:bg-rose-50 hover:text-rose-600 dark:border-white/[0.1] dark:bg-transparent dark:text-neutral-300 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
            title="断开所有现有连接（解决卡死/切换节点残留）"
          >
            <Trash2 className="h-3 w-3" />
            断开全部
          </button>
        </div>
      </div>

      {/* Connections List */}
      <div className="flex-1 overflow-y-auto rounded-2xl border border-neutral-200/90 bg-white dark:border-white/[0.08] dark:bg-[#1d1d21]">
        {filtered.length === 0 ? (
          <div className="flex h-48 items-center justify-center text-xs text-neutral-400">
            当前没有匹配的活跃连接
          </div>
        ) : (
          <div className="divide-y divide-neutral-100 dark:divide-white/[0.06]">
            {filtered.map((c) => {
              const direct = isDirectConn(c);
              const ai = isAiConn(c);
              return (
                <div
                  key={c.id}
                  className="group flex items-center justify-between gap-3 px-4 py-2.5 text-xs transition hover:bg-neutral-50 dark:hover:bg-white/[0.03]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-mono font-medium text-neutral-900 dark:text-neutral-100">
                        {c.host}
                        {c.port ? `:${c.port}` : ''}
                      </span>
                      {ai && (
                        <span className="shrink-0 rounded bg-[#10a37f]/12 px-1.5 py-0.5 text-[10px] font-medium text-[#10a37f]">
                          AI
                        </span>
                      )}
                      {c.process && (
                        <span className="shrink-0 rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-[10px] text-neutral-500 dark:bg-white/[0.06] dark:text-neutral-400">
                          {c.process}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                      <span className={direct ? 'text-neutral-400' : 'text-neutral-700 dark:text-neutral-300'}>
                        {c.chains.join(' → ') || 'DIRECT'}
                      </span>
                      <span className="text-neutral-300 dark:text-neutral-700">·</span>
                      <span className="truncate max-w-[200px]">{c.rule}</span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-3">
                    <div className="text-right font-mono text-[10px] text-neutral-400 tabular-nums">
                      <div>↓ {formatBytes(c.download)}</div>
                      <div>↑ {formatBytes(c.upload)}</div>
                    </div>
                    <button
                      onClick={() => void handleCloseOne(c.id)}
                      title="断开该连接"
                      className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 opacity-0 transition group-hover:opacity-100 hover:bg-rose-500/10 hover:text-rose-500"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
