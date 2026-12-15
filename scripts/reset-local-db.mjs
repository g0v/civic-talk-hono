import { execFileSync } from 'node:child_process'
import { lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { projectRoot } from './source-metadata.mjs'

const statePath = resolve(projectRoot, process.env.CIVIC_LOCAL_D1_PATH || '.wrangler/state')
if (process.argv.length !== 3 || process.argv[2] !== '--yes') {
  console.error(`將清空本機業務庫 DB（${statePath}）。請先停止開發伺服器、備份資料，再加 --yes 執行。`)
  process.exit(1)
}

const require = createRequire(import.meta.url)
const wrangler = resolve(dirname(require.resolve('wrangler/package.json')), 'bin/wrangler.js')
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

const databaseRelativePath = findDatabaseFile()
const databasePath = join(statePath, databaseRelativePath)
const databaseFiles = ['', '-wal', '-shm', '-journal'].map(suffix => databasePath + suffix)

// 只刪指定儲存目錄內的業務庫檔案；禁止 D1 子目錄或資料庫檔以 symlink 指到別處。
let directory = statePath
for (const component of dirname(databaseRelativePath).split(sep)) {
  directory = join(directory, component)
  const entry = lstatSync(directory, { throwIfNoEntry: false })
  if (entry && !entry.isDirectory()) throw new Error(`本機 D1 路徑不是實體目錄：${directory}`)
}
for (const file of databaseFiles) {
  const entry = lstatSync(file, { throwIfNoEntry: false })
  if (entry && (!entry.isFile() || entry.nlink !== 1)) throw new Error(`本機 D1 路徑不是獨立檔案：${file}`)
}

console.log(`重建本機業務庫 DB（${statePath}）`)
for (const file of databaseFiles) rmSync(file, { force: true })
process.stdout.write(runD1(['migrations', 'apply'], statePath))

const result = runD1(['execute'], statePath, ['--json', '--command', "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('ct_issues', 'd1_migrations')"])
const [{ results: migratedTables }] = JSON.parse(result)
if (migratedTables.length !== 2) throw new Error('本機業務庫缺少議題表或 migration 紀錄。')
console.log('本機業務庫已重建。')
