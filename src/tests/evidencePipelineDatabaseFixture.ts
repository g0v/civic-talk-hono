// 建立證據流程測試的記憶體 SQLite 資料庫與 D1 介面。
import { readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'

export class SQLiteD1 {
  readonly sqlite = new DatabaseSync(':memory:')
  constructor(sql: string) {
    this.sqlite.exec('PRAGMA foreign_keys = ON')
    this.sqlite.exec(sql)
  }
  prepare(sql: string) {
    const sqlite = this.sqlite
    class Statement {
      constructor(readonly values: SQLInputValue[] = []) {}
      bind(...values: SQLInputValue[]) {
        return new Statement(values)
      }
      execute() {
        const result = sqlite.prepare(sql).run(...this.values)
        return { success: true, results: [], meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } }
      }
      async run() {
        return this.execute()
      }
      async first<T>() {
        return (sqlite.prepare(sql).get(...this.values) ?? null) as T | null
      }
      async all<T>() {
        return { success: true, results: sqlite.prepare(sql).all(...this.values) as T[] }
      }
    }
    return new Statement()
  }
  async batch(statements: Array<{ execute(): unknown }>) {
    this.sqlite.exec('BEGIN IMMEDIATE')
    try {
      const results = statements.map(statement => statement.execute())
      this.sqlite.exec('COMMIT')
      return results
    } catch (error) {
      this.sqlite.exec('ROLLBACK')
      throw error
    }
  }
  asD1(): D1Database {
    return this as unknown as D1Database
  }
}

export function createLocalDatabase(includePartialSummaries = true) {
  const migration17 = readFileSync(new URL('../../migrations/0017_evidence_pipeline.sql', import.meta.url), 'utf8')
  const migration18 = readFileSync(new URL('../../migrations/0018_evidence_summaries.sql', import.meta.url), 'utf8')
  const migration22 = readFileSync(new URL('../../migrations/0022_partial_evidence_summaries.sql', import.meta.url), 'utf8')
  const migration23 = readFileSync(new URL('../../migrations/0023_evidence_summaries_german.sql', import.meta.url), 'utf8')
  const migration26 = readFileSync(new URL('../../migrations/0026_evidence_summaries_french.sql', import.meta.url), 'utf8')
  return new SQLiteD1(`CREATE TABLE ct_issues (id INTEGER PRIMARY KEY, discussion_end_date TEXT);
    INSERT INTO ct_issues (id) VALUES (7), (8);
    ${migration17}
    ${migration18}
    ${includePartialSummaries ? migration22 + migration23 + migration26 : ''}`)
}
