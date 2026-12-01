import { Elysia } from 'elysia'
import { z } from 'zod'

/** `commit` is the git SHA of the running release (`GIT_SHA`, set by the LaunchAgent plist). */
export function createHealthRoute(commit: string) {
  return new Elysia().get('/health', () => ({ status: 'ok' as const, commit }), {
    response: z.object({ status: z.literal('ok'), commit: z.string() }),
    detail: {
      tags: ['System'],
      summary: 'Liveness probe',
      description:
        'Returns `{ status: "ok", commit }` if the API process is up, where `commit` is the git SHA of the running release (`GIT_SHA` in the LaunchAgent plist; "unknown" when unset). No auth required. Used by `make verify`, external uptime monitors, and as a deploy-landed probe — comparing `commit` against a merge SHA proves THIS change is serving, not merely that the process is running. Does not touch the database.',
    },
  })
}
