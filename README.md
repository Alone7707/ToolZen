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

使用与桌面端打包 CI 一致的 Node.js 22（至少 22.13）与 pnpm 11.13.1。使用 nvm 时可在仓库根目录执行 `nvm use`。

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
# 首次安装与后续升级都用这条：apt 会比较版本并补齐依赖
sudo apt install ./ToolZen-<version>-amd64.deb
```

装完在应用菜单里能找到（图标、`.desktop` 项与 `StartupWMClass` 关联都由包自动登记），
`sudo apt remove toolzen` 卸载。

也可以直接装 GitHub Release 页上挂着的 `.AppImage`（免安装，`chmod +x` 后直接运行）：

```bash
chmod +x ToolZen-<version>-x86_64.AppImage
./ToolZen-<version>-x86_64.AppImage
```

> **Linux 的自动更新是「下载 + 提权装」，不是原地升级。**
>
> deb 装到 `/opt`，替换文件要提权，没法像 AppImage 那样把正在运行的自己换掉。所以客户端
> 在 Linux 上走的是「下载安装包 → 提权安装」这条路（见 `installDebPackage`）：用 `pkexec`
> 调 `apt-get install`，用户确认一次并输入密码（polkit 原生弹窗，GNOME 下由 gnome-shell 提供）。
>
> 早先这里是把 `.deb` 交给系统默认安装器（`shell.openPath`），Ubuntu 上会落到 App Center，
> 而它有下面那两个改不掉的问题，于是那条路已经被换掉。没有 `pkexec` 的精简桌面才退回旧路径。
>
> 官网那一个下载位只可能给**一个**文件：服务端对「一个平台 + 一个架构」只保留一条最新发布记录
> （`app_releases` 上 `(platform, arch) WHERE is_latest = 1` 是唯一索引），下载页也按
> `平台:架构` 建索引、只渲染一个按钮。**所以 deb 与 AppImage 不能同时在官网上并列。**
> 当前选择是把 Linux 的最新版本指到 `.deb`，AppImage 作为 Release 上的备选。
>
> ⚠️ 由此带来一个已知的粗糙处：如果用户装的是 AppImage、而官网最新版是 deb，
> 自动更新会推给他一个 deb 包。以前那条路多半装不上，现在这条**真能装成功**，于是
> `/opt` 下会多出一份、同时存在两个 ToolZen。所以 `launchApplicationInstaller` 检测到
> `APPIMAGE` 环境变量时会直接报错并给出命令行，不悄悄装第二份。别混用两种形态。

### Ubuntu「应用中心」打开 .deb 时的两个已知现象

App Center（snap `snap-store`）的本地 deb 页面有两个**它自己的**问题，与本项目的打包无关。
这也是客户端不再把 `.deb` 交给它的原因：

1. **中文描述显示成一串 `?????`**。App Center 通过 PackageKit 的 `GetDetailsLocal` 取包信息，
   而 canonical 的 `packagekit.dart` 没有给事务带上 `locale` 提示，packagekitd 就按 `C` locale
   处理控制文件，转换不过去的字符被逐个替换成 `?`。本机复现过：同一个 `.deb`，事务带
   `locale=zh_CN.UTF-8` 取回的是正常中文，不带就是 `?`——`.deb` 里的 `Description` 本身是
   合法 UTF-8（`apt-cache show` 显示正常，它不走这条路径）。上游：ubuntu/app-center#1923、#120；
   根因：canonical/packagekit.dart#30。
2. **装过旧版时按钮是灰的「已安装」，装不了新版**。App Center 的本地 deb 页面只按**包名**
   判断是否已安装（`local_deb_model.dart` 里 `isInstalled` 只看 `info == installed`，
   完全不比版本号），所以 0.0.34 的包在装着 0.0.33 的机器上照样显示「已安装」。
   上游：ubuntu/app-center#2190，修复 PR #2217 尚未合入。

顺带一提，那一页的「下载大小 331.20 MB」其实是 `Installed-Size`（App Center 把
PackageKit 的 `size` 当成了下载大小），「属于 Unknown」是因为 `Section: default`
映射不到任何分类。

客户端现在绕开了它，但**手动装的时候仍然别双击 `.deb`**（那还是会把 App Center 叫起来），
走命令行：

```bash
sudo apt install ./ToolZen-<version>-amd64.deb
```

`apt` 自己会正确比较版本并升级（0.0.33 → 0.0.34 已实测）；`sudo dpkg -i` 也可以，
依赖没装全时补一句 `sudo apt-get install -f`。

### 为什么 Linux 图标必须是 `build/icons/` 这个多尺寸目录

不能把 `build.linux.icon` 指回 `build/icon.png`（单张 1024×1024）。electron-builder 对
「单个 `.png` + `set` 格式」的处理是**原样返回**（`iconConverter` 里
`resolved.endsWith(outExt)` 那条早退分支），于是 deb 只会把图标装进
`/usr/share/icons/hicolor/1024x1024/apps/toolzen.png` 这一个位置。而 Ubuntu 的 hicolor
`index.theme` 里 `Directories=` 只登记到 `512x512`（另有 `512x512@2`、`scalable`、
`symbolic`），**没有 `1024x1024`**；图标主题不会去查未登记的目录，`Icon=toolzen` 就查不到，
应用菜单和任务栏只能退回那个通用的「齿轮」占位图标（Yaru 的 `application-x-executable`）。
指向 `build/icons/` 后，`FpmTarget` 会把每个 `NxN.png` 分别装进对应已登记的
`hicolor/NxN/apps/`，图标才真正可见——当前 16/22/24/32/36/48/64/72/96/128/192/256/512
全部命中登记表。AppImage 用的是同一份 `helper.icons`，一并受益。

Ubuntu 上跑 AppImage 常遇到的两个问题（deb 不受影响）：

- 缺 FUSE 2：Ubuntu 22.04 装 `sudo apt install libfuse2`，24.04 装 `libfuse2t64`；
- 24.04 的 AppArmor 会限制非特权用户命名空间，报 `SUID sandbox helper binary` 时
  用 `--no-sandbox` 临时绕过（deb 包不受影响：它装的是 `/opt` 下的完整安装，
  且安装脚本会按内核是否支持 user namespace 自动决定 `chrome-sandbox` 的权限位）。

## Linux 上为什么要重启到 X11（XWayland）

GNOME 从 Ubuntu 22.04 起默认就是 **Wayland**，而 Wayland 出于安全设计有两处硬限制，
这个应用的悬浮球全踩在上面：

| API / 行为 | Wayland 上的表现 |
| --- | --- |
| `setAlwaysOnTop()` | **完全无效**——Chromium 的 `WaylandToplevelWindow::SetZOrderLevel()` 是空操作 |
| `screen.getCursorScreenPoint()` | 不支持（读不到全局光标） |
| `win.setPosition()` | 不支持 |
| `win.setBounds()` | 与 `setSize` / `setPosition` 同限制 |
| `win.getBounds()` | 恒返回 `{ x: 0, y: 0, ... }` |
| `win.showInactive()` | 不支持 |

置顶那条的源码依据（Chromium `ui/ozone/platform/wayland/host/wayland_toplevel_window.cc`）：

```cpp
void WaylandToplevelWindow::SetZOrderLevel(ZOrderLevel order) {
  // TODO(crbug.com/374244479): Linux/Wayland doesn't support zorder level.
  z_order_ = order;   // 只存进成员变量，从不通知合成器
}
```

所以悬浮球在 Wayland 上**既不置顶也拖不动**：拖拽依赖「读光标 + `setBounds`」，
位移恒为 0，永远越不过 `FLOAT_BALL_DRAG_THRESHOLD`（4px），每次拖动都被判成单击。
悬浮图片、区域选区覆盖层、独立窗口定位同理。

### 为什么必须重启，而不能在 JS 里补开关

```ts
// ❌ 无效，且会弄坏应用：ozone 平台在 C++ 阶段就已选定，JS 里的 appendSwitch 来不及
app.commandLine.appendSwitch('ozone-platform', 'x11')
```

Electron 在 `ElectronMainDelegate::PreSandboxStartup()`（C++，**早于任何 JS**）就调用了
`ui::SetOzonePlatformForLinuxIfNeeded()` 和 `ui::OzonePlatform::PreSandboxStartup()`，
此时平台已经定死。实测（Electron 43.4.1 / Ubuntu 26.04）：

| 启动方式 | 浏览器进程真在 X11? | native window handle | `getCursorScreenPoint()` |
| --- | --- | --- | --- |
| JS `appendSwitch('ozone-platform','x11')` | ❌ 否 | `0x1`（假句柄） | `{ x: 0, y: 0 }` |
| 命令行 `--ozone-platform=x11` | ✅ 是 | `0x2200004` | `{ x: 904, y: 986 }` |
| `app.relaunch` 带该参数（当前做法） | ✅ 是 | `0x600004` | `{ x: 838, y: 808 }` |

第二行那种做法**更糟**：开关会被子进程继承，于是浏览器进程留在 Wayland、渲染进程跑到 X11，
两边对不上，**一个窗口都建不出来**（主窗体和悬浮球一起消失，只剩任务栏一个空图标）。

`ELECTRON_OZONE_PLATFORM_HINT` 这个环境变量在 Electron 43.4.1 里**不存在**（二进制里没有该字符串），
所以只有命令行参数这一条路。

### 当前实现

启动时（`app` ready 之前）由 `resolveOzoneRelaunch()` 判定，满足全部条件就
`app.relaunch({ execPath, args: [...原有参数, '--ozone-platform=x11'] })` 重新拉起自己：

- Linux + **打包版**（开发态重启会脱离 electron-vite，热重载失效）；
- **Wayland 会话**（`XDG_SESSION_TYPE=wayland`，缺失时看 `WAYLAND_DISPLAY`）；
- **有 `DISPLAY`**（说明装了 XWayland；纯 Wayland 上切过去连窗口都建不出来，比不置顶更糟）；
- 用户**没有**在命令行显式传过 `--ozone-platform`（传了就一律尊重）；
- **非烟测模式**——Electron 的 Linux relauncher 会把新进程的 stdout/stderr 接到 `/dev/null`
  （`relauncher_linux.cc` 里显式 `fds_to_remap`），而烟测靠读 stdout 里的状态行取结果。

AppImage 下用 `APPIMAGE` 环境变量而不是 `process.execPath`：后者指向临时挂载点
（`/tmp/.mount_ToolZenXXXX/...`），而 relauncher 是**等父进程退出后**才拉起新实例的，
那时挂载点已经没了，重启必然失败（与开机自启那条是同一个坑）。

代价：启动多一次进程重启（约 1 秒）。应用本来就是「启动即隐藏到托盘」，用户基本看不见。

## Linux 上为什么窗口不进任务栏要靠 `type: 'utility'`（不是 `toolbar`）

Windows 与 macOS 上，主窗体和悬浮球用 `skipTaskbar: true` 就能从任务栏消失；
**Linux 上这个选项是空操作**——Electron 的 `NativeWindowViews::SetSkipTaskbar()`
整个函数体都包在 `#if BUILDFLAG(IS_WIN)` 里，Linux 下调它什么都不做
（`electron.d.ts` 也把 `skipTaskbar` 标注为 `@platform darwin,win32`）。
于是同一个版本在 Windows / macOS 上一切正常，到了 Ubuntu 上主窗体和悬浮球就都冒在任务栏里。

X11 下真正决定任务栏去留的是 `_NET_WM_STATE_SKIP_TASKBAR`，而 Chromium 只在窗口
**不可激活**（即 `focusable: false`）时才会顺手打上这个状态。主窗体必须能聚焦
（否则搜索框收不到键盘），所以它拿不到这个状态，只能一直待在任务栏上。

解法是建窗时给一个能拿到 `_NET_WM_STATE_SKIP_TASKBAR` 的 `type`。
mutter 的 `meta_window_recalc_skip_features` 对 **TOOLBAR / UTILITY / DOCK / MENU 一视同仁**，
都强制 `skip_taskbar = TRUE`——单看「进不进任务栏」，`toolbar` 与 `utility` 没有区别。
区别在 `_NET_WM_ALLOWED_ACTIONS`：

| `type` | `_NET_WM_STATE` | `_NET_WM_ALLOWED_ACTIONS` 里有 `MOVE` 吗 | 原生拖动区（`-webkit-app-region: drag`） |
| --- | --- | --- | --- |
| `toolbar` | SKIP_PAGER, SKIP_TASKBAR | **没有**（只有 CHANGE_DESKTOP / ABOVE / BELOW） | **拖不动**，且不报任何错 |
| `utility` | SKIP_PAGER, SKIP_TASKBAR | **有**（MOVE / RESIZE / CLOSE 都在） | 正常 |

Chromium 的原生拖动区就是靠 `_NET_WM_MOVERESIZE` 走 `_NET_WM_ACTION_MOVE` 的，所以
`type: 'toolbar'` 会让主窗体标题栏**彻底拖不动**。XTest 实测（Ubuntu 26.04 / mutter，X11）：
同一份 `-webkit-app-region: drag` 页面，普通窗口按住拖 300px 从 `(100,100)` 走到 `(375,284)`，
换成 `toolbar` 则停在 `(700,100)` 纹丝不动；换成 `utility` 又能走（`(100,100) → (319,232)`）。
这就是「悬浮球能拖、主窗体不能拖」的根因：悬浮球走的是自己的 JS 拖动 + `setBounds`
（且它是 override-redirect，不受 WM 管辖），不经过这条 action。

`type` **不影响聚焦**：这两个类型都只在「窗口映射那一刻」不被自动聚焦
（`window_state_on_map` 里 `*takes_focus = FALSE`），应用随后显式 `focus()` 走的是
`meta_window_focus`，不受这条限制。实测 utility + `focusable: true` 反复 hide/show 之后
仍然 `isFocused` 为真、`document.hasFocus()` 为真，键盘输入照常进得去输入框。

判定见 `resolveTaskbarHiddenWindowType()`：**只在 Linux 上给 `'utility'`**。
Windows 上主窗体靠 `skipTaskbar` 就够，多给一个 `type` 会顺手打上 `WS_EX_TOOLWINDOW`、
把它从 Alt+Tab 里也摘掉——那是另一处行为变更，不该混在一起做。

顺带说明：GNOME 的 Alt+Tab（`altTab.js` 的 `getWindows()`）与 Ubuntu Dock 的图标
（`getInterestingWindows()`）过滤的都是 `skip_taskbar`，所以这个改动对两者同时生效。

**生效前提是应用真的跑在 X11 上。** `type` 是 X11 专属的窗口属性
（Electron 的 `SetWindowType` 在 `if (x11_util::IsX11())` 里），而 Wayland 的 xdg-toplevel
协议根本没有 skip-taskbar 这个概念。上一节那套「启动时重启到 X11」正好提供了这个前提，
所以两处是配套的：**先切到 X11，`type` 才谈得上生效**。

## Linux 上为什么拖动窗口的坐标不能用 `screen.getCursorScreenPoint()`

X11（XWayland）下主进程的 `screen.getCursorScreenPoint()` **会变陈旧**：指针确实动了，
它却一直返回上一次那个值。实测连续把指针移到 `900,400 → 1100,600 → 700,300 → 1300,800`，
读回来始终是第一次的 `(900,400)`。

拖动窗口正是靠它算位移的，于是主窗体和独立窗口**一动不动**。而悬浮球照样能拖——它的位移
是渲染层自己按指针事件算的，不经过这个缓存。症状因此很有迷惑性：看起来像「只有悬浮球能拖」。

解法是改用渲染层指针事件自带的 `screenX / screenY`，随事件逐帧送到主进程：

```ts
// useWindowDragSurface.ts
function readScreenPoint(event: PointerEvent): Electron.Point {
  return { x: Math.round(event.screenX), y: Math.round(event.screenY) }
}
```

实测这两个值精确可信：窗口在 `(474,176)` 时点在 `(993,200)`，视口内右移 10px 就是 `(1003,206)`。
它是 CSS 像素（DIP），与 Electron 的窗口坐标同一套单位，缩放屏上无需换算；项目里也没有任何
地方设过页面缩放（无 `setZoomFactor` / `setZoomLevel`）。

主进程侧对应 `resolveDragCursor(point)`：渲染层给了**真正的数字**就用它，否则（没给、
`NaN` / `Infinity`、或 IPC 传成字符串）才回落到系统读数，避免把窗口甩到屏幕外。
这条规则由 `runDragCursorSmoke()` 钉住。悬浮图片窗口的拖动/缩放走同一条路。

## Linux 上为什么全局快捷键要走 xdg-desktop-portal（而不是 `globalShortcut`）

**症状**：Ubuntu 上按 `Ctrl+Alt+Space` 呼不出主窗体，但主窗体已经在屏幕上时，同一个快捷键
**又能把它隐藏**。也就是「只能关、不能开」。

**根因**：Electron 的 `globalShortcut` 在 Linux 上就是 X11 的 `XGrabKey`，
而 **`XGrabKey` 只在该 X11 连接里有窗口持焦时才收得到按键**。这个应用偏偏是
「主窗体 `show:false` 隐藏 + 悬浮球 `focusable:false`」——没有任何窗口持焦，
于是按键根本进不来。而窗体可见时它自己持焦，所以「能关」。
注意 `globalShortcut.isRegistered()` 这时**照样返回 `true`**，从状态上完全看不出问题。

实测（Ubuntu 26.04 / GNOME 50 / mutter，`--ozone-platform=x11`）：

| 焦点在哪 | 快捷键 |
| --- | --- |
| 别的 X11 / XWayland 应用 | ✅ 生效 |
| GNOME 桌面、原生 Wayland 应用（`_NET_ACTIVE_WINDOW` 是 GNOME Shell） | ❌ 按键进不来 |

**为什么不能靠「切回原生 Wayland」绕开**：那样会同时丢掉悬浮球的置顶与拖动
（`setBounds`/`getCursorScreenPoint` 在 Wayland 下都是 no-op），等于把最初那批问题换回来。
所以必须留在 X11 后端，另找一条与焦点无关的注册路径。

**解法**：直接用 xdg-desktop-portal 的 `org.freedesktop.portal.GlobalShortcuts`。
它由合成器（GNOME Shell）实现，注册的是 **compositor 级**快捷键，**与 X11 焦点无关**。

两个必须踩准的点：

1. **必须在应用自己的进程里发起**。portal 靠调用方的 D-Bus 身份反查 app-id，
   裸 node 进程会被回 `org.freedesktop.portal.Error.NotAllowed: An app id is required`。
   开发态用 `electron` 二进制跑也一样拿不到 app-id，**只有装了 `.desktop` 的打包版才行**
   ——所以这条路径在开发态下测不出来，必须用打包产物验。
2. **Electron 内置的 portal 支持用不上**。它只在 **Wayland 后端**下走 portal；
   x11 后端下即使加 `--enable-features=GlobalShortcutsPortal` 也无效
   （实测 D-Bus 上 `GlobalShortcuts` 调用数为 0）。所以只能自己接一份。

接管范围刻意收得很窄：**只在「Linux + Wayland 会话 + x11 后端」**（正是被
`resolveOzoneRelaunch` 重启过的那种环境）。真正的 X11 会话下 `XGrabKey` 本来就正常，
原生 Wayland 后端下 Electron 自己已经走 portal，多接一份只会撞键位。
判定见 `shouldUsePortalShortcut()`，加速键转换见 `toPortalTrigger()`。

**失败一律回落** `globalShortcut`：最差只是回到「焦点在 X11 应用上才生效」，
而不是彻底没有快捷键。回落时不会覆盖 `shortcutRegistered`，面板上的状态仍然是对的。

### 这条路径上踩过的三个坑（都会「静默失败」，值得记下来）

1. **`dbus-next` 里一句用不到的 `require('x11')` 会拖垮整个 chunk。**
   它 `lib/address-x11.js` 有个**从未被调用**的函数里写着 `require('x11')`，
   rollup 会把它提升到 chunk 顶层——于是模块一加载就 `Cannot find module 'x11'`。
   而注册整体包在 `try/catch` 里（要回落），结果就是**快捷键一点没修好还看不出原因**。
   现在用 `src/main/x11Unavailable.ts` 把它换成本地替身（见 `electron.vite.config.ts` 里的
   `toolzen-replace-dbus-x11` 插件）。
2. **`session_handle` 回的是 D-Bus `Variant`，不是裸字符串。**
   dbus-next 默认不拆包，必须取 `.value`。按 `typeof handle === 'string'` 判会一直为假 →
   会话句柄丢掉 → `BindShortcuts` 永远不执行，而 `CreateSession` 在 D-Bus 上看起来完全正常。
3. **`handle_token` 必须作为选项字典的最后一个实参，不能去猜「body 最后一项是不是字典」。**
   `CreateSession` 的唯一实参恰好就是选项字典，所以那种写法看着能用；
   但 `BindShortcuts` 的最后一项是 `parent_window` 字符串（`''`），
   于是选项字典被整个丢掉 → 实参个数对不上签名
   （`Expected 4 body elements for signature 'oa(sa{sv})sa{sv}' (got 3)`）。

另外两个顺序要求：**监听要同步挂上再发请求**（portal 回得极快，实测 `CreateSession` 只要 4ms，
晚一步就漏信号），**`AddMatch` 要在发请求前生效**（否则门户发的信号不会投给我们）。

### GNOME 会记住绑定，`preferred_trigger` 只是「首选」

绑定结果持久化在 dconf 里，按 app-id 分开存：

```
$ dconf read /org/gnome/settings-daemon/global-shortcuts/toolzen/shortcuts
[('main', {'shortcuts': <['<Control><Alt>space']>, 'description': <'ToolZen 主窗体'>})]
```

**GNOME 会沿用已存的值，忽略后续请求的 `preferred_trigger`**，并在重复绑定时回
`code 2`（`Response` 里 `code=0` 才是成功，`1` 是用户取消，`2` 是其它错误）。
所以排查时别只看 `BindShortcuts` 的调用，要用 `ListShortcuts` 或读 dconf 核对
**实际生效**的组合键。实测正常绑定的耗时是 **4~140ms 且不弹授权框**——
首次绑定也一样，不会像 ScreenCast 那样每次都问。

### 应用内改键为什么必须自己「治好」旧的绑定

上面那条「GNOME 沿用旧值」会直接变成一个用户可见的 bug：**在面板里把快捷键从 A 改成 B，
旧键 A 照旧生效、新键 B 毫无反应**。实测（同一会话内换键）：

| 做法 | 结果 |
| --- | --- |
| 同一个快捷键 id 请求新键 | `code 0`，实际仍是旧键（**请求被静默忽略**） |
| 换一个全新 id | `code 2` 被拒（需要用户交互） |
| 传空列表「解绑」 | `code 2`，dconf 纹丝不动（**解绑根本无效**） |
| 运行中直接改 dconf | 守护进程内存里仍是旧绑定，旧键继续生效 |
| **先写目标值进 dconf，再重建会话重绑** | ✅ 新键立即生效 |

所以 `registerOnce()` 里在绑定成功后会**核对 GNOME 实际给的键**，
不一致就 `writeStoredBinding()` 把目标值写进 dconf、丢弃旧会话、重连重绑一次
（见 `portalTriggerFromGtk` / `portalTriggerToGtk` 两个方向的转换）。

两个刻意的选择：

- **写目标值，而不是「清空后重绑」**。清空那条路会让 GNOME 认为这是一次全新的授权请求，
  于是弹出授权框等人确认；实测等不到应答就超时，**还把用户原有的键一起弄丢**（dconf 变成空）。
  先把值写成我们要的，则「dconf 里的值 == 请求的值」，GNOME 无歧义、不要求重新授权。
- **只写 dconf 还不够**，必须连会话一起重建：守护进程内存里仍是旧绑定，实测只改 dconf
  旧键照样有效。这也是为什么修复后按键需要几秒才生效（重建会话 + 重绑）。

写的是本应用自己的那条记录（app-id 隔离），改自己的快捷键用它属于正当行为。
非 GNOME 环境下 `dconf` 不存在，写入失败即忽略——那边也没有这个「记住旧值」的行为。

排查这条路径时带上 `TOOLZEN_PORTAL_DEBUG=1` 启动，主进程 stderr 会打出完整时序：

```
[portal-shortcut] register("Control+Alt+Space") -> trigger="CTRL+ALT+space"
[portal-shortcut] 建会话成功 session=/org/freedesktop/portal/desktop/session/1_419/tzs...
[portal-shortcut] BindShortcuts 成功，GNOME 实际给的键=CTRL+ALT+k
[portal-shortcut] GNOME 实际生效的是 CTRL+ALT+k，与期望的 CTRL+ALT+j 不一致，清旧值后重建会话重绑
[portal-shortcut] 已把目标键 CTRL+ALT+j 写进 GNOME 记录
[portal-shortcut] BindShortcuts 成功，GNOME 实际给的键=CTRL+ALT+j
[portal-shortcut] 改键已生效：CTRL+ALT+j
[portal-shortcut] Activated 收到，handler 已挂     ← 按键时打；「handler 为空」= 不会切换窗口
```

之所以专门留这个开关：这条路径失败起来是**静默**的——注册返回 true、D-Bus 上看调用也成功、
可用户按下去毫无反应。没有留痕就只能靠猜（本次排查就因此多绕了几轮）。

**测试时务必先把旧进程杀干净再启动**，否则 GNOME 会把 `Activated` 投给上一个还没退干净的
实例（它仍持有旧会话），表现为「绑定在、按键却毫无反应」——那是测试环境的假象，不是代码问题。


## Linux 上为什么不在启动时预热屏幕捕获

Linux 上 `desktopCapturer.getSources()` 没有直接抓屏能力，只能走 xdg-desktop-portal 的
**ScreenCast** 接口，而 portal **每次调用都会新建一个会话并弹一次「共享屏幕」授权框**。
实测连调 3 次 `getSources` 就产生 3 次 `CreateSession`。

于是启动时那次「预热」对用户是**净亏**：他可能整场都不用取色，却每次开应用都被弹一次框。
更糟的是首次真正取色还会弹**第二个**——`captureScreenPickSources()` 先调
`ensureScreenPickCaptureWarm()` 再调 `getSources()`，两次调用就是两个框。

**触发条件是「会话是 Wayland」，不是「图形后端是 Wayland」**，这点容易搞错。实测对照：

| 环境 | 走 portal? | 耗时 |
| --- | --- | --- |
| `XDG_SESSION_TYPE=wayland` + `--ozone-platform=x11` | ✅ 是（`CreateSession=1`） | 14s（等授权） |
| `XDG_SESSION_TYPE=x11`、无 `WAYLAND_DISPLAY` | ❌ 否（直接抓屏） | 19ms |

所以**切到 X11 并不能绕开这个授权框**，必须单独判掉。当前实现见
`shouldPreWarmScreenCapture()`：**所有 Linux 都不预热**，把初始化留到用户首次真正取色时
（那时弹框正是他预期的）。Windows 走 DXGI/GDI、没有授权框，预热照旧。

之所以一刀切掉整个 Linux 而不只判 Wayland 会话：X11 会话下预热只省下实测约 19ms 的冷启动，
收益可以忽略；而万一会话类型判错（环境变量缺失等），代价是用户每次启动都被弹框——
用「省 19ms」换「可能每次弹框」不划算。

## Docker

```bash
docker compose up -d
```

`./data` 目录保存数据库、插件包和备份，部署时必须持久化。

## 插件开发

插件使用 Vue 3 + Vite 开发，构建后的 `dist` 目录用于客户端调试和开发者后台上传。

开发文档：[https://docs.toolzen.top/](https://docs.toolzen.top/)
