import { Elysia } from 'elysia'
import { z } from 'zod'
import { completeGoogleConsent } from '../app/google-consent.js'
import type { AppDeps } from '../ports/deps.js'

/** The Google consent dance. Public: mounted above the auth guard (see createApp). */
export function createOauthRoutes({
  googleCalendar,
  oauthStates,
}: Pick<AppDeps, 'googleCalendar' | 'oauthStates'>) {
  return new Elysia({ prefix: '/oauth' })
    .get('/google/init', ({ redirect }) => redirect(googleCalendar.authUrl(oauthStates.issue())), {
      detail: {
        tags: ['System'],
        summary: 'Initiate Google OAuth',
        description:
          'Redirects browser to Google consent screen with a single-use `state` value, valid for ten minutes. Visit in a browser to grant Calendar read access. No auth required.',
        security: [],
      },
    })
    .get(
      '/google/callback',
      async ({ query, set }) => {
        const outcome = await completeGoogleConsent(
          { google: googleCalendar, states: oauthStates },
          query,
        )
        if (outcome.ok) return 'Google OAuth successful — tokens saved. You can close this tab.'
        set.status = outcome.reason === 'exchange_failed' ? 500 : 400
        return outcome.message
      },
      {
        query: z.object({
          code: z.string().optional(),
          error: z.string().optional(),
          scope: z.string().optional(),
          state: z.string().optional(),
        }),
        response: { 200: z.string(), 400: z.string(), 500: z.string() },
        detail: {
          tags: ['System'],
          summary: 'Google OAuth callback',
          description:
            'Exchanges authorization code for access + refresh tokens and saves them to disk. Called automatically by Google after user consent. No auth required, but answers 400 and saves nothing unless `state` is the unused value from /oauth/google/init; tokens are saved only for an account listed in GOOGLE_ALLOWED_EMAIL (an empty list refuses every account).',
          security: [],
        },
      },
    )
}
