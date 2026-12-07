import fs from 'node:fs';
import path from 'node:path';
import { getSystemHostsPath } from './singbox-converter';

/**
 * Produces a canonical fingerprint of active (non-comment) entries in a hosts file
 * so comment edits or duplicate OS file-watch events never cause spurious reloads.
 */
export function computeHostsFingerprint(hostsPath: string): string {
  try {
    if (!fs.existsSync(hostsPath)) return '';
    const raw = fs.readFileSync(hostsPath, 'utf-8');
    const lines: string[] = [];
    for (const rawLine of raw.split(/\r?\n/)) {
      const cleaned = rawLine.replace(/#.*$/, '').trim().replace(/\s+/g, ' ').toLowerCase();
      if (cleaned) lines.push(cleaned);
    }
    return lines.join('\n');
  } catch {
    return '';
  }
}

export class HostsWatcher {
  private watcher: fs.FSWatcher | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private lastFingerprint = '';
  private readonly hostsPath: string;
  private readonly debounceMs: number;
  private readonly onChange: () => void;

  constructor(options: {
    hostsPath?: string;
    debounceMs?: number;
    onChange: () => void;
  }) {
    this.hostsPath = options.hostsPath || getSystemHostsPath();
    this.debounceMs = options.debounceMs ?? 1500;
    this.onChange = options.onChange;
  }

  start(): void {
    if (this.watcher) return;
    const dir = path.dirname(this.hostsPath);
    const targetName = path.basename(this.hostsPath).toLowerCase();
    if (!fs.existsSync(dir)) return;

    this.lastFingerprint = computeHostsFingerprint(this.hostsPath);

    try {
      // Watch the parent directory (e.g., System32\drivers\etc) instead of the file directly,
      // because editors / SwitchHosts often save hosts via atomic rename which breaks file watchers.
      this.watcher = fs.watch(dir, { persistent: false }, (_eventType, filename) => {
        if (filename && String(filename).toLowerCase() !== targetName) return;
        this.scheduleCheck();
      });
      this.watcher.on('error', () => {
        this.stop();
      });
    } catch {
      this.watcher = null;
    }
  }

  private scheduleCheck(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      const next = computeHostsFingerprint(this.hostsPath);
      if (next !== this.lastFingerprint) {
        this.lastFingerprint = next;
        this.onChange();
      }
    }, this.debounceMs);
  }

  stop(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // ignore
      }
      this.watcher = null;
    }
  }
}
