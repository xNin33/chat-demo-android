import { openDB, type DBSchema, type StoreNames, type IDBPDatabase } from 'idb'
import { readDiskFile, removeDiskFile, writeDiskFile, type DiskFile } from '../localAttachments.js'
import { toSessionSummary, type Session, type SessionSummary } from './types.js'
import { useBrowserAttachments } from './storageMode.js'

/** IndexedDB 存储结构版本；新增或调整存储、索引时递增。 */
const DB_VERSION = 13

export type HistoryLocation = { directory: FileSystemDirectoryHandle; fileName: string; independent?: boolean }

/** 文件原件按附件的本地 id 存储，所有引用同一 id 的消息共用一份；用于缩略图、打开查看，以及没有 serverId 时补传。 */
export type StoredFile = {
  id: string
  blob: Blob
}

/** 文件引用留在摘要中，删除会话时通过索引判断原件是否仍被引用。 */
type StoredSessionSummary = SessionSummary & { fileIds: string[] }

interface ChatDB extends DBSchema {
  storagePreferences: { key: 'historyLocation' | 'historyRevision'; value: HistoryLocation | null | number }
  /** 当前使用的会话，界面读写都在这里 */
  sessions: { key: string; value: Session }
  sessionSummaries: {
    key: string
    value: StoredSessionSummary
    indexes: { fileIds: string }
  }
  /** 磁盘引用；旧版 Blob 在初始化时逐个迁移。 */
  files: { key: string; value: StoredFile | DiskFile }
  /**
   * 历史导入暂存会话与独立磁盘引用，`sessions` / `files` 保持不变；
   * 全部校验通过后在一个事务中替换正式数据并清空暂存，失败时只清空暂存。
   */
  sessionsStaging: { key: string; value: Session }
  filesStaging: { key: string; value: StoredFile | DiskFile }
}

let dbPromise: Promise<IDBPDatabase<ChatDB>> | null = null

const storedSummary = (session: Session): StoredSessionSummary => ({
  ...toSessionSummary(session),
  fileIds: [
    ...new Set(
      session.messages.flatMap((message) =>
        message.role === 'user' ? message.files.map((file) => file.id) : []
      )
    ),
  ],
})

const abortTransaction = (tx: { abort(): void }) => {
  try {
    tx.abort()
  } catch {
    // 事务已因请求失败中止。
  }
}

// 每个操作拿到连接后立即创建事务；IndexedDB 按创建顺序执行范围重叠的事务，读取总能看到之前发起的写入。
const getDB = () =>
  (dbPromise ??= openDB<ChatDB>('chat-demo', DB_VERSION, {
    upgrade(db, _oldVersion, _newVersion, tx) {
      if (!db.objectStoreNames.contains('storagePreferences')) {
        db.createObjectStore('storagePreferences')
      }
      // 初始化当前格式需要的存储与索引，不迁移旧消息。
      for (const name of ['sessions', 'files', 'sessionsStaging', 'filesStaging'] as const) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: 'id' })
        }
      }
      const summaries = db.objectStoreNames.contains('sessionSummaries')
        ? tx.objectStore('sessionSummaries')
        : db.createObjectStore('sessionSummaries', { keyPath: 'id' })
      if (!summaries.indexNames.contains('fileIds')) {
        summaries.createIndex('fileIds', 'fileIds', { multiEntry: true })
      }
    },
  }).catch((error: unknown) => {
    // 打开失败后允许界面重试，避免一直复用已拒绝的 Promise。
    dbPromise = null
    throw error
  }))

export const loadSessionSummaries = async (): Promise<SessionSummary[]> =>
  (await (await getDB()).getAll('sessionSummaries')).map(toSessionSummary)

export const loadSession = async (id: string): Promise<Session | undefined> =>
  (await getDB()).get('sessions', id)

// 版本和业务数据在同一事务内检查，避免其他页面在检查与写入之间替换历史。
let revision: number | undefined
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('chat-demo-history') : null
const stale = new EventTarget()
export const onStaleHistory = (listener: () => void) => {
  stale.addEventListener('change', listener)
  return () => stale.removeEventListener('change', listener)
}

const readRevision = async () => {
  const value = await (await getDB()).get('storagePreferences', 'historyRevision')
  return typeof value === 'number' ? value : 0
}

export const initializeHistory = async () => {
  revision = await readRevision()
  await migrateAttachments()
  return loadSessionSummaries()
}

if (channel) {
  channel.onmessage = () => {
    void readRevision().then((current) => {
      if (revision !== undefined && current !== revision) {
        stale.dispatchEvent(new Event('change'))
      }
    }).catch(reportStorageError('check history revision'))
  }
}

const beginWrite = async <T extends StoreNames<ChatDB>[]>(stores: T) => {
  const tx = (await getDB()).transaction(['storagePreferences', ...stores] as const, 'readwrite')
  const current = await tx.objectStore('storagePreferences').get('historyRevision')
  if ((current ?? 0) !== revision) {
    stale.dispatchEvent(new Event('change'))
    throw new Error('History changed in another tab. Reload to continue.')
  }
  return tx
}

const advanceRevision = (next: number) => {
  revision = next
  channel?.postMessage(next)
}

export const readHistoryLocation = async () => {
  const value = await (await getDB()).get('storagePreferences', 'historyLocation')
  return typeof value === 'number' ? undefined : value
}

export const writeHistoryLocation = async (location: HistoryLocation | null) => {
  const tx = await beginWrite([])
  const next = (revision ?? 0) + 1
  const preferences = tx.objectStore('storagePreferences')
  await Promise.all([
    preferences.put(location, 'historyLocation'),
    preferences.put(next, 'historyRevision'),
    tx.done,
  ])
  advanceRevision(next)
}

const historyListeners = new Set<() => void>()
export const onHistoryChanged = (listener: () => void) => {
  historyListeners.add(listener)
  return () => { historyListeners.delete(listener) }
}
const notifyHistoryChanged = () => historyListeners.forEach((listener) => listener())

const pendingSaves = new Set<Promise<void>>()

export const flushSaves = async (): Promise<void> => {
  await Promise.all(pendingSaves)
}

// 暂存表为整个 origin 共用，另一标签页启动或导入时必须等本次替换完成。
export const withStagingLock = <T>(run: () => Promise<T>) =>
  navigator.locks ? navigator.locks.request('chat-demo-history-staging', run) : run()

export const saveSession = (session: Session, files: StoredFile[] = []): Promise<void> => {
  const task = writeSession(session, files).finally(() => pendingSaves.delete(task))
  pendingSaves.add(task)
  return task
}

const writeSession = async (session: Session, files: StoredFile[]): Promise<void> => {
  await saveFiles(files)
  const tx = await beginWrite(['sessions', 'sessionSummaries'])
  await Promise.all([
    (async () => {
      try {
        const summaries = tx.objectStore('sessionSummaries')
        const previous = await summaries.get(session.id)
        // 流式回复可能在置顶前开始保存，沿用事务中已提交的置顶状态。
        const current = previous ? { ...session, pinned: previous.pinned } : session
        await tx.objectStore('sessions').put(current)
        await summaries.put(storedSummary(current))
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
  notifyHistoryChanged()
}

/** 未打开的会话也可重命名，只读取该会话，原子更新详情和列表。 */
export const renameSession = async (id: string, title: string): Promise<void> => {
  const tx = await beginWrite(['sessions', 'sessionSummaries'])
  await Promise.all([
    (async () => {
      try {
        const sessions = tx.objectStore('sessions')
        const session = await sessions.get(id)
        if (session) {
          session.title = title
          await sessions.put(session)
          await tx.objectStore('sessionSummaries').put(storedSummary(session))
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
  notifyHistoryChanged()
}

export const setSessionsPinned = async (ids: ReadonlySet<string>, pinned: boolean): Promise<void> => {
  const tx = await beginWrite(['sessions', 'sessionSummaries'])
  const sessions = tx.objectStore('sessions')
  const summaries = tx.objectStore('sessionSummaries')
  await Promise.all([
    (async () => {
      try {
        for (const id of ids) {
          const [session, summary] = await Promise.all([sessions.get(id), summaries.get(id)])
          if (!session || !summary) {
            throw new Error('Session could not be found')
          }
          await Promise.all([sessions.put({ ...session, pinned }), summaries.put({ ...summary, pinned })])
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
  notifyHistoryChanged()
}

/** 删除会话，仅清理已无会话引用的本地原件；远端文件不删。 */
export const deleteSession = async (sessionId: string): Promise<void> => {
  await flushSaves()
  const removed: DiskFile[] = []
  const tx = await beginWrite(['sessions', 'sessionSummaries', 'files'])
  await Promise.all([
    (async () => {
      try {
        const summaries = tx.objectStore('sessionSummaries')
        const summary = await summaries.get(sessionId)
        await tx.objectStore('sessions').delete(sessionId)
        await summaries.delete(sessionId)
        for (const id of summary?.fileIds ?? []) {
          if ((await summaries.index('fileIds').count(id)) === 0) {
            const file = await tx.objectStore('files').get(id)
            if (file && 'diskId' in file) {
              removed.push(file)
            }
            await tx.objectStore('files').delete(id)
          }
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
  await cleanFiles(removed)
  notifyHistoryChanged()
}

/** 只清理本浏览器移除的引用，不影响其他浏览器保存的原件。 */
const cleanFiles = async (files: DiskFile[]) => {
  for (const file of files) {
    await removeDiskFile(file).catch(reportStorageError('delete disk attachment'))
  }
}

let fileWrites: Promise<void> = Promise.resolve()

const putFiles = (store: 'files' | 'filesStaging', files: StoredFile[]): Promise<void> => {
  if (!files.length) {
    return Promise.resolve()
  }
  const task = fileWrites.then(() => writeFiles(store, files))
  fileWrites = task.catch(() => {})
  return task
}

const putFile = async (store: 'files' | 'filesStaging', file: StoredFile | DiskFile) => {
  if (store === 'filesStaging') {
    await (await getDB()).put(store, file)
    return
  }
  const tx = await beginWrite(['files'])
  await Promise.all([tx.objectStore('files').put(file), tx.done])
}

const writeFiles = async (store: 'files' | 'filesStaging', files: StoredFile[]) => {
  const db = await getDB()
  if (useBrowserAttachments && store === 'filesStaging') {
    const tx = db.transaction(store, 'readwrite')
    await Promise.all([...files.map((file) => tx.store.put(file)), tx.done])
    return
  }
  for (const file of files) {
    const previous = await db.get(store, file.id)
    if (useBrowserAttachments) {
      if (!previous) {
        await putFile(store, file)
      }
      continue
    }
    // 会话保存重试时复用已经持久化的原件。
    if (store === 'files' && previous && 'diskId' in previous) {
      continue
    }
    const reference = await writeDiskFile(file.id, file.blob)
    try {
      await putFile(store, reference)
    } catch (error) {
      await cleanFiles([reference])
      throw error
    }
    // 导入可能按归档顺序更正同一 ID 的原件，待引用更新成功后再清理旧文件。
    if (previous && 'diskId' in previous) {
      await cleanFiles([previous])
    }
  }
}

export const saveFiles = (files: StoredFile[]): Promise<void> => putFiles('files', files)

export const loadFile = async (id: string): Promise<Blob | undefined> => {
  await fileWrites
  const file = await (await getDB()).get('files', id)
  if (!file) {
    return undefined
  }
  return 'diskId' in file ? readDiskFile(file) : file.blob
}

/** 写盘成功后才替换旧 Blob；失败时保留尚未迁移的原件。 */
const migrateAttachments = async (): Promise<void> => {
  if (useBrowserAttachments) {
    await clearStaging()
    return
  }
  const db = await getDB()
  for (const id of await db.getAllKeys('files')) {
    const file = await db.get('files', id)
    if (file && 'blob' in file) {
      await saveFiles([file])
    }
  }
  await clearStaging()
}

/** 清空导入暂存：开始导入前清除上次中断（如关闭页面）遗留的数据，导入失败后清除本次写入。 */
export const clearStaging = async (): Promise<void> => {
  const removed = await (await getDB()).getAll('filesStaging')
  const tx = (await getDB()).transaction(['sessionsStaging', 'filesStaging'], 'readwrite')
  await Promise.all([
    tx.objectStore('sessionsStaging').clear(),
    tx.objectStore('filesStaging').clear(),
    tx.done,
  ])
  await cleanFiles(removed.filter((file): file is DiskFile => 'diskId' in file))
}

export const addStagingSessions = async (sessions: Session[]): Promise<void> => {
  if (!sessions.length) {
    return
  }
  const tx = (await getDB()).transaction('sessionsStaging', 'readwrite')
  await Promise.all([...sessions.map((session) => tx.store.add(session)), tx.done])
}

export const saveStagingFiles = (files: StoredFile[]): Promise<void> =>
  putFiles('filesStaging', files)

/** 回填 MIME，保留归档中的 isImage 标识。 */
export const updateStagingFileTypes = async (
  types: ReadonlyMap<string, string>,
  sessionIds: ReadonlySet<string>
): Promise<void> => {
  if (sessionIds.size === 0) {
    return
  }
  const tx = (await getDB()).transaction('sessionsStaging', 'readwrite')
  await Promise.all([
    (async () => {
      try {
        for (const id of sessionIds) {
          const session = await tx.store.get(id)
          if (!session) {
            continue
          }
          let changed = false
          for (const message of session.messages) {
            if (message.role !== 'user') {
              continue
            }
            for (const file of message.files) {
              const type = types.get(file.id) ?? ''
              if (file.mimeType !== type) {
                file.mimeType = type
                changed = true
              }
            }
          }
          if (changed) {
            await tx.store.put(session)
          }
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

/**
 * 导入完成后在同一事务中替换会话、摘要和磁盘引用；提交后才清理旧原件。
 * 逐条游标复制，同一时间只读取一条记录；事务失败时整体回滚，正式数据不变。
 */
export const commitStaging = async (location?: HistoryLocation): Promise<SessionSummary[]> => {
  const summaries: SessionSummary[] = []
  const tx = await beginWrite(['sessions', 'sessionSummaries', 'files', 'sessionsStaging', 'filesStaging'])
  const next = (revision ?? 0) + 1
  const oldFiles = await tx.objectStore('files').getAll()
  const move = async (from: 'sessionsStaging' | 'filesStaging', to: 'sessions' | 'files') => {
    try {
      const target = tx.objectStore(to)
      await target.clear()
      if (to === 'sessions') {
        await tx.objectStore('sessionSummaries').clear()
      }
      for (
        let cursor = await tx.objectStore(from).openCursor();
        cursor;
        cursor = await cursor.continue()
      ) {
        await target.put(cursor.value)
        if (to === 'sessions') {
          const summary = storedSummary(cursor.value as Session)
          await tx.objectStore('sessionSummaries').put(summary)
          summaries.push(toSessionSummary(summary))
        }
      }
      await tx.objectStore(from).clear()
    } catch (error) {
      // 同步抛出的错误不会让事务自动回滚，需显式中止，避免只提交清空和部分移入。
      abortTransaction(tx)
      throw error
    }
  }
  const saveLocation = async () => {
    if (location) {
      try {
        await tx.objectStore('storagePreferences').put(location, 'historyLocation')
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    }
  }
  await Promise.all([
    move('sessionsStaging', 'sessions'),
    move('filesStaging', 'files'),
    saveLocation(),
    tx.objectStore('storagePreferences').put(next, 'historyRevision'),
    tx.done,
  ])
  advanceRevision(next)
  await cleanFiles(oldFiles.filter((file): file is DiskFile => 'diskId' in file))
  notifyHistoryChanged()
  // 直接返回本次提交的列表，调用方无需在替换成功后再发起可能失败的读取。
  return summaries
}

/** 本地存储失败不打断对话，只在控制台留痕 */
export const reportStorageError = (action: string) => (error: unknown) => {
  // eslint-disable-next-line no-console
  console.error(`[storage] ${action} failed`, error)
}
