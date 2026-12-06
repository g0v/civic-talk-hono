import type { MessageKey } from '../l10n/zh-TW'

export const faqs = [
  { id: 1, question: 'faq_q1', answer: 'faq_a1' },
  { id: 2, question: 'faq_q2', answer: 'faq_a2' },
  { id: 3, question: 'faq_q3', answer: 'faq_a3' },
  { id: 4, question: 'faq_q4', answer: 'faq_a4' },
  { id: 5, question: 'faq_q5', answer: 'faq_a5' },
  { id: 6, question: 'faq_q6', answer: 'faq_a6' },
  { id: 7, question: 'faq_q7', answer: 'faq_a7' },
  { id: 8, question: 'faq_q8', answer: 'faq_a8' },
  { id: 9, question: 'faq_q9', answer: 'faq_a9' },
] as const satisfies readonly {
  readonly id: number
  readonly question: MessageKey
  readonly answer: MessageKey
}[]
