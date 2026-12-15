import fs from 'node:fs'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createModelUsageScanner,
  parseSessionUsage,
  resolveSessionsRoot,
  resolveUsageCachePath,
} from '../../src/host/model-usage.js'
import { CACHE_HIT_MODELS, cacheHitMetricKey } from '../../src/shared/model-usage.js'
import { makeTempDir, removeTempDir, snapshotEnv } from '../helpers/gantt.js'

let dir
let restoreEnv

afterEach(() => {
  restoreEnv?.()
  restoreEnv = undefined
  vi.restoreAllMocks()
  if (dir) removeTempDir(dir)
  dir = undefined
})

function tempDir() {
  dir = makeTempDir('dsh-gantt-model-usage-')
  return dir
}

/** Write one compressed session log under `<root>/<workspace>/<session>/`. */
function writeLog(root, workspace, session, events, generation = 4, rawText) {
  const sessionDir = path.join(root, workspace, session)
  fs.mkdirSync(sessionDir, { recursive: true })
  const file = path.join(sessionDir, `session.v${generation}.jsonl.zstd`)
  const text = rawText ?? events.map(event => JSON.stringify(event)).join('\n') + '\n'
  fs.writeFileSync(file, zstdCompressSync(Buffer.from(text)))
  return file
}

function message(time, model, usage, turn = 1) {
  return {
    type: 'assistant/message',
    time,
    data: {
      turn,
      step: 1,
      message: { role: 'assistant', source: model === undefined ? { kind: 'model' } : { kind: 'model', model } },
      usage,
    },
  }
}

describe('shared model usage constants', () => {
  it('tracks the three primary routes with stable metric keys', () => {
    expect(CACHE_HIT_MODELS).toEqual(['go-cheap', 'go-pro', 'fast'])
    expect(cacheHitMetricKey('go-pro')).toBe('cacheHit.go-pro')
  })
})

describe('model usage path resolution', () => {
  it('resolves sessions and cache paths from DSH_HOME and DSH_GANTT_DB', () => {
    restoreEnv = snapshotEnv('DSH_HOME', 'DSH_GANTT_DB')
    process.env.DSH_HOME = '/tmp/dsh-home-x'
    delete process.env.DSH_GANTT_DB
    expect(resolveSessionsRoot()).toBe(path.join('/tmp/dsh-home-x', 'sessions'))
    expect(resolveUsageCachePath()).toBe(path.join('/tmp/dsh-home-x', 'gantt', 'model-usage-cache.json'))
    process.env.DSH_GANTT_DB = '/tmp/custom/tasks.db'
    expect(resolveUsageCachePath()).toBe(path.join('/tmp/custom', 'model-usage-cache.json'))
    delete process.env.DSH_HOME
    delete process.env.DSH_GANTT_DB
    expect(resolveSessionsRoot()).toMatch(/\.dsh\/sessions$/)
    expect(resolveUsageCachePath()).toMatch(/\.dsh\/gantt\/model-usage-cache\.json$/)
  })
})

describe('parseSessionUsage', () => {
  it('weights cache reads over all prompt buckets using the active route', () => {
    const t1 = Date.parse('2026-12-14T10:00:00.000Z')
    const t2 = Date.parse('2026-12-15T10:00:00.000Z')
    const text = [
      '',
      '{"broken": "usage"',
      '"usage"',
      'null',
      JSON.stringify({ type: 'user/message', time: t1, data: { text: 'hi' } }),
      '{"type":"step/start","note":"model"}',
      JSON.stringify({ type: 'request/header', time: t1, data: { header: { config: { provider: 'litellm', model: 'go-cheap' } } } }),
      JSON.stringify({ type: 'request/header', time: t1, data: { header: { config: { model: null } } } }),
      // Falls back to the header route when source.model is absent or blank.
      message(t1, undefined, { inputTokens: 200, outputTokens: 50 }),
      message(t1, '', { inputTokens: 100, outputTokens: 20, cacheReadTokens: 300 }),
      // Explicit source.model wins over the header route.
      message(t1, 'go-pro', { inputTokens: 50, outputTokens: 10, cacheReadTokens: 150, cacheWriteTokens: 50 }),
      JSON.stringify({ type: 'model/selection', time: t2, data: { provider: 'litellm', model: 'fast' } }),
      message(t2, undefined, { inputTokens: 0, outputTokens: 5, cacheReadTokens: 80 }),
      // Ignored rows: untracked model, missing/non-object usage, zero tokens, bad time.
      message(t1, 'glm-5.3', { inputTokens: 999, cacheReadTokens: 999 }),
      message(t1, 'go-cheap', null),
      message(t1, 'go-cheap', 'bad'),
      message(t1, 'go-cheap', { inputTokens: 0, outputTokens: 12 }),
      message(0, 'go-cheap', { inputTokens: 10 }),
      message('yesterday', 'go-cheap', { inputTokens: 10 }),
      message(Number.NaN, 'go-cheap', { inputTokens: 10 }),
      // Negative / non-finite buckets clamp to zero while valid siblings count.
      message(t2, 'fast', { inputTokens: -5, outputTokens: 1, cacheReadTokens: 20, cacheWriteTokens: Number.NaN }),
      JSON.stringify({ type: 'model/selection', time: t2, data: { model: null } }),
      JSON.stringify({ type: 'request/header', time: t2, data: null }),
    ].map(item => typeof item === 'string' ? item : JSON.stringify(item)).join('\n')

    expect(parseSessionUsage(text)).toEqual({
      '2026-12-14': {
        'go-cheap': { input: 300, read: 300, write: 0 },
        'go-pro': { input: 50, read: 150, write: 50 },
      },
      '2026-12-15': {
        fast: { input: 0, read: 100, write: 0 },
      },
    })
  })
})

describe('createModelUsageScanner', () => {
  it('no-ops when disabled with a null sessions root', async () => {
    const scanner = createModelUsageScanner({ sessionsRoot: null })
    expect(await scanner.daily()).toEqual({})
    expect(await scanner.recall()).toEqual({})
    const dispose = scanner.start()
    expect(await scanner.daily()).toEqual({})
    expect(await scanner.recall()).toEqual({})
    dispose()
  })

  it('picks the newest format generation and aggregates across sessions', async () => {
    const root = tempDir()
    const t1 = Date.parse('2026-12-14T10:00:00.000Z')
    writeLog(root, '--ws-a--', 'session-1', [
      { type: 'model/selection', time: t1, data: { model: 'go-cheap' } },
      message(t1, undefined, { inputTokens: 100, outputTokens: 10, cacheReadTokens: 100 }),
      {
        type: 'tool/call',
        time: t1,
        data: { turn: 1, callId: 'call-1', name: 'gantt_context', arguments: '{"id":"3.1.3.1"}' },
      },
      {
        type: 'tool/call',
        time: t1 + 1000,
        data: { turn: 1, callId: 'call-2', name: 'bash', arguments: '{"command":"sqlite3 tasks.db \\"SELECT 1\\""}' },
      },
    ])
    // Older generation in the same session directory must be ignored.
    writeLog(root, '--ws-a--', 'session-1', [
      message(t1, 'go-cheap', { inputTokens: 9999 }),
    ], 3)
    writeLog(root, '--ws-b--', 'session-2', [
      message(t1, 'fast', { inputTokens: 50, outputTokens: 5, cacheReadTokens: 150, cacheWriteTokens: 50 }),
    ])
    // Dot-directories and plain files are not session directories.
    fs.mkdirSync(path.join(root, '.segments'), { recursive: true })
    fs.writeFileSync(path.join(root, 'README.txt'), 'not a workspace')

    const cachePath = path.join(root, 'cache', 'usage.json')
    const scanner = createModelUsageScanner({ sessionsRoot: root, cachePath })
    const [first, concurrent] = await Promise.all([scanner.daily(), scanner.daily()])
    const [recallFirst, recallConcurrent] = await Promise.all([scanner.recall(), scanner.recall()])
    expect(first).toEqual(concurrent)
    expect(recallFirst).toEqual(recallConcurrent)
    expect(recallFirst).toEqual({
      '2026-12-14': { ganttSessions: 1, fallbackSessions: 1 },
    })
    expect(first).toEqual({
      '2026-12-14': {
        'go-cheap': { input: 100, read: 100, write: 0 },
        fast: { input: 50, read: 150, write: 50 },
      },
    })
    const persisted = JSON.parse(fs.readFileSync(cachePath, 'utf8'))
    expect(persisted.version).toBe(2)
    expect(persisted.files[Object.keys(persisted.files).find(file => file.includes('session-1'))].recall).toEqual({
      '2026-12-14': { ganttRead: true, dbFallback: true, historyFallback: false },
    })

    // A second scanner loads the persisted cache and skips unchanged logs.
    const readSpy = vi.spyOn(fs.promises, 'readFile')
    const warm = createModelUsageScanner({ sessionsRoot: root, cachePath })
    expect(await warm.daily()).toEqual(first)
    expect(await warm.recall()).toEqual(recallFirst)
    expect(readSpy.mock.calls.filter(call => String(call[0]).endsWith('.zstd'))).toHaveLength(0)

    // Within the refresh TTL, daily() and recall() serve memory without touching disk.
    const cached = await warm.daily()
    expect(cached).toEqual(first)
    expect(await warm.recall()).toEqual(recallFirst)
  })

  it('rebuilds v1 caches and rescans logs whose cached recall rollup is invalid', async () => {
    const root = tempDir()
    const t1 = Date.parse('2026-12-14T10:00:00.000Z')
    const log = writeLog(root, '--ws--', 'session-1', [
      message(t1, 'fast', { inputTokens: 40, cacheReadTokens: 60 }),
      { type: 'tool/call', time: t1, data: { name: 'gantt_context', arguments: '{}' } },
      { type: 'tool/call', time: t1 + 1000, data: { name: 'session_search', arguments: '{}' } },
    ])
    const info = fs.statSync(log)
    const cachePath = path.join(root, 'usage.json')

    // A v1 cache is discarded and rebuilt with the recall rollup.
    fs.writeFileSync(cachePath, JSON.stringify({
      version: 1,
      files: { [log]: { mtimeMs: info.mtimeMs, size: info.size, days: {} } },
    }))
    const fromV1 = createModelUsageScanner({ sessionsRoot: root, cachePath })
    expect(await fromV1.recall()).toEqual({
      '2026-12-14': { ganttSessions: 1, fallbackSessions: 1 },
    })
    expect(JSON.parse(fs.readFileSync(cachePath, 'utf8')).version).toBe(2)

    // A v2 cache with a matching fingerprint but damaged recall data forces a re-parse.
    for (const recall of [undefined, null, [], 'broken', { '2026-12-14': null }]) {
      fs.writeFileSync(cachePath, JSON.stringify({
        version: 2,
        files: { [log]: { mtimeMs: info.mtimeMs, size: info.size, days: { '2026-12-14': { fast: { input: 1, read: 1, write: 0 } } }, recall } },
      }))
      const scanner = createModelUsageScanner({ sessionsRoot: root, cachePath })
      expect(await scanner.recall()).toEqual({
        '2026-12-14': { ganttSessions: 1, fallbackSessions: 1 },
      })
      expect((await scanner.daily())['2026-12-14'].fast).toEqual({ input: 40, read: 60, write: 0 })
    }
  })

  it('re-reads changed logs, prunes deleted logs, and keeps stale data on mid-write frames', async () => {
    const root = tempDir()
    const cachePath = path.join(root, 'usage.json')
    const t1 = Date.parse('2026-12-14T10:00:00.000Z')
    const keep = writeLog(root, '--ws--', 'session-keep', [message(t1, 'go-pro', { inputTokens: 10, cacheReadTokens: 90 })])
    const grow = writeLog(root, '--ws--', 'session-grow', [message(t1, 'go-cheap', { inputTokens: 100, cacheReadTokens: 0 })])

    const scanner = createModelUsageScanner({ sessionsRoot: root, cachePath })
    const stop = scanner.start()
    await vi.waitFor(async () => {
      expect((await scanner.daily())['2026-12-14']['go-cheap']).toEqual({ input: 100, read: 0, write: 0 })
    })
    stop()

    // Rewrite the growing session with an appended frame; give it a distinct mtime.
    const appended = zstdCompressSync(Buffer.from(JSON.stringify(message(t1, 'go-cheap', { inputTokens: 0, cacheReadTokens: 300 })) + '\n'))
    fs.appendFileSync(grow, appended)
    const future = new Date(Date.now() + 5000)
    fs.utimesSync(grow, future, future)
    fs.rmSync(keep)

    const next = createModelUsageScanner({ sessionsRoot: root, cachePath })
    expect(await next.daily()).toEqual({
      '2026-12-14': {
        'go-cheap': { input: 100, read: 300, write: 0 },
      },
    })

    // A mid-write trailing frame fails decompression: keep the last good rollup.
    fs.appendFileSync(grow, Buffer.from([0x28, 0xb5, 0x2f]))
    fs.utimesSync(grow, new Date(Date.now() + 10_000), new Date(Date.now() + 10_000))
    const midWrite = createModelUsageScanner({ sessionsRoot: root, cachePath })
    expect((await midWrite.daily())['2026-12-14']['go-cheap']).toEqual({ input: 100, read: 300, write: 0 })

    // A brand-new unreadable file is skipped without failing the scan.
    const broken = path.join(root, '--ws--', 'session-broken', 'session.v4.jsonl.zstd')
    fs.mkdirSync(path.dirname(broken), { recursive: true })
    fs.writeFileSync(broken, Buffer.from('not zstd'))
    const withBroken = createModelUsageScanner({ sessionsRoot: root, cachePath: null })
    expect((await withBroken.daily())['2026-12-14']['go-cheap']).toEqual({ input: 100, read: 300, write: 0 })
  })

  it('rebuilds damaged or mismatched caches and re-scans entries with invalid rollups', async () => {
    const root = tempDir()
    const t1 = Date.parse('2026-12-14T10:00:00.000Z')
    const log = writeLog(root, '--ws--', 'session-1', [message(t1, 'fast', { inputTokens: 40, cacheReadTokens: 60 })])
    const info = fs.statSync(log)
    const cachePath = path.join(root, 'usage.json')

    for (const bad of ['{not json', 'null', '{"version":99,"files":{}}', '{"version":1,"files":[]}', '{"version":2,"files":[]}']) {
      fs.writeFileSync(cachePath, bad)
      const scanner = createModelUsageScanner({ sessionsRoot: root, cachePath })
      expect((await scanner.daily())['2026-12-14'].fast).toEqual({ input: 40, read: 60, write: 0 })
    }

    // Matching fingerprint but non-object rollup forces a re-parse; malformed
    // sibling entries in the cache are skipped during aggregation.
    fs.writeFileSync(cachePath, JSON.stringify({
      version: 2,
      files: {
        [log]: { mtimeMs: info.mtimeMs, size: info.size, days: 'broken', recall: {} },
        '/gone/empty.jsonl.zstd': { mtimeMs: 1, size: 1, days: null },
        '/gone/bad-day.jsonl.zstd': { mtimeMs: 1, size: 1, days: { '2026-12-14': null } },
        '/gone/good.jsonl.zstd': {
          mtimeMs: 1,
          size: 1,
          days: { '2026-12-14': { fast: { input: -2, read: 'x', write: 10 } } },
        },
      },
    }))
    // Inject a phantom unchanged cache entry so aggregation sees all shapes
    // before the log list replaces the file table.
    const scanner = createModelUsageScanner({ sessionsRoot: root, cachePath })
    const result = await scanner.daily()
    expect(result['2026-12-14'].fast).toEqual({ input: 40, read: 60, write: 0 })
  })

  it('re-parses structurally invalid cached rollups and survives read-only cache paths', async () => {
    const root = tempDir()
    const t1 = Date.parse('2026-12-14T10:00:00.000Z')
    const log = writeLog(root, '--ws--', 'session-1', [message(t1, 'fast', { inputTokens: 40, cacheReadTokens: 60 })])
    const info = fs.statSync(log)
    const cachePath = path.join(root, 'usage.json')
    for (const days of [null, [], { '2026-12-14': null }, { '2026-12-14': { fast: null } }, { '2026-12-14': { fast: { input: 'x' } } }]) {
      fs.writeFileSync(cachePath, JSON.stringify({
        version: 2,
        files: { [log]: { mtimeMs: info.mtimeMs, size: info.size, days, recall: {} } },
      }))
      const scanner = createModelUsageScanner({ sessionsRoot: root, cachePath })
      expect((await scanner.daily())['2026-12-14'].fast).toEqual({ input: 40, read: 60, write: 0 })
    }

    const unwritable = createModelUsageScanner({
      sessionsRoot: root,
      cachePath: path.join(root, 'cache-file-parent', 'usage.json'),
    })
    const parentFile = path.join(root, 'cache-file-parent')
    fs.writeFileSync(parentFile, 'plain file, not a directory')
    expect((await unwritable.daily())['2026-12-14'].fast).toEqual({ input: 40, read: 60, write: 0 })

    const noCache = createModelUsageScanner({ sessionsRoot: root, cachePath: null })
    expect((await noCache.daily())['2026-12-14'].fast).toEqual({ input: 40, read: 60, write: 0 })
  })

  it('defaults to DSH_HOME paths and skips directories that vanish mid-scan', async () => {
    const home = tempDir()
    restoreEnv = snapshotEnv('DSH_HOME', 'DSH_GANTT_DB')
    process.env.DSH_HOME = home
    process.env.DSH_GANTT_DB = path.join(home, 'gantt', 'tasks.db')
    const t1 = Date.parse('2026-12-14T10:00:00.000Z')
    writeLog(path.join(home, 'sessions'), '--ws--', 'session-default', [
      message(t1, 'go-cheap', { inputTokens: 25, cacheReadTokens: 75 }),
    ])
    const scanner = createModelUsageScanner()
    expect((await scanner.daily())['2026-12-14']['go-cheap']).toEqual({ input: 25, read: 75, write: 0 })
    expect(fs.existsSync(path.join(home, 'gantt', 'model-usage-cache.json'))).toBe(true)
  })

  it('skips non-generation files, log-named directories, and a non-directory root', async () => {
    const root = tempDir()
    const sessionDir = path.join(root, '--ws--', 'session-mixed')
    fs.mkdirSync(path.join(sessionDir, 'session.v4.jsonl.zstd'), { recursive: true })
    fs.writeFileSync(path.join(sessionDir, 'session.lock'), '')
    const scanner = createModelUsageScanner({ sessionsRoot: root, cachePath: null })
    expect(await scanner.daily()).toEqual({})

    const fileRoot = path.join(root, 'plain-file')
    fs.writeFileSync(fileRoot, 'x')
    const onFile = createModelUsageScanner({ sessionsRoot: fileRoot, cachePath: null })
    expect(await onFile.daily()).toEqual({})
  })

  it('tolerates session directories and logs vanishing between readdir and stat', async () => {
    vi.resetModules()
    vi.doMock('node:fs/promises', async (importOriginal) => {
      const actual = /** @type {typeof import('node:fs/promises')} */ (await importOriginal())
      return {
        ...actual,
        readdir: async (target, options) => {
          if (String(target).endsWith('session-gone') && options === undefined) {
            throw Object.assign(new Error('gone'), { code: 'ENOENT' })
          }
          return actual.readdir(target, options)
        },
        stat: async (target) => {
          if (String(target).includes('session-unlinked')) {
            throw Object.assign(new Error('gone'), { code: 'ENOENT' })
          }
          return actual.stat(target)
        },
      }
    })
    try {
      const { createModelUsageScanner: createIsolated } = await import('../../src/host/model-usage.js')
      const root = tempDir()
      const t1 = Date.parse('2026-12-14T10:00:00.000Z')
      writeLog(root, '--ws--', 'session-gone', [message(t1, 'fast', { inputTokens: 10, cacheReadTokens: 10 })])
      writeLog(root, '--ws--', 'session-unlinked', [message(t1, 'fast', { inputTokens: 10, cacheReadTokens: 10 })])
      const survivor = writeLog(root, '--ws--', 'session-ok', [message(t1, 'fast', { inputTokens: 10, cacheReadTokens: 30 })])
      // Also a session directory with only non-matching files.
      fs.mkdirSync(path.join(root, '--ws--', 'session-empty'))
      const scanner = createIsolated({ sessionsRoot: root, cachePath: null })
      expect(await scanner.daily()).toEqual({
        '2026-12-14': { fast: { input: 10, read: 30, write: 0 } },
      })
      expect(survivor).toContain('session-ok')
    } finally {
      vi.doUnmock('node:fs/promises')
      vi.resetModules()
    }
  })
})
