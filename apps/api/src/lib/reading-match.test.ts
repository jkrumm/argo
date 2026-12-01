import { describe, expect, test } from 'bun:test'
import { createLlmMatchJudge } from './reading-match.js'
import { searchHit } from '../test/reading-seed.js'

const config = {
  DEEPSEEK_BASE_URL: 'https://gateway.example/v1',
  DEEPSEEK_API_KEY: 'key',
  DEEPSEEK_MODEL: 'model-x',
  DEEPSEEK_REASONING_EFFORT: 'high' as const,
}
const reading = { title: 'dune_final.epub', author: null }
const hits = [
  searchHit({ hardcoverBookId: 1, title: 'Dune Messiah' }),
  searchHit({ hardcoverBookId: 2 }),
]

describe('createLlmMatchJudge', () => {
  test('returns the model verdict and sends the gateway settings of the config', async () => {
    let seen: { prompt: string; deps: Record<string, unknown> | undefined } | undefined
    const judge = createLlmMatchJudge(config, async (prompt, opts) => {
      seen = { prompt, deps: opts?.deps as Record<string, unknown> }
      return '{"index": 1, "confidence": "high"}'
    })

    expect(await judge(reading, hits)).toEqual({ index: 1, confidence: 'high' })
    expect(seen?.prompt).toContain('Title: dune_final.epub')
    expect(seen?.prompt).toContain('1. "Dune"')
    expect(seen?.deps).toEqual({
      deepseekBaseURL: 'https://gateway.example/v1',
      deepseekApiKey: 'key',
      deepseekModel: 'model-x',
      deepseekReasoningEffort: 'high',
    })
  })

  test('returns null without a gateway, without candidates, on a failing model and on bad JSON', async () => {
    let called = 0
    const complete = async () => {
      called++
      return '{"index": 0, "confidence": "low"}'
    }
    expect(
      await createLlmMatchJudge({ ...config, DEEPSEEK_BASE_URL: '' }, complete)(reading, hits),
    ).toBeNull()
    expect(await createLlmMatchJudge(config, complete)(reading, [])).toBeNull()
    expect(called).toBe(0)

    const failing = createLlmMatchJudge(config, async () => {
      throw new Error('gateway down')
    })
    expect(await failing(reading, hits)).toBeNull()
    expect(await createLlmMatchJudge(config, async () => 'not json')(reading, hits)).toBeNull()
  })
})
