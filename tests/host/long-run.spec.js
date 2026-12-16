import { describe, expect, it } from 'vitest'
import { apply, inject, name } from '../../src/host/long-run.js'

/** A skills service whose registerProvider reads its own state: a detached
 * call throws, so the receiver-binding contract stays under test. */
class FakeSkillsService {
  constructor() {
    this.providers = []
  }

  registerProvider(create) {
    const provider = create({ invalidate() {}, signal: undefined })
    this.providers.push(provider)
    return () => {
      this.providers.splice(this.providers.indexOf(provider), 1)
    }
  }
}

/** A tools service that records any registration the preset must not make. */
class FakeToolsService {
  constructor() {
    this.layers = []
  }

  register(definition) {
    this.layers.push(definition)
    return () => {
      this.layers.splice(this.layers.indexOf(definition), 1)
    }
  }
}

describe('gantt/long-run preset plugin', () => {
  it('declares the plugin shape', () => {
    expect(name).toBe('gantt/long-run')
    expect(inject).toEqual(['skills'])
    expect(typeof apply).toBe('function')
  })

  it('registers only the dispatch manual skill and leaves host tools alone', () => {
    const skills = new FakeSkillsService()
    const tools = new FakeToolsService()
    /** @type {Array<() => void>} */
    const effects = []
    const ctx = {
      get: contextName => (contextName === 'skills' ? skills : contextName === 'tools' ? tools : undefined),
      effect: (fn) => {
        effects.push(fn())
      },
    }
    apply(/** @type {any} */ (ctx))
    expect(tools.layers).toEqual([])
    expect(skills.providers.map(provider => provider.name)).toEqual(['gantt-dispatch-skill'])
    expect(effects).toHaveLength(1)
    effects[0]()
    expect(skills.providers).toEqual([])
  })

  it('stays usable when the scope has no skills service', () => {
    /** @type {Array<() => void>} */
    const effects = []
    apply(/** @type {any} */ ({ effect: (fn) => { effects.push(fn()) } }))
    expect(effects).toEqual([])
  })
})
