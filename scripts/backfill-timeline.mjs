#!/usr/bin/env node
// Backfill historical metric-timeline rows (`usage_events` from session JSONL
// logs and `metric_snapshots` from the tracker git history + task creations).
// Dry-run by default against a temporary snapshot; pass --write to append to
// the live database. Existing rows are never overwritten.
// Usage: node scripts/backfill-timeline.mjs [--db PATH] [--sessions DIR] [--tracker DIR] [--write]

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { GanttStore } from '../src/host/store.js'
import { resolveDatabasePath } from '../src/host/store/db.js'
import { backfillTimeline } from '../src/host/store/backfill.js'

/** @param {string} flag @returns {string | undefined} */
function option(flag) {
  const index = process.argv.indexOf(flag)
  return index === -1 ? undefined : process.argv[index + 1]
}

const write = process.argv.includes('--write')
const file = option('--db') ?? resolveDatabasePath()
const sessionsRoot = option('--sessions')
const trackerDir = option('--tracker')

/** @type {string | undefined} */
let tempDir
let target = file
if (!write) {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gantt-backfill-'))
  target = path.join(tempDir, 'tasks.db')
  const source = new DatabaseSync(file, { readOnly: true })
  source.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`)
  source.close()
}

const store = new GanttStore(target)
try {
  const summary = await backfillTimeline(store, {
    ...(sessionsRoot === undefined ? {} : { sessionsRoot }),
    ...(trackerDir === undefined ? {} : { trackerDir }),
  })
  console.log(JSON.stringify({ mode: write ? 'write' : 'dry-run', db: file, ...summary }, null, 2))
} finally {
  store.close()
  if (tempDir !== undefined) fs.rmSync(tempDir, { recursive: true, force: true })
}
