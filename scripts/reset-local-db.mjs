import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { projectRoot } from './source-metadata.mjs'

const require = createRequire(import.meta.url)
const wrangler = resolve(dirname(require.resolve('wrangler/package.json')), 'bin/wrangler.js')
const statePath = resolve(projectRoot, process.env.CIVIC_LOCAL_D1_PATH || '.wrangler/state')
const localDbArgs = ['DB', '--local', '--config', 'wrangler.jsonc']

function runD1(command, persistTo, args = []) {
  return execFileSync(process.execPath, [wrangler, 'd1', ...command, ...localDbArgs, '--persist-to', persistTo, ...args], {
    cwd: projectRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
}

function findDatabaseFile() {
  const probePath = mkdtempSync(join(tmpdir(), 'civic-talk-d1-'))
  try {
    // 讓 Wrangler 在暫存目錄建立同一個 binding，找出它對應的 SQLite 檔名。
    runD1(['execute'], probePath, ['--command', 'SELECT 1'])
    const files = readdirSync(join(probePath, 'v3', 'd1'), { recursive: true, withFileTypes: true })
      .filter(file => file.isFile() && /^[a-f0-9]{64}\.sqlite$/.test(file.name))
    if (files.length !== 1) throw new Error('無法確認本機業務庫對應的 SQLite 檔案。')
    const [file] = files
    return relative(probePath, join(file.parentPath, file.name))
  } finally {
    rmSync(probePath, { recursive: true, force: true })
  }
}

const databasePath = join(statePath, findDatabaseFile())
console.log(`重建本機業務庫 DB（${statePath}）`)
for (const suffix of ['', '-wal', '-shm', '-journal']) {
  rmSync(databasePath + suffix, { force: true })
}
process.stdout.write(runD1(['migrations', 'apply'], statePath))

const result = runD1(['execute'], statePath, ['--json', '--command', "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('ct_issues', 'd1_migrations')"])
const [{ results: migratedTables }] = JSON.parse(result)
if (migratedTables.length !== 2) throw new Error('本機業務庫缺少議題表或 migration 紀錄。')
console.log('本機業務庫已重建。')
