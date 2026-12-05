import { describe, expect, it } from 'bun:test'
import { HYPERDX_IGNORE_URLS } from '../../lib/hyperdx-options'

describe('mail stays out of browser telemetry', () => {
  it('instruments no mail request', () => {
    const ignored = (url: string) => HYPERDX_IGNORE_URLS.some((re) => re.test(url))
    expect(ignored('https://argo.example.com/api/mail/topics?state=open')).toBe(true)
    expect(ignored('https://argo.example.com/api/mail/topics/t-1')).toBe(true)
    expect(ignored('https://argo.example.com/api/mail/cleanup/report?kind=sender')).toBe(true)
  })

  it('blocks every mail page from session replay', async () => {
    for (const page of [
      'topics-page.tsx',
      'topic-page.tsx',
      'cleanup-page.tsx',
      'cleanup-batch-modal.tsx',
    ]) {
      const source = await Bun.file(new URL(page, import.meta.url)).text()
      expect(source).toContain('className={HYPERDX_BLOCK_CLASS}')
    }
  })
})
