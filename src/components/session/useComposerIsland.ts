import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type {
  ActiveMessageComposer,
  CloseMessageComposer,
  MessageComposer,
} from '../chatInput/messageComposer.js'

/** 读取主题里的时长与曲线，减少动态效果时时长为 0。 */
const motion = () => {
  const style = getComputedStyle(document.body)
  const raw = style.getPropertyValue('--ds-transition-duration-slow').trim()
  const value = parseFloat(raw)
  const duration = raw.endsWith('ms') ? value : value * 1000
  return {
    duration: Number.isFinite(duration) ? duration : 300,
    easing: style.getPropertyValue('--ds-sheet-ease').trim() || 'cubic-bezier(0.32, 0.72, 0, 1)',
  }
}

/**
 * 随模式替换的内容。编辑与输入共用标了 data-island-keep 的底部功能栏，不参与淡入；
 * 选择文本没有功能栏，从它收起时整个输入区都要淡入。
 */
const swappedContent = (composer: HTMLElement, all = false) =>
  Array.from(
    composer.querySelectorAll<HTMLElement>(all ? ':scope > *' : ':scope > :not([data-island-keep])')
  )

/**
 * 移动端「编辑」「选择文本」把输入框原地变成对应的面板，像灵动岛一样：
 * 输入框贴着底边向上长高，原位置留出同样高度的占位，消息列表不重排。
 *
 * 模式与外形分开管理：内容由 panel 决定，外形由输入框上的 data-island 决定。
 * 收起时外框和遮罩一起过渡，面板内容淡出后再显示原草稿。
 */
export const useComposerIsland = (enabled: boolean) => {
  const composerRef = useRef<HTMLDivElement>(null)
  const slotRef = useRef<HTMLDivElement>(null)
  const maskRef = useRef<HTMLButtonElement>(null)
  const [state, setState] = useState<(ActiveMessageComposer & { exiting: boolean }) | null>(null)
  const present = enabled ? state : null
  const latest = useRef(present)
  latest.current = present
  /** 本组件发起的动画；中途切换时只取消这些，不影响内容自身的 CSS 动画 */
  const running = useRef<Animation[]>([])

  const play = (element: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
    const animation = element.animate(keyframes, options)
    running.current.push(animation)
    return animation
  }
  const cancelRunning = () => {
    running.current.forEach((animation) => animation.cancel())
    running.current = []
  }

  const open = useCallback((panel: MessageComposer) => {
    const composer = composerRef.current
    if (!composer || composer.inert) {
      return
    }
    setState((current) => ({
      panel,
      restHeight: current?.restHeight ?? composer.offsetHeight,
      exiting: false,
    }))
  }, [])

  const isPresent = present !== null
  useLayoutEffect(() => {
    const composer = composerRef.current
    const slot = slotRef.current
    const current = latest.current
    if (!isPresent || !composer || !slot || !current) {
      return
    }
    // 占位保持展开前的高度；输入框改为贴底的绝对定位后按新内容测出展开高度，再从原高度长上去。
    slot.style.setProperty('--composer-rest-height', `${current.restHeight}px`)
    composer.dataset.island = ''
    const { duration, easing } = motion()
    const height = composer.offsetHeight
    cancelRunning()
    play(composer, [{ height: `${current.restHeight}px` }, { height: `${height}px` }], {
      duration,
      easing,
    })
    if (maskRef.current) {
      play(maskRef.current, [{ opacity: 0 }, { opacity: 1 }], { duration, easing })
    }
    for (const element of swappedContent(composer)) {
      play(element, [{ opacity: 0 }, { opacity: 1 }], {
        duration: duration * 0.6,
        delay: duration * 0.1,
        easing: 'ease-out',
        fill: 'backwards',
      })
    }
    return () => {
      cancelRunning()
      slot.style.removeProperty('--composer-rest-height')
      delete composer.dataset.island
      composer.inert = false
    }
  }, [isPresent])

  useEffect(() => {
    if (!enabled) {
      setState(null)
    }
  }, [enabled])

  const close: CloseMessageComposer = useCallback(() => {
    const composer = composerRef.current
    const current = latest.current
    if (!composer || !current || composer.inert) {
      return
    }
    if (
      document.activeElement instanceof HTMLElement &&
      composer.contains(document.activeElement)
    ) {
      document.activeElement.blur()
    }
    // 先记下当前的实际高度和透明度，展开途中收起也能接上。
    const mask = maskRef.current
    const from = getComputedStyle(composer).height
    const maskFrom = mask ? getComputedStyle(mask).opacity : '1'
    const outgoing = swappedContent(composer).map((element) => ({
      element,
      opacity: getComputedStyle(element).opacity,
    }))
    cancelRunning()
    const duration = Math.min(motion().duration, 160)
    if (duration === 0) {
      flushSync(() => setState(null))
      return
    }
    composer.inert = true
    const options = { duration, easing: 'cubic-bezier(0.2, 0.65, 0.3, 1)', fill: 'forwards' } as const
    const shrink = play(
      composer,
      [{ height: from }, { height: `${current.restHeight}px` }],
      options
    )
    if (mask) {
      play(mask, [{ opacity: maskFrom }, { opacity: 0 }], options)
    }
    const fades = outgoing.map(({ element, opacity }) =>
      play(element, [{ opacity }, { opacity: 0 }], {
        duration: duration * 0.3,
        easing: 'ease-in',
        fill: 'forwards',
      })
    )
    Promise.all(fades.map((animation) => animation.finished)).then(
      () => {
        if (!composer.inert || !running.current.includes(shrink)) {
          return
        }
        flushSync(() => setState((value) => value && { ...value, exiting: true }))
        fades.forEach((animation) => animation.cancel())
        for (const element of swappedContent(composer, current.panel.kind === 'text')) {
          play(element, [{ opacity: 0 }, { opacity: 1 }], {
            duration: duration * 0.5,
            easing: 'ease-out',
          })
        }
      },
      () => {}
    )
    shrink.finished.then(
      // 先在同一帧内撤掉遮罩和外形，再取消停在终点的动画，避免回弹一帧。
      () => flushSync(() => setState(null)),
      () => {}
    )
  }, [])

  const selectingText = present?.panel.kind === 'text' && !present.exiting
  useLayoutEffect(() => {
    const composer = composerRef.current
    if (!selectingText || !composer) {
      return
    }
    let start: Touch | null = null
    let startHeight = 0
    let distance = 0
    let inText = false
    const hasSelection = () => {
      const selection = window.getSelection()
      return selection && !selection.isCollapsed && composer.contains(selection.anchorNode)
    }
    const release = (dismiss: boolean) => {
      start = null
      if (!composer.style.height) {
        return
      }
      if (dismiss) {
        close()
        composer.style.removeProperty('height')
      } else {
        const from = composer.offsetHeight
        composer.style.removeProperty('height')
        const { duration, easing } = motion()
        play(composer, [{ height: `${from}px` }, { height: `${composer.offsetHeight}px` }], {
          duration: Math.min(duration, 160),
          easing,
        })
      }
    }
    const begin = (event: TouchEvent) => {
      release(false)
      if (event.touches.length !== 1 || composer.inert || !(event.target instanceof Element)) {
        return
      }
      const body = event.target.closest<HTMLElement>('[data-selectable-message-text]')
      if (event.target.closest('button') || (body && (body.scrollTop > 0 || hasSelection()))) {
        return
      }
      inText = Boolean(body)
      start = event.touches[0]
      distance = 0
    }
    const move = (event: TouchEvent) => {
      if (!start) {
        return
      }
      const touch = event.touches[0]
      if (!event.cancelable || event.touches.length !== 1 || (inText && hasSelection())) {
        release(false)
        return
      }
      const dy = touch.clientY - start.clientY
      if (!composer.style.height) {
        const dx = Math.abs(touch.clientX - start.clientX)
        if (Math.max(Math.abs(dy), dx) < 5) {
          return
        }
        if (dy <= dx) {
          start = null
          return
        }
        startHeight = composer.offsetHeight
        cancelRunning()
      }
      event.preventDefault()
      distance = Math.max(0, dy)
      composer.style.height = `${Math.max(latest.current?.restHeight ?? 0, startHeight - distance)}px`
    }
    const end = (event: TouchEvent) => release(event.type === 'touchend' && distance >= 48)
    composer.addEventListener('touchstart', begin, { passive: true })
    composer.addEventListener('touchmove', move, { passive: false })
    composer.addEventListener('touchend', end)
    composer.addEventListener('touchcancel', end)
    return () => {
      composer.removeEventListener('touchstart', begin)
      composer.removeEventListener('touchmove', move)
      composer.removeEventListener('touchend', end)
      composer.removeEventListener('touchcancel', end)
      composer.style.removeProperty('height')
    }
  }, [selectingText, close])

  return {
    composerRef,
    slotRef,
    maskRef,
    /** 面板内容淡出后切回普通输入框 */
    active: present && !present.exiting ? present : null,
    /** 外形与遮罩是否在场，包括收起动画期间 */
    present: isPresent,
    open,
    close,
  }
}
