import React, { useEffect, useState } from 'react';
import {
  Check,
  Clipboard,
  Clock,
  FolderOpen,
  Link2,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { ProfileInfo } from '@shared/types';
import { formatBytes, formatExpire, formatTimeAgo } from '../utils/format';

interface ProfilesPageProps {
  profiles: ProfileInfo[];
  activeProfileId: string | null;
  autoUpdateHours: number;
  onChangeAutoUpdateHours: (hours: number) => Promise<void>;
  onRefreshProfiles: () => Promise<void>;
  onNotify: (type: 'success' | 'error' | 'info', text: string) => void;
}

export const ProfilesPage: React.FC<ProfilesPageProps> = ({
  profiles,
  activeProfileId,
  autoUpdateHours,
  onChangeAutoUpdateHours,
  onRefreshProfiles,
  onNotify,
}) => {
  const [urlInput, setUrlInput] = useState('');
  const [importing, setImporting] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [clipboardUrl, setClipboardUrl] = useState<string | null>(null);

  useEffect(() => {
    const checkClip = async () => {
      try {
        const text = (await window.clashi.readClipboard()).trim();
        if (
          /^https?:\/\/\S+$/i.test(text) &&
          !profiles.some((p) => p.url === text)
        ) {
          setClipboardUrl(text);
        } else {
          setClipboardUrl(null);
        }
      } catch {
        // ignore
      }
    };
    void checkClip();
  }, [profiles]);

  const doImportUrl = async (targetUrl: string) => {
    if (!targetUrl.trim() || importing) return;
    setImporting(true);
    try {
      const res = await window.clashi.importProfileUrl(targetUrl.trim());
      if (!res.ok) {
        onNotify('error', res.error || '导入失败');
      } else {
        setUrlInput('');
        setClipboardUrl(null);
        await onRefreshProfiles();
        onNotify('success', `已导入订阅「${res.data?.name}」`);
      }
    } finally {
      setImporting(false);
    }
  };

  const handleImportUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    await doImportUrl(urlInput);
  };

  const handleImportFile = async () => {
    const res = await window.clashi.importProfileFile();
    if (!res.ok) {
      if (res.error !== '已取消导入') onNotify('error', res.error || '导入文件失败');
      return;
    }
    await onRefreshProfiles();
    onNotify('success', `已导入本地配置「${res.data?.name}」`);
  };

  const handleCreateSample = async () => {
    const res = await window.clashi.createSampleProfile();
    if (!res.ok) {
      onNotify('error', res.error || '生成失败');
      return;
    }
    await onRefreshProfiles();
    onNotify('success', '已生成快速体验配置');
  };

  const handleSelect = async (id: string) => {
    if (id === activeProfileId) return;
    const res = await window.clashi.selectProfile(id);
    if (!res.ok) {
      onNotify('error', res.error || '切换订阅失败');
      return;
    }
    await onRefreshProfiles();
    onNotify('success', '已切换当前订阅配置');
  };

  const handleUpdate = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (updatingId) return;
    setUpdatingId(id);
    try {
      const res = await window.clashi.updateProfile(id);
      if (!res.ok) {
        onNotify('error', res.error || '更新失败');
      } else {
        await onRefreshProfiles();
        onNotify('success', `已更新「${res.data?.name}」`);
      }
    } finally {
      setUpdatingId(null);
    }
  };

  const handleDelete = async (e: React.MouseEvent, id: string, name: string) => {
    e.stopPropagation();
    const res = await window.clashi.deleteProfile(id);
    if (!res.ok) {
      onNotify('error', res.error || '删除失败');
      return;
    }
    await onRefreshProfiles();
    onNotify('info', `已删除「${name}」`);
  };

  const scheduleOptions = [
    { hours: 0, label: '关闭' },
    { hours: 12, label: '12 小时' },
    { hours: 24, label: '24 小时' },
  ];

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 px-6 py-6">
      {/* Clipboard quick import banner */}
      {clipboardUrl && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-neutral-300/80 bg-neutral-50 px-4 py-3 dark:border-white/[0.12] dark:bg-[#1d1d21]">
          <div className="flex min-w-0 items-center gap-2 text-xs">
            <Clipboard className="h-3.5 w-3.5 shrink-0 text-[#10a37f]" />
            <span className="shrink-0 font-medium text-neutral-800 dark:text-neutral-200">
              检测到剪贴板链接：
            </span>
            <span className="truncate font-mono text-[11px] text-neutral-500">
              {clipboardUrl}
            </span>
          </div>
          <button
            disabled={importing}
            onClick={() => void doImportUrl(clipboardUrl)}
            className="shrink-0 rounded-full bg-neutral-900 px-3 py-1 text-[11px] font-medium text-white transition hover:bg-neutral-800 disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-950"
          >
            {importing ? '导入中...' : '一键导入'}
          </button>
        </div>
      )}

      {/* Quick Import Card */}
      <section className="rounded-2xl border border-neutral-200/90 bg-white p-5 dark:border-white/[0.08] dark:bg-[#1d1d21]">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
            添加订阅
          </span>
          <div className="flex items-center gap-1.5 text-[11px] text-neutral-400">
            <Clock className="h-3 w-3" />
            <span>定时更新</span>
            <div className="inline-flex rounded-full bg-neutral-100 p-0.5 dark:bg-[#131316]">
              {scheduleOptions.map((opt) => (
                <button
                  key={opt.hours}
                  type="button"
                  onClick={() => void onChangeAutoUpdateHours(opt.hours)}
                  className={`rounded-full px-2 py-0.5 text-[10px] font-medium transition ${
                    autoUpdateHours === opt.hours
                      ? 'bg-white text-neutral-950 shadow-xs dark:bg-[#2a2a30] dark:text-white'
                      : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <form onSubmit={handleImportUrl} className="flex gap-2">
          <div className="relative flex-1">
            <Link2 className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400" />
            <input
              type="url"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="粘贴 Clash / Mihomo 订阅链接 (https://...)"
              className="w-full rounded-xl border border-neutral-200 bg-neutral-50 py-2 pr-3 pl-9 text-xs text-neutral-900 outline-none transition focus:border-neutral-400 focus:bg-white dark:border-white/[0.08] dark:bg-[#131316] dark:text-neutral-100 dark:focus:border-white/25"
            />
          </div>
          <button
            type="submit"
            disabled={importing || !urlInput.trim()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-neutral-900 px-4 py-2 text-xs font-medium text-white transition hover:bg-neutral-800 disabled:opacity-45 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
          >
            {importing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {importing ? '导入中' : '导入'}
          </button>
        </form>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            onClick={handleImportFile}
            className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-3 py-1 text-xs font-medium text-neutral-700 transition hover:bg-neutral-100 dark:border-white/[0.09] dark:bg-transparent dark:text-neutral-300 dark:hover:bg-white/[0.06]"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            导入本地 YAML
          </button>
          <button
            onClick={handleCreateSample}
            className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-3 py-1 text-xs font-medium text-neutral-700 transition hover:bg-neutral-100 dark:border-white/[0.09] dark:bg-transparent dark:text-neutral-300 dark:hover:bg-white/[0.06]"
          >
            <Sparkles className="h-3.5 w-3.5" />
            生成体验配置
          </button>
        </div>
      </section>

      {/* Profile List */}
      <section className="flex flex-col gap-2.5">
        {profiles.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-neutral-200 p-10 text-center text-xs text-neutral-400 dark:border-white/[0.1]">
            暂无订阅配置，请在上方粘贴链接或导入本地 YAML 文件
          </div>
        ) : (
          profiles.map((p) => {
            const active = p.id === activeProfileId;
            const used = (p.upload || 0) + (p.download || 0);
            const total = p.total || 0;
            const usedPct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : null;
            const expireText = formatExpire(p.expire);

            return (
              <div
                key={p.id}
                onClick={() => handleSelect(p.id)}
                className={`cursor-pointer rounded-2xl border p-4 transition-all ${
                  active
                    ? 'border-neutral-900 bg-neutral-50/70 dark:border-neutral-100 dark:bg-white/[0.06]'
                    : 'border-neutral-200/90 bg-white hover:border-neutral-300 dark:border-white/[0.08] dark:bg-[#1d1d21] dark:hover:border-white/[0.16]'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-neutral-950 dark:text-white">
                        {p.name}
                      </span>
                      {active && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-neutral-900 px-2 py-0.5 text-[10px] font-medium text-white dark:bg-neutral-100 dark:text-neutral-950">
                          <Check className="h-2.5 w-2.5" />
                          使用中
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                      <span>{p.proxyCount} 个节点</span>
                      <span>更新于 {formatTimeAgo(p.updatedAt)}</span>
                      {expireText && <span>到期 {expireText}</span>}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {p.url && (
                      <button
                        onClick={(e) => handleUpdate(e, p.id)}
                        disabled={updatingId === p.id}
                        title="更新订阅"
                        className="flex h-7 w-7 items-center justify-center rounded-lg text-neutral-500 transition hover:bg-neutral-200/70 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-white"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${updatingId === p.id ? 'animate-spin' : ''}`}
                        />
                      </button>
                    )}
                    <button
                      onClick={(e) => handleDelete(e, p.id, p.name)}
                      title="删除配置"
                      className="flex h-7 w-7 items-center justify-center rounded-lg text-neutral-500 transition hover:bg-rose-500/10 hover:text-rose-600 dark:text-neutral-400 dark:hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {usedPct !== null && (
                  <div className="mt-3">
                    <div className="mb-1 flex justify-between font-mono text-[10px] text-neutral-500 dark:text-neutral-400">
                      <span>
                        已用 {formatBytes(used)} / {formatBytes(total)}
                      </span>
                      <span>{usedPct}%</span>
                    </div>
                    <div className="h-1 w-full overflow-hidden rounded-full bg-neutral-200 dark:bg-white/10">
                      <div
                        className="h-full rounded-full bg-neutral-900 dark:bg-neutral-200"
                        style={{ width: `${usedPct}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </section>
    </div>
  );
};
