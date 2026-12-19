import { expect, it } from 'vite-plus/test'
import { placeTutorialBubble, visibleTutorialBounds } from '../composables/useTutorialSpotlight'

const viewport = { left: 0, top: 0, right: 375, bottom: 667 }
const bubble = { width: 351, height: 200 }

it('keeps the bubble above the action and points at it near the right edge', () => {
  const target = { left: 300, right: 360, top: 400, bottom: 450 }
  const position = placeTutorialBubble(target, bubble, viewport)!
  expect(position.flip).toBe(false)
  expect(position.top + position.height).toBeLessThan(target.top)
  expect(position.left + position.arrow).toBe(330)
  expect(position.left + bubble.width).toBeLessThan(viewport.right)
})

it('flips below a header action and limits long instructions to the visible viewport', () => {
  const target = { left: 5, right: 65, top: 90, bottom: 140 }
  const position = placeTutorialBubble(target, { ...bubble, height: 600 }, { ...viewport, top: 60, bottom: 420 })!
  expect(position.flip).toBe(true)
  expect(position.top).toBeGreaterThan(target.bottom)
  expect(position.top + position.height).toBeLessThan(420)
  expect(position.left + position.arrow).toBe(35)
})

it('keeps the visible form lit while individual fields scroll out of view', () => {
  const form = { left: 16, right: 359, top: -300, bottom: 900 }
  const field = { left: 28, right: 347, top: -180, bottom: -136 }
  const available = { ...viewport, top: 64 }
  expect(visibleTutorialBounds([field], available)).toBeUndefined()
  expect(visibleTutorialBounds([form], available)).toEqual({ left: 16, right: 359, top: 64, bottom: 667 })
})
