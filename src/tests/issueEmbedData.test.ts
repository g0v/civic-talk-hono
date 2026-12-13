// 驗證公開嵌入頁只接收可公開的議題資料。
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import { loadEmbedIssue, parseEmbedQuery } from '../lib/issueEmbed'

const defaults = { view: 'briefing', language: 'zh-TW', theme: 'light' } as const
const migrations = new URL('../../migrations/', import.meta.url)
const newDatabase = () => new DatabaseSync(':memory:')
let sqlite: ReturnType<typeof newDatabase>

function binding(beforeBatch?: () => void) {
  const prepare = (sql: string) => ({
    bind(...params: SQLInputValue[]) {
      const rows = () => ({ results: sqlite.prepare(sql).all(...params) })
      return {
        rows,
        async all() {
          return rows()
        },
        async first() {
          return rows().results[0] ?? null
        },
      }
    },
  })
  return {
    prepare,
    async batch(statements: ReturnType<ReturnType<typeof prepare>['bind']>[]) {
      beforeBatch?.()
      return statements.map(statement => statement.rows())
    },
  } as unknown as D1Database
}

beforeEach(() => {
  sqlite = newDatabase()
  for (const name of readdirSync(migrations)
    .filter(name => name.endsWith('.sql'))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, migrations), 'utf8'))
  }
  sqlite.exec(`
    DELETE FROM ct_issues;
    INSERT INTO ct_contributors (user_id, public_id) VALUES ('private-account', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    INSERT INTO ct_issues (id, title, author_id, author_name, author_email, show_email, ai_summaries, is_closed, discussion_end_date)
      VALUES (1, 'Public title', 'private-account', 'Public byline', 'private@example.test', 1, '{"private":"draft-marker"}', 1, '2025-01-01');
    INSERT INTO ct_issues (id, title, abuse_flagged) VALUES (2, 'Pending', 1), (3, 'Hidden', 2), (4, 'AI hidden', 3), (5, 'Other topic', 0);
    INSERT INTO ct_briefings (issue_id, version, narrative, opinion_prompt, abuse_flagged) VALUES
      (1, 1, 'Public briefing', 'secret-prompt', 0), (1, 2, 'Private candidate', NULL, 3), (1, 3, 'Confirmed abuse', NULL, 2);
    INSERT INTO ct_opinions (id, issue_id, summary, author_id, author_email, show_email, abuse_flagged, created_at) VALUES
      (10, 1, 'Older', 'private-account', 'private@example.test', 1, 0, '2025-01-01'),
      (11, 1, 'Newer', NULL, NULL, 0, 0, '2025-01-01'),
      (12, 1, 'Pending opinion', NULL, NULL, 0, 1, '2025-01-02'),
      (13, 1, 'Confirmed opinion', NULL, NULL, 0, 2, '2025-01-02'),
      (14, 1, 'Hidden opinion', NULL, NULL, 0, 3, '2025-01-02'),
      (15, 5, 'Other opinion', NULL, NULL, 0, 0, '2025-01-02');
    INSERT INTO ct_opinion_votes (opinion_id, voter_id, value) VALUES (10, 'vote-marker', 1);
    PRAGMA query_only = ON;
  `)
})
afterEach(() => sqlite.close())

describe('匿名嵌入資料', () => {
  it('在唯讀資料庫只交付公開署名與當前可見內容', async () => {
    const env = { DB: binding() }
    const [briefing, opinions] = await Promise.all([loadEmbedIssue(env, 1, defaults), loadEmbedIssue(env, 1, { ...defaults, view: 'opinions' })])
    expect(briefing).toMatchObject({
      issue: { title: 'Public title', is_closed: 1, discussion_end_date: '2025-01-01', author_name: 'Public byline', author_public_id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
      content: { view: 'briefing', briefing: { version: 1, narrative: 'Public briefing' } },
    })
    expect(opinions?.content).toMatchObject({
      view: 'opinions',
      opinions: [
        { id: 11, summary: 'Newer' },
        { id: 10, summary: 'Older' },
      ],
    })
    expect(JSON.stringify([briefing, opinions])).not.toMatch(
      /private-account|private@example|draft-marker|secret-prompt|vote-marker|Pending opinion|Hidden opinion|Other opinion|author_email|author_id|show_email|my_vote|vote_agree/
    )
  })

  it('最新版待審時不倒退到較舊正文，非公開父議題與不存在議題同樣無資料', async () => {
    sqlite.exec("PRAGMA query_only = OFF; INSERT INTO ct_briefings (issue_id, version, narrative, abuse_flagged) VALUES (1, 4, 'Pending briefing', 1); PRAGMA query_only = ON;")
    const env = { DB: binding() }
    expect((await loadEmbedIssue(env, 1, defaults))?.content).toEqual({ view: 'briefing', briefing: null })
    expect(await Promise.all([2, 3, 4, 99].map(id => loadEmbedIssue(env, id, defaults)))).toEqual([null, null, null, null])
  })

  it('意見列表以同一快照檢查父議題與子意見可見性', async () => {
    const load = (beforeBatch: () => void) => loadEmbedIssue({ DB: binding(beforeBatch) }, 1, { ...defaults, view: 'opinions' })
    const hideOpinion = () => sqlite.exec('PRAGMA query_only = OFF; UPDATE ct_opinions SET abuse_flagged = 1 WHERE id = 11; PRAGMA query_only = ON')
    const hideIssue = () => sqlite.exec('PRAGMA query_only = OFF; UPDATE ct_issues SET abuse_flagged = 1 WHERE id = 1; PRAGMA query_only = ON')
    expect((await load(hideOpinion))?.content).toMatchObject({ view: 'opinions', opinions: [{ id: 10 }] })
    expect(await load(hideIssue)).toBeNull()
  })

  it('語言、主題與 view 僅接受明確白名單且不接受重複值', () => {
    expect(parseEmbedQuery(new URLSearchParams())).toEqual(defaults)
    expect(parseEmbedQuery(new URLSearchParams('view=opinions&language=fr&theme=dark'))).toEqual({ view: 'opinions', language: 'fr', theme: 'dark' })
    for (const query of ['language=', 'language=fr&language=fr', 'view=card', 'theme=system', 'callback=/admin', 'origin=https%3A%2F%2Fexample.test']) {
      expect(parseEmbedQuery(new URLSearchParams(query))).toBeNull()
    }
  })
})
