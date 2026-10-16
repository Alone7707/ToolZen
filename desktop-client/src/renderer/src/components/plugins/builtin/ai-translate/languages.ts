/**
 * 语言定义表。
 * prompt 字段是写给模型看的语言名，比界面标签更明确，避免「中文」在简繁之间摇摆。
 */

/** 一种可选语言。 */
export type Language = {
  /** 界面与存储里用的编码。 */
  code: string
  /** 下拉里显示的名字。 */
  label: string
  /** 交给模型的语言名。 */
  prompt: string
}

/** 可作为翻译目标的语言。 */
export const LANGUAGES: Language[] = [
  { code: 'zh', label: '简体中文', prompt: '简体中文（zh-CN）' },
  { code: 'zh-tw', label: '繁體中文', prompt: '繁体中文（zh-TW）' },
  { code: 'en', label: 'English', prompt: '英语（English）' },
  { code: 'ja', label: '日本語', prompt: '日语（日本語）' },
  { code: 'ko', label: '한국어', prompt: '韩语（한국어）' },
  { code: 'fr', label: 'Français', prompt: '法语（Français）' },
  { code: 'de', label: 'Deutsch', prompt: '德语（Deutsch）' },
  { code: 'es', label: 'Español', prompt: '西班牙语（Español）' },
  { code: 'ru', label: 'Русский', prompt: '俄语（Русский）' },
  { code: 'pt', label: 'Português', prompt: '葡萄牙语（Português）' }
]

/** 可作为源语言的语言，比目标语言多一项自动检测。 */
export const SOURCE_LANGUAGES: Language[] = [
  { code: 'auto', label: '自动检测', prompt: '' },
  ...LANGUAGES
]

/** 目标语言编码集合，用于校验存储中读到的旧值。 */
const LANGUAGE_CODES = new Set(LANGUAGES.map((item) => item.code))

/** 源语言编码集合。 */
const SOURCE_LANGUAGE_CODES = new Set(SOURCE_LANGUAGES.map((item) => item.code))

/**
 * 把语言编码解析成语言定义，编码非法时回退到 fallbackCode。
 * 存储里的值可能来自旧版本或被手工改坏，这里统一兜底。
 */
export function resolveLanguage(code: string, fallbackCode = 'zh'): Language {
  return LANGUAGES.find((item) => item.code === code)
    ?? LANGUAGES.find((item) => item.code === fallbackCode)
    ?? LANGUAGES[0]
}

/** 解析源语言定义，非法编码回退到自动检测。 */
export function resolveSourceLanguage(code: string): Language {
  return SOURCE_LANGUAGES.find((item) => item.code === code)
    ?? SOURCE_LANGUAGES[0]
}

/** 判断目标语言编码是否有效。 */
export function isValidLanguage(code: unknown): boolean {
  return typeof code === 'string' && LANGUAGE_CODES.has(code)
}

/** 判断源语言编码是否有效。 */
export function isValidSourceLanguage(code: unknown): boolean {
  return typeof code === 'string' && SOURCE_LANGUAGE_CODES.has(code)
}
