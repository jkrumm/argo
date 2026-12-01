import { Elysia } from 'elysia'
import { z } from 'zod'
import { createCodeExchange, getAuthUrl } from '../clients/google.js'
import { createOAuthStates } from '../lib/oauth-state.js'

export function createOauthRoutes({ exchangeCode = createCodeExchange() } = {}) {
  const states = createOAuthStates()

  return new Elysia({ prefix: '/oauth' })
    .get(
      '/google/init',
      {
        detail: {
          tags: ['System'],
          summary: 'Initiate Google OAuth',
          description:
            'Redirects browser to Google consent screen with a single-use `state` value, valid for ten minutes. Visit in a browser to grant Gmail and Calendar read access. No auth required.',
          security: [],
        },
      },
      ({ redirect }) => redirect(getAuthUrl(states.issue())),
    )
    .get(
      '/google/callback',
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
      async ({ query, set }) => {
        if (!states.consume(query.state)) {
          set.status = 400
          return 'Invalid or expired state parameter — start again at /oauth/google/init'
        }
        if (query.error) {
          set.status = 400
          return `OAuth error: ${query.error}`
        }
        if (!query.code) {
          set.status = 400
          return 'Missing code parameter'
        }
        try {
          await exchangeCode(query.code)
          return 'Google OAuth successful — tokens saved. You can close this tab.'
        } catch (error) {
          set.status = 500
          return error instanceof Error ? error.message : 'Token exchange failed'
        }
      },
    )
}

export const oauthRoutes = createOauthRoutes()
