import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { GanttStore, SCHEMA_VERSION } from '../../src/host/store.js'
import { makeTempDir, removeTempDir } from '../helpers/gantt.js'

let dir
let store

afterEach(() => {
  store?.close()
  store = undefined
  if (dir) removeTempDir(dir)
  dir = undefined
})

/** The numbers a pre-v12 build rendered: siblings in slot order, numbered by
 * their position in that order rather than by the slot value. */
function indexNumbers(rows) {
  const byParent = new Map()
  for (const row of rows) {
    const key = row.parentId ?? ''
    const group = byParent.get(key)
    if (group) group.push(row)
    else byParent.set(key, [row])
  }
  /** @type {Map<string, string>} */
  const numbers = new Map()
  const walk = (parentId, prefix) => {
    const group = (byParent.get(parentId) ?? []).sort((left, right) => left.sortOrder - right.sortOrder
      || left.createdAt.localeCompare(right.createdAt)
      || left.id.localeCompare(right.id))
    group.forEach((row, index) => {
      const number = prefix === '' ? String(index + 1) : `${prefix}.${index + 1}`
      numbers.set(row.id, number)
      walk(row.id, number)
    })
  }
  walk('', '')
  return numbers
}

describe('schema v12', () => {
  it('normalizes v11 slots without changing a single rendered number', () => {
    dir = makeTempDir('dsh-gantt-v11-to-v12-')
    const file = path.join(dir, 'tasks.db')
    store = new GanttStore(file)
    const root = store.create({ title: 'Track', kind: 'track', ref: 'track:1' })
    const gapped = store.create({ title: 'Gapped', parentId: root.id })
    const gapOne = store.create({ title: 'Gap one', parentId: gapped.id })
    const gapTwo = store.create({ title: 'Gap two', parentId: gapped.id })
    const dupOne = store.create({ title: 'Dup one', parentId: root.id })
    const dupTwo = store.create({ title: 'Dup two', parentId: root.id })
    store.close()
    store = undefined

    // Reproduce the v11 facts: gaps under one parent (41, 45) and a duplicated
    // slot under another (3, 3), with the creation order making the tie stable.
    const raw = new DatabaseSync(file)
    const setSlot = raw.prepare('UPDATE tasks SET sort_order = ?, created_at = ? WHERE id = ?')
    setSlot.run(5, '2024-01-04T00:00:00.000Z', gapped.id)
    setSlot.run(3, '2024-01-02T00:00:00.000Z', dupOne.id)
    setSlot.run(3, '2024-01-02T00:00:00.000Z', dupTwo.id)
    setSlot.run(41, '2024-01-05T00:00:00.000Z', gapOne.id)
    setSlot.run(45, '2024-01-06T00:00:00.000Z', gapTwo.id)
    const before = indexNumbers(/** @type {any[]} */ (
      raw.prepare('SELECT id, parent_id AS parentId, sort_order AS sortOrder, created_at AS createdAt FROM tasks').all()
    ))
    raw.exec('PRAGMA user_version = 11')
    raw.close()

    store = new GanttStore(file)
    expect(store.db.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
    const nodes = store.tree()
    expect(nodes[0].number).toBe('1')
    expect(nodes[0].children[2].number).toBe('1.3')
    const rendered = new Map()
    const walk = (list) => {
      for (const node of list) {
        rendered.set(node.id, node.number)
        walk(node.children)
      }
    }
    walk(nodes)
    expect(rendered).toEqual(before)

    // Slots are contiguous per parent and the duplicate collapsed.
    expect(nodes[0].children.map(child => child.sortOrder)).toEqual([0, 1, 2])
    const gappedChildren = nodes[0].children.find(child => child.id === gapped.id)?.children ?? []
    expect(gappedChildren.map(child => [child.title, child.number, child.sortOrder])).toEqual([['Gap one', '1.3.1', 0], ['Gap two', '1.3.2', 1]])
    expect(nodes[0].children.find(child => child.id === gapped.id)?.number).toBe('1.3')
  })

  it('is a no-op on a database that already has contiguous slots', () => {
    dir = makeTempDir('dsh-gantt-v11-clean-')
    const file = path.join(dir, 'tasks.db')
    store = new GanttStore(file)
    const root = store.create({ title: 'Root' })
    store.create({ title: 'One', parentId: root.id })
    store.create({ title: 'Two', parentId: root.id })
    store.close()
    store = undefined

    const raw = new DatabaseSync(file)
    raw.exec('PRAGMA user_version = 11')
    raw.close()

    store = new GanttStore(file)
    expect(store.tree()[0].children.map(child => [child.number, child.sortOrder])).toEqual([['1.1', 0], ['1.2', 1]])
  })
})
