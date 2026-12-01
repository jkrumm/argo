// Matcher: scans reading_stat rows that have no book_sync_map entry and attempts
// to find a Hardcover book candidate via the search API. High-confidence matches
// are auto-confirmed; ambiguous ones are left for manual review.

import { aiComplete, AI_DEFAULT_MAX_COMPLETION_TOKENS } from './ai-complete.js'
import type { Config } from '../env.js'
import type { Clock, Logger } from '../ports/deps.js'
import type { BookStore, Hardcover, MatchJudge } from '../ports/reading.js'
import { parseLLMVerdict, decideMatch, stringAutoConfirms } from './reading-match-logic.js'

export type MatchDeps = {
  hardcover: Hardcover
  books: BookStore
  matchJudge: MatchJudge
  clock: Clock
  log: Logger
}

// ── LLM disambiguation (module-local, fail-soft) ─────────────────────────────

/**
 * Ask the LLM to pick the best match from a candidate list for a reading record
 * whose metadata may be messy, filename-like, or garbled. Returns a 0-based
 * index + confidence, or null when the LLM is unavailable, produces bad JSON,
 * or finds no suitable candidate. Never throws.
 */
export function createLlmMatchJudge(
  config: Pick<
    Config,
    'DEEPSEEK_BASE_URL' | 'DEEPSEEK_API_KEY' | 'DEEPSEEK_MODEL' | 'DEEPSEEK_REASONING_EFFORT'
  >,
  complete: typeof aiComplete = aiComplete,
): MatchJudge {
  return async (reading, candidates) => {
    if (!config.DEEPSEEK_BASE_URL) return null
    if (candidates.length === 0) return null

    try {
      const candidateList = candidates
        .map((c, i) => {
          const parts: string[] = [`${i}. "${c.title}"`]
          if (c.subtitle) parts.push(`(${c.subtitle})`)
          parts.push(`— ${c.authors.length > 0 ? c.authors.join(', ') : 'unknown author'}`)
          if (c.releaseYear) parts.push(`[${c.releaseYear}]`)
          return parts.join(' ')
        })
        .join('\n')

      const authorLine = reading.author ? `Author: ${reading.author}` : 'Author: (none)'
      const prompt =
        `Reading record:\n` +
        `Title: ${reading.title}\n` +
        `${authorLine}\n\n` +
        `Note: the title and author above come from reading telemetry and may be ` +
        `messy, filename-like, garbled, or truncated.\n\n` +
        `Candidates (0-based index):\n${candidateList}\n\n` +
        `Which candidate is the SAME book as the reading record? Account for ` +
        `translations, subtitle differences, and messy input.\n\n` +
        `Respond with ONLY this JSON (no prose, no fences): ` +
        `{"index": <0-based index or null if no match>, "confidence": "high"|"medium"|"low"}\n` +
        `high = confident same book; medium = probable; low = unsure.`

      const system =
        `You are a book-matching judge. Your only job is to match a reading record ` +
        `to the correct book from a candidate list. Respond with ONLY compact JSON ` +
        `as instructed — no explanations, no markdown code fences.`

      const raw = await complete(prompt, {
        system,
        maxTokens: AI_DEFAULT_MAX_COMPLETION_TOKENS,
        sub_tool: 'reading-match',
        deps: {
          deepseekBaseURL: config.DEEPSEEK_BASE_URL,
          deepseekApiKey: config.DEEPSEEK_API_KEY,
          deepseekModel: config.DEEPSEEK_MODEL,
          deepseekReasoningEffort: config.DEEPSEEK_REASONING_EFFORT,
        },
      })

      return parseLLMVerdict(raw, candidates.length)
    } catch {
      return null
    }
  }
}

// ── Enrichment backfill ────────────────────────────────────────────────────────

/**
 * Backfill sweep for book rows the match path wrote from the sparse search blob
 * (no slug/headline/pages/description). Re-fetches each book's full metadata and
 * rewrites the complete row. Scoped to books referenced by a book_sync_map and
 * gated on `slug IS NULL` — every Hardcover book has a slug once fully fetched,
 * so a backfilled row drops out of the set and repeat runs converge to a no-op.
 * Fail-soft per book.
 */
async function enrichSparseMatchedBooks({
  hardcover,
  books,
  clock,
  log,
}: MatchDeps): Promise<number> {
  const sparse = await books.sparseMatchedBookIds()

  let enriched = 0
  const now = clock().toISOString()

  for (const hardcoverBookId of sparse) {
    try {
      const detail = await hardcover.fetchBook(hardcoverBookId)
      if (!detail) continue
      await books.upsertBook(detail, now)
      enriched++
    } catch (err) {
      log.error(`[reading-match] enrich error for book_id=${hardcoverBookId}`, err)
    }
  }

  return enriched
}

// ── Main export ───────────────────────────────────────────────────────────────

export async function runReadingMatch(deps: MatchDeps): Promise<{
  scanned: number
  matched: number
  autoConfirmed: number
  enriched: number
}> {
  const { hardcover, books, matchJudge, clock, log } = deps

  // Backfill any earlier sparse matches before scanning for new ones.
  const enriched = await enrichSparseMatchedBooks(deps)

  // Find reading_stat rows that have no corresponding book_sync_map row yet.
  const unmapped = await books.unmappedStats()

  let scanned = 0
  let matched = 0
  let autoConfirmed = 0

  for (const row of unmapped) {
    scanned++

    if (!row.title) {
      // No title — mark scanned with no candidate so we skip it next time.
      await books.markNoCandidate(row.book_key)
      continue
    }

    try {
      const hits = await hardcover.searchBook({ title: row.title, author: row.author })

      if (hits.length === 0) {
        await books.markNoCandidate(row.book_key)
        continue
      }

      // hits.length > 0 is guaranteed by the check above.
      // Gate LLM call: only call when the string path fails (token-frugal).
      const verdict = stringAutoConfirms({ title: row.title, author: row.author }, hits)
        ? null
        : await matchJudge({ title: row.title, author: row.author }, hits)
      const { pick, confirmed } = decideMatch(
        { title: row.title, author: row.author },
        hits,
        verdict,
      )

      // Upsert the candidate book so confirm-UI and the stats join have metadata.
      // Prefer the FULL book (search blobs omit slug/headline/pages/description);
      // on a fetch failure fall back to the sparse hit so the match still lands —
      // the next reconcile's enrich sweep will complete the row (slug IS NULL).
      const now = clock().toISOString()
      const detail = await hardcover.fetchBook(pick.hardcoverBookId).catch(() => null)

      if (detail) {
        await books.upsertBook(detail, now)
      } else {
        await books.upsertSparseBook(pick, now)
      }

      await books.mapCandidate({
        bookKey: row.book_key,
        hardcoverBookId: pick.hardcoverBookId,
        confirmed,
      })

      matched++
      if (confirmed === 1) autoConfirmed++
    } catch (err) {
      log.error(`[reading-match] error for book_key=${row.book_key}`, err)
    }
  }

  return { scanned, matched, autoConfirmed, enriched }
}
