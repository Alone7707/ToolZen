/**
 * `x11` 的替身模块，只为了切断 dbus-next 里一句**永远用不到**的 `require('x11')`。
 *
 * 背景：dbus-next 的 `lib/address-x11.js` 里，`getDbusAddressFromWindowSelection()`
 * 内部写着 `const x11 = require('x11')`。那个函数**在 dbus-next 内部从没被调用过**
 * （只被定义并导出），而且连接总线时根本不需要它：
 * `connection.js` 的取址顺序是 `opts.busAddress` → `DBUS_SESSION_BUS_ADDRESS` 环境变量
 * → `getDbusAddressFromFs()`，全程走不到 X11 那条路。
 *
 * 问题是打包：rollup 把这段 CommonJS 转成 ESM 时，会把**惰性**的 `require('x11')`
 * 提升到 chunk 的最顶层。于是哪怕这条分支永远不执行，模块一加载就会 `MODULE_NOT_FOUND`
 * ——实测产物 `out/main/chunks/index-*.js` 第 12 行就是裸的 `require("x11")`，
 * 在 Electron 里加载直接抛 `Cannot find module 'x11'`。
 * 而 portal 那条注册路径整体包在 `try/catch` 里（注册失败要回落到 globalShortcut），
 * 结果就是**快捷键静默地一点没修好，还看不出原因**。
 *
 * 所以这里把 `x11` 映射到本文件：真被调用时才抛错（那时说明环境里连总线地址都拿不到，
 * 快捷键本来也用不了，抛出去正好走回落），但**不再拖垮模块加载**。
 */
export function createClient(): never {
  throw new Error('这个构建没有包含 x11 支持：dbus-next 只在连总线地址都取不到时才会用到它')
}

export default { createClient }
