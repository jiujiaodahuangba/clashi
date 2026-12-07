import React from 'react';
import { AlertCircle, Check, Info } from 'lucide-react';

export interface ToastMessage {
  id: number;
  type: 'success' | 'error' | 'info';
  text: string;
}

interface ToastProps {
  toast: ToastMessage | null;
}

export const Toast: React.FC<ToastProps> = ({ toast }) => {
  if (!toast) return null;

  const iconCls =
    toast.type === 'success'
      ? 'text-[#10a37f]'
      : toast.type === 'error'
        ? 'text-rose-500'
        : 'text-neutral-500 dark:text-neutral-400';

  const Icon =
    toast.type === 'success' ? Check : toast.type === 'error' ? AlertCircle : Info;

  return (
    <div className="pointer-events-none fixed right-5 bottom-5 z-50 max-w-sm">
      <div className="flex items-center gap-2 rounded-xl border border-neutral-200 bg-white px-3.5 py-2.5 text-xs font-medium text-neutral-800 shadow-lg dark:border-white/[0.1] dark:bg-[#222226] dark:text-neutral-100">
        <Icon className={`h-3.5 w-3.5 shrink-0 ${iconCls}`} />
        <span className="leading-snug">{toast.text}</span>
      </div>
    </div>
  );
};
