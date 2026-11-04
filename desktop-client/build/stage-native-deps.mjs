/**
 * 在客户端目录内提供 beforePack 入口，满足 electron-builder 的工作区路径检查。
 * 复用仓库级原生依赖准备逻辑，保持各平台打包行为一致。
 */
export { default } from '../../scripts/stage-native-deps.mjs'
