# 屏幕录制

录制屏幕或单个窗口，可选系统声音。录制期间插件页保持存活（`holdSessionReset`），
停止后让用户选位置保存为 WebM 文件。

## 能力声明

```jsonc
{
  "permissions": ["screen:capture", "file:dialog", "file:write"],
  "minApiLevel": 2,
  "requires": ["screen:capture"],
  "optional": ["file:dialog", "file:write"]
}
```

- `screen:capture` 是**硬依赖**（`requires`）：没有这项能力的客户端跑不了这个插件，
  所以旧客户端会在商店里看到「需更新客户端」，打开时也会被版本闸拦在提示页。
- 保存文件的两项是**可选**（`optional`）：缺失时插件仍能录制，只是存不下来——
  这类「少了就降级」的能力不该写成 `requires`，否则会白白拦掉一批还能用的用户。

## 用到的宿主能力

| API | 用途 |
|-----|------|
| `api.desktopCapturer.getSources` | 枚举屏幕与窗口（`thumbnailSize` 给 0，只要名字，枚举更快） |
| `api.capture.getStream` | 按 `sourceId` 取流，可请求系统声音；**必须在用户手势里调用** |
| `api.systemPreferences.getMediaAccessStatus` | 查系统级屏幕录制授权状态，提前给出可操作提示 |
| `api.holdSessionReset` | 录制期间别让插件页被会话重置卸载 |
| `api.showSaveDialog` / `api.file.grant` / `api.file.write` | 选位置并写文件（宿主只肯写用户确实交出来的路径） |

## 本地开发

```bash
cd plugins/screen-recorder
pnpm install
pnpm dev          # vite build --watch，产物落在 dist/
```

然后在客户端「开发者专区」选择 `dist` 目录加载。

## 构建与上传

```bash
pnpm build
node ../../scripts/publish-plugin.mjs dist --api http://localhost:3000 --username <账号> --password <密码> --submit
```
