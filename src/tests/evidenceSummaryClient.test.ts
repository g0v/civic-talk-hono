// 驗證私有摘要前端的建立、輪詢與儲存狀態判斷。
/// <reference lib="es2024.promise" />
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { createEvidenceSummary } from '../client/evidenceSummary'
import type { ExtractionDebug } from '../ai/extractionDebug'

const issuePath = '/api/issues/7/evidence-summary'
const jobPath = '/api/evidence-jobs/job-1'
const usage = { attempts: 3, reservedMicroUsd: 0, actualMicroUsd: 12500, uncertain: 0 }
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const context = (version: number, hasSummary: boolean, job: unknown = null, summary: unknown = null) => ({ version, has_summary: hasSummary, job, summary })
const job = (status: string) => ({ job_id: 'job-1', status, usage })
const savedSummary = (jobId = 'job-1') => ({ job_id: jobId, data: { consensus: ['result'] }, citation_map: {}, verification: 'ai_unverified', updated_at: '2026-11-11T00:00:00Z' })

function extractionDebug(keys: string[], checkpoint: ExtractionDebug['checkpoint'] = 'A:baseline-observation'): ExtractionDebug {
  return {
    version: 'extraction-observation-v1', job_id: 'job-1', checkpoint,
    source_code: { commit: null, dirty: true },
    settings: { clairic_prompt: 'saved-prompt', evidence_algorithm: 'saved-algorithm', config_sha256: 'saved-settings' },
    claim: { status: 'unavailable', reason: 'not_created_at_checkpoint_A' },
    context: { status: 'unavailable', reason: 'not_created_at_checkpoint_A' },
    materials: [{ material_id: 2, raw: keys.length ? 'available' : 'unavailable', legacy: keys.some(key => key.startsWith('legacy:')) ? 'available' : 'unavailable' }],
    entries: keys.map(key => ({
      key, kind: key.startsWith('raw:') ? 'raw' : key.startsWith('claim:') ? 'claim' : key.startsWith('context:') ? 'context' : 'legacy', material_id: 2, content_hash: 'source-hash',
      artifact: { id: key, sha256: `hash-${key}` }, data: { saved: key },
    })),
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

function fixture(handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>, options: { extraction?: boolean } = {}) {
  const calls: Array<{ url: string; method: string; body: string | null }> = []
  const fetcher: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push({ url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : null })
    return handler(url, init)
  }
  const onResult = vi.fn()
  const onSessionExpired = vi.fn()
  const onBanned = vi.fn()
  const onExtraction = vi.fn()
  const controller = createEvidenceSummary(7, { fetch: fetcher, onResult, onSessionExpired, onBanned, onExtraction: options.extraction ? onExtraction : undefined, pollInterval: 60_000 })
  return { controller, calls, onResult, onSessionExpired, onBanned, onExtraction }
}

describe('一鍵彙整前端狀態', () => {
  it('進入志願者頁時只還原此議題與語言的授權工作，不送出新工作', async () => {
    const f = fixture(url => {
      if (url === `${issuePath}?language=zh-TW`) return response(context(3, false, job('queued')))
      if (url === jobPath) return response(job('extracting'))
      throw new Error(`unexpected ${url}`)
    })
    await f.controller.setScope('zh-TW')
    expect(f.calls.map(call => [call.method, call.url])).toEqual([
      ['GET', `${issuePath}?language=zh-TW`],
      ['GET', jobPath],
    ])
    expect(f.controller.state).toMatchObject({ language: 'zh-TW', phase: 'progress', jobId: 'job-1', status: 'extracting', version: 3, usage })
    expect(f.onResult).not.toHaveBeenCalled()
    f.controller.dispose()
  })

  it.each(['en', 'de', 'fr'] as const)('明確開始時傳送捕捉的 %s 與版本；HTTP 200 的部分結果不是成功', async language => {
    const data = { consensus: { Overview: '部分草稿', items: [] }, disputes: { Overview: '尚未完成', items: [] }, positions: { Overview: '尚未完成', items: [] } }
    let contextCount = 0
    const f = fixture((url, init) => {
      if (url === `${issuePath}?language=${language}`) return response(++contextCount <= 2 ? context(8, true) : context(9, true, job('partial_draft'), savedSummary('older')))
      if (url === issuePath && init?.method === 'POST') return response({ job_id: 'job-1', status: 'partial_draft', cache: 'hit', input_coverage: {}, version: 9 })
      if (url === jobPath) return response({ ...job('partial_draft'), data })
      throw new Error(`unexpected ${url}`)
    })
    await f.controller.setScope(language)
    expect(await f.controller.prepare()).toBe(true)
    expect(f.controller.state.hasSummary).toBe(true)
    await f.controller.start()
    const posts = f.calls.filter(call => call.method === 'POST')
    expect(posts).toHaveLength(1)
    expect(JSON.parse(posts[0].body!)).toEqual({ consent: true, language, expected_version: 8 })
    expect(f.controller.state).toMatchObject({ phase: 'partial', status: 'partial_draft', hasSummary: true, usage })
    expect(f.onResult).toHaveBeenCalledExactlyOnceWith(data)
    f.controller.dispose()
  })

  it.each([
    { name: '同一版本與工作已存妥', finalContext: context(2, true, job('ai_draft'), savedSummary()), phase: 'saved', logged: true },
    { name: '同一工作尚未確認保存', finalContext: context(2, true, job('ai_draft'), savedSummary('older')), phase: 'unsaved', logged: false },
    { name: '較新版本即使保留舊結果也不能誤認為本次成功', finalContext: context(3, true, null, savedSummary()), phase: 'superseded', logged: false },
    { name: '最新工作不同時不得輸出舊工作結果', finalContext: context(2, true, { job_id: 'newer', status: 'queued' }, savedSummary()), phase: 'superseded', logged: false },
  ])('$name', async ({ finalContext, phase, logged }) => {
    let contextCount = 0
    const f = fixture((url, init) => {
      if (url === `${issuePath}?language=ja`) return response(++contextCount <= 2 ? context(1, false) : finalContext)
      if (url === issuePath && init?.method === 'POST') return response({ job_id: 'job-1', status: 'ai_draft', cache: 'hit', input_coverage: {}, version: 2 })
      if (url === jobPath) return response(job('ai_draft'))
      throw new Error(`unexpected ${url}`)
    })
    await f.controller.setScope('ja')
    expect(await f.controller.prepare()).toBe(true)
    await f.controller.start()
    expect(f.controller.state.phase).toBe(phase)
    if (logged) {
      expect(f.onResult).toHaveBeenCalledOnce()
      expect(f.onResult).toHaveBeenCalledWith({ consensus: ['result'] })
    } else expect(f.onResult).not.toHaveBeenCalled()
    if (phase === 'unsaved') expect(f.controller.state.canResume).toBe(true)
    f.controller.dispose()
  })

  it.each([
    { sectionStatus: 'no_findings', phase: 'saved_no_findings' },
    { sectionStatus: 'completed', phase: 'saved' },
  ])('已保存歷史稿的分項為 $sectionStatus 時如實通知，不虛稱未保存', async ({ sectionStatus, phase }) => {
    const f = fixture(url => url === `${issuePath}?language=zh-TW`
      ? response(context(8, true, job('ai_draft'), savedSummary()))
      : response({
          ...job('ai_draft'),
          generation_progress: { sections: { consensus: { status: sectionStatus }, disputes: { status: sectionStatus }, positions: { status: 'completed' } } },
        }))
    await f.controller.setScope('zh-TW')
    expect(f.controller.state).toMatchObject({ phase, status: 'ai_draft', hasSummary: true, canResume: false })
    expect(f.onResult).toHaveBeenCalledExactlyOnceWith({ consensus: ['result'] })
    expect(f.calls.every(call => call.method === 'GET')).toBe(true)
    f.controller.dispose()
  })

  it.each(['ai_draft', 'partial_draft'] as const)('非快取 $status 工作由 queued v1 完成並保存為 v2 時正確通知，且停止輪詢', async status => {
    vi.useFakeTimers()
    let contextCount = 0
    let jobChecks = 0
    const f = fixture((url, init) => {
      if (url === `${issuePath}?language=zh-TW`) return response(++contextCount <= 2 ? context(0, false) : context(2, true, job(status), { ...savedSummary(), status, review_required: true }))
      if (url === issuePath && init?.method === 'POST') return response({ job_id: 'job-1', status: 'queued', cache: 'miss', input_coverage: {}, version: 1 })
      if (url === jobPath) return response(job(++jobChecks === 1 ? 'generating' : status))
      throw new Error(`unexpected ${url}`)
    })
    await f.controller.setScope('zh-TW')
    expect(await f.controller.prepare()).toBe(true)
    await f.controller.start()
    expect(f.controller.state).toMatchObject({ phase: 'progress', version: 1, status: 'generating' })
    expect(f.onResult).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(60_000)
    expect(f.controller.state).toMatchObject({ phase: status === 'partial_draft' ? 'partial_saved' : 'saved', version: 2, status, jobId: 'job-1', hasSummary: true, canResume: false })
    expect(f.onResult).toHaveBeenCalledExactlyOnceWith({ consensus: ['result'] })

    await vi.advanceTimersByTimeAsync(180_000)
    expect(jobChecks).toBe(2)
    expect(f.onResult).toHaveBeenCalledOnce()
    expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(1)
    f.controller.dispose()
  })

  it('送出失聯時不得重送；使用者手動查詢才還原可能已建立的工作', async () => {
    let contextCount = 0
    const f = fixture((url, init) => {
      if (url === `${issuePath}?language=zh-TW`) return response(++contextCount <= 2 ? context(0, false) : context(1, false, job('queued')))
      if (url === issuePath && init?.method === 'POST') throw new TypeError('network lost after sending')
      if (url === jobPath) return response(job('queued'))
      throw new Error(`unexpected ${url}`)
    })
    await f.controller.setScope('zh-TW')
    expect(await f.controller.prepare()).toBe(true)
    await f.controller.start()
    expect(f.controller.state).toMatchObject({ phase: 'error', error: 'post_unknown', canResume: true })
    expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(1)
    await f.controller.resume()
    expect(f.controller.state).toMatchObject({ phase: 'progress', jobId: 'job-1', status: 'queued' })
    expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(1)
    f.controller.dispose()
  })

  it('狀態查詢失敗停止輪詢，只透過明確動作恢復 GET', async () => {
    vi.useFakeTimers()
    let jobChecks = 0
    const f = fixture(url => {
      if (url === `${issuePath}?language=en`) return response(context(4, false, job('queued')))
      if (url === jobPath) {
        if (++jobChecks === 1) throw new TypeError('offline')
        return response({ ...job('failed'), usage: { ...usage, uncertain: 1 } })
      }
      throw new Error(`unexpected ${url}`)
    })
    await f.controller.setScope('en')
    expect(f.controller.state).toMatchObject({ phase: 'error', error: 'network_error', canResume: true, jobId: 'job-1' })
    await vi.advanceTimersByTimeAsync(180_000)
    expect(jobChecks).toBe(1)
    await f.controller.resume()
    expect(jobChecks).toBe(2)
    expect(f.controller.state).toMatchObject({ phase: 'failed', canResume: false, usage: { uncertain: 1 } })
    expect(f.calls.every(call => call.method === 'GET')).toBe(true)
    f.controller.dispose()
  })

  it('版本衝突先重新讀取，絕不自動重新提交', async () => {
    let contextCount = 0
    const f = fixture((url, init) => {
      if (url === `${issuePath}?language=zh-TW`) return response(context(++contextCount < 3 ? 7 : 8, true))
      if (url === issuePath && init?.method === 'POST') return response({ error: 'summary_conflict' }, 409)
      throw new Error(`unexpected ${url}`)
    })
    await f.controller.setScope('zh-TW')
    expect(await f.controller.prepare()).toBe(true)
    await f.controller.start()
    expect(f.controller.state).toMatchObject({ phase: 'error', error: 'summary_conflict', canResume: true })
    await f.controller.resume()
    expect(f.controller.state).toMatchObject({ phase: 'ready', version: 8, hasSummary: true })
    expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(1)
    f.controller.dispose()
  })

  it('登入過期或停權停止查詢，分別通知畫面而不變更全站登入狀態', async () => {
    for (const status of [401, 403]) {
      const f = fixture(url => url === `${issuePath}?language=zh-TW` ? response(context(1, false, job('queued'))) : response({ error: 'denied' }, status))
      await f.controller.setScope('zh-TW')
      expect(f.controller.state).toMatchObject({ phase: 'error', canResume: false, error: status === 401 ? 'session_expired' : 'banned' })
      expect(f.onSessionExpired).toHaveBeenCalledTimes(status === 401 ? 1 : 0)
      expect(f.onBanned).toHaveBeenCalledTimes(status === 403 ? 1 : 0)
      f.controller.dispose()
    }
  })

  it('切換語言後丟棄舊回應；停止與卸載後也不再套用在途結果', async () => {
    let resolveOld!: (response: Response) => void
    // 專案型別目標為 ES2022，尚未提供 Promise.withResolvers。
    const old = new Promise<Response>(resolve => { resolveOld = resolve })
    const f = fixture(url => {
      if (url === `${issuePath}?language=zh-TW`) return old
      if (url === `${issuePath}?language=en`) return response(context(11, false))
      throw new Error(`unexpected ${url}`)
    })
    const oldScope = f.controller.setScope('zh-TW')
    await f.controller.setScope('en')
    resolveOld(response(context(1, true, job('ai_draft'), savedSummary())))
    await oldScope
    expect(f.controller.state).toMatchObject({ language: 'en', phase: 'ready', version: 11, jobId: null })
    expect(f.calls.filter(call => call.url === jobPath)).toHaveLength(0)
    expect(f.onResult).not.toHaveBeenCalled()
    await f.controller.setScope(null)
    expect(f.controller.state).toMatchObject({ language: null, phase: 'idle' })
    f.controller.dispose()
  })

  it('同一確認不重入，切換語言後不套用或輪詢舊的 POST 回應', async () => {
    let resolvePost!: (response: Response) => void
    // 專案型別目標為 ES2022，尚未提供 Promise.withResolvers。
    const post = new Promise<Response>(resolve => { resolvePost = resolve })
    const f = fixture((url, init) => {
      if (url === `${issuePath}?language=zh-TW`) return response(context(4, false))
      if (url === `${issuePath}?language=en`) return response(context(9, false))
      if (url === issuePath && init?.method === 'POST') return post
      throw new Error(`unexpected ${url}`)
    })
    await f.controller.setScope('zh-TW')
    expect(await f.controller.prepare()).toBe(true)
    const first = f.controller.start()
    await f.controller.start()
    expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(1)
    await f.controller.setScope('en')
    resolvePost(response({ job_id: 'job-1', status: 'ai_draft', version: 5, cache: 'hit', input_coverage: {} }))
    await first
    expect(f.controller.state).toMatchObject({ language: 'en', phase: 'ready', version: 9, jobId: null })
    expect(f.calls.filter(call => call.url === jobPath)).toHaveLength(0)
    expect(f.onResult).not.toHaveBeenCalled()
    f.controller.dispose()
  })

  it('卸載時停止在途查詢，遲到的回應不會啟動輪詢或輸出內容', async () => {
    let resolveContext!: (response: Response) => void
    // 專案型別目標為 ES2022，尚未提供 Promise.withResolvers。
    const pending = new Promise<Response>(resolve => { resolveContext = resolve })
    const f = fixture(() => pending)
    const loading = f.controller.setScope('zh-TW')
    f.controller.dispose()
    resolveContext(response(context(1, true, job('ai_draft'), savedSummary())))
    await loading
    expect(f.controller.state.language).toBeNull()
    expect(f.calls).toHaveLength(1)
    expect(f.onResult).not.toHaveBeenCalled()
  })

  it.each([false, true])('恢復部分草稿只輸出一次，確認已保存=%s 並保留舊結果', async saved => {
    vi.useFakeTimers()
    const data = { consensus: { Overview: '本次部分草稿', items: [] } }
    const f = fixture(url => url === `${issuePath}?language=en`
      ? response(context(9, true, job('partial_draft'), saved
        ? { ...savedSummary(), status: 'partial_draft', review_required: true, data }
        : savedSummary('older')))
      : response({ ...job('partial_draft'), data }))
    await f.controller.setScope('en')
    await f.controller.setScope('en')
    await vi.advanceTimersByTimeAsync(180_000)
    expect(f.controller.state).toMatchObject({ phase: saved ? 'partial_saved' : 'partial', hasSummary: true, version: 9, canResume: false })
    expect(f.onResult).toHaveBeenCalledExactlyOnceWith(data)
    expect(f.calls.map(call => [call.method, call.url])).toEqual([
      ['GET', `${issuePath}?language=en`], ['GET', jobPath],
      ['GET', `${issuePath}?language=en`],
      ['GET', `${issuePath}?language=en`], ['GET', jobPath],
      ['GET', `${issuePath}?language=en`],
    ])
    f.controller.dispose()
  })

  it.each(['withdrawn', 'erased'] as const)('部分資料讀回後，最新來源狀態改為 %s 時不交付舊資料', async status => {
    vi.useFakeTimers()
    const stale = { consensus: { Overview: 'private stale', items: [] }, disputes: { Overview: 'private stale', items: [] }, positions: { Overview: 'private stale', items: [] } }
    let contexts = 0
    const f = fixture(url => url === `${issuePath}?language=en`
      ? response(context(9, true, job(++contexts === 1 ? 'partial_draft' : status), savedSummary('older')))
      : response({ ...job('partial_draft'), data: stale }))
    await f.controller.setScope('en')
    await vi.advanceTimersByTimeAsync(180_000)
    expect(f.onResult).not.toHaveBeenCalled()
    expect(f.controller.state).toMatchObject({ phase: status, status, version: 9, hasSummary: true, canResume: false })
    expect(f.calls.filter(call => call.url === jobPath)).toHaveLength(1)
    expect(f.calls.every(call => call.method === 'GET')).toBe(true)
    f.controller.dispose()
  })

  it.each(['language', 'dispose'])('部分草稿遲到時不洩漏已離開範圍的內容：%s', async action => {
    let resolveJob!: (response: Response) => void
    const pending = new Promise<Response>(resolve => { resolveJob = resolve })
    const f = fixture(url => {
      if (url === `${issuePath}?language=zh-TW`) return response(context(1, false, job('generating')))
      if (url === `${issuePath}?language=en`) return response(context(2, false))
      if (url === jobPath) return pending
      throw new Error(`unexpected ${url}`)
    })
    const loading = f.controller.setScope('zh-TW')
    await vi.waitFor(() => expect(f.calls.some(call => call.url === jobPath)).toBe(true))
    if (action === 'language') await f.controller.setScope('en')
    else f.controller.dispose()
    resolveJob(response({ ...job('partial_draft'), data: { consensus: '已離開的私人草稿' } }))
    await loading
    expect(f.controller.state).toMatchObject({ language: action === 'language' ? 'en' : null })
    expect(f.onResult).not.toHaveBeenCalled()
    f.controller.dispose()
  })

  it.each([
    { status: 'partial_draft', phase: 'partial' },
    { status: 'failed', phase: 'failed' },
    { status: 'withdrawn', phase: 'withdrawn' },
    { status: 'erased', phase: 'erased' },
  ])('$status 沒有可交付資料時停止輪詢且不輸出內容', async ({ status, phase }) => {
    const f = fixture(url => url === `${issuePath}?language=en` ? response(context(1, true, job(status))) : response(job(status)))
    await f.controller.setScope('en')
    expect(f.controller.state).toMatchObject({ phase, status, canResume: false })
    expect(f.calls).toHaveLength(status === 'partial_draft' ? 3 : 2)
    expect(f.onResult).not.toHaveBeenCalled()
    f.controller.dispose()
  })

  it('費用資料缺失時保留未知，不妨礙已確認保存的完整結果', async () => {
    const f = fixture(url => url === `${issuePath}?language=en`
      ? response(context(2, true, job('ai_draft'), savedSummary()))
      : response({ ...job('ai_draft'), usage: null }))
    await f.controller.setScope('en')
    expect(f.controller.state).toMatchObject({ phase: 'saved', usage: null })
    expect(f.onResult).toHaveBeenCalledWith({ consensus: ['result'] })
    f.controller.dispose()
  })

  it('無法辨識狀態時不能宣稱成功，並提供手動查詢', async () => {
    const f = fixture(url => url === `${issuePath}?language=en` ? response(context(1, false, job('queued'))) : response(job('future_status')))
    await f.controller.setScope('en')
    expect(f.controller.state).toMatchObject({ phase: 'unknown', status: 'future_status', canResume: true })
    expect(f.onResult).not.toHaveBeenCalled()
    f.controller.dispose()
  })

  it.each([
    { checkpoint: 'A:baseline-observation' as const, passages: ['legacy:one'] },
    { checkpoint: 'B:claim-context' as const, passages: ['claim:one', 'context:one'] },
  ])('$checkpoint 提取尚無資料不先去重；後續各層各輸出一次，生成失敗仍可排查', async ({ checkpoint, passages }) => {
    vi.useFakeTimers()
    let checks = 0
    const f = fixture(url => {
      if (url === `${issuePath}?language=zh-TW`) return response(context(1, false, job('queued')))
      if (url !== `${jobPath}?include_extraction=1`) throw new Error(`unexpected ${url}`)
      const index = checks++
      return response({
        ...job(['extracting', 'comparing', 'generating', 'failed'][Math.min(index, 3)]),
        extraction_debug: extractionDebug(index === 0 ? [] : index === 1 ? ['raw:one'] : ['raw:one', ...passages], checkpoint),
      })
    }, { extraction: true })
    await f.controller.setScope('zh-TW')
    expect(f.onExtraction).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(180_000)
    expect(f.onExtraction.mock.calls.map(([debug]) => (debug as ExtractionDebug).entries.map(entry => entry.key))).toEqual([['raw:one'], passages])
    expect(f.controller.state.phase).toBe('failed')
    expect(f.onResult).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(180_000)
    expect(checks).toBe(4)
    expect(f.calls.every(call => call.method === 'GET')).toBe(true)
    f.controller.dispose()
  })

  it.each(['language', 'inactive', 'dispose'] as const)('在途提取回應於 %s 後不洩漏舊範圍內容', async action => {
    const { promise: pending, resolve: resolveJob } = Promise.withResolvers<Response>()
    const { promise: fetching, resolve: reached } = Promise.withResolvers<void>()
    const f = fixture(url => {
      if (url === `${issuePath}?language=zh-TW`) return response(context(1, false, job('queued')))
      if (url === `${issuePath}?language=en`) return response(context(2, false))
      reached()
      return pending
    }, { extraction: true })
    const old = f.controller.setScope('zh-TW')
    await fetching
    if (action === 'dispose') f.controller.dispose()
    else await f.controller.setScope(action === 'language' ? 'en' : null)
    resolveJob(response({ ...job('failed'), extraction_debug: extractionDebug(['raw:one']) }))
    await old
    expect(f.onExtraction).not.toHaveBeenCalled()
    expect(f.onResult).not.toHaveBeenCalled()
    expect(f.calls.every(call => call.method === 'GET')).toBe(true)
    f.controller.dispose()
  })

  it.each(['withdrawn', 'erased', 'unknown'])('%s 即使錯帶提取資料也不輸出', async status => {
    const f = fixture(url => url.startsWith(issuePath)
      ? response(context(1, false, job(status)))
      : response({ ...job(status), extraction_debug: extractionDebug(['raw:one']) }), { extraction: true })
    await f.controller.setScope('zh-TW')
    expect(f.onExtraction).not.toHaveBeenCalled()
    f.controller.dispose()
  })

  it('production 不要求或輸出提取，即使呼叫端與回應都有診斷', async () => {
    vi.stubEnv('DEV', false)
    const f = fixture(url => {
      if (url.startsWith(issuePath)) return response(context(1, false, job('failed')))
      if (url !== jobPath) throw new Error(`unexpected ${url}`)
      return response({ ...job('failed'), extraction_debug: extractionDebug(['raw:one']) })
    }, { extraction: true })
    await f.controller.setScope('zh-TW')
    expect(f.calls.map(call => call.url)).toEqual([`${issuePath}?language=zh-TW`, jobPath])
    expect(f.onExtraction).not.toHaveBeenCalled()
    expect(f.controller.state.phase).toBe('failed')
    f.controller.dispose()
  })

  it('其他工作 ID 的提取診斷不跟著目前工作輸出', async () => {
    const f = fixture(url => url.startsWith(issuePath)
      ? response(context(1, false, job('failed')))
      : response({ ...job('failed'), extraction_debug: { ...extractionDebug(['raw:one']), job_id: 'other-job' } }), { extraction: true })
    await f.controller.setScope('zh-TW')
    expect(f.controller.state.phase).toBe('failed')
    expect(f.onExtraction).not.toHaveBeenCalled()
    f.controller.dispose()
  })
})
