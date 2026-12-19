import { inject, provide, type InjectionKey } from 'vue'

export type TutorialTarget =
  | 'background' | 'overview' | 'opinions' | 'browse' | 'vote-card' | 'vote' | 'ai-help' | 'copy-opinion'
  | 'opinion-editor' | 'opinion-terms' | 'post-opinion' | 'share-created' | 'share-list' | 'share-link' | 'synthesis'
  | 'library' | 'contribute' | 'login' | 'citizen-role' | 'volunteer-role'

type HighlightVariant = 'mobile' | 'compact'
type Highlight = (target: TutorialTarget, variant?: HighlightVariant) => '' | HighlightVariant | undefined
const tutorialHighlightKey: InjectionKey<Highlight> = Symbol('tutorial-highlight')

export function provideTutorialHighlight(current: () => TutorialTarget | undefined): Highlight {
  const highlight: Highlight = (target, type) => current() === target ? (type ?? '') : undefined
  provide(tutorialHighlightKey, highlight)
  return highlight
}

export function useTutorialHighlight(): Highlight {
  return inject(tutorialHighlightKey, () => undefined)
}
