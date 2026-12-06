import { toSessionSummary, type Session, type SessionSummary } from './types.js'
import { reportStorageError, type StoredFile } from './browserDb.js'

export const indexName = 'chat_session_index.json'
type SessionEntry = SessionSummary & { path: string; fileIds: string[] }
type AttachmentEntry = { id: string; path: string; type: string }
type Index = { version: 1; sessions: SessionEntry[]; files: AttachmentEntry[] }
const emptyIndex = (): Index => ({ version: 1, sessions: [], files: [] })
const sessionDir = 'chat_sessions'
const fileDir = 'chat_attachments'
const objectName = /^[a-f0-9-]{36}$/
const missing = (error: unknown) => error instanceof DOMException && error.name === 'NotFoundError'

async function write(directory: FileSystemDirectoryHandle, name: string, data: string | Blob) {
  const handle = await directory.getFileHandle(name, { create: true })
  const stream = await handle.createWritable()
  try {
    await stream.write(data)
    await stream.close()
  } catch (error) {
    await stream.abort().catch(() => {})
    throw error
  }
}

const remove = async (directory: FileSystemDirectoryHandle, folder: string, name: string) => {
  try {
    await (await directory.getDirectoryHandle(folder)).removeEntry(name)
  } catch (error) {
    if (!missing(error)) {
      reportStorageError('remove unused history file')(error)
    }
  }
}

export async function readIndex(directory: FileSystemDirectoryHandle): Promise<Index | undefined> {
  let handle: FileSystemFileHandle
  try {
    handle = await directory.getFileHandle(indexName)
  } catch (error) {
    if (missing(error)) {
      return
    }
    throw error
  }
  const data: Index = JSON.parse(await (await handle.getFile()).text())
  // ZIP 导出目录也有同名索引（数组），不能覆盖它。
  if (
    data?.version !== 1 ||
    !Array.isArray(data.sessions) ||
    !Array.isArray(data.files) ||
    !data.sessions.every(
      (s) =>
        typeof s.id === 'string' &&
        typeof s.title === 'string' &&
        Number.isFinite(s.createdAt) &&
        Number.isFinite(s.updatedAt) &&
        typeof s.path === 'string' &&
        s.path.endsWith('.json') &&
        objectName.test(s.path.slice(0, -5)) &&
        Array.isArray(s.fileIds) &&
        s.fileIds.every((id) => typeof id === 'string')
    ) ||
    !data.files.every(
      (f) => typeof f.id === 'string' && objectName.test(f.path) && typeof f.type === 'string'
    ) ||
    new Set(data.sessions.map((s) => s.id)).size !== data.sessions.length ||
    new Set(data.files.map((f) => f.id)).size !== data.files.length
  ) {
    throw new Error('Invalid chat folder index')
  }
  return data
}

// 一个实例仅用于一次加锁操作或一次独立的导入暂存。先写原件，最后原子替换索引。
export class FolderHistory {
  readonly index: Index
  private readonly created: { folder: string; name: string }[] = []
  constructor(
    readonly directory: FileSystemDirectoryHandle,
    index?: Index
  ) {
    this.index = index ?? emptyIndex()
  }

  summaries() {
    return this.index.sessions.map(toSessionSummary)
  }

  async session(id: string): Promise<Session | undefined> {
    const entry = this.index.sessions.find((s) => s.id === id)
    if (!entry) {
      return
    }
    const folder = await this.directory.getDirectoryHandle(sessionDir)
    const file = await (await folder.getFileHandle(entry.path)).getFile()
    const session: Session = JSON.parse(await file.text())
    if (session.id !== id || !Array.isArray(session.messages)) {
      throw new Error('Invalid session file')
    }
    return { ...session, ...toSessionSummary(entry) }
  }

  async file(id: string): Promise<Blob | undefined> {
    const entry = this.index.files.find((f) => f.id === id)
    if (!entry) {
      return
    }
    const folder = await this.directory.getDirectoryHandle(fileDir)
    const file = await (await folder.getFileHandle(entry.path)).getFile()
    return file.slice(0, file.size, entry.type)
  }

  private async createFile(folderName: string, suffix: string, data: string | Blob) {
    const folder = await this.directory.getDirectoryHandle(folderName, { create: true })
    const name = crypto.randomUUID() + suffix
    this.created.push({ folder: folderName, name })
    await write(folder, name, data)
    return name
  }

  async putFile(file: StoredFile, replace = false) {
    const previous = this.index.files.find((entry) => entry.id === file.id)
    if (previous && !replace) {
      return
    }
    const path = await this.createFile(fileDir, '', file.blob)
    const entry = { id: file.id, path, type: file.blob.type }
    if (previous) {
      Object.assign(previous, entry)
    } else {
      this.index.files.push(entry)
    }
  }

  async putSession(session: Session, allowInPlace = false) {
    const previous = this.index.sessions.find((s) => s.id === session.id)
    const summary = toSessionSummary(session)
    if (previous) {
      summary.pinned = previous.pinned
    }
    const fileIds = [
      ...new Set(
        session.messages.flatMap((m) => (m.role === 'user' ? m.files.map((f) => f.id) : []))
      ),
    ]
    const content = JSON.stringify({ ...session, ...summary })
    if (
      allowInPlace &&
      previous &&
      JSON.stringify(summary) === JSON.stringify(toSessionSummary(previous)) &&
      JSON.stringify(fileIds) === JSON.stringify(previous.fileIds)
    ) {
      await write(await this.directory.getDirectoryHandle(sessionDir), previous.path, content)
      return
    }
    const path = await this.createFile(sessionDir, '.json', content)
    const entry = { ...summary, fileIds, path }
    if (previous) {
      Object.assign(previous, entry)
    } else {
      this.index.sessions.push(entry)
    }
  }

  async discard() {
    for (const { folder, name } of this.created) {
      await remove(this.directory, folder, name)
    }
    this.created.length = 0
  }

  async commit(previous?: Index) {
    const sessionPaths = new Set(this.index.sessions.map((s) => s.path))
    const filePaths = new Set(this.index.files.map((f) => f.path))
    if (!previous || JSON.stringify(previous) !== JSON.stringify(this.index)) {
      try {
        await write(this.directory, indexName, JSON.stringify(this.index))
      } catch (error) {
        // 首次写入失败时，getFileHandle(create) 可能留下空文件，避免阻塞重试。
        if (!previous) {
          try {
            const handle = await this.directory.getFileHandle(indexName)
            if ((await handle.getFile()).size === 0) {
              await this.directory.removeEntry(indexName)
            }
          } catch (cleanupError) {
            if (!missing(cleanupError)) {
              reportStorageError('remove incomplete chat index')(cleanupError)
            }
          }
        }
        throw error
      }
    }
    // 提交后才清理上个版本，以及导入时被同 ID 条目替代的暂存文件。
    const obsolete = this.created.splice(0)
    for (const s of previous?.sessions ?? []) {
      obsolete.push({ folder: sessionDir, name: s.path })
    }
    for (const f of previous?.files ?? []) {
      obsolete.push({ folder: fileDir, name: f.path })
    }
    for (const { folder, name } of obsolete) {
      if (!(folder === sessionDir ? sessionPaths : filePaths).has(name)) {
        await remove(this.directory, folder, name)
      }
    }
  }
}
