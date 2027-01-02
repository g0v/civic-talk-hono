// 依頁面資料建立 SSR 標題、社群分享與其他頭部資訊。
export type MetaEntry = { name: string; content: string } | { property: string; content: string }
export interface LinkEntry {
  rel: string
  href: string
  type?: string
  title?: string
}

export interface HeadConfig {
  title: string
  description?: string
  meta?: MetaEntry[]
  links?: LinkEntry[]
}

const SITE_NAME = 'Civic Talk'

const DEFAULT_OG_IMAGE = (origin: string) => `${origin}/img/og-image.png`

function buildOg(title: string, description: string, image: string, url: string): MetaEntry[] {
  return [
    { property: 'og:type', content: 'website' },
    { property: 'og:site_name', content: SITE_NAME },
    { property: 'og:title', content: title },
    { property: 'og:description', content: description },
    { property: 'og:image', content: image },
    { property: 'og:url', content: url },
    { name: 'twitter:card', content: 'summary_large_image' },
    { name: 'twitter:title', content: title },
    { name: 'twitter:description', content: description },
    { name: 'twitter:image', content: image },
  ]
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

export function headForHome(origin: string): HeadConfig {
  const title = `${SITE_NAME}｜公共議題審議平台`
  const description = '用 AI 降低參與門檻，讓更多人真正了解議題全貌，而不只是選邊站。'
  return {
    title,
    description,
    meta: buildOg(title, description, DEFAULT_OG_IMAGE(origin), `${origin}/`),
  }
}

export function headForAbout(origin: string): HeadConfig {
  const title = `關於 — ${SITE_NAME}`
  const description = 'Civic Talk 實驗中的公民審議平台：關注議題、建立客觀討論基礎、參與討論、分享觀點、意見綜整。'
  return {
    title,
    description,
    meta: buildOg(title, description, DEFAULT_OG_IMAGE(origin), `${origin}/about`),
  }
}

export function headForFaq(origin: string): HeadConfig {
  const title = `常見問答 — ${SITE_NAME}`
  const description = '認識 Civic Talk 與 JOIN 的定位、補充議題背景素材的方法，以及創用 CC 授權。'
  return {
    title,
    description,
    meta: buildOg(title, description, DEFAULT_OG_IMAGE(origin), `${origin}/faq`),
  }
}

export function headForFaqIllustrated(origin: string): HeadConfig {
  const title = `常見問答・動態圖解 — ${SITE_NAME}`
  const description = '透過動態圖解，認識廣聽、素材授權、如何參與 Civic Talk，以及 Civic Talk 和 Polis.tw 的差異。'
  return {
    title,
    description,
    meta: buildOg(title, description, DEFAULT_OG_IMAGE(origin), `${origin}/faq-illustrated`),
    links: [{ rel: 'canonical', href: `${origin}/faq-illustrated` }],
  }
}

export function headForIssue(title: string, description: string, id: number, origin: string): HeadConfig {
  const pageTitle = `${title} — ${SITE_NAME}`
  const desc = description || 'Civic Talk 議題說明與公眾參與'
  return {
    title: pageTitle,
    description: desc,
    meta: buildOg(pageTitle, desc, DEFAULT_OG_IMAGE(origin), `${origin}/issues/${id}`),
    links: [{ rel: 'alternate', type: 'application/rss+xml', title: `${title || SITE_NAME} RSS`, href: `${origin}/issues/${id}/rss.xml` }],
  }
}

export function headForEmbedIssue(title: string, id: number, origin: string): HeadConfig {
  return {
    title: title ? `${title} — ${SITE_NAME}` : SITE_NAME,
    meta: [{ name: 'robots', content: 'noindex' }],
    links: [{ rel: 'canonical', href: `${origin}/issues/${id}` }],
  }
}

export function headForEmbedError(): HeadConfig {
  return { title: SITE_NAME, meta: [{ name: 'robots', content: 'noindex' }] }
}

export function headForContribute(title: string, id: number, origin: string): HeadConfig {
  const pageTitle = `提交素材｜${title || SITE_NAME}`
  const description = '為議題提交素材：保留原文、標註來源與立場。'
  return {
    title: pageTitle,
    description,
    meta: buildOg(pageTitle, description, DEFAULT_OG_IMAGE(origin), `${origin}/contribute/${id}`),
  }
}

export function headForAdmin(origin: string): HeadConfig {
  const title = `管理後台 — ${SITE_NAME}`
  const description = 'Civic Talk 管理後台'
  return {
    title,
    description,
    meta: buildOg(title, description, DEFAULT_OG_IMAGE(origin), `${origin}/admin`),
  }
}

export function headForProfile(origin: string): HeadConfig {
  const title = `個人資料 — ${SITE_NAME}`
  const description = '管理 Civic Talk 個人資料與公開顯示名稱。'
  return {
    title,
    description,
    meta: [...buildOg(title, description, DEFAULT_OG_IMAGE(origin), `${origin}/profile`), { name: 'robots', content: 'noindex,nofollow' }],
  }
}

export function headForContributor(name: string | null, publicId: string, origin: string): HeadConfig {
  const title = `${name || '貢獻者'}的貢獻軌跡 — ${SITE_NAME}`
  const description = '公開議題、素材、彙整與公民意見的貢獻記錄。'
  return {
    title,
    description,
    meta: [...buildOg(title, description, DEFAULT_OG_IMAGE(origin), `${origin}/contributors/${publicId}`), { name: 'robots', content: 'noindex,nofollow' }],
  }
}

export function headForAppeals(origin: string): HeadConfig {
  const title = `濫用與申訴 — ${SITE_NAME}`
  const description = '查看自己的自動審查項目與帳號處置，並提出申訴。'
  return {
    title,
    description,
    meta: [...buildOg(title, description, DEFAULT_OG_IMAGE(origin), `${origin}/appeals`), { name: 'robots', content: 'noindex,nofollow' }],
  }
}

export function headForMaterial(sourceName: string | null, issueTitle: string, issueId: number, materialId: number, origin: string): HeadConfig {
  const label = sourceName || '素材'
  const pageTitle = `${label}｜${issueTitle} — ${SITE_NAME}`
  const description = `來自「${issueTitle}」的素材：${label}`
  return {
    title: pageTitle,
    description,
    meta: buildOg(pageTitle, description, DEFAULT_OG_IMAGE(origin), `${origin}/issues/${issueId}/source/${materialId}`),
  }
}

export function headForOpinion(opinionSnippet: string, issueTitle: string, issueId: number, opinionId: number, origin: string): HeadConfig {
  const snippet = opinionSnippet.slice(0, 80) + (opinionSnippet.length > 80 ? '…' : '')
  const pageTitle = `意見：${snippet}｜${issueTitle} — ${SITE_NAME}`
  const description = `來自「${issueTitle}」的公眾意見：${snippet}`
  return {
    title: pageTitle,
    description,
    meta: buildOg(pageTitle, description, DEFAULT_OG_IMAGE(origin), `${origin}/issues/${issueId}/comment/${opinionId}`),
  }
}

export function headForNotFound(origin: string): HeadConfig {
  const title = `找不到頁面 — ${SITE_NAME}`
  const description = '這個網址可能已經移動、輸入錯誤，或內容已經被刪除。'
  return {
    title,
    description,
    meta: buildOg(title, description, DEFAULT_OG_IMAGE(origin), `${origin}/`),
  }
}
export function headForPrivacy(origin: string): HeadConfig {
  const title = `隱私權政策 — ${SITE_NAME}`
  const description = 'Civic Talk 隱私權政策：說明平台收集、使用及保護個人資料的方式。'
  return {
    title,
    description,
    meta: buildOg(title, description, DEFAULT_OG_IMAGE(origin), `${origin}/privacy`),
  }
}

export function headForTerms(origin: string): HeadConfig {
  const title = `使用條款 — ${SITE_NAME}`
  const description = 'Civic Talk 使用條款：具名提交、素材授權規範與平台行為準則。'
  return {
    title,
    description,
    meta: buildOg(title, description, DEFAULT_OG_IMAGE(origin), `${origin}/terms`),
  }
}

export function renderHeadTags(head: HeadConfig): string {
  const parts: string[] = ['<meta charset="UTF-8" />', '<meta name="viewport" content="width=device-width, initial-scale=1.0" />', `<title>${escapeHtml(head.title)}</title>`]
  if (head.description) {
    parts.push(`<meta name="description" content="${escapeHtml(head.description)}" />`)
  }
  for (const m of head.meta ?? []) {
    if ('name' in m) {
      parts.push(`<meta name="${escapeHtml(m.name)}" content="${escapeHtml(m.content)}" />`)
    } else {
      parts.push(`<meta property="${escapeHtml(m.property)}" content="${escapeHtml(m.content)}" />`)
    }
  }
  for (const link of head.links ?? []) {
    const attrs = [`rel="${escapeHtml(link.rel)}"`, `href="${escapeHtml(link.href)}"`]
    if (link.type) attrs.push(`type="${escapeHtml(link.type)}"`)
    if (link.title) attrs.push(`title="${escapeHtml(link.title)}"`)
    parts.push(`<link ${attrs.join(' ')} />`)
  }
  return parts.join('\n    ')
}
