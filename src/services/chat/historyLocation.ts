import { create } from 'zustand'
import { changeFolder } from './backup.js'
import { indexName, readIndex } from './folderHistory.js'
import {
  loadSessionSummaries,
  readHistoryLocation,
  reportStorageError,
  useSavedFolder,
  type HistoryLocation,
} from './db.js'
import { useDrafts } from './drafts.js'
import { canChooseHistoryDirectory } from './storageMode.js'
import { initChat, retrySaveSessions, useChatStore } from './store.js'
import type { Session } from './types.js'

const readWrite = { mode: 'readwrite' } as const
type PermissionedDirectory = FileSystemDirectoryHandle & {
  queryPermission: (options: typeof readWrite) => Promise<PermissionState>
  requestPermission: (options: typeof readWrite) => Promise<PermissionState>
}
type DirectoryWithFiles = FileSystemDirectoryHandle & {
  values: () => AsyncIterableIterator<FileSystemFileHandle | FileSystemDirectoryHandle>
}
const historyFileName = 'chat-demo-history.json'
type ExistingHistory = {
  directory: FileSystemDirectoryHandle
  sessions?: Session[]
  indexed?: boolean
}

type LocationState = {
  location: HistoryLocation | null
  open: boolean
  busy: boolean
  needsPermission: boolean
  failed: boolean
  restoreFailed: boolean
  pendingRestore: ExistingHistory | null
}

export const useHistoryLocation = create<LocationState>(() => ({
  location: null,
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
export const openHistoryLocation = () => set({ open: true, restoreFailed: false })
export const closeHistoryLocation = () => {
  if (!get().busy) {
    set({ open: false, pendingRestore: null })
  }
}

const initHistoryLocation = async () => {
  if (!canChooseHistoryDirectory) {
    return
  }
  const location = await readHistoryLocation()
  if (location?.fileName === indexName) {
    useSavedFolder(location)
    const needsPermission = (await permissionCheck(location.directory)) !== 'granted'
    set({ location, needsPermission, open: needsPermission })
  } else if (
    location &&
    (await permissionCheck(location.directory)) === 'granted' &&
    !(await readIndex(location.directory))
  ) {
    // 已获授权的旧目录直接升级，浏览器中的原始会话比旧导出格式更完整。
    const summaries = await loadSessionSummaries()
    const legacy = summaries.length
      ? null
      : await readDirectoryHistory(location.directory as DirectoryWithFiles)
    await activate(legacy ?? { directory: location.directory })
  } else if (location !== null) {
    set({ open: true })
  }
}

export const initializeChatStorage = async () => {
  try {
    await initHistoryLocation()
    await initChat()
  } catch (error) {
    reportStorageError('initialize chat storage')(error)
    set({ open: true, failed: true })
    useChatStore.setState({ initError: true })
  }
}

const readDirectoryHistory = async (
  directory: DirectoryWithFiles
): Promise<ExistingHistory | null> => {
  if (await readIndex(directory)) {
    return { directory, indexed: true }
  }
  const { checkManifest, readSessionFile } = await import('./history/schema.js')
  const { toLocalSession } = await import('./history/toLocal.js')
  const sessions: Session[] = []
  const ids = new Set<string>()
  const add = (value: unknown) => {
    const { session } = toLocalSession(readSessionFile(value))
    if (ids.has(session.id)) {
      throw new Error('Duplicate session in history folder')
    }
    ids.add(session.id)
    sessions.push(session)
  }
  const addHistory = (data: unknown) => {
    checkManifest(data)
    if (
      !data ||
      typeof data !== 'object' ||
      !('sessions' in data) ||
      !Array.isArray(data.sessions)
    ) {
      throw new Error('Invalid chat history JSON')
    }
    data.sessions.forEach(add)
  }
  const files: FileSystemFileHandle[] = []
  for await (const entry of directory.values()) {
    if (entry.kind !== 'file') {
      continue
    }
    if (entry.name === historyFileName) {
      const data: unknown = JSON.parse(await (await entry.getFile()).text())
      addHistory(data)
      return { directory, sessions }
    }
    if (entry.name.toLowerCase().endsWith('.json')) {
      files.push(entry)
    }
  }
  // 也支持直接选择解压导出文件后的 chat_sessions 目录。
  let found = false
  for (const file of files) {
    const data: unknown = JSON.parse(await (await file.getFile()).text())
    if (!data || typeof data !== 'object') {
      continue
    }
    if ('current_message_id' in data) {
      add(data)
      found = true
    } else if ('export_format_version' in data && 'sessions' in data) {
      addHistory(data)
      found = true
    }
  }
  return found ? { directory, sessions } : null
}

const activate = async ({ directory, sessions, indexed }: ExistingHistory) => {
  await changeFolder(directory, sessions, indexed)
  set({
    location: { directory, fileName: indexName },
    needsPermission: false,
    pendingRestore: null,
    open: false,
    failed: false,
    restoreFailed: false,
  })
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
      await activate(pendingRestore)
    } catch (error) {
      reportStorageError('activate chat folder')(error)
      set({ pendingRestore: null, restoreFailed: true })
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
  }) => Promise<DirectoryWithFiles>
  set({ busy: true, failed: false, restoreFailed: false })
  try {
    const directory = await picker.call(window, { ...readWrite, id: 'chat-demo-history' })
    const previous = await readHistoryLocation()
    if (
      get().location &&
      previous?.fileName === indexName &&
      (await previous.directory.isSameEntry(directory))
    ) {
      set({ open: false, needsPermission: false })
      await initChat()
      retrySaveSessions()
      return
    }
    const selection = await readDirectoryHistory(directory)
    // 旧版镜像不含部分运行时字段；原目录升级时优先使用浏览器中已提交的会话。
    const state = useChatStore.getState()
    const hasChats =
      state.sessions.length > 0 ||
      (!state.ready && !get().location && (await loadSessionSummaries()).length > 0)
    const sameLegacyFolder =
      previous &&
      previous.fileName !== indexName &&
      (await previous.directory.isSameEntry(directory)) &&
      hasChats
    if (!selection || (!selection.indexed && sameLegacyFolder)) {
      await activate({ directory })
    } else if (hasChats || useDrafts.getState().drafts.size) {
      set({ pendingRestore: selection })
    } else {
      await activate(selection)
    }
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) {
      reportStorageError('choose history location')(error)
      set({ restoreFailed: true })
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
      await initChat()
      retrySaveSessions()
      set({ open: false })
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
    await changeFolder(null)
    set({
      location: null,
      open: false,
      failed: false,
      needsPermission: false,
      restoreFailed: false,
    })
  } catch (error) {
    reportStorageError('save history preference')(error)
    set({ failed: true })
  } finally {
    set({ busy: false })
  }
}
