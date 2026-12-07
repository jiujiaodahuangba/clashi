import path from 'node:path';
import { app, Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron';
import type { ProxyMode, RuntimeState } from '../shared/types';

export interface TrayFavoriteItem {
  name: string;
  delay?: number;
}

export interface TrayActions {
  onShowWindow: () => void;
  onToggleConnect: () => void;
  onToggleSystemProxy: (enable: boolean) => void;
  onToggleTun: (enable: boolean) => void;
  onSetMode: (mode: ProxyMode) => void;
  onSelectFavorite: (nodeName: string) => void;
  onQuit: () => void;
}

export class TrayManager {
  private tray: Tray | null = null;
  private actions: TrayActions;

  constructor(actions: TrayActions) {
    this.actions = actions;
  }

  private loadMenuBarImage(active: boolean): Electron.NativeImage {
    const filename = active ? 'tray-active.png' : 'tray-iconTemplate.png';
    const iconPath = path.join(app.getAppPath(), 'build', filename);
    const img = nativeImage.createFromPath(iconPath);
    if (!active && !img.isEmpty()) {
      // 未连接时使用 macOS 原生 Template Image，自动随深浅壁纸反色
      img.setTemplateImage(true);
    }
    return img;
  }

  init(initialState: RuntimeState, favorites: TrayFavoriteItem[] = []): void {
    const icon = this.loadMenuBarImage(initialState.connected);
    this.tray = new Tray(icon);
    this.tray.setToolTip('Clashi - 未连接');
    this.update(initialState, favorites);
  }

  update(state: RuntimeState, favorites: TrayFavoriteItem[] = []): void {
    if (!this.tray) return;

    const icon = this.loadMenuBarImage(state.connected);
    if (!icon.isEmpty()) {
      this.tray.setImage(icon);
    }

    const modeLabel =
      state.mode === 'rule' ? '规则' : state.mode === 'global' ? '全局' : '直连';
    const coreLabel = state.coreType === 'singbox' ? 'sing-box' : 'Mihomo';
    const nodeText = state.activeNode?.resolvedName
      ? ` | ${state.activeNode.resolvedName}`
      : '';
    this.tray.setToolTip(
      state.connected
        ? `Clashi (${coreLabel}) - 已连接 (${modeLabel}${nodeText})`
        : `Clashi (${coreLabel}) - 未连接`
    );

    const template: MenuItemConstructorOptions[] = [
      {
        label: '打开 Clashi 主界面',
        click: () => this.actions.onShowWindow(),
      },
    ];

    if (state.connected && state.activeNode) {
      template.push({
        label: `当前节点：${state.activeNode.resolvedName}`,
        enabled: false,
      });
    }
    if (state.connected && state.aiOptimize && state.aiNode) {
      template.push({
        label: `AI 专用：${state.aiNode}`,
        enabled: false,
      });
    }

    template.push(
      { type: 'separator' },
      {
        label: state.connected ? '断开全部代理' : '一键开启代理',
        click: () => this.actions.onToggleConnect(),
      },
      {
        label: '系统代理 (System Proxy)',
        type: 'checkbox',
        checked: state.systemProxyEnabled,
        click: () => this.actions.onToggleSystemProxy(!state.systemProxyEnabled),
      },
      {
        label: state.tunAuthorized ? 'TUN 虚拟网卡 (utun)' : 'TUN 虚拟网卡 (首次需授权)',
        type: 'checkbox',
        checked: state.tunActive,
        click: () => this.actions.onToggleTun(!state.tunActive),
      }
    );

    if (state.connected && favorites.length > 0) {
      const currentSelected = state.activeNode?.selectedName;
      const currentResolved = state.activeNode?.resolvedName;
      template.push({
        label: `切换收藏节点 (${favorites.length})`,
        submenu: favorites.slice(0, 12).map((fav) => {
          const delaySuffix =
            fav.delay !== undefined && fav.delay > 0 ? `  (${fav.delay} ms)` : '';
          return {
            label: `${fav.name}${delaySuffix}`,
            type: 'radio' as const,
            checked: fav.name === currentSelected || fav.name === currentResolved,
            click: () => this.actions.onSelectFavorite(fav.name),
          };
        }),
      });
    }

    template.push(
      { type: 'separator' },
      {
        label: '规则模式 (Rule)',
        type: 'radio',
        checked: state.mode === 'rule',
        click: () => this.actions.onSetMode('rule'),
      },
      {
        label: '全局模式 (Global)',
        type: 'radio',
        checked: state.mode === 'global',
        click: () => this.actions.onSetMode('global'),
      },
      {
        label: '直连模式 (Direct)',
        type: 'radio',
        checked: state.mode === 'direct',
        click: () => this.actions.onSetMode('direct'),
      },
      { type: 'separator' },
      {
        label: '退出 Clashi',
        accelerator: 'Command+Q',
        click: () => this.actions.onQuit(),
      }
    );

    const menu = Menu.buildFromTemplate(template);
    this.tray.setContextMenu(menu);
  }

  destroy(): void {
    this.tray?.destroy();
    this.tray = null;
  }
}
