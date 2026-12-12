import { addStagingSessions, saveStagingFiles } from './db.js'
import { toSessionSummary, type Session, type SessionSummary } from './types.js'

export const indexName = 'chat_session_index.json'
export const mirrorName = 'chat-demo-history.json'
const objectName = /^[a-f0-9-]{36}$/
type Index = {
  version: number
  sessions: (SessionSummary & { path: string })[]
  files: { id: string; path: string; type: string }[]
}

// 迁移只读源目录。索引中的标题和置顶状态可能比会话正文更新。
export async function stageFolderHistory(directory: FileSystemDirectoryHandle, file: File) {
  const data = JSON.parse(await file.text())
  if (file.name === mirrorName) {
    const { checkManifest, readSessionFile } = await import('./history/schema.js')
    const { toLocalSession } = await import('./history/toLocal.js')
    checkManifest(data)
    if (!Array.isArray(data.sessions)) {
      throw new Error('Invalid chat history JSON')
    }
    for (const entry of data.sessions) {
      await addStagingSessions([toLocalSession(readSessionFile(entry)).session])
    }
    return
  }

  const index: Index = data
  if (file.name !== indexName || index?.version !== 1 ||
      !Array.isArray(index.sessions) || !Array.isArray(index.files)) {
    throw new Error('Invalid chat folder index')
  }
  if (index.sessions.length) {
    const sessions = await directory.getDirectoryHandle('chat_sessions')
    for (const entry of index.sessions) {
      if (typeof entry.id !== 'string' || typeof entry.title !== 'string' ||
          !Number.isFinite(entry.createdAt) || !Number.isFinite(entry.updatedAt) ||
          typeof entry.path !== 'string' || !entry.path.endsWith('.json') ||
          !objectName.test(entry.path.slice(0, -5))) {
        throw new Error('Invalid chat folder entry')
      }
      const source = await (await sessions.getFileHandle(entry.path)).getFile()
      const session: Session = JSON.parse(await source.text())
      if (session.id !== entry.id || !Array.isArray(session.messages)) {
        throw new Error('Invalid session file')
      }
      await addStagingSessions([{ ...session, ...toSessionSummary(entry) }])
    }
  }
  if (index.files.length) {
    const files = await directory.getDirectoryHandle('chat_attachments')
    const copied = new Set<string>()
    for (const entry of index.files) {
      if (typeof entry.id !== 'string' || copied.has(entry.id) ||
          typeof entry.path !== 'string' || !objectName.test(entry.path) || typeof entry.type !== 'string') {
        throw new Error('Invalid chat attachment entry')
      }
      const source = await (await files.getFileHandle(entry.path)).getFile()
      await saveStagingFiles([{ id: entry.id, blob: source.slice(0, source.size, entry.type) }])
      copied.add(entry.id)
    }
  }
}
