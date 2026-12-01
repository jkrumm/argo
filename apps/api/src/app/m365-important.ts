import type { ChatMessage } from '../clients/m365.js'
import type { LabelsStore, M365 } from '../ports/productivity.js'

/**
 * The latest messages of every labeled chat or channel, merged newest first. A source that cannot be
 * read (revoked, deleted) counts as empty: one bad chat does not sink the feed.
 */
export async function importantFeed(
  { m365, labels }: { m365: M365; labels: LabelsStore },
  query: {
    label?: string | undefined
    top?: number | undefined
    limit?: number | undefined
    includeSystem?: boolean | undefined
  },
) {
  const rows = labels.listLabels(query.label ? { label: query.label } : undefined)
  const top = query.top ?? 5
  const includeSystem = query.includeSystem ?? false
  const tasks = rows.map(async (row) => {
    let messages: ChatMessage[] = []
    try {
      if (row.kind === 'chat') {
        const chatId = row.sourceId.replace(/^chat:/, '')
        messages = await m365.listChatMessages({ chatId, top, includeSystem })
      } else if (row.kind === 'channel') {
        const [, teamId, channelId] = row.sourceId.split(':')
        if (teamId && channelId) {
          messages = await m365.listChannelMessages({ teamId, channelId, top, includeSystem })
        }
      }
    } catch {
      // Soft-fail per source — one revoked/missing chat shouldn't sink the whole feed.
      messages = []
    }
    return messages.map((m) => ({
      source: row.kind,
      sourceId: row.sourceId,
      label: row.label,
      displayName: row.displayName,
      notes: row.notes,
      // Drop bodyHtml from the merged feed — it's the heaviest field and
      // agents work off bodyText. Keep the full payload on the
      // single-source endpoints for callers that need rendering.
      message: {
        id: m.id,
        createdAt: m.createdAt,
        lastModifiedAt: m.lastModifiedAt,
        from: m.from,
        subject: m.subject,
        importance: m.importance,
        bodyText: m.bodyText,
        webUrl: m.webUrl,
        attachments: m.attachments,
        replyCount: m.replyCount,
        isSystem: m.isSystem,
      },
    }))
  })
  const grouped = await Promise.all(tasks)
  const merged = grouped.flat()
  const sorted = merged.toSorted((a, b) =>
    (b.message.createdAt ?? '').localeCompare(a.message.createdAt ?? ''),
  )
  return { messages: sorted.slice(0, query.limit ?? 100) }
}
