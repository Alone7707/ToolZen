/**
 * store.js 的类型声明。
 *
 * 这个实现是从独立插件工程整体搬来的 JavaScript，没有类型标注。让 TS 去推断它，推出来的
 * 类型里含 never，引用它的 .vue 会因此生成不出类型声明（表现为引用方报「找不到模块」）。
 * 所以这里把导出统一声明成 any：宿主这一侧只要求模块能解析，插件内部的正确性由它自己的代码保证。
 */
export const state: any
export const PLATFORM_PROVIDER_ID: any
export const flush: any
export const init: any
export const syncPlatform: any
export const refreshPlatformUsage: any
export const FIXED_TEMPERATURE: any
export const FIXED_MAX_TOKENS: any
export const sessionParams: any
export const getSession: any
export const getActive: any
export const providerById: any
export const activeModelOf: any
export const isGenerating: any
export const contextStats: any
export const createSession: any
export const ensureSession: any
export const selectSession: any
export const removeSession: any
export const renameSession: any
export const clearSessionMessages: any
export const setSessionProvider: any
export const setSessionModel: any
export const setSessionParams: any
export const setSessionReasoning: any
export const pushDraftText: any
export const MAX_ATTACHMENTS: any
export const MAX_QUEUED_MESSAGES: any
export const MAX_IMAGE_BYTES: any
export const MAX_TEXT_BYTES: any
export const attachmentError: any
export const addPendingAttachment: any
export const removePendingAttachment: any
export const clearPendingAttachments: any
export const goChat: any
export const goSettings: any
export const saveProvider: any
export const removeProvider: any
export const setDefaultProvider: any
export const updateDefaults: any
export const sendIn: any
export const stopGenerating: any
export const detachHandoff: any
export const resumeGeneration: any
export const regenerateFromAssistant: any
export const sendDraft: any
export const removeQueuedDraft: any
export const moveQueuedDraft: any
export const editQueuedDraft: any
export const interjectQueuedDraft: any
export const goImage: any
export const imageModels: any
export const platformModelStat: any
export const platformModelExhausted: any
export const platformQuotaLabel: any
export const MAX_TOOL_ROUNDS: any
export const enabledTools: any
export const isToolEnabled: any
export const toggleTool: any
