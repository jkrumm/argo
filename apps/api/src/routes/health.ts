import { Elysia } from 'elysia'
import { z } from 'zod'
import type { AppDeps } from '../ports/deps.js'

const Report = {
  version: z.string(),
  reasons: z
    .array(z.string())
    .describe('Fixed codes naming why the server is degraded; empty when ok'),
}

/** `/health` answers the lifecycle's report (basalt-server): from memory, never through a dependency. */
export function createHealthRoute({ health }: Pick<AppDeps, 'health'>) {
  return new Elysia().get('/health', () => health.response(), {
    response: {
      200: z.object({ status: z.enum(['ok', 'degraded']), ...Report }),
      503: z.object({ status: z.enum(['draining']), ...Report }),
    },
    detail: {
      tags: ['System'],
      summary: 'Liveness probe',
      description:
        'Returns `{ status, version, reasons }`. `status` is `ok` or `degraded` (200), or `draining` (503) once the process was told to stop; `version` is the git SHA of the running release (`GIT_SHA` in the LaunchAgent plist; "unknown" when unset). No auth required. Used by `make verify`, external uptime monitors, and as a deploy-landed probe: comparing `version` against a merge SHA proves THIS change is serving, not merely that the process is running. Does not touch the database.',
    },
  })
}
