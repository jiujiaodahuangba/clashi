import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { writeFileAtomically } from './atomic-file';
import type { AppSettings, ProfileInfo } from '../shared/types';

export interface PersistedData {
  settings: AppSettings;
  profiles: ProfileInfo[];
  activeProfileId: string | null;
}

export const DEFAULT_SETTINGS: AppSettings = {
  coreType: 'mihomo',
  mixedPort: 7897,
  controllerPort: 9097,
  allowLan: false,
  mode: 'rule',
  autoLaunch: false,
  minimizeToTray: true,
  theme: 'system',
  customCorePath: '',
  customSingboxPath: '',
  delayTestUrl: 'http://www.gstatic.com/generate_204',
  preferredGroup: '',
  systemProxy: true,
  tunEnabled: false,
  aiOptimize: true,
  aiNode: '',
  autoConnect: true,
  autoFailover: true,
  favoriteNodes: [],
  groupOrder: [],
  nodeSortMode: 'default',
  customRules: [],
  autoUpdateHours: 24,
};

function readStore(filePath: string): PersistedData | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<PersistedData> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (parsed.settings && (typeof parsed.settings !== 'object' || Array.isArray(parsed.settings))) return null;
    return {
      settings: { ...DEFAULT_SETTINGS, ...parsed.settings },
      profiles: Array.isArray(parsed.profiles)
        ? parsed.profiles.filter((p) => p && typeof p.id === 'string' && typeof p.filePath === 'string')
        : [],
      activeProfileId: typeof parsed.activeProfileId === 'string' ? parsed.activeProfileId : null,
    };
  } catch {
    return null;
  }
}

export class AppStore {
  private data: PersistedData = {
    settings: { ...DEFAULT_SETTINGS },
    profiles: [],
    activeProfileId: null,
  };
  private loaded = false;

  get userDataDir(): string {
    return app.getPath('userData');
  }

  get profilesDir(): string {
    const dir = path.join(this.userDataDir, 'profiles');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  get coreDir(): string {
    const dir = path.join(this.userDataDir, 'core');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  get mihomoHomeDir(): string {
    const dir = path.join(this.userDataDir, 'mihomo-home');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  get runtimeConfigPath(): string {
    return path.join(this.userDataDir, 'runtime.yaml');
  }

  get singboxConfigPath(): string {
    return path.join(this.userDataDir, 'runtime-singbox.json');
  }

  private get storePath(): string {
    return path.join(this.userDataDir, 'clashi-store.json');
  }

  load(): PersistedData {
    if (this.loaded) return this.data;
    this.data = readStore(this.storePath) ?? readStore(`${this.storePath}.bak`) ?? this.data;

    // Filter out profiles whose files no longer exist
    this.data.profiles = this.data.profiles.filter((p) => fs.existsSync(p.filePath));
    if (
      this.data.activeProfileId &&
      !this.data.profiles.some((p) => p.id === this.data.activeProfileId)
    ) {
      this.data.activeProfileId = this.data.profiles[0]?.id ?? null;
    }

    this.loaded = true;
    return this.data;
  }

  private commit(data: PersistedData): void {
    fs.mkdirSync(this.userDataDir, { recursive: true });
    const previous = readStore(this.storePath);
    const backupPath = `${this.storePath}.bak`;
    if (previous || !fs.existsSync(backupPath)) {
      writeFileAtomically(backupPath, JSON.stringify(previous ?? data, null, 2));
    }
    writeFileAtomically(this.storePath, JSON.stringify(data, null, 2));
    this.data = data;
  }

  getSettings(): AppSettings {
    return { ...this.load().settings };
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const current = this.load();
    const settings = { ...current.settings, ...patch };
    this.commit({ ...current, settings });
    return { ...settings };
  }

  getProfiles(): ProfileInfo[] {
    return [...this.load().profiles];
  }

  getActiveProfileId(): string | null {
    return this.load().activeProfileId;
  }

  getActiveProfile(): ProfileInfo | null {
    const d = this.load();
    if (!d.activeProfileId) return null;
    return d.profiles.find((p) => p.id === d.activeProfileId) ?? null;
  }

  setActiveProfileId(id: string | null): void {
    this.commit({ ...this.load(), activeProfileId: id });
  }

  upsertProfile(profile: ProfileInfo): void {
    const d = this.load();
    const profiles = [...d.profiles];
    const idx = profiles.findIndex((p) => p.id === profile.id);
    if (idx >= 0) {
      profiles[idx] = profile;
    } else {
      profiles.unshift(profile);
    }
    this.commit({ ...d, profiles, activeProfileId: d.activeProfileId ?? profile.id });
  }

  removeProfile(id: string): ProfileInfo | null {
    const d = this.load();
    const profiles = [...d.profiles];
    const idx = profiles.findIndex((p) => p.id === id);
    if (idx < 0) return null;
    const [removed] = profiles.splice(idx, 1);
    const activeProfileId = d.activeProfileId === id ? profiles[0]?.id ?? null : d.activeProfileId;
    this.commit({ ...d, profiles, activeProfileId });
    return removed;
  }
}

export const store = new AppStore();
