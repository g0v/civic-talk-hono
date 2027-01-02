// 提供常見問題的在地化內容結構。
import type { MessageKey } from '../l10n/zh-TW'
import type { FaqIllustrationKind, FaqIllustrationTone } from '../lib/faqIllustrations'

export const faqs = [
  // 理念：廣聽的意義與平台定位。
  { id: 5, question: 'faq_q5', answer: 'faq_a5' },
  { id: 1, question: 'faq_q1', answer: 'faq_a1' },
  // 流程：活動搭配與建立討論基礎。
  { id: 9, question: 'faq_q9', answer: 'faq_a9' },
  { id: 2, question: 'faq_q2', answer: 'faq_a2' },
  // 實際操作：發表、回應，以及素材授權與引用。
  { id: 8, question: 'faq_q8', answer: 'faq_a8' },
  { id: 6, question: 'faq_q6', answer: 'faq_a6' },
  { id: 3, question: 'faq_q3', answer: 'faq_a3' },
  { id: 4, question: 'faq_q4', answer: 'faq_a4' },
  { id: 7, question: 'faq_q7', answer: 'faq_a7' },
  // 平台比較放在最後，保留圖解版既有分享連結的題號。
  { id: 10, question: 'faq_q10', answer: 'faq_a10' },
] as const satisfies readonly {
  readonly id: number
  readonly question: MessageKey
  readonly answer: MessageKey
}[]

export type FaqLegendEntry = { readonly label: MessageKey; readonly tone: FaqIllustrationTone | null }

export const faqIllustrations = [
  {
    kind: 'listening',
    lead: 'faq_illustrated_lead1',
    legend: [
      { label: 'faq_illustrated_positions', tone: 'ink' },
      { label: 'faq_illustrated_consensus', tone: 'red' },
    ],
  },
  {
    kind: 'bridge',
    lead: 'faq_illustrated_lead2',
    legend: [
      { label: 'faq_illustrated_dialogue', tone: 'red' },
      { label: 'faq_illustrated_proposals', tone: 'ink' },
    ],
  },
  {
    kind: 'deadline',
    lead: 'faq_illustrated_lead3',
    legend: [
      { label: 'faq_illustrated_voting', tone: 'ink' },
      { label: 'faq_illustrated_deadline', tone: 'red' },
    ],
  },
  {
    kind: 'background',
    lead: 'faq_illustrated_lead4',
    legend: [
      { label: 'faq_illustrated_volunteers', tone: 'red' },
      { label: 'faq_illustrated_background', tone: 'ink' },
    ],
  },
  {
    kind: 'opinion',
    lead: 'faq_illustrated_lead5',
    legend: [
      { label: 'faq_illustrated_ideas', tone: 'muted' },
      { label: 'faq_illustrated_ai', tone: 'red' },
      { label: 'faq_illustrated_opinion', tone: 'ink' },
    ],
  },
  {
    kind: 'votes',
    lead: 'faq_illustrated_lead6',
    legend: [
      { label: 'faq_illustrated_agree', tone: 'ink' },
      { label: 'faq_illustrated_disagree', tone: 'red' },
      { label: 'faq_illustrated_pass', tone: 'muted' },
    ],
  },
  {
    kind: 'permission',
    lead: 'faq_illustrated_lead7',
    legend: [
      { label: 'faq_illustrated_original', tone: 'muted' },
      { label: 'faq_illustrated_summary', tone: 'red' },
      { label: 'faq_illustrated_cc', tone: null },
    ],
  },
  {
    kind: 'licenses',
    lead: 'faq_illustrated_lead8',
    legend: [
      { label: 'faq_illustrated_by', tone: 'red' },
      { label: 'faq_illustrated_nc', tone: 'ink' },
      { label: 'faq_illustrated_nd', tone: 'red' },
      { label: 'faq_illustrated_sa', tone: 'ink' },
    ],
  },
  {
    kind: 'law',
    lead: 'faq_illustrated_lead9',
    legend: [
      { label: 'faq_illustrated_law', tone: 'ink' },
      { label: 'faq_illustrated_public_domain', tone: 'red' },
    ],
  },
  {
    kind: 'platforms',
    lead: 'faq_illustrated_lead10',
    legend: [
      { label: 'faq_illustrated_anonymous_opinions', tone: 'muted' },
      { label: 'faq_illustrated_contributor_history', tone: 'red' },
    ],
  },
] as const satisfies readonly {
  readonly kind: FaqIllustrationKind
  readonly lead: MessageKey
  readonly legend: readonly FaqLegendEntry[]
}[]
