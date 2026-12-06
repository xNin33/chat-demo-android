export const API_ORIGIN = __API_ORIGIN__
export const NATIVE_MODEL = 'deepseek-flash'
export const MIN_THINKING_BUDGET = 1024
export const CUSTOM_REPLY_TOKENS = 3072

export const isThinkingBudget = (value: unknown): value is number =>
  typeof value === 'number' &&
  value >= MIN_THINKING_BUDGET &&
  Number.isSafeInteger(value + CUSTOM_REPLY_TOKENS) &&
  Number.isInteger(value)

export type ApiMode = 'native' | 'custom'
export type SearchSource = 'off' | 'deepseek' | 'custom'

export type CustomApiSettings = {
  endpoint: string
  model: string
  thinkingBudget: number
  apiKey: string
  searchSource: SearchSource
  searchEndpoint: string
  searchModel: string
  searchApiKey: string
}

export const EMPTY_CUSTOM_API: CustomApiSettings = {
  endpoint: '',
  model: NATIVE_MODEL,
  thinkingBudget: MIN_THINKING_BUDGET,
  apiKey: '',
  searchSource: 'off',
  searchEndpoint: '',
  searchModel: '',
  searchApiKey: '',
}

export type ApiConnection = {
  messagesUrl: string
  model: string
  apiKey: string
  fileScope?: string
  search?: { url: string; apiKey: string; deepseek: boolean; model?: string }
} & ({ mode: 'native' } | { mode: 'custom'; thinkingBudget: number })

export const normalizeEndpoint = (value: string): string | undefined => {
  try {
    const url = new URL(value.trim())
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
      return undefined
    }
    return url.href
  } catch {
    return undefined
  }
}

/** 兼容常见的服务基址，自定义路径按用户输入使用。 */
export const messagesEndpoint = (endpoint: string) => {
  const url = new URL(endpoint)
  const path = url.pathname.replace(/\/+$/, '')
  if (!path || path.endsWith('/anthropic')) {
    url.pathname = `${path}/v1/messages`
  } else if (path.endsWith('/v1')) {
    url.pathname = `${path}/messages`
  }
  return url.href
}

export const filesEndpoint = (messagesUrl: string, fileId?: string) => {
  const url = new URL(messagesUrl, location.href)
  const path = url.pathname.replace(/\/+$/, '')
  url.pathname = `${path.slice(0, path.lastIndexOf('/'))}/files${fileId ? `/${encodeURIComponent(fileId)}` : ''}`
  return url.href
}
