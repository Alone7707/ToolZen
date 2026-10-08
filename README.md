# ToolZen

ToolZen 是基于 Electron、Vue 3、TypeScript、Node.js 和 SQLite 构建的桌面效率工具，提供本地应用搜索、快捷入口、插件商店、独立插件窗口、数据同步和后台管理能力。

## 项目结构

```text
desktop-client/       Electron 桌面客户端
server/               Express API 服务与统一前端项目
plugin-template/      Vue 3 空白插件模板
plugin-api-example/   ToolZen 插件 API 示例
docs/                 项目内开发与部署文档
scripts/              构建、发布与维护脚本
```

## 本地开发

```bash
pnpm install
pnpm dev
pnpm dev:server
pnpm admin:dev
```

服务端默认地址：`http://localhost:3000`。桌面端开发环境默认连接 `http://localhost:15192`，打包版默认连接 `https://api.toolzen.top`，可通过 `TOOLZEN_API_BASE_URL` 覆盖。

开发端口刻意选在 15000 以上：Windows 的动态端口范围（受 `MaxUserPort` 影响）里会被 Hyper-V/winnat 按块预留，落在其中的端口绑定时报 `EACCES: permission denied` 而不是「已被占用」，且预留范围每次重启还会漂移。用 `netsh interface ipv4 show excludedportrange protocol=tcp` 可以复查当前被预留的区间。

官网与后台在 `server/admin-frontend/` 中共用一个 Vue SPA：`/`、`/plugins`、`/download` 为官网，`/admin` 为后台，数据统一通过 API 获取。前后端分开部署时设置 `VITE_API_BASE_URL`。

## 数据库

服务端使用 SQLite，默认数据库为 `<DATA_DIR>/toolzen.db`。

```text
DB_SQLITE_FILE=
DATA_DIR=
```

## 构建

```bash
pnpm build
pnpm package
```

`pnpm build` 构建桌面端、API 服务和统一前端。只部署 API 时只需构建 `server`，前端产物由统一前端站点部署。

桌面端安装包名称：

```text
ToolZen-Setup-<version>-<arch>.exe
ToolZen-<version>-<arch>.dmg
ToolZen-<version>-<arch>.AppImage
ToolZen-<version>-<arch>.deb
```

## Linux 安装

官网 Linux 标签页给的是 **`.deb` 安装包**（AppImage 也随 Release 一起产出，但不在官网主推）。

```bash
sudo dpkg -i ToolZen-<version>-amd64.deb
# 依赖没装全时补一下
sudo apt-get install -f
```

装完在应用菜单里能找到（图标、`.desktop` 项与 `StartupWMClass` 关联都由包自动登记），
`sudo apt remove toolzen` 卸载。

也可以直接装 GitHub Release 页上挂着的 `.AppImage`（免安装，`chmod +x` 后直接运行）：

```bash
chmod +x ToolZen-<version>-x86_64.AppImage
./ToolZen-<version>-x86_64.AppImage
```

> **Linux 的自动更新是「下载 + 手动装」，不是原地升级。**
>
> deb 装到 `/opt`，替换文件要提权，没法像 AppImage 那样把正在运行的自己换掉。所以客户端
> 在 Linux 上走的是「下载安装包 → 交给系统安装器打开」这条路（见
> `launchApplicationInstaller`），用户要确认一次并输入密码。
>
> 官网那一个下载位只可能给**一个**文件：服务端对「一个平台 + 一个架构」只保留一条最新发布记录
> （`app_releases` 上 `(platform, arch) WHERE is_latest = 1` 是唯一索引），下载页也按
> `平台:架构` 建索引、只渲染一个按钮。**所以 deb 与 AppImage 不能同时在官网上并列。**
> 当前选择是把 Linux 的最新版本指到 `.deb`，AppImage 作为 Release 上的备选。
>
> ⚠️ 由此带来一个已知的粗糙处：如果用户装的是 AppImage、而官网最新版是 deb，
> 自动更新会推给他一个 deb 包——**装下去会变成两份安装**。别混用两种形态。

Ubuntu 上跑 AppImage 常遇到的两个问题（deb 不受影响）：

- 缺 FUSE 2：Ubuntu 22.04 装 `sudo apt install libfuse2`，24.04 装 `libfuse2t64`；
- 24.04 的 AppArmor 会限制非特权用户命名空间，报 `SUID sandbox helper binary` 时
  用 `--no-sandbox` 临时绕过（deb 包不受影响：它装的是 `/opt` 下的完整安装，
  且安装脚本会按内核是否支持 user namespace 自动决定 `chrome-sandbox` 的权限位）。

## Linux 上为什么默认走 X11（XWayland）

GNOME 从 Ubuntu 22.04 起默认就是 **Wayland**，而 Wayland 出于安全设计**禁止客户端读全局光标位置、
也禁止客户端自己移动窗口**。Electron 的类型定义把这些限制写得很直白：

| API | Wayland 上的行为 |
| --- | --- |
| `screen.getCursorScreenPoint()` | 不支持（读不到全局光标） |
| `win.setPosition()` | 不支持 |
| `win.setBounds()` | 与 `setSize` / `setPosition` 同限制 |
| `win.getBounds()` | 恒返回 `{ x: 0, y: 0, ... }` |
| `win.showInactive()` | 不支持 |

而这个应用的悬浮球、悬浮图片、区域选区覆盖层、独立窗口定位**全都建立在「读光标 + 移窗口」之上**。
在 Wayland 上表现为：悬浮球看得见、点得动，**就是拖不走**（位移恒为 0，永远越不过 4px 的拖动阈值，
于是每次拖动都被判成单击）。区域选区、悬浮图片拖拽同理。

所以客户端在 Linux 上会**自动追加 `--ozone-platform=x11`**，退回 XWayland——那条路径下上述 API 都正常。
判定见 `resolveOzonePlatform()`：只在「Linux + `DISPLAY` 有值（说明有 X 服务）+ 用户没在命令行显式指定过」
时才切。纯 Wayland（没装 XWayland）不切，因为切过去连窗口都建不出来。

想手动控制：

```bash
# 显式指定（客户端就不再插手）
ToolZen --ozone-platform=wayland

# 或者用逃生舱环境变量
TOOLZEN_OZONE_PLATFORM=wayland toolzen
```

代价说明：走 XWayland 会失去原生 Wayland 的一部分合成优势，分数缩放下可能略微发虚。
但这个应用的交互模型依赖程序化窗口定位，X11 是唯一能完整工作的选择。

## Docker

```bash
docker compose up -d
```

`./data` 目录保存数据库、插件包和备份，部署时必须持久化。

## 插件开发

插件使用 Vue 3 + Vite 开发，构建后的 `dist` 目录用于客户端调试和开发者后台上传。

开发文档：[https://docs.toolzen.top/](https://docs.toolzen.top/)
