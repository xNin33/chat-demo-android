import { buildMessageVersions, getVisibleMessages } from '../../services/chat/branches.js'
import type { Message, Session, SessionSummary } from '../../services/chat/types.js'

export type Hit = {
  sessionId: string
  messageId: string
  title: string
  date: number | undefined
  before: string
  match: string
  after: string
  user: boolean
  version?: string
}

const validDate = (value: number) =>
  Number.isFinite(value) && Number.isFinite(new Date(value).getTime()) ? value : undefined

// 旧记录可能只有 content。只搜索可见正文和附件名，不把思考块写进搜索摘要。
const messageText = (message: Message) => {
  const content = 'content' in message && typeof message.content === 'string' ? message.content : ''
  if (message.role === 'user') {
    const files = Array.isArray(message.files) ? message.files : []
    return [
      content,
      ...files.map((file) => (typeof file?.name === 'string' ? file.name : '')),
    ].join(' ')
  }
  if (!Array.isArray(message.blocks) || !message.blocks.length) {
    return content
  }
  return message.blocks
    .flatMap((block) =>
      block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []
    )
    .join(' ')
}

export const searchSession = (session: Session, summary: SessionSummary, term: string) => {
  const found: Hit[] = []
  const messages = session.messages.filter(
    (message) =>
      typeof message?.id === 'string' && (message.role === 'user' || message.role === 'assistant')
  )
  const readable = messages.length === session.messages.length ? session : { ...session, messages }
  const versions = buildMessageVersions(readable, new Map())
  const visible = getVisibleMessages(readable)
  // 旧 WebView 没有 toReversed，且线性会话可能直接返回缓存数组。
  for (let i = visible.length - 1; i >= 0; i--) {
    const message = visible[i]
    const text = messageText(message).replace(/\s+/g, ' ')
    const index = text.toLowerCase().indexOf(term)
    if (index < 0) {
      continue
    }
    const version = versions.get(message.id)
    found.push({
      sessionId: session.id,
      messageId: message.id,
      title: summary.title,
      date: validDate(message.createdAt) ?? validDate(summary.updatedAt),
      before: (index > 35 ? '…' : '') + text.slice(Math.max(0, index - 35), index),
      match: text.slice(index, index + term.length),
      after:
        text.slice(index + term.length, index + term.length + 90) +
        (text.length > index + term.length + 90 ? '…' : ''),
      user: message.role === 'user',
      version:
        version && version.ids.length > 1
          ? `${version.index + 1}/${version.ids.length}`
          : undefined,
    })
  }
  return found
}
