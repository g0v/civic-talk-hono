import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import { tryGetAuthContext, type AuthContext } from '../auth/authorization'
import app from '../index'

vi.mock('../auth/authorization', async importOriginal => ({
  ...(await importOriginal<typeof import('../auth/authorization')>()),
  tryGetAuthContext: vi.fn(),
}))

const admin: AuthContext = {
  user: { id: 'admin', name: 'Admin', email: 'admin@example.test', image: null },
  role: 'admin',
  banned: false,
  nameChangeCooldownDays: null,
}
const migrationDir = new URL('../../migrations/', import.meta.url)
const migrations = readdirSync(migrationDir).filter(name => name.endsWith('.sql')).sort()
const tutorialMigration = '0027_issue_tutorial.sql'
const issueId = 26_400
let sqlite: DatabaseSync
let db: D1Database

function sqliteStatement(sql: string, values: SQLInputValue[] = []) {
  return {
    bind: (...bound: SQLInputValue[]) => sqliteStatement(sql, bound),
    async all() {
      return { results: sqlite.prepare(sql).all(...values) }
    },
    async first() {
      return sqlite.prepare(sql).get(...values) ?? null
    },
    async run() {
      return { meta: sqlite.prepare(sql).run(...values) }
    },
  }
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const name of migrations) {
    if (name === tutorialMigration) sqlite.prepare('INSERT INTO ct_issues (id, title) VALUES (?, ?)').run(issueId, 'Existing issue')
    sqlite.exec(readFileSync(new URL(name, migrationDir), 'utf8'))
  }
  db = { prepare: sqliteStatement } as unknown as D1Database
  vi.mocked(tryGetAuthContext).mockResolvedValue(admin)
})

afterEach(() => sqlite.close())

function request(path: string, init?: RequestInit) {
  return app.request(`https://civic.example${path}`, init, { DB: db })
}

function updateIssue(fields: Record<string, unknown>, id = issueId) {
  return request(`/api/issues/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Origin: 'https://civic.example' },
    body: JSON.stringify({ title: 'Edited issue', ...fields }),
  })
}

it('preserves existing issues on migration and constrains the nullable tutorial column', () => {
  sqlite.prepare('INSERT INTO ct_issues (id, title) VALUES (?, ?)').run(issueId + 1, 'New issue')
  expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ct_issues'").get()).toEqual({ name: 'ct_issues' })
  expect(sqlite.prepare('SELECT title, tutorial FROM ct_issues WHERE id >= ? ORDER BY id').all(issueId)).toEqual([
    { title: 'Existing issue', tutorial: null },
    { title: 'New issue', tutorial: null },
  ])
  expect(() => sqlite.prepare('UPDATE ct_issues SET tutorial = 2 WHERE id = ?').run(issueId)).toThrow(/CHECK constraint failed/)
})

it('lets admins include and remove an issue while preserving the flag for legacy PUT bodies', async () => {
  for (const [fields, expected] of [
    [{}, null],
    [{ tutorial: 1 }, 1],
    [{}, 1],
    [{ tutorial: 0 }, 0],
  ] as const) {
    const saved = await updateIssue(fields)
    expect(saved.status).toBe(200)
    await expect(saved.json()).resolves.toEqual({ ok: true })
    const list = await request('/api/issues')
    await expect(list.json()).resolves.toEqual(expect.arrayContaining([expect.objectContaining({ id: issueId, title: 'Edited issue', tutorial: expected })]))
    expect(list.headers.get('Cache-Control')).toBe('private, no-store')
    expect(list.headers.get('Vary')).toBe('Cookie')
    expect(list.headers.has('Access-Control-Allow-Origin')).toBe(false)
  }
  expect((await updateIssue({ tutorial: 1 }, issueId + 1)).status).toBe(404)
})

it('rejects invalid tutorial values without saving any part of the edit', async () => {
  for (const tutorial of [null, true, '1', -1, 2, {}]) {
    const res = await updateIssue({ tutorial })
    expect(res.status).toBe(400)
    await expect(res.json()).resolves.toEqual({ error: 'tutorial must be 0 or 1' })
  }
  expect(sqlite.prepare('SELECT title, tutorial FROM ct_issues WHERE id = ?').get(issueId)).toEqual({ title: 'Existing issue', tutorial: null })
})

it('keeps the tutorial flag out of public projections and prevents non-admin or banned writes', async () => {
  expect((await updateIssue({ tutorial: 1 })).status).toBe(200)
  for (const [session, expected] of [
    [null, 401],
    [{ ...admin, role: 'user' }, 403],
    [{ ...admin, banned: true }, 403],
  ] as const) {
    vi.mocked(tryGetAuthContext).mockResolvedValue(session)
    expect((await updateIssue({ tutorial: 0 })).status).toBe(expected)
    const list = await request('/api/issues')
    const items: unknown = await list.json()
    if (!Array.isArray(items)) throw new Error('Expected an issue list')
    const issue = items.find(item => item.id === issueId)
    expect(issue).toMatchObject({ id: issueId })
    expect(issue).not.toHaveProperty('tutorial')
    expect(list.headers.get('Access-Control-Allow-Origin')).toBe('*')
  }
  const detail = await request(`/api/issues/${issueId}`)
  expect(detail.status).toBe(200)
  const result = await detail.json()
  expect(result).toMatchObject({ issue: { id: issueId } })
  expect(result).not.toHaveProperty('issue.tutorial')
  expect(sqlite.prepare('SELECT tutorial FROM ct_issues WHERE id = ?').get(issueId)).toEqual({ tutorial: 1 })
})

it('hydrates only the public, open, designated issue IDs on the homepage', async () => {
  const insert = sqlite.prepare('INSERT INTO ct_issues (id, title, status, tutorial, is_closed, abuse_flagged, discussion_end_date) VALUES (?, ?, ?, ?, ?, ?, ?)')
  insert.run(101, 'Designated', 'published', 1, 0, 0, null)
  insert.run(102, 'Unmarked', 'published', 0, 0, 0, null)
  insert.run(103, 'Closed', 'published', 1, 1, 0, null)
  insert.run(104, 'Flagged', 'published', 1, 0, 1, null)
  insert.run(105, 'Expired', 'published', 1, 0, 0, '2000-01-01')
  const response = await request('/')
  expect(response.status).toBe(200)
  const state = /window\.__SSR_STATE__=(.*?)<\/script>/.exec(await response.text())
  expect(state).not.toBeNull()
  const data = JSON.parse(state?.[1] ?? '{}') as { tutorialIssueIds?: number[]; initialIssues?: Array<Record<string, unknown>> }
  expect(data.tutorialIssueIds).toEqual([101])
  expect(data.initialIssues?.some(issue => issue.id === 101 && !Object.hasOwn(issue, 'tutorial'))).toBe(true)
})
