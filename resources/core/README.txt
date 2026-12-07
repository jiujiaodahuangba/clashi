本目录用于存放打包内置的 macOS 代理内核与地理规则数据：
- mihomo（macOS arm64 / amd64 可执行文件）
- sing-box（macOS arm64 / amd64 可执行文件）
- Country.mmdb
- geoip-cn.srs / geoip-private.srs / geoip-telegram.srs / geosite-cn.srs

运行 `npm run download:core`（或指定 `--arch=arm64` / `--arch=x64`）会自动下载并校验上述文件。
