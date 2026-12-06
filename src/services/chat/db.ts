import * as browser from './browserDb.js'
import { FolderHistory, indexName, readIndex } from './folderHistory.js'
import { canChooseHistoryDirectory } from './storageMode.js'
import type { Session, SessionSummary } from './types.js'

export { readHistoryLocation, reportStorageError } from './browserDb.js'
export type { HistoryLocation, StoredFile } from './browserDb.js'
type Location = browser.HistoryLocation

let active: Location | null = null
let stage: FolderHistory | undefined
let queue: Promise<unknown> = Promise.resolve()

export const useSavedFolder = (location: Location) => {
  active = location
}

// 文件系统没有跨文件事务。各标签页共用写锁，目录切换与普通读写也按同一顺序执行。
function locked<T>(operation: () => Promise<T>): Promise<T> {
  const run = async () => {
    if (canChooseHistoryDirectory) {
      const saved = await browser.readHistoryLocation()
      if (
        saved?.fileName === indexName
          ? !active || !(await saved.directory.isSameEntry(active.directory))
          : active !== null
      ) {
        throw new Error('Chat storage changed in another tab. Reload to continue.')
      }
    }
    return operation()
  }
  const task = queue.then(() =>
    canChooseHistoryDirectory && navigator.locks
      ? navigator.locks.request('chat-demo-history-location', run)
      : run()
  )
  queue = task.catch(() => {})
  return task
}

async function openFolder(location: Location) {
  const index = await readIndex(location.directory)
  if (!index) {
    throw new DOMException('Chat folder index is missing', 'NotFoundError')
  }
  return new FolderHistory(location.directory, index)
}

function read<T>(
  fromBrowser: () => Promise<T>,
  fromDisk: (folder: FolderHistory) => T | Promise<T>
) {
  return locked(async () => (active ? fromDisk(await openFolder(active)) : fromBrowser()))
}

async function edit(location: Location, change: (folder: FolderHistory) => Promise<void> | void) {
  const folder = await openFolder(location)
  const original = structuredClone(folder.index)
  try {
    await change(folder)
    await folder.commit(original)
  } catch (error) {
    await folder.discard()
    throw error
  }
}

export const loadSessionSummaries = () =>
  read(browser.loadSessionSummaries, (folder) => folder.summaries())
export const loadSession = (id: string) =>
  read(
    () => browser.loadSession(id),
    (folder) => folder.session(id)
  )
export const loadFile = (id: string) =>
  read(
    () => browser.loadFile(id),
    (folder) => folder.file(id)
  )
export const migrateAttachments = () =>
  locked(async () => {
    if (!active) {
      await browser.migrateAttachments()
    }
  })
export const flushSaves = async () => {
  await queue
  await browser.flushSaves()
}

export const saveSession = (session: Session, files: browser.StoredFile[] = []) =>
  locked(() =>
    active
      ? edit(active, async (folder) => {
          const fileCount = folder.index.files.length
          for (const file of files) {
            await folder.putFile(file)
          }
          await folder.putSession(session, folder.index.files.length === fileCount)
        })
      : browser.saveSession(session, files)
  )

export const renameSession = (id: string, title: string) =>
  locked(() =>
    active
      ? edit(active, (folder) => {
          const entry = folder.index.sessions.find((s) => s.id === id)
          if (entry) {
            entry.title = title
          }
        })
      : browser.renameSession(id, title)
  )

export const setSessionsPinned = (ids: ReadonlySet<string>, pinned: boolean) =>
  locked(() =>
    active
      ? edit(active, (folder) => {
          for (const id of ids) {
            const entry = folder.index.sessions.find((s) => s.id === id)
            if (!entry) {
              throw new Error('Session could not be found')
            }
            entry.pinned = pinned
          }
        })
      : browser.setSessionsPinned(ids, pinned)
  )

export const deleteSession = (id: string) =>
  locked(() =>
    active
      ? edit(active, (folder) => {
          folder.index.sessions = folder.index.sessions.filter((s) => s.id !== id)
          const used = new Set(folder.index.sessions.flatMap((s) => s.fileIds))
          folder.index.files = folder.index.files.filter((f) => used.has(f.id))
        })
      : browser.deleteSession(id)
  )

const staging = (location: Location) => (stage ??= new FolderHistory(location.directory))

export const clearStaging = () =>
  locked(async () => {
    if (active) {
      await stage?.discard()
      stage = undefined
    } else {
      await browser.clearStaging()
    }
  })

export const addStagingSessions = (sessions: Session[]) =>
  locked(async () => {
    if (!active) {
      return browser.addStagingSessions(sessions)
    }
    for (const session of sessions) {
      await staging(active).putSession(session)
    }
  })

export const saveStagingFiles = (files: browser.StoredFile[]) =>
  locked(async () => {
    if (!active) {
      return browser.saveStagingFiles(files)
    }
    for (const file of files) {
      await staging(active).putFile(file, true)
    }
  })

export const updateStagingFileTypes = (
  types: ReadonlyMap<string, string>,
  ids: ReadonlySet<string>
) =>
  locked(async () => {
    if (!active) {
      return browser.updateStagingFileTypes(types, ids)
    }
    const folder = staging(active)
    for (const id of ids) {
      const session = await folder.session(id)
      if (!session) {
        continue
      }
      for (const message of session.messages) {
        if (message.role === 'user') {
          for (const file of message.files) {
            file.mimeType = types.get(file.id) ?? ''
          }
        }
      }
      await folder.putSession(session, true)
    }
  })

export const commitStaging = () =>
  locked(async () => {
    if (!active) {
      return browser.commitStaging()
    }
    const folder = staging(active)
    const old = await openFolder(active)
    await folder.commit(old.index)
    stage = undefined
    return folder.summaries()
  })

export const switchHistoryFolder = (
  directory: FileSystemDirectoryHandle | null,
  legacySessions?: Session[],
  existing = false
): Promise<SessionSummary[]> =>
  locked(async () => {
    let source: FolderHistory | undefined
    if (active && !existing) {
      try {
        source = await openFolder(active)
      } catch (error) {
        // 显式切回浏览器时，无法访问的目录留在原处，重新选择即可打开。
        if (
          directory ||
          !(error instanceof DOMException) ||
          !['NotAllowedError', 'NotFoundError'].includes(error.name)
        ) {
          throw error
        }
      }
    }
    const sourceSessions = () => (source ? source.summaries() : browser.loadSessionSummaries())
    const sourceSession = (id: string) => (source ? source.session(id) : browser.loadSession(id))
    const sourceFile = (id: string) => (source ? source.file(id) : browser.loadFile(id))

    if (!directory && !source) {
      const summaries = await browser.loadSessionSummaries()
      await browser.writeHistoryLocation(null)
      active = null
      return summaries
    }

    const index = directory ? await readIndex(directory) : undefined
    if (directory && Boolean(index) !== existing) {
      throw new Error('Chat folder changed during selection')
    }
    const destination = directory ? new FolderHistory(directory, index) : undefined
    if (!index) {
      const copied = new Set<string>()
      if (!destination) {
        await browser.clearStaging()
      }
      try {
        const summaries = legacySessions ?? (await sourceSessions())
        for (const summary of summaries) {
          const session =
            'messages' in summary ? (summary as Session) : await sourceSession(summary.id)
          if (!session) {
            throw new Error('Chat disappeared during migration')
          }
          for (const message of session.messages) {
            if (message.role !== 'user') {
              continue
            }
            for (const attachment of message.files) {
              if (copied.has(attachment.id)) {
                continue
              }
              const blob = await sourceFile(attachment.id)
              if (blob) {
                const file = { id: attachment.id, blob }
                if (destination) {
                  await destination.putFile(file)
                } else {
                  await browser.saveStagingFiles([file])
                }
                attachment.mimeType ||= blob.type
              }
              copied.add(attachment.id)
            }
          }
          if (destination) {
            await destination.putSession(session)
          } else {
            await browser.addStagingSessions([session])
          }
        }
        if (destination) {
          await destination.commit()
        }
      } catch (error) {
        if (destination) {
          await destination.discard()
        } else {
          await browser.clearStaging()
        }
        throw error
      }
    }
    if (directory && destination) {
      const location = { directory, fileName: indexName }
      // 校验已有目录的正文与原件可读，再释放浏览器中的原数据。
      if (index) {
        for (const s of index.sessions) {
          await destination.session(s.id)
        }
        for (const f of index.files) {
          await destination.file(f.id)
        }
      }
      await browser.finishFolderSwitch(location)
      active = location
      return destination.summaries()
    }
    const summaries = await browser.commitStaging(true)
    active = null
    return summaries
  })
