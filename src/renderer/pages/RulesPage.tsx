import React, { useState } from 'react';
import { AlertTriangle, Plus, Trash2 } from 'lucide-react';
import type { CustomRule, CustomRuleAction, CustomRuleType, ProxyMode } from '@shared/types';

interface RulesPageProps {
  rules: CustomRule[];
  mode: ProxyMode;
  coreRunning: boolean;
  onSetMode: (mode: ProxyMode) => Promise<void>;
  onSaveRules: (rules: CustomRule[]) => Promise<boolean>;
  onNotify: (type: 'success' | 'error' | 'info', text: string) => void;
}

const PRESETS: Array<{
  label: string;
  type: CustomRuleType;
  pattern: string;
  action: CustomRuleAction;
  note: string;
}> = [
  { label: 'Cursor 走代理', type: 'DOMAIN-SUFFIX', pattern: 'cursor.sh', action: 'PROXY', note: 'Cursor AI' },
  { label: 'Perplexity 走代理', type: 'DOMAIN-SUFFIX', pattern: 'perplexity.ai', action: 'PROXY', note: 'Perplexity' },
  { label: '公司内网直连 (.local)', type: 'DOMAIN-SUFFIX', pattern: 'local', action: 'DIRECT', note: '本地内网' },
  { label: 'Docker 镜像走代理', type: 'DOMAIN-SUFFIX', pattern: 'docker.io', action: 'PROXY', note: 'Docker Hub' },
];

const IPV4_OR_CIDR_RE = /^\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?$/;

function cleanInputRule(
  selectedType: CustomRuleType,
  raw: string
): { type: CustomRuleType; pattern: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { type: selectedType, pattern: '' };

  // Strip protocol, path/query, and port first
  const hostPart = trimmed
    .replace(/^[a-z]+:\/\//i, '')
    .replace(/[/?#].*$/, '')
    .trim();

  // Auto-detect IP / CIDR even if user left type as DOMAIN-SUFFIX / DOMAIN
  const withoutPort = hostPart.includes(':') && !hostPart.includes('/') && /^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(hostPart)
    ? hostPart.replace(/:\d+$/, '')
    : hostPart;

  if (selectedType === 'IP-CIDR' || IPV4_OR_CIDR_RE.test(withoutPort)) {
    const ip = withoutPort.replace(/^\[|\]$/g, '').trim();
    if (!ip.includes('/')) {
      if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) {
        return { type: 'IP-CIDR', pattern: `${ip}/32` };
      }
      if (ip.includes(':')) {
        return { type: 'IP-CIDR', pattern: `${ip}/128` };
      }
    }
    return { type: 'IP-CIDR', pattern: ip };
  }

  let pat = hostPart.replace(/:\d+$/, '').trim().toLowerCase();
  if (selectedType === 'DOMAIN-SUFFIX' || selectedType === 'DOMAIN') {
    pat = pat.replace(/^(\*\.|\+\.|\.)+/, '').replace(/\.+$/, '');
  }
  return { type: selectedType, pattern: pat };
}

export const RulesPage: React.FC<RulesPageProps> = ({
  rules,
  mode,
  coreRunning,
  onSetMode,
  onSaveRules,
  onNotify,
}) => {
  const [type, setType] = useState<CustomRuleType>('DOMAIN-SUFFIX');
  const [pattern, setPattern] = useState('');
  const [action, setAction] = useState<CustomRuleAction>('PROXY');
  const [saving, setSaving] = useState(false);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const { type: resolvedType, pattern: cleaned } = cleanInputRule(type, pattern);
    if (!cleaned) return;
    if (rules.some((r) => r.type === resolvedType && r.pattern.toLowerCase() === cleaned.toLowerCase())) {
      onNotify('info', '该分流规则已存在');
      return;
    }
    const next: CustomRule[] = [
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        type: resolvedType,
        pattern: cleaned,
        action,
        enabled: true,
      },
      ...rules,
    ];
    setSaving(true);
    try {
      const ok = await onSaveRules(next);
      if (ok) {
        setPattern('');
        onNotify(
          'success',
          coreRunning
            ? `已添加并实时生效：${cleaned}`
            : `已添加规则：${cleaned}（开启连接后生效）`
        );
      }
    } finally {
      setSaving(false);
    }
  };

  const handleAddPreset = async (preset: (typeof PRESETS)[number]) => {
    if (saving) return;
    if (rules.some((r) => r.pattern.toLowerCase() === preset.pattern.toLowerCase())) {
      onNotify('info', `规则「${preset.pattern}」已存在`);
      return;
    }
    const next: CustomRule[] = [
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        type: preset.type,
        pattern: preset.pattern,
        action: preset.action,
        enabled: true,
        note: preset.note,
      },
      ...rules,
    ];
    setSaving(true);
    try {
      const ok = await onSaveRules(next);
      if (ok) {
        onNotify(
          'success',
          coreRunning
            ? `已添加并生效：${preset.label}`
            : `已添加预设：${preset.label}`
        );
      }
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (id: string) => {
    if (saving) return;
    const next = rules.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r));
    setSaving(true);
    try {
      const ok = await onSaveRules(next);
      if (ok && coreRunning) {
        onNotify('info', '分流规则已更新并重载生效');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (saving) return;
    const next = rules.filter((r) => r.id !== id);
    setSaving(true);
    try {
      const ok = await onSaveRules(next);
      if (ok) {
        onNotify('info', coreRunning ? '已删除规则并重载生效' : '已删除该规则');
      }
    } finally {
      setSaving(false);
    }
  };

  const actionPill = (act: CustomRuleAction) => {
    if (act === 'PROXY') {
      return {
        label: '强制代理',
        cls: 'bg-[#10a37f]/12 text-[#10a37f]',
      };
    }
    if (act === 'DIRECT') {
      return {
        label: '强制直连',
        cls: 'bg-neutral-100 text-neutral-600 dark:bg-white/[0.08] dark:text-neutral-300',
      };
    }
    return {
      label: '拦截',
      cls: 'bg-rose-500/10 text-rose-600 dark:text-rose-400',
    };
  };

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 px-6 py-6">
      {/* Mode Warning Banner when not in Rule mode */}
      {mode !== 'rule' && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-700 dark:text-amber-300">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              当前处于「{mode === 'global' ? '全局模式' : '直连模式'}」，自定义分流规则仅在「规则模式」下生效。
            </span>
          </div>
          <button
            type="button"
            onClick={() => void onSetMode('rule')}
            className="shrink-0 rounded-lg bg-amber-600 px-3 py-1.5 text-[11px] font-medium text-white transition hover:bg-amber-700"
          >
            切回规则模式
          </button>
        </div>
      )}

      {/* Add Rule Form */}
      <section className="rounded-2xl border border-neutral-200/90 bg-white p-5 dark:border-white/[0.08] dark:bg-[#1d1d21]">
        <div className="mb-1 flex items-center justify-between">
          <div className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
            添加自定义分流规则
          </div>
          {saving && (
            <span className="text-[11px] text-neutral-400">正在重载内核生效...</span>
          )}
        </div>
        <p className="mb-3.5 text-[11px] text-neutral-400">
          自定义规则优先级最高，Mihomo 与 sing-box 双内核均自动生效（自动识别大小写、去除 *. 前缀及 IP/网段）。
        </p>

        <form onSubmit={handleAdd} className="flex flex-wrap gap-2">
          <select
            value={type}
            onChange={(e) => setType(e.target.value as CustomRuleType)}
            className="rounded-xl border border-neutral-200 bg-neutral-50 px-2.5 py-2 text-xs text-neutral-800 outline-none dark:border-white/[0.08] dark:bg-[#131316] dark:text-neutral-100"
          >
            <option value="DOMAIN-SUFFIX">域名后缀</option>
            <option value="DOMAIN-KEYWORD">关键词</option>
            <option value="DOMAIN">精确域名</option>
            <option value="IP-CIDR">IP / 网段</option>
          </select>

          <input
            type="text"
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            placeholder={
              type === 'IP-CIDR'
                ? '例如：1.2.3.4 或 10.0.0.0/8'
                : '例如：example.com 或 internal.company'
            }
            className="min-w-[180px] flex-1 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 font-mono text-xs text-neutral-900 outline-none focus:border-neutral-400 focus:bg-white dark:border-white/[0.08] dark:bg-[#131316] dark:text-neutral-100"
          />

          <select
            value={action}
            onChange={(e) => setAction(e.target.value as CustomRuleAction)}
            className="rounded-xl border border-neutral-200 bg-neutral-50 px-2.5 py-2 text-xs text-neutral-800 outline-none dark:border-white/[0.08] dark:bg-[#131316] dark:text-neutral-100"
          >
            <option value="PROXY">强制走代理</option>
            <option value="DIRECT">强制直连</option>
            <option value="REJECT">拦截</option>
          </select>

          <button
            type="submit"
            disabled={!pattern.trim() || saving}
            className="inline-flex items-center gap-1 rounded-xl bg-neutral-900 px-4 py-2 text-xs font-medium text-white transition hover:bg-neutral-800 disabled:opacity-45 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
          >
            <Plus className="h-3.5 w-3.5" />
            添加
          </button>
        </form>

        {/* Quick Presets */}
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-neutral-400">快捷预设：</span>
          {PRESETS.map((p) => (
            <button
              key={p.pattern}
              type="button"
              disabled={saving}
              onClick={() => void handleAddPreset(p)}
              className="rounded-full border border-neutral-200/80 bg-neutral-50 px-2.5 py-0.5 text-[11px] text-neutral-600 transition hover:bg-neutral-100 disabled:opacity-45 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-neutral-300 dark:hover:bg-white/[0.08]"
            >
              + {p.label}
            </button>
          ))}
        </div>
      </section>

      {/* Rules List */}
      <section className="overflow-hidden rounded-2xl border border-neutral-200/90 bg-white dark:border-white/[0.08] dark:bg-[#1d1d21]">
        {rules.length === 0 ? (
          <div className="p-10 text-center text-xs text-neutral-400">
            暂未添加自定义规则（Antigravity 与 Codex 专属规则已由「AI 连接优化」自动内置）
          </div>
        ) : (
          <div className="divide-y divide-neutral-100 dark:divide-white/[0.06]">
            {rules.map((r) => {
              const badge = actionPill(r.action);
              return (
                <div
                  key={r.id}
                  className={`flex items-center justify-between gap-3 px-4 py-3 text-xs ${
                    r.enabled ? '' : 'opacity-50'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className={`shrink-0 rounded-md px-2 py-0.5 text-[10px] font-medium ${badge.cls}`}>
                      {badge.label}
                    </span>
                    <span className="truncate font-mono text-neutral-900 dark:text-neutral-100">
                      {r.pattern}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-neutral-400">
                      {r.type}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      role="switch"
                      aria-checked={r.enabled}
                      disabled={saving}
                      onClick={() => void handleToggle(r.id)}
                      className={`relative inline-flex h-4.5 w-8 items-center rounded-full transition-colors disabled:opacity-50 ${
                        r.enabled ? 'bg-neutral-900 dark:bg-neutral-100' : 'bg-neutral-200 dark:bg-white/15'
                      }`}
                    >
                      <span
                        className={`inline-block h-3 w-3 transform rounded-full shadow transition-transform ${
                          r.enabled
                            ? 'translate-x-4 bg-white dark:bg-neutral-950'
                            : 'translate-x-0.5 bg-white dark:bg-neutral-300'
                        }`}
                      />
                    </button>
                    <button
                      disabled={saving}
                      onClick={() => void handleDelete(r.id)}
                      title="删除规则"
                      className="flex h-7 w-7 items-center justify-center rounded-lg text-neutral-400 transition hover:bg-rose-500/10 hover:text-rose-500 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
