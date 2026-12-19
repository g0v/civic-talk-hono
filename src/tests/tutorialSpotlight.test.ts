import { expect, it } from 'vite-plus/test'
import { placeTutorialBubble, visibleTutorialBounds } from '../composables/useTutorialSpotlight'

const viewport = { left: 0, top: 0, right: 375, bottom: 667 }
const bubble = { width: 351, height: 200 }

it('keeps the bubble above the action and points at it near the right edge', () => {
  const target = { left: 300, right: 360, top: 400, bottom: 450 }
  const position = placeTutorialBubble(target, bubble, viewport)
  expect(position.flip).toBe(false)
  expect(position.top + position.height).toBeLessThan(target.top)
  expect(position.arrow).toBe(330 - position.left)
  expect(position.left + bubble.width).toBeLessThan(viewport.right)
})

it('flips below a header action and limits long instructions to the visible viewport', () => {
  const target = { left: 5, right: 65, top: 90, bottom: 140 }
  const position = placeTutorialBubble(target, { ...bubble, height: 600 }, { ...viewport, top: 60, bottom: 420 })
  expect(position.flip).toBe(true)
  expect(position.top).toBeGreaterThan(target.bottom)
  expect(position.top + position.height).toBeLessThan(420)
  expect(position.arrow).toBe(35 - position.left)
})

it('keeps the visible form lit while individual fields scroll out of view', () => {
  const form = { left: 16, right: 359, top: -300, bottom: 900 }
  const field = { left: 28, right: 347, top: -180, bottom: -136 }
  const available = { ...viewport, top: 64 }
  expect(visibleTutorialBounds([field], available)).toBeUndefined()
  expect(visibleTutorialBounds([form], available)).toEqual({ left: 16, right: 359, top: 64, bottom: 667 })
})

it('keeps only the visible choice lit when its siblings scroll outside the viewport', () => {
  const above = { left: 10, right: 365, top: -100, bottom: 55 }
  const visible = { left: 16, right: 359, top: 120, bottom: 420 }
  const below = { left: 10, right: 365, top: 680, bottom: 810 }
  const available = { ...viewport, top: 64 }
  expect(visibleTutorialBounds([above, visible, below], available)).toEqual(visible)
  expect(visibleTutorialBounds([above, below], available)).toBeUndefined()
})

it('docks below the sticky header without an arrow after scrolling past the target', () => {
  const target = { left: 16, right: 359, top: -120, bottom: 28 }
  const available = { ...viewport, top: 64 }
  const position = placeTutorialBubble(target, bubble, available)
  expect(position.arrow).toBeUndefined()
  expect(position.top).toBeGreaterThan(available.top)
  expect(position.top).toBeLessThan(available.top + bubble.height)
  expect(position.top + position.height).toBeLessThan(available.bottom)
})

it('keeps instructions readable when the group of choices fills the viewport', () => {
  const position = placeTutorialBubble(viewport, { ...bubble, height: 600 }, viewport)
  expect(position.arrow).toBeUndefined()
  expect(position.height).toBeGreaterThan(96)
  expect(position.top).toBeGreaterThan(viewport.top)
  expect(position.top + position.height).toBeLessThan(viewport.bottom)
})
