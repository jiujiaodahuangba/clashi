# Clashi for macOS

简洁、稳定的 **macOS 专属双内核代理客户端**（支持 Apple Silicon `arm64` 与 Intel `x64`），基于 **Electron + React + TypeScript + Tailwind CSS** 构建，内置 **Mihomo** 与 **sing-box** 双内核，并针对 **Codex / Antigravity / OpenAI / Gemini** 等 AI 开发工具做了专项连接优化。

---

## 核心特性

- **双内核一键切换**：内置 Mihomo（Clash.Meta）与 sing-box，自动将 Clash 订阅转换为 sing-box 配置，支持 Shadowsocks、VMess、VLESS、Trojan、Hysteria2、TUIC、AnyTLS、SOCKS5、HTTP 等常见协议。
- **macOS 原生系统代理（`networksetup`）**：自动识别活跃网络服务（Wi-Fi / 以太网 / USB 网卡），带事务恢复日志（`system-proxy-recovery.json`），退出或崩溃重启时精确还原原系统代理配置。
- **轻量首次授权 TUN（`utun`）**：
  - 主程序始终以**普通用户权限**运行，不重启 App、不破坏应用签名；
  - 首次开启 TUN 时仅弹出一次 macOS 管理员密码/Touch ID 授权框，将内核与受控脚本安装至 root 只读目录 `/Library/Application Support/Clashi/`；
  - 授权后开关 TUN、切换双内核、开机自启 TUN 全部**免密静默生效**，并可在「设置」中一键撤销授权并彻底清理。
- **Codex / Antigravity 专项优化**：独立 `AI 专用` 策略组、切节点不中断 AI SSE/WebSocket 长连接、仅针对 AI 域名拦截 QUIC (UDP 443)。
- **macOS 原生桌面体验**：`hiddenInset` 原生红绿灯标题栏、自适应深浅壁纸的 Retina 菜单栏 Template 图标、休眠唤醒自动恢复、`/etc/hosts` 变更热重载。

---

## 通过 GitHub Actions 自动打包（推荐）

本仓库已内置 [`.github/workflows/build-mac.yml`](.github/workflows/build-mac.yml)，无需本地 Mac 即可在云端自动编译、下载对应架构内核并产出 `.dmg` 与 `.zip` 安装包：

1. 将本目录推送到你的 GitHub 仓库（默认分支 `main`）；
2. 打开 GitHub 仓库的 **Actions -> Build Clashi for macOS -> Run workflow**，选择架构（`all` / `arm64` / `x64`）即可构建；
3. 构建完成后在本次运行页面的 **Artifacts** 中下载 `clashi-mac-arm64`（M1/M2/M3/M4）或 `clashi-mac-x64`（Intel Mac）；
4. 如需发布正式 Release，只需推送 `v*` 标签（例如 `git tag v1.5.12 && git push origin v1.5.12`）。

> 若未来配置 Apple 开发者证书自动签名，只需在 GitHub 仓库 **Settings -> Secrets** 中添加 `CSC_LINK`（base64 编码的 `.p12`）和 `CSC_KEY_PASSWORD` 即可自动启用。

---

## 在 Mac 上首次安装与运行

将 `.dmg` 中的 **Clashi.app** 拖入「应用程序（Applications）」文件夹。

如果安装包是通过免证书 CI 构建的，macOS Gatekeeper 首次打开可能会提示「已损坏」或「无法验证开发者」。在 Mac「终端」执行一次以下命令即可放行：

```bash
xattr -cr /Applications/Clashi.app
```

---

## 本地开发与校验命令

```bash
npm install
npm run generate:icons
npm run typecheck
npm test
npm run build
```

在 macOS 上本地下载对应架构内核并打包：

```bash
# 下载当前芯片架构的 mihomo、sing-box 与地理规则数据
npm run download:core

# 打包 Apple Silicon 或 Intel 安装包
npm run dist:mac:arm64
npm run dist:mac:x64
```

---

## 数据与权限目录

| 路径 | 说明 |
| --- | --- |
| `~/Library/Application Support/Clashi/` | 应用设置、订阅配置、内核缓存与系统代理恢复日志 |
| `/Library/Application Support/Clashi/` | TUN 首次授权后创建的 root 受控内核目录（撤销授权即自动删除） |
| `/etc/sudoers.d/clashi-tun` | 精确限定 `tun-ctl.sh` 的免密白名单（撤销授权即自动删除） |

---

## 许可证

MIT
