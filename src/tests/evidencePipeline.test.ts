// 驗證證據工作的登入、同意、選材、快取與私人修訂。
import { auth, user, useEvidencePipelineFixture } from './evidencePipelineFixture'
import { describe, expect, it, vi } from 'vite-plus/test'
import { runEvidenceWorkflow } from '../ai/runner'
import { object } from './evidencePipelineModelFixture'

const fixture = useEvidencePipelineFixture()
const { send, testStep, addThirdMaterial } = fixture

describe('evidence API 與實際 SQLite 工作流', () => {
  it('blocks expired evidence admissions and queued recovery without closing reads; extension and removal restore eligibility', async () => {
    auth.current = user('owner')
    let dbToday = '2026-12-03'
    fixture.local.sqlite.function('date', (_clock, _modifier) => dbToday)
    fixture.local.sqlite.prepare('UPDATE ct_issues SET discussion_end_date = ? WHERE id = 7').run(dbToday)
    const summaryPath = '/api/issues/7/evidence-summary'
    const jobsPath = '/api/issues/7/evidence-jobs'
    const summary = { consent: true, language: 'zh-TW', expected_version: 0 }
    const sourceQuery = vi.spyOn(fixture.source, 'prepare')
    dbToday = '2026-12-04'
    for (const [path, body] of [[summaryPath, summary], [jobsPath, { consent: true }]] as const) {
      const denied = await send('POST', path, body)
      expect(denied.status).toBe(409)
      await expect(denied.json()).resolves.toEqual({ error: 'discussion_ended' })
    }
    expect(sourceQuery).not.toHaveBeenCalled()
    expect(fixture.workflowCreates).toBe(0)
    for (const table of ['ct_ai_jobs', 'ct_ai_executions', 'ct_ai_usage', 'ct_ai_issue_cooldowns', 'ct_ai_source_fences', 'ct_ai_summary_slots']) {
      expect(fixture.local.sqlite.prepare(`SELECT 1 FROM ${table}`).all()).toEqual([])
    }

    fixture.local.sqlite.prepare('UPDATE ct_issues SET discussion_end_date = ? WHERE id = 7').run(dbToday)
    const accepted = await send('POST', summaryPath, summary)
    expect(accepted.status).toBe(202)
    const job = object(await accepted.json())
    expect(fixture.workflowCreates).toBe(1)
    // 模擬 admitted/queued 尚未有可用 instance；截止後不可重新啟動。
    fixture.instances.clear()
    dbToday = '2026-12-05'
    auth.current = user('admin', 'admin')
    expect((await send('POST', '/api/evidence-maintenance/reconcile', {})).status).toBe(200)
    expect(fixture.workflowCreates).toBe(1)
    auth.current = user('owner')
    const status = await send('GET', `${summaryPath}?language=zh-TW`)
    expect(status.status).toBe(200)
    await expect(status.json()).resolves.toMatchObject({ version: 1, job: { job_id: job.job_id, status: 'queued' } })
    expect(fixture.workflowCreates).toBe(1)
    expect((await send('POST', jobsPath, { consent: true })).status).toBe(409)

    fixture.local.sqlite.exec('UPDATE ct_issues SET discussion_end_date = NULL WHERE id = 7')
    const reopened = await send('POST', jobsPath, { consent: true })
    expect(reopened.status).toBe(202)
    await expect(reopened.json()).resolves.toMatchObject({ cache: 'joined', job_id: job.job_id })
    expect(fixture.workflowCreates).toBe(2)
    expect(fixture.recordedRequests).toEqual([])
  })

  it('rechecks evidence admission against the D1 clock after source reads cross midnight', async () => {
    auth.current = user('owner')
    let dbToday = '2026-12-03'
    fixture.local.sqlite.function('date', (_clock, _modifier) => dbToday)
    fixture.local.sqlite.prepare('UPDATE ct_issues SET discussion_end_date = ? WHERE id = 7').run(dbToday)
    const prepare = fixture.source.prepare.bind(fixture.source)
    vi.spyOn(fixture.source, 'prepare').mockImplementation(sql => {
      dbToday = '2026-12-04'
      return prepare(sql)
    })
    const response = await send('POST', '/api/issues/7/evidence-summary', { consent: true, language: 'zh-TW', expected_version: 0 })
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toEqual({ error: 'discussion_ended' })
    for (const table of ['ct_ai_jobs', 'ct_ai_executions', 'ct_ai_usage', 'ct_ai_issue_cooldowns', 'ct_ai_source_fences', 'ct_ai_summary_slots']) {
      expect(fixture.local.sqlite.prepare(`SELECT 1 FROM ${table}`).all()).toEqual([])
    }
    expect(fixture.workflowCreates).toBe(0)
    expect(fixture.recordedRequests).toEqual([])
  })

  it.each(['selected', 'deleted', 'hidden-1', 'hidden-2', 'hidden-3'])('不足兩份素材時拒絕建立，不占額度、冷卻或啟動工作流（%s）', async scenario => {
    auth.current = user('owner')
    if (scenario === 'deleted') fixture.source.sqlite.prepare('DELETE FROM ct_materials WHERE id = 4').run()
    if (scenario.startsWith('hidden-')) fixture.source.sqlite.prepare('UPDATE ct_materials SET abuse_flagged = ? WHERE id = 4').run(Number(scenario.at(-1)))
    const body = scenario === 'selected' ? { consent: true, material_ids: [2] } : { consent: true }
    const response = await send('POST', '/api/issues/7/evidence-jobs', body)
    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({
      error: 'insufficient_materials',
      minimum: 2,
      count: 1,
      exclusions: scenario.startsWith('hidden-') ? [{ id: 4, reason: 'hidden' }] : [],
    })
    for (const table of ['ct_ai_jobs', 'ct_ai_executions', 'ct_ai_usage', 'ct_ai_issue_cooldowns']) {
      expect(fixture.local.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toMatchObject({ n: 0 })
    }
    expect(fixture.workflowCreates).toBe(0)
    expect(fixture.recordedRequests).toEqual([])
  })

  it.each([undefined, [4, 2]])('剛好兩份合格素材允許開始彙整（選材 %j）', async materialIds => {
    auth.current = user('owner')
    const response = await send('POST', '/api/issues/7/evidence-jobs', { consent: true, ...(materialIds ? { material_ids: materialIds } : {}) })
    expect(response.status).toBe(202)
    expect(await response.json()).toMatchObject({
      status: 'queued',
      cache: 'miss',
      input_coverage: { selection: materialIds ? 'selected' : 'all_eligible', material_ids: [2, 4], exclusions: [] },
    })
    expect(fixture.workflowCreates).toBe(1)
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_jobs').get()).toMatchObject({ n: 1 })
  })

  it('工作保存目前告知與伺服器同意時間，重用時不改寫既有同意', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-07T00:00:00.000Z'))
    try {
      auth.current = user('owner')
      const response = await send('POST', '/api/issues/7/evidence-jobs', { consent: true })
      expect(response.status).toBe(202)
      const created = (await response.json()) as { job_id: string }
      const consentQuery = fixture.local.sqlite.prepare('SELECT consent_version, consent_at FROM ct_ai_jobs WHERE id = ?')
      const recorded = {
        consent_version: 'evidence-processing-2026-11-07-v5',
        consent_at: '2026-11-07T00:00:00.000Z',
      }
      expect(consentQuery.get(created.job_id)).toMatchObject(recorded)

      vi.setSystemTime(new Date('2026-11-07T00:01:00.000Z'))
      const reused = await send('POST', '/api/issues/7/evidence-jobs', { consent: true })
      expect(reused.status).toBe(202)
      expect(await reused.json()).toMatchObject({ job_id: created.job_id, cache: 'joined' })
      expect(consentQuery.get(created.job_id)).toMatchObject(recorded)
      expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_jobs').get()).toMatchObject({ n: 1 })
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    { label: '未傳入同意', body: {} },
    { label: '明確拒絕', body: { consent: false } },
    { label: '以字串冒充同意', body: { consent: 'true' } },
  ])('$label 不建立工作或費用預留', async ({ body }) => {
    auth.current = user('owner')
    const response = await send('POST', '/api/issues/7/evidence-jobs', body)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'invalid_request' })
    expect(
      fixture.local.sqlite
        .prepare(`SELECT
      (SELECT COUNT(*) FROM ct_ai_jobs) AS jobs,
      (SELECT COUNT(*) FROM ct_ai_executions) AS executions,
      (SELECT COUNT(*) FROM ct_ai_usage) AS reservations`)
        .get()
    ).toMatchObject({ jobs: 0, executions: 0, reservations: 0 })
  })

  it('明選素材不因未選素材隱藏或刪除而多次付費，仍顯示目前排除狀態', async () => {
    addThirdMaterial()
    auth.current = user('owner')
    const body = { consent: true, material_ids: [2, 6] }
    const created = (await (await send('POST', '/api/issues/7/evidence-jobs', body)).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(fixture.env, created.job_id, testStep())).toEqual({ status: 'ai_draft' })
    expect(fixture.recordedRequests).toHaveLength(8)
    fixture.source.sqlite.prepare('UPDATE ct_materials SET abuse_flagged = 3 WHERE id = 4').run()
    const hidden = await send('POST', '/api/issues/7/evidence-jobs', body)
    expect(hidden.status).toBe(200)
    expect(await hidden.json()).toMatchObject({ job_id: created.job_id, cache: 'hit', input_coverage: { selection: 'selected', material_ids: [2, 6], exclusions: [] } })
    const detail = await (await send('GET', `/api/evidence-jobs/${created.job_id}`)).json()
    expect(detail).toMatchObject({ current_issue_exclusions: [{ id: 4, reason: 'hidden' }], initial_input_diagnostics: [{ stage: 'input', initial_issue_exclusions: [] }] })
    fixture.source.sqlite.prepare('DELETE FROM ct_materials WHERE id = 4').run()
    const deleted = await send('POST', '/api/issues/7/evidence-jobs', body)
    expect(deleted.status).toBe(200)
    expect(await deleted.json()).toMatchObject({ job_id: created.job_id, cache: 'hit' })
    expect(fixture.recordedRequests).toHaveLength(8)
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_executions').get()).toMatchObject({ n: 1 })
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_usage').get()).toMatchObject({ n: 8 })
  })

  it('全量合格素材集合變更必須使用新快取鍵；未選隱藏素材後續刪除不影響新工作', async () => {
    addThirdMaterial()
    auth.current = user('owner')
    const body = { consent: true }
    const first = (await (await send('POST', '/api/issues/7/evidence-jobs', body)).json()) as { job_id: string }
    expect(await runEvidenceWorkflow(fixture.env, first.job_id, testStep())).toEqual({ status: 'ai_draft' })
    fixture.source.sqlite.prepare('UPDATE ct_materials SET abuse_flagged = 3 WHERE id = 4').run()
    expect((await send('POST', '/api/issues/7/evidence-jobs', body)).status).toBe(429)
    // 模擬冷卻期限已過，不修改來源庫或已保存的工作。
    fixture.local.sqlite.prepare('UPDATE ct_ai_issue_cooldowns SET claimed_at = ? WHERE issue_id = ?').run('2000-01-01T00:00:00.000Z', 7)
    const next = await send('POST', '/api/issues/7/evidence-jobs', body)
    expect(next.status).toBe(202)
    const nextBody = (await next.json()) as { job_id: string; input_coverage: unknown }
    expect(nextBody.job_id).not.toBe(first.job_id)
    expect(nextBody.input_coverage).toMatchObject({ selection: 'all_eligible', material_ids: [2, 6], exclusions: [{ id: 4, reason: 'hidden' }] })
    fixture.source.sqlite.prepare('DELETE FROM ct_materials WHERE id = 4').run()
    const joined = await send('POST', '/api/issues/7/evidence-jobs', body)
    expect(joined.status).toBe(202)
    expect(await joined.json()).toMatchObject({ job_id: nextBody.job_id, cache: 'joined', input_coverage: { exclusions: [] } })
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_executions').get()).toMatchObject({ n: 2 })
  })

  it('登入守門、CSRF、完整流水線、跨帳號快取及私人修訂', async () => {
    const payload = { consent: true, language: 'zh-TW' }
    expect((await send('POST', '/api/issues/7/evidence-jobs', payload)).status).toBe(401)
    auth.current = user('banned', 'user', true)
    expect((await send('POST', '/api/issues/7/evidence-jobs', payload)).status).toBe(403)
    auth.current = user('owner')
    const cross = await fixture.app.request(
      'http://localhost/api/issues/7/evidence-jobs',
      { method: 'POST', headers: { Origin: 'https://evil.test', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'consent=true' },
      fixture.env
    )
    expect(cross.status).toBe(403)
    const before = fixture.source.sqlite.prepare('SELECT * FROM ct_materials ORDER BY id').all()
    const created = await send('POST', '/api/issues/7/evidence-jobs', payload)
    expect(created.status).toBe(202)
    const createdJson = (await created.json()) as { job_id: string; cache: string }
    expect(createdJson.cache).toBe('miss')
    expect(await runEvidenceWorkflow(fixture.env, createdJson.job_id, testStep())).toEqual({ status: 'ai_draft' })
    expect(fixture.source.sqlite.prepare('SELECT * FROM ct_materials ORDER BY id').all()).toEqual(before)
    expect(JSON.stringify(fixture.recordedRequests)).not.toContain('private-author')
    expect(JSON.stringify(fixture.recordedRequests)).not.toContain('private@example.test')
    expect(JSON.stringify(fixture.stepOutputs)).not.toContain('支持再生能源')
    expect(fixture.recordedRequests).toHaveLength(8)

    const result = await send('GET', `/api/evidence-jobs/${createdJson.job_id}`)
    expect(result.status).toBe(200)
    const draft = (await result.json()) as {
      data: { consensus: { items: Array<{ description: string }> } }
      citation_map: unknown[]
      diagnostics: { comparisons: { diagnostics: { direct_judgments: number } } }
      usage: { attempts: number }
    }
    expect(draft.data.consensus.items).toHaveLength(1)
    expect(draft.diagnostics.comparisons.diagnostics.direct_judgments).toBe(1)
    expect(draft.usage.attempts).toBe(8)
    const original = JSON.stringify(draft.data)
    const changed = structuredClone(draft.data)
    changed.consensus.items[0].description = '人工修改。'
    const revision = await send('POST', `/api/evidence-jobs/${createdJson.job_id}/revisions`, { parent_revision_id: 'ai', data: changed })
    expect(revision.status).toBe(201)
    expect(await revision.json()).toMatchObject({ verification: 'human_unverified' })
    expect((await send('POST', `/api/evidence-jobs/${createdJson.job_id}/revisions`, { parent_revision_id: 'ai', data: changed })).status).toBe(409)
    const history = (await (await send('GET', `/api/evidence-jobs/${createdJson.job_id}/revisions`)).json()) as {
      ai_base: { data: unknown }
      revisions: Array<{ verification: string; diff: unknown[] }>
    }
    expect(JSON.stringify(history.ai_base.data)).toBe(original)
    expect(history.revisions[0].verification).toBe('human_unverified')
    expect(history.revisions[0].diff).toContainEqual({ path: '/consensus/items/0/description', before: '材料呈現的主張。', after: '人工修改。' })

    auth.current = user('other')
    expect((await send('GET', `/api/evidence-jobs/${createdJson.job_id}`)).status).toBe(404)
    const cached = await send('POST', '/api/issues/7/evidence-jobs', payload)
    expect(cached.status).toBe(200)
    const otherJob = (await cached.json()) as { job_id: string; cache: string }
    expect(otherJob).toMatchObject({ cache: 'hit' })
    expect(otherJob.job_id).not.toBe(createdJson.job_id)
    const otherHistory = (await (await send('GET', `/api/evidence-jobs/${otherJob.job_id}/revisions`)).json()) as { revisions: unknown[] }
    expect(otherHistory.revisions).toEqual([])
    expect(fixture.local.sqlite.prepare('SELECT COUNT(*) AS n FROM ct_ai_usage').get()).toMatchObject({ n: 8 })
    auth.current = user('admin', 'admin')
    expect((await send('GET', `/api/evidence-jobs/${createdJson.job_id}`)).status).toBe(200)
    expect((await send('POST', `/api/evidence-jobs/${createdJson.job_id}/revisions`, { parent_revision_id: 'ai', data: changed })).status).toBe(404)
  })
})
