import { createApp } from '../app.js'
import { FAKE_API_SECRET, fakeDeps } from '../ports/fakes.js'
import type { AppDeps } from '../ports/deps.js'

/** One authenticated GET through the whole app on fakes: `createApp(fakeDeps(...)).handle(new Request(...))`. */
/* oxlint-disable typescript/no-unnecessary-type-parameters -- callers name the body shape with an explicit type argument */
export async function getJson<T = unknown>(
  path: string,
  deps: Partial<AppDeps> = {},
): Promise<{ status: number; body: T }> {
  const res = await createApp(fakeDeps(deps)).handle(
    new Request(`http://localhost${path}`, {
      headers: { Authorization: `Bearer ${FAKE_API_SECRET}` },
    }),
  )
  return { status: res.status, body: (await res.json()) as T }
}
/* oxlint-enable typescript/no-unnecessary-type-parameters */
