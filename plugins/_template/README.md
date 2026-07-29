# 插件模板

按 [Plugin Spec v2](../../docs/plugin-spec.md) 生成；开发教程见 [插件开发指南](../../docs/plugin-dev-guide.md)。

## 开发

1. 用静态服务器打开本目录，确认 `index.js` 可被浏览器 `import`。
2. 在商店种子或开发者后台登记：

```text
entryUrl = http://localhost:<port>/index.js
```

3. 官方部署：复制到 `server/public/plugins/<folder>/`，entryUrl 使用服务根路径下的 `/plugins/<folder>/index.js`。

## 约定

- 使用 `window.Vue`，不要打包 Vue
- `export default` 组件
- props：`config`、`initialText`
- `clipboardRules` 可选，无规则写 `[]`
