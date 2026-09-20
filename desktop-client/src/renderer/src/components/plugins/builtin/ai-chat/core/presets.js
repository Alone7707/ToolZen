// 服务商协议(KIND)与官方预置模板。
//
// kind 决定请求的 URL / headers / body 结构:
//   openai    OpenAI 兼容的 /chat/completions(OpenAI、DeepSeek、Kimi、智谱、通义、混元……)
//   anthropic Anthropic Claude Messages API(/v1/messages)
//   gemini    Google Gemini(:streamGenerateContent)
//
// 预置模板只是“一键填表”,填好的 baseUrl / 模型列表均可随时增删改,不会锁定用法。

/**
 * 协议说明,用于表单提示与列表角标。
 *
 * logo 是各家官方标志的矢量路径(simple-icons,24×24 视窗),由 KindSelect 内联成 svg:
 * 协议下拉里用方块 emoji 根本看不出是哪家,官标一眼能认。openai 跟随文字色(官方黑白标),
 * anthropic 用 Claude 品牌橙,gemini 用官方那套蓝→紫→红渐变。
 */
export const KIND_META = {
  openai: {
    label: 'OpenAI 兼容',
    logo: { viewBox: '0 0 24 24', path: 'M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z' },
    placeholder: 'https://api.deepseek.com/v1',
    hint: 'OpenAI 格式的 /chat/completions。适用于 OpenAI、DeepSeek、月之暗面 Kimi、智谱 GLM、通义千问、腾讯混元及各类代理网关。'
  },
  anthropic: {
    label: 'Anthropic Claude',
    logo: { viewBox: '0 0 24 24', path: 'M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z', color: '#D97757' },
    placeholder: 'https://api.anthropic.com',
    hint: 'Claude Messages 接口,路径固定拼接 /v1/messages,需请求头 x-api-key 与 anthropic-version。'
  },
  gemini: {
    label: 'Google Gemini',
    logo: { viewBox: '0 0 24 24', path: 'M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81', gradient: ['#4285F4', '#9B72CB', '#D96570'] },
    placeholder: 'https://generativelanguage.googleapis.com/v1beta',
    hint: 'Google Gemini 原生接口,路径拼接 /models/{模型}:streamGenerateContent,使用请求头 x-goog-api-key。'
  },
  // 平台内置服务商不是用户能选的协议：它由登录态和后台配置决定，所以只在这里登记显示信息，
  // 不进下面的 KIND_ORDER——否则「添加服务商」的协议下拉里会多出一个选了也填不出来的选项。
  platform: {
    label: '平台内置',
    logo: { viewBox: '0 0 24 24', path: 'M13 2 4.5 13.5h6L11 22l8.5-11.5h-6L13 2Z', color: '#2cb5f1' },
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
    models: models([])
  },
  {
    key: 'deepseek',
    kind: 'openai',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    models: models([])
  },
  {
    key: 'moonshot',
    kind: 'openai',
    name: '月之暗面 Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: models([])
  },
  {
    key: 'zhipu',
    kind: 'openai',
    name: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: models([])
  },
  {
    key: 'qwen',
    kind: 'openai',
    name: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: models([])
  },
  {
    key: 'hunyuan',
    kind: 'openai',
    name: '腾讯混元',
    baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1',
    models: models([])
  },
  {
    key: 'anthropic',
    kind: 'anthropic',
    name: 'Anthropic Claude',
    baseUrl: 'https://api.anthropic.com',
    models: models([])
  },
  {
    key: 'gemini',
    kind: 'gemini',
    name: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    models: models([])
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
