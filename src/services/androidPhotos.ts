type NativeBridge = {
  getPlatform(): string
  nativePromise(
    plugin: string,
    method: string,
    data: object
  ): Promise<{ ready?: boolean } | undefined>
}

const bridge = (window as Window & { Capacitor?: NativeBridge }).Capacitor
export const isAndroidApp = bridge?.getPlatform() === 'android'

export const setGalleryFullscreen = (enabled: boolean) => {
  void bridge?.nativePromise('PhotoActions', 'fullscreen', { enabled }).catch(() => {})
}

// 分块传递原始文件，避免一次把整张大图编码到桥接消息中。
export const saveAndroidPhoto = async (file: File) => {
  const result = await bridge?.nativePromise('PhotoActions', 'chooseDestination', {
    name: file.name,
    type: file.type || 'image/jpeg',
  })
  if (!result?.ready) {
    return false
  }
  const size = 384 * 1024
  for (let offset = 0; offset < file.size; offset += size) {
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result).split(',')[1])
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(file.slice(offset, offset + size))
    })
    await bridge?.nativePromise('PhotoActions', 'writeChunk', {
      data,
      last: offset + size >= file.size,
    })
  }
  return true
}
