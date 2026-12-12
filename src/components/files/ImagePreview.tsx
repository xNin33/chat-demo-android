import type { CropRequest } from '../../services/chat/store.js'
import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  isAndroidApp,
  saveAndroidPhoto,
  setGalleryFullscreen,
} from '../../services/androidPhotos.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import { PhotoCrop } from '../chatInput/PhotoCrop.js'
import { IconCloseOutline16, IconDownloadOutline16 } from '../base/icons.js'
import { closeAnimatedDialog } from '../base/playExit.js'
import styles from './ImagePreview.module.css'

const FIT = { scale: 1, x: 0, y: 0 }

const constrainView = (view: typeof FIT, stage: HTMLElement, photo: HTMLElement) => {
  const maxX = Math.max(0, photo.offsetWidth * view.scale - stage.clientWidth) / 2
  const maxY = Math.max(0, photo.offsetHeight * view.scale - stage.clientHeight) / 2
  return {
    scale: view.scale,
    x: Math.min(maxX, Math.max(-maxX, view.x)),
    y: Math.min(maxY, Math.max(-maxY, view.y)),
  }
}

const zoomAt = (
  view: typeof FIT,
  scale: number,
  viewport: HTMLElement,
  photo: HTMLElement,
  point?: { clientX: number; clientY: number }
) => {
  const bounds = viewport.getBoundingClientRect()
  const x = point ? point.clientX - bounds.left - bounds.width / 2 : 0
  const y = point ? point.clientY - bounds.top - bounds.height / 2 : 0
  const ratio = scale / view.scale
  return constrainView(
    { scale, x: x + (view.x - x) * ratio, y: y + (view.y - y) * ratio },
    viewport,
    photo
  )
}

export const ImagePreview = ({
  src,
  name,
  onClose,
  onStep,
  onCrop,
}: {
  src: string | undefined
  name: string
  onClose: () => void
  onCrop?: (file: CropRequest) => Promise<boolean>
  onStep?: (direction: -1 | 1) => void
}) => {
  const t = useTranslate()
  const ref = useRef<HTMLDialogElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const photo = useRef<HTMLButtonElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const sending = useRef<AbortController>()
  const [editing, setEditing] = useState<File>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [view, setView] = useState(FIT)
  const [dragging, setDragging] = useState(false)
  const gesture = useRef<{
    id: number
    startX: number
    startY: number
    x: number
    y: number
  } | null>(null)
  const touches = useRef(new Map<number, { x: number; y: number }>())
  const pinch = useRef<{ distance: number; view: typeof FIT; x: number; y: number }>()
  const moved = useRef(false)
  const zoomed = view.scale > 1
  const zoomLabel = t(zoomed ? 'zoomOutImage' : 'zoomInImage')

  useLayoutEffect(() => {
    ref.current?.showModal()
    if (isAndroidApp) {
      setGalleryFullscreen(true)
      return () => {
        sending.current?.abort()
        setGalleryFullscreen(false)
      }
    }
    return undefined
  }, [])

  useLayoutEffect(() => {
    setNotice('')
    setView(FIT)
    setDragging(false)
    gesture.current = null
    touches.current.clear()
    pinch.current = undefined
    moved.current = false
    const viewport = stage.current
    const imageButton = photo.current
    if (!viewport || !imageButton) {
      return
    }
    const observer = new ResizeObserver(() => {
      setView((current) => {
        if (current.scale === 1) {
          return current
        }
        const next = constrainView(current, viewport, imageButton)
        return next.x === current.x && next.y === current.y ? current : next
      })
    })
    observer.observe(viewport)
    observer.observe(imageButton)
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const originalWidth = image.current?.naturalWidth
      if (gesture.current || !event.deltaY || !originalWidth || !imageButton.offsetWidth) {
        return
      }
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1
      const factor = Math.exp(-event.deltaY * unit * 0.002)
      const maxScale = Math.max(6, originalWidth / imageButton.offsetWidth)
      setView((current) => {
        const scale = Math.max(1, Math.min(maxScale, current.scale * factor))
        if (scale === current.scale) {
          return current
        }
        return scale === 1 ? FIT : zoomAt(current, scale, viewport, imageButton, event)
      })
    }
    viewport.addEventListener('wheel', wheel, { passive: false })
    return () => {
      observer.disconnect()
      viewport.removeEventListener('wheel', wheel)
    }
  }, [src])

  const selectAction = async (crop: boolean) => {
    if (!src || busy) {
      return
    }
    setNotice('')
    setBusy(true)
    try {
      const blob = await (await fetch(src)).blob()
      const file = new File([blob], name, { type: blob.type })
      if (crop) {
        setEditing(file)
      } else if (await saveAndroidPhoto(file)) {
        setNotice(t('photoSaved'))
      }
    } catch {
      setNotice(t(crop ? 'cropPhotoFailed' : 'photoSaveFailed'))
    } finally {
      setBusy(false)
    }
  }

  const submitCrop = async (file: File) => {
    setEditing(undefined)
    setBusy(true)
    const controller = new AbortController()
    sending.current = controller
    setNotice(t('cropSending'))
    try {
      if (await onCrop?.({ file, signal: controller.signal })) {
        stopReadAloud()
        onClose()
      } else {
        setNotice(t('cropSendFailed'))
      }
    } catch {
      setNotice(t('cropSendFailed'))
    } finally {
      sending.current = undefined
      setBusy(false)
    }
  }

  const toggleZoom = (event: MouseEvent<HTMLButtonElement>) => {
    if (event.detail && moved.current) {
      moved.current = false
      return
    }
    if (zoomed) {
      setView(FIT)
      return
    }
    const viewport = stage.current
    const imageButton = photo.current
    const originalWidth = image.current?.naturalWidth
    if (!viewport || !imageButton || !originalWidth || !imageButton.offsetWidth) {
      return
    }
    const scale = Math.max(2, originalWidth / imageButton.offsetWidth)
    setView(zoomAt(view, scale, viewport, imageButton, event.detail ? event : undefined))
  }

  return (
    <dialog
      ref={ref}
      className={styles.preview}
      data-gallery={isAndroidApp || undefined}
      aria-label={t('previewImage', { name })}
      onClose={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
      onClick={(event) => {
        if (!busy && (event.target === event.currentTarget || event.target === stage.current)) {
          closeAnimatedDialog(event.currentTarget)
        }
      }}
      onCancel={(event) => {
        event.preventDefault()
        if ((!busy || sending.current) && event.target === event.currentTarget) {
          sending.current?.abort()
          closeAnimatedDialog(event.currentTarget)
        }
      }}
      onKeyDown={(event) => {
        if (
          !busy &&
          !editing &&
          onStep &&
          (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
        ) {
          event.preventDefault()
          onStep(event.key === 'ArrowLeft' ? -1 : 1)
        }
      }}
    >
      <div ref={stage} className={styles.stage}>
        <button
          ref={photo}
          type="button"
          className={styles.photo}
          data-zoomed={zoomed}
          data-dragging={dragging}
          aria-label={zoomLabel}
          disabled={!src}
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
          onClick={(event) => toggleZoom(event)}
          onPointerDown={(event) => {
            if (isAndroidApp && event.pointerType === 'touch') {
              const points = touches.current
              if (points.size >= 2) {
                return
              }
              points.set(event.pointerId, { x: event.clientX, y: event.clientY })
              event.currentTarget.setPointerCapture(event.pointerId)
              if (points.size === 2) {
                const [a, b] = points.values()
                pinch.current = {
                  distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
                  view,
                  x: (a.x + b.x) / 2,
                  y: (a.y + b.y) / 2,
                }
                gesture.current = null
                moved.current = true
                setDragging(true)
                return
              }
            }
            if (event.button !== 0 || !event.isPrimary) {
              return
            }
            moved.current = false
            if (zoomed) {
              gesture.current = {
                id: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                x: view.x,
                y: view.y,
              }
              event.currentTarget.setPointerCapture(event.pointerId)
            }
          }}
          onPointerMove={(event) => {
            const start = gesture.current
            const viewport = stage.current
            if (touches.current.has(event.pointerId)) {
              touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
              const initial = pinch.current
              if (initial && viewport) {
                const [a, b] = touches.current.values()
                const ratio = Math.hypot(a.x - b.x, a.y - b.y) / initial.distance
                const scale = Math.min(8, Math.max(1, initial.view.scale * ratio))
                const next = zoomAt(initial.view, scale, viewport, event.currentTarget, {
                  clientX: initial.x,
                  clientY: initial.y,
                })
                next.x += (a.x + b.x) / 2 - initial.x
                next.y += (a.y + b.y) / 2 - initial.y
                setView(constrainView(next, viewport, event.currentTarget))
                return
              }
            }
            if (!start || start.id !== event.pointerId || !viewport) {
              return
            }
            const dx = event.clientX - start.startX
            const dy = event.clientY - start.startY
            if (!moved.current && Math.hypot(dx, dy) < 4) {
              return
            }
            moved.current = true
            setDragging(true)
            setView(
              constrainView(
                { scale: view.scale, x: start.x + dx, y: start.y + dy },
                viewport,
                event.currentTarget
              )
            )
          }}
          onLostPointerCapture={(event) => {
            if (touches.current.delete(event.pointerId) && pinch.current) {
              pinch.current = undefined
              setDragging(false)
            }
            if (gesture.current?.id === event.pointerId) {
              gesture.current = null
              setDragging(false)
            }
          }}
        >
          {src && <img ref={image} src={src} alt={name} draggable={false} />}
        </button>
      </div>
      <button
        type="button"
        className={styles.close}
        disabled={busy && !sending.current}
        aria-label={t('close')}
        onClick={() => {
          sending.current?.abort()
          closeAnimatedDialog(ref.current)
        }}
      >
        <IconCloseOutline16 />
      </button>
      {isAndroidApp && (
        <div className={styles.actions}>
          {notice && <span role="status">{notice}</span>}
          <button
            type="button"
            disabled={!src || busy}
            aria-label={t('downloadFile')}
            onClick={() => void selectAction(false)}
          >
            <IconDownloadOutline16 />
          </button>
          {onCrop && (
            <button
              type="button"
              disabled={!src || busy}
              aria-label={t('cropAndSend')}
              onClick={() => void selectAction(true)}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M6 3v15h15M3 6h15v15" />
              </svg>
            </button>
          )}
        </div>
      )}
      {editing && (
        <PhotoCrop
          file={editing}
          onClose={() => setEditing(undefined)}
          onConfirm={(file) => void submitCrop(file)}
          send
        />
      )}
    </dialog>
  )
}
