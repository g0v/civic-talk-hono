import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vite-plus/test'

const migrations = new URL('../../migrations/', import.meta.url)
const germanMigration = '0023_evidence_summaries_german.sql'

function existingDatabase() {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  for (const name of readdirSync(migrations).filter(name => name.endsWith('.sql') && name < germanMigration).sort()) {
    db.exec(readFileSync(new URL(name, migrations), 'utf8'))
  }
  db.exec(`INSERT INTO ct_issues (id, title) VALUES (7, 'Fixture');
    INSERT INTO ct_ai_source_fences (namespace, kind, source_id) VALUES ('fixture', 'material', 2)`)
  return db
}

function registerDraft(db: DatabaseSync, draft: { id: string; language: string; status: 'ai_draft' | 'partial_draft' }) {
  db.prepare(`INSERT INTO ct_ai_executions
    (id, input_key, namespace, issue_id, charged_owner_id, language, status, artifact_id, created_at, updated_at, created_day)
    VALUES (?, ?, 'fixture', 7, 'owner', ?, 'generating', ?, 'created', 'updated', 'day')`)
    .run(draft.id, draft.id, draft.language, draft.id)
  db.prepare(`INSERT INTO ct_ai_sources
    (execution_id, namespace, kind, source_id, source_hash, generation, payload, checked_at)
    VALUES (?, 'fixture', 'material', 2, 'hash', 0, '{}', 'checked')`).run(draft.id)
  db.prepare(`INSERT INTO ct_ai_jobs (id, execution_id, owner_id, consent_version, consent_at, created_at)
    VALUES (?, ?, 'owner', 'consent', 'consented', 'created')`).run(draft.id, draft.id)
  db.prepare(`INSERT INTO ct_ai_artifacts (id, execution_id, kind, payload, payload_hash, created_at)
    VALUES (?, ?, 'generation', ?, 'hash', 'created')`)
    .run(draft.id, draft.id, JSON.stringify({ data: { introduction: draft.id }, citation_map: [], evidence: [], verification: 'ai_unverified' }))
  db.prepare('INSERT INTO ct_ai_summary_slots (issue_id, language) VALUES (7, ?) ON CONFLICT DO NOTHING').run(draft.language)
  db.prepare('UPDATE ct_ai_summary_slots SET job_id = ? WHERE issue_id = 7 AND language = ?').run(draft.id, draft.language)
  db.prepare('UPDATE ct_ai_executions SET status = ? WHERE id = ?').run(draft.status, draft.id)
}

function applyGerman(db: DatabaseSync) {
  db.exec(`BEGIN;
    ${readFileSync(new URL(germanMigration, migrations), 'utf8')}
    COMMIT;`)
}

describe('一鍵彙整德文 migration', () => {
  it('保留既有語言槽、版本、工作關聯與摘要，擴充 de 並拒絕未知語言', () => {
    const db = existingDatabase()
    try {
      registerDraft(db, { id: 'existing', language: 'ja', status: 'ai_draft' })
      db.exec("UPDATE ct_ai_summary_slots SET version = 9 WHERE language = 'ja'")
      const before = db.prepare('SELECT * FROM ct_ai_summary_slots').all()
      const summary = db.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get()

      applyGerman(db)

      expect(db.prepare('SELECT * FROM ct_ai_summary_slots').all()).toEqual(before)
      expect(db.prepare('SELECT ai_summaries FROM ct_issues WHERE id = 7').get()).toEqual(summary)
      expect(db.prepare("INSERT INTO ct_ai_summary_slots (issue_id, language) VALUES (7, 'de')").run().changes).toBe(1)
      expect(() => db.exec("INSERT INTO ct_ai_summary_slots (issue_id, language) VALUES (7, 'fr')")).toThrow(/CHECK constraint/)
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {
      db.close()
    }
  })

  it('德文 partial 只填空槽，完整稿可更新且不改動其他語言', () => {
    const db = existingDatabase()
    try {
      registerDraft(db, { id: 'english', language: 'en', status: 'ai_draft' })
      applyGerman(db)
      registerDraft(db, { id: 'first', language: 'de', status: 'partial_draft' })
      const read = () => db.prepare(`SELECT
        json_extract(ai_summaries, '$.de.job_id') AS de,
        json_extract(ai_summaries, '$.en.job_id') AS en,
        json_extract(ai_summaries, '$.de.status') AS status
        FROM ct_issues WHERE id = 7`).get()
      expect(read()).toEqual({ de: 'first', en: 'english', status: 'partial_draft' })
      registerDraft(db, { id: 'second', language: 'de', status: 'partial_draft' })
      expect(read()).toEqual({ de: 'first', en: 'english', status: 'partial_draft' })
      registerDraft(db, { id: 'complete', language: 'de', status: 'ai_draft' })
      expect(read()).toEqual({ de: 'complete', en: 'english', status: 'ai_draft' })
    } finally {
      db.close()
    }
  })

  it.each(['withdrawn', 'erased'])('%s 清除相符的德文摘要並推進版本，保留其他執行的摘要', status => {
    const db = existingDatabase()
    try {
      registerDraft(db, { id: 'english', language: 'en', status: 'ai_draft' })
      applyGerman(db)
      registerDraft(db, { id: 'german', language: 'de', status: 'ai_draft' })
      const english = db.prepare("SELECT version FROM ct_ai_summary_slots WHERE language = 'en'").get()
      const german = db.prepare("SELECT version FROM ct_ai_summary_slots WHERE language = 'de'").get()
      if (!german || typeof german.version !== 'number') throw new TypeError('missing german version')

      db.prepare('UPDATE ct_ai_executions SET status = ? WHERE id = ?').run(status, 'german')

      expect(db.prepare("SELECT json_extract(ai_summaries, '$.de') AS de, json_extract(ai_summaries, '$.en.job_id') AS en FROM ct_issues WHERE id = 7").get())
        .toEqual({ de: null, en: 'english' })
      expect(db.prepare("SELECT version FROM ct_ai_summary_slots WHERE language = 'de'").get()).toEqual({ version: german.version + 1 })
      expect(db.prepare("SELECT version FROM ct_ai_summary_slots WHERE language = 'en'").get()).toEqual(english)
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {
      db.close()
    }
  })
})
