import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { exportSavedHistory, importHistory, importFolderHistory } from './backup.js'
import {
  loadSessionSummaries,
  onHistoryChanged,
  readHistoryLocation,
  reportStorageError,
  writeHistoryLocation,
  type HistoryLocation,
} from './db.js'
import { useDrafts } from './drafts.js'
import { indexName, mirrorName } from './folderHistory.js'
import { canChooseHistoryDirectory } from './storageMode.js'
import { useChatStore } from './store.js'

const readWrite = { mode: 'readwrite' } as const
type PermissionedDirectory = FileSystemDirectoryHandle & {
  queryPermission: (options: typeof readWrite) => Promise<PermissionState>
  requestPermission: (options: typeof readWrite) => Promise<PermissionState>
}
type DirectoryWithFiles = FileSystemDirectoryHandle & {
  values: () => AsyncIterableIterator<FileSystemFileHandle | FileSystemDirectoryHandle>
}
type ExistingHistory = { directory: FileSystemDirectoryHandle; archive: FileSystemFileHandle; remaining: FileSystemFileHandle[] }
const isLegacyFile = (name: string) => name === indexName || name === mirrorName

type LocationState = {
  location: HistoryLocation | null
  legacyLocation: HistoryLocation | null
  open: boolean
  busy: boolean
  needsPermission: boolean
  failed: boolean
  restoreFailed: boolean
  pendingRestore: ExistingHistory | null
}

export const useHistoryLocation = create<LocationState>(() => ({
  location: null,
  legacyLocation: null,
  open: false,
  busy: false,
  needsPermission: false,
  failed: false,
  restoreFailed: false,
  pendingRestore: null,
}))

const { getState: get, setState: set } = useHistoryLocation
const permissionCheck = (directory: FileSystemDirectoryHandle) =>
  (directory as PermissionedDirectory).queryPermission(readWrite)
const withLocationLock = <T>(run: () => Promise<T>) =>
  navigator.locks ? navigator.locks.request('chat-demo-history-location', run) : run()

let initialized: Promise<void> | undefined
let timer: number | undefined
let saves: Promise<void> = Promise.resolve()
let restoringHistory = false

export const openHistoryLocation = () => set({ open: true, restoreFailed: false })
export const closeHistoryLocation = () => {
  if (!get().busy) {
    set({ open: false, pendingRestore: null })
  }
}

const isSavedLocation = async (location: HistoryLocation) => {
  const saved = await readHistoryLocation()
  return saved?.fileName === location.fileName && saved.directory.isSameEntry(location.directory)
}

const saveArchive = (location: HistoryLocation) => {
  const reportFailure = (error: unknown) => {
    if (get().location === location) {
      reportStorageError('history directory')(error)
      set({ failed: true })
    }
  }
  const write = async () => {
    if (get().location !== location || get().needsPermission) {
      return
    }
    try {
      if (!managedArchive.test(location.fileName)) {
        throw new Error('Invalid automatic backup filename')
      }
      if (!(await isSavedLocation(location))) {
        return
      }
      if ((await permissionCheck(location.directory)) !== 'granted') {
        if (get().location === location) {
          set({ needsPermission: true, open: true })
        }
        return
      }
      const blob = await exportSavedHistory()
      if (
        get().location !== location ||
        !(await isSavedLocation(location))
      ) {
        return
      }
      // 旧版可能由多个浏览器共用同一文件，首次写入时也要分配独立文件。
      if (!location.independent) {
        const fresh = newLocation(location.directory)
        await writeHistoryLocation(fresh)
        location = fresh
        set({ location })
      }
      await writeArchive(location, blob)
      if (get().location === location) {
        set({ failed: false })
      }
    } catch (error) {
      reportFailure(error)
    }
  }
  saves = saves
    .then(() => withLocationLock(write))
    .catch(reportFailure)
  return saves
}

export const retryHistoryLocationSave = () => {
  const { location } = get()
  return location ? saveArchive(location) : undefined
}

const flushHistoryLocationSave = () => {
  window.clearTimeout(timer)
  timer = undefined
  return retryHistoryLocationSave()
}

export const initHistoryLocation = () => {
  if (!canChooseHistoryDirectory) {
    return
  }
  initialized ??= (async () => {
    try {
      const location = await readHistoryLocation()
      if (location === undefined || (location && !managedArchive.test(location.fileName))) {
        set({ open: true, legacyLocation: location ?? null })
      } else if (location) {
        const needsPermission = (await permissionCheck(location.directory)) !== 'granted'
        // 补写关闭页面前已经提交到数据库的最新记录。
        set({ location, needsPermission, open: needsPermission })
        if (!needsPermission) {
          void saveArchive(location)
        }
      }
    } catch (error) {
      reportStorageError('read history location')(error)
      set({ open: true, failed: true })
    }
  })()
}

export const bindHistoryLocation = () => {
  if (!canChooseHistoryDirectory) {
    return
  }
  const onVisibilityChange = () => {
    if (timer !== undefined && document.visibilityState === 'hidden') {
      void flushHistoryLocationSave()
    }
  }
  const unsubscribe = onHistoryChanged(() => {
    if (!restoringHistory && get().location && !get().needsPermission) {
      window.clearTimeout(timer)
      timer = window.setTimeout(flushHistoryLocationSave, 700)
    }
  })
  document.addEventListener('visibilitychange', onVisibilityChange)
  return () => {
    unsubscribe()
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.clearTimeout(timer)
  }
}

const managedArchive = /^chat-demo-history-.+\.zip$/i
const exportedArchive = /^deepseek_data-.+\.zip$/i
const newLocation = (directory: FileSystemDirectoryHandle): HistoryLocation => ({
  directory,
  fileName: `chat-demo-history-${createId()}.zip`,
  independent: true,
})

const writeArchive = async ({ directory, fileName }: HistoryLocation, blob: Blob) => {
  let created = false
  const file = await directory.getFileHandle(fileName).catch((error: unknown) => {
    if (!(error instanceof DOMException && error.name === 'NotFoundError')) {
      throw error
    }
    created = true
    return directory.getFileHandle(fileName, { create: true })
  })
  try {
    const writer = await file.createWritable()
    try {
      await writer.write(blob)
      await writer.close()
    } catch (error) {
      await writer.abort().catch(() => {})
      throw error
    }
  } catch (error) {
    if (created) {
      await file.getFile().then(async (current) => {
        if (!current.size) {
          await directory.removeEntry(fileName)
        }
      }).catch(reportStorageError('remove empty backup'))
    }
    throw error
  }
}

const findHistoryArchives = async (directory: DirectoryWithFiles) => {
  const candidates: { handle: FileSystemFileHandle; lastModified: number }[] = []
  for await (const handle of directory.values()) {
    if (handle.kind !== 'file' ||
        (!managedArchive.test(handle.name) && !exportedArchive.test(handle.name) && !isLegacyFile(handle.name))) {
      continue
    }
    const { lastModified, size } = await handle.getFile()
    if (size) {
      candidates.push({ handle, lastModified })
    }
  }
  return candidates
    .sort((a, b) => b.lastModified - a.lastModified || a.handle.name.localeCompare(b.handle.name))
    .map(({ handle }) => handle)
}

const saveNewLocation = async (location: HistoryLocation) => {
  await withLocationLock(async () => {
    await writeHistoryLocation(location)
    set({ location, legacyLocation: null, needsPermission: false })
  })
  await saveArchive(location)
  if (!get().failed && !get().needsPermission) {
    set({ open: false })
  }
}

const restoreExistingHistory = async ({ directory, archive, remaining }: ExistingHistory) => {
  const location = newLocation(directory)
  try {
    if (timer !== undefined) {
      await flushHistoryLocationSave()
    }
    await withLocationLock(async () => {
      restoringHistory = true
      try {
        const file = await archive.getFile()
        if (isLegacyFile(archive.name)) {
          await importFolderHistory(file, location)
        } else {
          await importHistory(file, { location })
        }
        window.clearTimeout(timer)
        timer = undefined
        set({ location, legacyLocation: null, needsPermission: false, pendingRestore: null, open: false, failed: false })
      } finally {
        restoringHistory = false
      }
    })
  } catch (error) {
    reportStorageError('restore history directory')(error)
    const [next, ...rest] = remaining
    set({
      pendingRestore: next ? { directory, archive: next, remaining: rest } : null,
      restoreFailed: true,
    })
    return
  }
  await saveArchive(location)
}

export const cancelHistoryLocationRestore = () => {
  if (!get().busy) {
    set({ pendingRestore: null })
  }
}

export const confirmHistoryLocationRestore = async () => {
  const { busy, pendingRestore } = get()
  if (!busy && pendingRestore) {
    set({ busy: true })
    try {
      await restoreExistingHistory(pendingRestore)
    } finally {
      set({ busy: false })
    }
  }
}

export const chooseHistoryLocation = async () => {
  if (!canChooseHistoryDirectory || get().busy) {
    return
  }
  const picker = Reflect.get(window, 'showDirectoryPicker') as (options: {
    mode: 'readwrite'
    id: string
    startIn?: FileSystemDirectoryHandle
  }) => Promise<DirectoryWithFiles>
  set({ busy: true, failed: false, restoreFailed: false })
  try {
    const directory = await picker.call(window, {
      ...readWrite, id: 'chat-demo-history', startIn: get().legacyLocation?.directory,
    })
    const previous = await readHistoryLocation()
    const sameDirectory = previous && await directory.isSameEntry(previous.directory)
    if (sameDirectory && managedArchive.test(previous.fileName)) {
      await saveNewLocation({ ...previous, directory })
      return
    }
    const hasChats = (await loadSessionSummaries()).length > 0 || useChatStore.getState().sessions.length > 0
    // 单 JSON 是浏览器数据的镜像。直接沿用原库可保留附件、消息分支及 API 元数据。
    if (sameDirectory && previous.fileName === mirrorName && hasChats) {
      await saveNewLocation(newLocation(directory))
      return
    }
    const candidates = await findHistoryArchives(directory)
    if (sameDirectory && isLegacyFile(previous.fileName)) {
      candidates.sort((a, b) => Number(b.name === previous.fileName) - Number(a.name === previous.fileName))
    }
    const [archive, ...remaining] = candidates
    if (!archive) {
      if (sameDirectory && isLegacyFile(previous.fileName)) {
        set({ restoreFailed: true })
        return
      }
      await saveNewLocation(newLocation(directory))
      return
    }
    const selection = { directory, archive, remaining }
    if (hasChats || useDrafts.getState().drafts.size) {
      set({ pendingRestore: selection })
    } else {
      await restoreExistingHistory(selection)
    }
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) {
      reportStorageError('choose history location')(error)
      set({ failed: true })
    }
  } finally {
    set({ busy: false })
  }
}

export const authorizeHistoryLocation = async () => {
  const { location, busy } = get()
  if (!location || busy) {
    return
  }
  set({ busy: true, failed: false })
  try {
    const directory = location.directory as PermissionedDirectory
    if ((await directory.requestPermission(readWrite)) === 'granted') {
      set({ needsPermission: false })
      await saveArchive(location)
      if (!get().failed && !get().needsPermission) {
        set({ open: false })
      }
    }
  } catch (error) {
    reportStorageError('authorize history location')(error)
    set({ failed: true })
  } finally {
    set({ busy: false })
  }
}

export const selectBrowserHistory = async () => {
  if (get().busy) {
    return
  }
  set({ busy: true })
  try {
    await withLocationLock(async () => {
      await writeHistoryLocation(null)
      set({ location: null, legacyLocation: null, open: false, failed: false, needsPermission: false, restoreFailed: false })
    })
  } catch (error) {
    reportStorageError('save history preference')(error)
    set({ failed: true })
  } finally {
    set({ busy: false })
  }
}
