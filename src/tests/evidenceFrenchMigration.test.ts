// 驗證證據摘要法語 migration 的相容與清除行為。
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vite-plus/test'

const migrations = new URL('../../migrations/', import.meta.url)
const frenchMigration = '0026_evidence_summaries_french.sql'

function prepareUpgrade(db: DatabaseSync) {
  db.exec('PRAGMA foreign_keys = ON')
  for (const name of readdirSync(migrations).filter(name => name.endsWith('.sql') && name < frenchMigration).sort()) {
    db.exec(readFileSync(new URL(name, migrations), 'utf8'))
  }
  db.exec(`INSERT INTO ct_issues (id, title) VALUES (7, 'Fixture');
    INSERT INTO ct_ai_source_fences (namespace, kind, source_id) VALUES ('fixture', 'material', 2);`)
}

function applyFrench(db: DatabaseSync) {
  db.exec(`BEGIN;
    ${readFileSync(new URL(frenchMigration, migrations), 'utf8')}
    COMMIT;`)
}

type Draft = {
  readonly id: string
  readonly language: string
  readonly partialAware?: boolean
}

function insertDraft(db: DatabaseSync, draft: Draft) {
  const config = draft.partialAware === false ? {} : { summary_persistence: 'partial-aware-v1' }
  db.prepare(`INSERT INTO ct_ai_executions
    (id, input_key, namespace, issue_id, charged_owner_id, language, manifest, status, artifact_id, created_at, updated_at, created_day)
    VALUES (?, ?, 'fixture', 7, 'owner', ?, ?, 'generating', ?, 'created', 'updated', 'day')`)
    .run(draft.id, `${draft.language}:${draft.id}`, draft.language, JSON.stringify({ settings: { config } }), draft.id)
  db.prepare(`INSERT INTO ct_ai_sources
    (execution_id, namespace, kind, source_id, source_hash, generation, payload, checked_at)
    VALUES (?, 'fixture', 'material', 2, 'hash', 0, '{}', 'checked')`).run(draft.id)
  db.prepare(`INSERT INTO ct_ai_jobs (id, execution_id, owner_id, consent_version, consent_at, created_at)
    VALUES (?, ?, ?, 'consent', 'consented', 'created')`).run(draft.id, draft.id, `owner-${draft.language}`)
  db.prepare(`INSERT INTO ct_ai_artifacts (id, execution_id, kind, payload, payload_hash, created_at)
    VALUES (?, ?, 'generation', ?, 'hash', 'created')`)
    .run(draft.id, draft.id, JSON.stringify({ data: { introduction: draft.id }, citation_map: [], evidence: [], verification: 'ai_unverified' }))
}

function attachDraft(db: DatabaseSync, draft: Draft) {
  db.prepare('INSERT INTO ct_ai_summary_slots (issue_id, language) VALUES (7, ?) ON CONFLICT DO NOTHING').run(draft.language)
  db.prepare('UPDATE ct_ai_summary_slots SET job_id = ? WHERE issue_id = 7 AND language = ?').run(draft.id, draft.language)
}

function frenchSummary(db: DatabaseSync) {
  return db.prepare(`SELECT json_extract(ai_summaries, '$.fr.job_id') AS job_id,
    json_extract(ai_summaries, '$.fr.owner_id') AS owner_id,
    json_extract(ai_summaries, '$.fr.status') AS status,
    json_extract(ai_summaries, '$.fr.review_required') AS review_required,
    json_extract(ai_summaries, '$.fr.data.introduction') AS introduction,
    json_extract(ai_summaries, '$.fr.verification') AS verification
    FROM ct_issues WHERE id = 7`).get()
}

function frenchSlot(db: DatabaseSync) {
  return db.prepare("SELECT version, job_id FROM ct_ai_summary_slots WHERE issue_id = 7 AND language = 'fr'").get()
}

describe('一鍵彙整法文 migration', () => {
  it('保留四種既有語言的槽位、版本、私人副本、工作、快取與帳務，接受 fr 並拒絕未知語言', () => {
    const db = new DatabaseSync(':memory:')
    try {
      prepareUpgrade(db)
      for (const language of ['zh-TW', 'en', 'ja', 'de']) {
        const draft = { id: language, language }
        insertDraft(db, draft)
        attachDraft(db, draft)
        db.prepare("UPDATE ct_ai_executions SET status = 'ai_draft' WHERE id = ?").run(draft.id)
      }
      db.exec(`UPDATE ct_ai_summary_slots SET version = 9 WHERE language = 'de';
        INSERT INTO ct_ai_usage (id, execution_id, step_key, started_at, started_day, estimate_micro_usd, state)
        VALUES ('used-de', 'de', 'generation', 'started', 'day', 25, 'unknown');`)
      const snapshot = () => [
        db.prepare('SELECT * FROM ct_ai_summary_slots ORDER BY language').all(),
        db.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get(),
        db.prepare('SELECT * FROM ct_ai_jobs ORDER BY id').all(),
        db.prepare('SELECT * FROM ct_ai_executions ORDER BY id').all(),
        db.prepare('SELECT * FROM ct_ai_artifacts ORDER BY id').all(),
        db.prepare('SELECT * FROM ct_ai_usage ORDER BY id').all(),
      ]
      const before = snapshot()

      applyFrench(db)

      expect(snapshot()).toEqual(before)
      const insert = db.prepare('INSERT INTO ct_ai_summary_slots (issue_id, language) VALUES (7, ?)')
      expect(insert.run('fr').changes).toBe(1)
      expect(frenchSlot(db)).toEqual({ version: 0, job_id: null })
      expect(() => insert.run('fr')).toThrow(/UNIQUE constraint/)
      expect(() => insert.run('es')).toThrow(/CHECK constraint/)
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {
      db.close()
    }
  })

  it.each([
    { event: 'completion', partialAware: false },
    { event: 'cache', partialAware: false },
    { event: 'completion', partialAware: true },
    { event: 'cache', partialAware: true },
  ] as const)('$event / partialAware=$partialAware：只有明確支援 partial 的工作可保存到法文空槽', ({ event, partialAware }) => {
    const db = new DatabaseSync(':memory:')
    try {
      prepareUpgrade(db)
      applyFrench(db)
      const draft = { id: 'partial', language: 'fr', partialAware }
      insertDraft(db, draft)
      const complete = db.prepare("UPDATE ct_ai_executions SET status = 'partial_draft' WHERE id = 'partial'")

      if (event === 'cache') {
        complete.run()
        attachDraft(db, draft)
      } else {
        attachDraft(db, draft)
        complete.run()
      }

      expect(frenchSummary(db)).toEqual({
        job_id: partialAware ? 'partial' : null,
        owner_id: partialAware ? 'owner-fr' : null,
        status: partialAware ? 'partial_draft' : null,
        review_required: partialAware ? 1 : null,
        introduction: partialAware ? 'partial' : null,
        verification: partialAware ? 'ai_unverified' : null,
      })
      expect(frenchSlot(db)).toEqual({ version: Number(partialAware), job_id: 'partial' })
    } finally {
      db.close()
    }
  })

  it('法文 partial 不覆寫已存草稿，完整稿可更新，但舊工作與失效來源不能覆寫', () => {
    const db = new DatabaseSync(':memory:')
    try {
      prepareUpgrade(db)
      applyFrench(db)
      const finish = db.prepare('UPDATE ct_ai_executions SET status = ? WHERE id = ?')
      const register = (id: string) => {
        const draft = { id, language: 'fr' }
        insertDraft(db, draft)
        attachDraft(db, draft)
      }
      register('stale')
      register('partial')
      finish.run('partial_draft', 'partial')
      register('newer-partial')
      finish.run('partial_draft', 'newer-partial')
      expect(frenchSummary(db)).toMatchObject({ job_id: 'partial', status: 'partial_draft' })
      expect(frenchSlot(db)).toEqual({ version: 1, job_id: 'newer-partial' })

      register('complete')
      finish.run('ai_draft', 'complete')
      finish.run('ai_draft', 'stale')
      register('fenced')
      db.exec("UPDATE ct_ai_source_fences SET generation = 1 WHERE namespace = 'fixture'")
      finish.run('ai_draft', 'fenced')

      expect(frenchSummary(db)).toEqual({
        job_id: 'complete',
        owner_id: 'owner-fr',
        status: 'ai_draft',
        review_required: 1,
        introduction: 'complete',
        verification: 'ai_unverified',
      })
      expect(frenchSlot(db)).toEqual({ version: 2, job_id: 'fenced' })
    } finally {
      db.close()
    }
  })

  it.each(['withdrawn', 'erased'])('%s 只清除該執行的法文副本並推進版本', status => {
    const db = new DatabaseSync(':memory:')
    try {
      prepareUpgrade(db)
      const german = { id: 'german', language: 'de' }
      insertDraft(db, german)
      attachDraft(db, german)
      db.exec("UPDATE ct_ai_executions SET status = 'ai_draft' WHERE id = 'german'")
      applyFrench(db)
      const french = { id: 'french', language: 'fr' }
      insertDraft(db, french)
      attachDraft(db, french)
      db.exec("UPDATE ct_ai_executions SET status = 'ai_draft' WHERE id = 'french'")
      const latest = { id: 'latest', language: 'fr' }
      insertDraft(db, latest)
      attachDraft(db, latest)
      const cleanup = db.prepare('UPDATE ct_ai_executions SET status = ? WHERE id = ?')

      cleanup.run(status, latest.id)
      expect(frenchSummary(db)).toMatchObject({ job_id: 'french' })
      expect(frenchSlot(db)).toEqual({ version: 1, job_id: 'latest' })
      cleanup.run(status, french.id)

      expect(db.prepare(`SELECT json_type(ai_summaries, '$.fr') AS fr,
        json_extract(ai_summaries, '$.de.job_id') AS de
        FROM ct_issues WHERE id = 7`).get()).toEqual({ fr: null, de: 'german' })
      expect(frenchSlot(db)).toEqual({ version: 2, job_id: 'latest' })
      expect(db.prepare("SELECT version, job_id FROM ct_ai_summary_slots WHERE language = 'de'").get())
        .toEqual({ version: 1, job_id: 'german' })
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {
      db.close()
    }
  })
})
