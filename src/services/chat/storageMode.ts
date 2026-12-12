const mobileDevice =
  /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

// The attachment service binds to loopback. Static deployments keep originals in IndexedDB.
const localService = ['localhost', '127.0.0.1'].includes(window.location.hostname)
export const useBrowserAttachments = !__DEV_BUILD__ && (mobileDevice || !localService)
export const canChooseHistoryDirectory =
  !__DEV_BUILD__ &&
  !mobileDevice &&
  typeof Reflect.get(window, 'showDirectoryPicker') === 'function'
