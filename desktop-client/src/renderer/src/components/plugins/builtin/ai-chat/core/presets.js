// 服务商协议(KIND)与官方预置模板。
//
// kind 决定请求的 URL / headers / body 结构:
//   openai    OpenAI 兼容的 /chat/completions(OpenAI、DeepSeek、Kimi、智谱、通义、混元……)
//   anthropic Anthropic Claude Messages API(/v1/messages)
//   gemini    Google Gemini(:streamGenerateContent)
//
// 预置模板只是“一键填表”,填好的 baseUrl / 模型列表均可随时增删改,不会锁定用法。

/** 协议说明,用于表单提示与列表角标。 */
export const KIND_META = {
  openai: {
    label: 'OpenAI 兼容',
    icon: '🟦',
    placeholder: 'https://api.deepseek.com/v1',
    hint: 'OpenAI 格式的 /chat/completions。适用于 OpenAI、DeepSeek、月之暗面 Kimi、智谱 GLM、通义千问、腾讯混元及各类代理网关。'
  },
  anthropic: {
    label: 'Anthropic Claude',
    icon: '🟠',
    placeholder: 'https://api.anthropic.com',
    hint: 'Claude Messages 接口,路径固定拼接 /v1/messages,需请求头 x-api-key 与 anthropic-version。'
  },
  gemini: {
    label: 'Google Gemini',
    icon: '🟢',
    placeholder: 'https://generativelanguage.googleapis.com/v1beta',
    hint: 'Google Gemini 原生接口,路径拼接 /models/{模型}:streamGenerateContent,使用请求头 x-goog-api-key。'
  },
  // 平台内置服务商不是用户能选的协议：它由登录态和后台配置决定，所以只在这里登记显示信息，
  // 不进下面的 KIND_ORDER——否则「添加服务商」的协议下拉里会多出一个选了也填不出来的选项。
  platform: {
    label: '平台内置',
    icon: '⚡',
    placeholder: '',
    hint: '由本站提供，密钥保存在服务器上；每日有免费次数，用完后仍可添加自己的服务商继续用。'
  }
}

export const KIND_ORDER = ['openai', 'anthropic', 'gemini']

/** 预置模型帮助函数:传入 [id, 展示名] 数组生成模型对象。 */
function models(list) {
  return list.map(([id, label]) => ({ id, label: label || id }))
}

/**
 * 官方/主流服务商预置模板。
 * key 用于识别;name 用作新服务商默认名称;models 仅是初始列表。
 */
export const PROVIDER_PRESETS = [
  {
    key: 'openai',
    kind: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    models: models([
      ['gpt-4o', 'GPT-4o'],
      ['gpt-4o-mini', 'GPT-4o mini'],
      ['gpt-4.1', 'GPT-4.1'],
      ['gpt-4.1-mini', 'GPT-4.1 mini']
    ])
  },
  {
    key: 'deepseek',
    kind: 'openai',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    models: models([
      ['deepseek-chat', 'DeepSeek-V3'],
      ['deepseek-reasoner', 'DeepSeek-R1']
    ])
  },
  {
    key: 'moonshot',
    kind: 'openai',
    name: '月之暗面 Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: models([
      ['moonshot-v1-8k', 'moonshot-v1-8k'],
      ['moonshot-v1-32k', 'moonshot-v1-32k'],
      ['moonshot-v1-128k', 'moonshot-v1-128k']
    ])
  },
  {
    key: 'zhipu',
    kind: 'openai',
    name: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: models([
      ['glm-4-plus', 'glm-4-plus'],
      ['glm-4-air', 'glm-4-air'],
      ['glm-4-flash', 'glm-4-flash']
    ])
  },
  {
    key: 'qwen',
    kind: 'openai',
    name: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: models([
      ['qwen-plus', 'qwen-plus'],
      ['qwen-turbo', 'qwen-turbo'],
      ['qwen-max', 'qwen-max'],
      ['qwen-long', 'qwen-long']
    ])
  },
  {
    key: 'hunyuan',
    kind: 'openai',
    name: '腾讯混元',
    baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1',
    models: models([
      ['hunyuan-turbo', 'hunyuan-turbo'],
      ['hunyuan-pro', 'hunyuan-pro']
    ])
  },
  {
    key: 'anthropic',
    kind: 'anthropic',
    name: 'Anthropic Claude',
    baseUrl: 'https://api.anthropic.com',
    models: models([
      ['claude-opus-5', 'Claude Opus 5'],
      ['claude-sonnet-5', 'Claude Sonnet 5'],
      ['claude-haiku-4-5', 'Claude Haiku 4.5']
    ])
  },
  {
    key: 'gemini',
    kind: 'gemini',
    name: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    models: models([
      ['gemini-2.5-pro', 'Gemini 2.5 Pro'],
      ['gemini-2.5-flash', 'Gemini 2.5 Flash'],
      ['gemini-2.5-flash-lite', 'Gemini 2.5 Flash-Lite']
    ])
  }
]

/** 返回空服务商草稿(自定义入口使用)。模型列表为空,由用户获取/选择后填入。 */
export function blankProvider(kind = 'openai') {
  return {
    id: null,
    name: '',
    kind: KIND_ORDER.includes(kind) ? kind : 'openai',
    preset: 'custom',
    baseUrl: '',
    apiKey: '',
    headers: [],
    models: []
  }
}

/**
 * 返回基于预置 key 的服务商草稿(供“添加服务商”选择预置后带入)。
 * 注意:模型列表同样留空(新增时不预置数据);预置自带的模型清单作为候选下拉的
 * 初始候选由 UI 单独读取(见 ProviderForm)。
 */
export function presetProvider(key) {
  const preset = PROVIDER_PRESETS.find((p) => p.key === key)
  if (!preset) return blankProvider()
  return {
    id: null,
    name: preset.name,
    kind: preset.kind,
    preset: preset.key,
    baseUrl: preset.baseUrl,
    apiKey: '',
    headers: [],
    models: []
  }
}

/** 根据 kind 取提示信息。 */
export function kindMeta(kind) {
  return KIND_META[kind] || KIND_META.openai
}
