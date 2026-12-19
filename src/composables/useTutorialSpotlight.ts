import { computed, onMounted, onUnmounted, ref, watch } from 'vue'

const targets = [
  '[data-tutorial-highlight]',
  "[data-tutorial-carousel='next'] .carousel__next",
  "[data-tutorial-carousel='previous'] .carousel__prev",
].join(',')

function findTargets() {
  const candidates = Array.from(document.querySelectorAll<HTMLElement>(targets)).filter(element => {
    if (element.matches(':disabled, [aria-disabled=true]') || element.closest('[aria-hidden=true], .carousel__slide:not(.carousel__slide--active)')) return false
    const variant = element.dataset.tutorialHighlight ?? 'mobile'
    if (variant === 'mobile' && !matchMedia('(max-width: 600px)').matches) return false
    if (variant === 'compact' && matchMedia('(min-width: 40rem)').matches) return false
    return element.getClientRects().length && getComputedStyle(element).visibility === 'visible'
  })
  // 投票與登入保留整組選項，不暗示特定選擇。
  const first = candidates[0]
  if (!first) return []
  if (first.matches('input[type=checkbox]')) return [first.closest('label') ?? first]
  return candidates.filter(element => element.parentElement === first.parentElement)
}

type Bounds = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>

export function visibleTutorialBounds(rects: Bounds[], viewport: Bounds): Bounds | undefined {
  let visible: Bounds | undefined
  for (const rect of rects) {
    const left = Math.max(viewport.left, rect.left)
    const right = Math.min(viewport.right, rect.right)
    const top = Math.max(viewport.top, rect.top)
    const bottom = Math.min(viewport.bottom, rect.bottom)
    if (right <= left || bottom <= top) continue
    visible = visible ? {
      left: Math.min(visible.left, left),
      right: Math.max(visible.right, right),
      top: Math.min(visible.top, top),
      bottom: Math.max(visible.bottom, bottom),
    } : { left, right, top, bottom }
  }
  return visible
}

export function placeTutorialBubble(target: Bounds, bubble: { width: number; height: number }, viewport: Bounds) {
  const margin = 12
  const gap = 20
  const center = (target.left + target.right) / 2
  const left = Math.max(viewport.left + margin, Math.min(center - bubble.width / 2, viewport.right - margin - bubble.width))
  const above = target.top - viewport.top - gap - margin
  const below = viewport.bottom - target.bottom - gap - margin
  const flip = above < bubble.height && below > above
  const height = Math.min(bubble.height, flip ? below : above)
  if (height < 96 || !visibleTutorialBounds([target], viewport)) {
    // 目標離開畫面或空間不夠時，停靠在視窗內，不用箭頭指向畫面外。
    const availableHeight = viewport.bottom - viewport.top
    const dockedHeight = Math.min(bubble.height, availableHeight * 0.4)
    return {
      left,
      top: target.bottom <= viewport.top ? viewport.top + margin : viewport.bottom - margin - dockedHeight,
      height: dockedHeight,
    }
  }
  return {
    left,
    top: flip ? target.bottom + gap : target.top - gap - height,
    height,
    flip,
    arrow: Math.max(18, Math.min(center - left, bubble.width - 18)),
  }
}

export function useTutorialSpotlight(inlineOnMobile: () => boolean | undefined, minimized: () => boolean) {
  const mobile = ref(false)
  const inline = computed(() => !minimized() && mobile.value && !!inlineOnMobile())
  const bubble = ref<HTMLElement>()
  const content = ref<HTMLElement>()
  const spotlight = ref<Bounds | null>()
  const placement = ref<ReturnType<typeof placeTutorialBubble>>()
  let cleanup: (() => void) | undefined

  onMounted(() => {
    const compact = matchMedia('(width < 48rem), (pointer: coarse) and (height < 32rem)')
    function updateLayout() {
      mobile.value = compact.matches
      schedule()
    }
    const viewport = window.visualViewport
    let frame = 0
    let previous: HTMLElement | undefined
    let wasInline = false
    const resize = new ResizeObserver(schedule)

    function update() {
      frame = 0
      if (minimized() || !bubble.value || !content.value) return
      // 輸入滿足字數門檻時，等使用者離開欄位才將焦點移到下一個操作。
      const editing = previous?.isConnected && previous.contains(document.activeElement) &&
        document.activeElement?.matches('input[type=text], input[type=url], textarea, [contenteditable]')
      const group = editing && previous ? [previous] : findTargets()
      const first = group[0]
      const top = viewport?.offsetTop ?? 0
      const left = viewport?.offsetLeft ?? 0
      const screen = {
        top, left,
        bottom: top + (viewport?.height ?? window.innerHeight),
        right: left + (viewport?.width ?? document.documentElement.clientWidth),
      }
      const header = document.querySelector('header')
      const limit = first && !header?.contains(first) ? Math.max(top, header?.getBoundingClientRect().bottom ?? top) : top
      const enteringInline = inline.value && !wasInline
      wasInline = inline.value
      if (first !== previous) {
        if (previous) resize.unobserve(previous)
        previous = first
        content.value.scrollTop = 0
        if (first) {
          resize.observe(first)
          const rect = first.getBoundingClientRect()
          if (enteringInline && rect.bottom > screen.bottom && !first.matches(':focus')) {
            bubble.value.scrollIntoView({ block: 'start', behavior: 'instant' })
          } else if ((rect.top < limit || rect.bottom > screen.bottom) && !document.activeElement?.matches('input:focus, textarea:focus, [contenteditable]:focus')) {
            first.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
          }
        }
      }

      const available = { ...screen, top: limit }
      const rects = group.map(element => element.getBoundingClientRect())
      const target = visibleTutorialBounds(rects, available)
      // 素材表單整區保持明亮，泡泡仍指向目前欄位。查核中即使沒有可操作的欄位也保留亮區。
      const area = document.querySelector('[data-tutorial-spotlight]')
      spotlight.value = area
        ? visibleTutorialBounds([area.getBoundingClientRect()], available) ?? null
        : target ?? (first ? null : undefined)
      const anchor = target ?? rects[0]
      placement.value = !inline.value && anchor ? placeTutorialBubble(anchor, {
        width: bubble.value.offsetWidth,
        height: content.value.scrollHeight + 4,
      }, available) : undefined
    }

    function schedule() {
      if (!minimized() && !frame) frame = requestAnimationFrame(update)
    }

    watch(minimized, hidden => {
      if (hidden) {
        spotlight.value = undefined
        placement.value = undefined
      } else schedule()
    }, { flush: 'post' })

    const changes = new MutationObserver(schedule)
    changes.observe(document.getElementById('app')!, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ['data-tutorial-spotlight', 'data-tutorial-highlight', 'data-tutorial-carousel', 'class', 'disabled', 'aria-disabled', 'aria-hidden'],
    })
    resize.observe(document.body)
    resize.observe(content.value!)
    window.addEventListener('focusout', schedule)
    window.addEventListener('scroll', schedule, true)
    window.addEventListener('resize', schedule)
    viewport?.addEventListener('resize', schedule)
    viewport?.addEventListener('scroll', schedule)
    compact.addEventListener('change', updateLayout)
    updateLayout()
    cleanup = () => {
      compact.removeEventListener('change', updateLayout)
      cancelAnimationFrame(frame)
      changes.disconnect()
      resize.disconnect()
      window.removeEventListener('focusout', schedule)
      window.removeEventListener('scroll', schedule, true)
      window.removeEventListener('resize', schedule)
      viewport?.removeEventListener('resize', schedule)
      viewport?.removeEventListener('scroll', schedule)
    }
  })
  onUnmounted(() => cleanup?.())
  return { bubble, content, spotlight, placement: computed(() => inline.value ? undefined : placement.value), inline }
}
