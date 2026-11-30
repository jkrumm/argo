import { describe, expect, it } from 'bun:test'
import { createOAuthStates } from './oauth-state.js'

describe('createOAuthStates', () => {
  it('accepts an issued value once', () => {
    const states = createOAuthStates()
    const state = states.issue()
    expect(states.consume(state)).toBe(true)
    expect(states.consume(state)).toBe(false)
  })

  it('refuses a missing or unknown value', () => {
    const states = createOAuthStates()
    states.issue()
    expect(states.consume(undefined)).toBe(false)
    expect(states.consume('')).toBe(false)
    expect(states.consume('unknown')).toBe(false)
  })

  it('refuses a value after ten minutes', () => {
    let time = 0
    const states = createOAuthStates(() => time)
    const early = states.issue()
    const late = states.issue()
    time = 10 * 60 * 1000 - 1
    expect(states.consume(early)).toBe(true)
    time += 1
    expect(states.consume(late)).toBe(false)
  })

  it('keeps at most 100 pending values and drops the oldest first', () => {
    const states = createOAuthStates()
    const issued = Array.from({ length: 101 }, () => states.issue())
    expect(states.consume(issued[0])).toBe(false)
    expect(states.consume(issued[1])).toBe(true)
    expect(states.consume(issued[100])).toBe(true)
  })
})
