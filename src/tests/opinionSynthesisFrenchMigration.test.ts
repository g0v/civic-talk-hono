// 驗證公民意見綜整的法語 migration 與既有資料相容性。
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vite-plus/test'

const migrations = new URL('../../migrations/', import.meta.url)
const frenchMigration = '0025_opinion_synthesis_french.sql'
const legacyLanguages = ['de', 'en', 'ja', 'zh-TW'] as const

function prepareUpgrade(db: DatabaseSync) {
  for (const name of readdirSync(migrations).filter(name => name.endsWith('.sql') && name < frenchMigration).sort()) {
    db.exec(readFileSync(new URL(name, migrations), 'utf8'))
  }
  db.exec(`INSERT INTO ct_issues (id, title) VALUES (7, 'Fixture'), (8, 'Unrelated');
    INSERT INTO ct_opinions (id, issue_id, summary) VALUES (1, 7, 'Source');
    INSERT INTO ct_opinion_synthesis_sources (issue_id, version) VALUES (7, 7);`)
  const insert = db.prepare(`INSERT INTO ct_opinion_synthesis_attempts
    (issue_id, language, revision, started_at, reserved_micro_usd, dispatched_at, model_started_at, generated_at, report)
    VALUES (7, ?, 'shared', 10, 20, 11, 12, 13, ?)`)
  for (const language of legacyLanguages) insert.run(language, JSON.stringify({ sections: [language] }))
  db.exec(`INSERT INTO ct_opinion_synthesis_attempts
    (issue_id, language, revision, started_at, reserved_micro_usd, dispatched_at)
    VALUES (7, 'de', 'pending', 14, 30, 15);`)
}

function applyFrench(db: DatabaseSync) {
  db.exec(`BEGIN;
    ${readFileSync(new URL(frenchMigration, migrations), 'utf8')}
    COMMIT;`)
}

describe('法文意見綜整 migration', () => {
  it('保留既有報告、進行中工作、預留與來源版本，法文使用獨立快取鍵', () => {
    const db = new DatabaseSync(':memory:')
    try {
      prepareUpgrade(db)
      const attempts = db.prepare('SELECT * FROM ct_opinion_synthesis_attempts ORDER BY language, revision').all()

      applyFrench(db)

      expect(db.prepare('SELECT * FROM ct_opinion_synthesis_attempts ORDER BY language, revision').all()).toEqual(attempts)
      expect(db.prepare('SELECT version FROM ct_opinion_synthesis_sources WHERE issue_id = 7').get()).toEqual({ version: 7 })
      const insert = db.prepare(`INSERT INTO ct_opinion_synthesis_attempts
        (issue_id, language, revision, started_at, reserved_micro_usd, report) VALUES (7, ?, 'shared', 30, 40, ?)`)
      const read = db.prepare("SELECT report FROM ct_opinion_synthesis_attempts WHERE issue_id = 7 AND language = ? AND revision = 'shared'")
      expect(insert.run('fr', '{"sections":["fr"]}').changes).toBe(1)
      expect(read.get('fr')).toEqual({ report: '{"sections":["fr"]}' })
      expect(read.get('de')).toEqual({ report: '{"sections":["de"]}' })
      expect(() => insert.run('fr', null)).toThrow(/UNIQUE constraint/)
      expect(() => insert.run('es', null)).toThrow(/CHECK constraint/)
    } finally {
      db.close()
    }
  })

  it.each([
    ['修改意見', "UPDATE ct_opinions SET summary = 'Changed' WHERE id = 1", 8],
    ['移除意見', 'DELETE FROM ct_opinions WHERE id = 1', 8],
    ['隱藏議題', 'UPDATE ct_issues SET abuse_flagged = 3 WHERE id = 7', 8],
    ['移除議題', 'DELETE FROM ct_issues WHERE id = 7', 9],
  ] as const)('%s 時清除相關報告，保留工作及預留紀錄', (_action, sql, version) => {
    const db = new DatabaseSync(':memory:')
    try {
      prepareUpgrade(db)
      applyFrench(db)
      db.exec(`INSERT INTO ct_opinion_synthesis_attempts
        (issue_id, language, revision, started_at, reserved_micro_usd, report)
        VALUES (7, 'fr', 'shared', 30, 40, '{"sections":["fr"]}'),
               (8, 'fr', 'shared', 31, 50, '{"sections":["unrelated"]}');`)
      const select = db.prepare('SELECT * FROM ct_opinion_synthesis_attempts ORDER BY issue_id, language, revision')
      const expected = select.all().map(row => row.issue_id === 7 ? { ...row, report: null } : row)

      db.exec(sql)

      expect(select.all()).toEqual(expected)
      expect(db.prepare('SELECT version FROM ct_opinion_synthesis_sources WHERE issue_id = 7').get()).toEqual({ version })
    } finally {
      db.close()
    }
  })
})
