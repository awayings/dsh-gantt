#!/usr/bin/env node
// Export the live task tree as the landing replay fixture. Reads the database
// read-only and writes tests/fixtures/landing-tree.json — real task content,
// so the fixture is gitignored; regenerate it wherever the live database is
// (see docs/landing-attribution.md). Usage: node scripts/export-landing-fixture.mjs [--db PATH]

import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const dbIndex = process.argv.indexOf('--db')
const file = dbIndex === -1 ? '/data/dsh-home/gantt/tasks.db' : process.argv[dbIndex + 1]
const db = new DatabaseSync(file, { readOnly: true })
const rows = /** @type {any[]} */ (db.prepare(`
  SELECT id, parent_id AS parentId, title, description, status, progress, kind, ref, state,
         start_date AS startDate, end_date AS endDate, sort_order AS sortOrder, created_at AS createdAt,
         done_when AS doneWhen, landing, estimate, category, inspiration, tags, blocked_reason AS blockedReason
  FROM tasks`).all())
  .map(row => ({ ...row, tags: JSON.parse(row.tags || '[]') }))
db.close()
const target = path.join(root, 'tests/fixtures/landing-tree.json')
mkdirSync(path.dirname(target), { recursive: true })
writeFileSync(target, `${JSON.stringify({ exportedAt: new Date().toISOString(), source: file, rows }, null, 1)}\n`)
console.log(`exported ${rows.length} rows to ${target}`)
