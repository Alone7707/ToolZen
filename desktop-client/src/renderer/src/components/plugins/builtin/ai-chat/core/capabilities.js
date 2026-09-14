// 模型能力推断(视觉等)。
//
// 判断优先级:
//   1. 模型对象上的显式字段(model.vision)—— 来自网关 /models 的元数据或用户标注;
//   2. 模型名规则推断(下表);
//   3. 'unknown' —— 判不出来,不阻止使用,只在界面给出提示。
//
// 之所以需要推断:OpenAI / Anthropic / Gemini 官方的 /models 不返回能力信息,
// 只有部分网关(如 OpenRouter 风格的 architecture.input_modalities)才带。

/** 明确**不支持**图片输入的模型(优先于下面的支持规则)。 */
const NO_VISION_PATTERNS = [
  /embedding|rerank|moderation/i,
  /gpt-3\.5/i,
  /deepseek-chat$|deepseek-reasoner$|deepseek-coder/i,
  /o1-mini|o3-mini/i,
  /moonshot-v1-(8k|32k|128k)$/i,
  /qwen-max$|qwen-plus$|qwen-turbo$/i,
  /glm-4-(plus|air|flash|long)$/i,
  /hunyuan-(turbo|pro)$/i,
  /text-davinci|davinci|babbage/i
]

/** 支持图片输入的模型特征。 */
const VISION_PATTERNS = [
  /-vl\b|\bvl-|-vision\b|vision-preview|\bvisual\b/i,
  /gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-4-vision|gpt-5/i,
  /^o[1-9](\b|-)/i, // o1 / o3 / o4 等推理模型支持图片(o1-mini / o3-mini 已在上面排除)
  /claude-3|claude-4|claude-5|claude-(opus|sonnet|haiku)-(3|4|5)/i,
  /gemini/i,
  /glm-4v|glm-4\.5v|glm-4v-plus/i,
  /qwen.*vl|qvq/i,
  /moonshot.*vision|kimi.*vision/i,
  /deepseek-vl/i,
  /internvl|llava|minicpm-v|pixtral/i,
  /llama-3\.2.*vision|llama-4/i,
  /hunyuan.*vision/i,
  /step-1v|step-1o|grok.*vision|grok-[2-9]/i
]

/**
 * 判断模型是否支持图片输入。
 * 返回 'yes' | 'no' | 'unknown'。
 */
export function guessVision(modelId) {
  const id = String(modelId || '').trim().toLowerCase()
  if (!id) return 'unknown'
  if (NO_VISION_PATTERNS.some((re) => re.test(id))) return 'no'
  if (VISION_PATTERNS.some((re) => re.test(id))) return 'yes'
  return 'unknown'
}

/**
 * 综合模型对象(可能带网关元数据)与名称规则,得到最终判断。
 * model.vision 支持 true / false / 'yes' / 'no' 等写法。
 */
export function modelVision(model) {
  if (!model) return 'unknown'
  const explicit = model.vision
  if (explicit === true || explicit === 'yes') return 'yes'
  if (explicit === false || explicit === 'no') return 'no'
  const id = typeof model === 'string' ? model : model.id
  return guessVision(id)
}

/** 便于界面展示:支持则返回图标,明确不支持返回空,未知返回问号提示。 */
export function visionMark(model) {
  const value = modelVision(model)
  if (value === 'yes') return '🖼'
  return ''
}

// ---------------- 推理能力 ----------------

/** 明确是推理模型的家族。 */
const REASONING_PATTERNS = [
  /^o[1-9](\b|-)/i, // o1 / o3 / o4 系列
  /gpt-5/i,
  /-reasoner\b|reasoning|thinking/i,
  /deepseek-r\d|deepseek-reasoner/i,
  /qwq|qwen.*think/i,
  /glm-z\d|glm-.*think/i,
  /claude-.*(thinking|reason)/i,
  /grok-[3-9]|grok-.*think/i,
  /kimi-.*(think|k\d)/i
]

/** 明确不是推理模型(常见非推理族)。 */
const NON_REASONING_PATTERNS = [
  /gpt-3\.5/i,
  /gpt-4o|gpt-4-turbo|gpt-4\b/i,
  /moonshot-v1-(8k|32k|128k)/i,
  /qwen-(plus|turbo|max)$/i,
  /glm-4-(plus|air|flash|long)$/i,
  /deepseek-chat$|deepseek-coder/i,
  /embedding|rerank/i
]

/**
 * 判断模型是否支持推理强度一类的推理参数。
 * 返回 'yes' | 'no' | 'unknown';元数据(model.reasoning)优先。
 */
export function modelSupportsReasoning(model) {
  if (!model) return 'unknown'
  const explicit = model.reasoning
  if (explicit === true || explicit === 'yes') return 'yes'
  if (explicit === false || explicit === 'no') return 'no'
  const id = String(model.id || '').trim().toLowerCase()
  if (!id) return 'unknown'
  if (NON_REASONING_PATTERNS.some((re) => re.test(id))) return 'no'
  if (REASONING_PATTERNS.some((re) => re.test(id))) return 'yes'
  return 'unknown'
}
