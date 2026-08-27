# 插件模板

按 [Plugin Spec v2](../../docs/plugin-spec.md) 生成；开发教程见 [插件开发指南](../../docs/plugin-dev-guide.md)。

## 开发

1. 执行 `pnpm install` 安装开发依赖。
2. 执行 `pnpm dev` 持续把 `src` 下的 `.vue` 和 `.js` 文件构建到 `dist`。
3. 客户端开发者专区选择 `dist` 目录。
4. 开发者后台上传 `dist` 目录。

本地调试入口由客户端自动生成：

```text
entryUrl = http://localhost:<port>/index.js
```

## 约定

- 源码使用标准 Vue SFC，入口为 `src/main.js`
- 构建产物使用宿主 `window.Vue`，不会重复打包 Vue
- `src/main.js` 默认导出组件
- props：`config`、`initialText`、`enterAction`、`api`
- `clipboardRules` 可选，无规则写 `[]`
