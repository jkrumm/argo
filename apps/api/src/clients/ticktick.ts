import type { Config } from '../env.js'
import { tracedFetch } from '../lib/traced-fetch.js'
import { createClient, createConfig } from '../generated/ticktick/client'
import {
  getAllProjects,
  getProjectWithDataById,
  createSingleTask,
  completeSpecifyTask,
  deleteSpecifyTask,
} from '../generated/ticktick/sdk.gen'
import type { TickTick } from '../ports/productivity.js'

export type TickTickConfig = Pick<Config, 'TICKTICK_API_KEY'>

/** The `TickTick` port over TickTick's open API, signed with the account's API key. */
export function createTickTick({
  config,
  fetchFn = tracedFetch,
}: {
  config: TickTickConfig
  fetchFn?: typeof tracedFetch
}): TickTick {
  const apiKey = config.TICKTICK_API_KEY

  const client = createClient(
    createConfig({
      baseUrl: 'https://ticktick.com',
      // Type-cast: @hey-api expects a typeof-fetch-shaped function (which carries
      // the static `preconnect` prop in lib.dom). tracedFetch is fully compatible
      // for the call sites the client uses; the static prop isn't read.
      fetch: fetchFn as unknown as typeof fetch,
    }),
  )

  client.interceptors.request.use((request) => {
    request.headers.set('Authorization', `Bearer ${apiKey}`)
    return request
  })

  return {
    getProjects: () => getAllProjects({ client }),

    getProjectData: (projectId) => getProjectWithDataById({ client, path: { projectId } }),

    createTask: (body) => createSingleTask({ client, body }),

    updateTask: async (taskId, body) => {
      return fetchFn(`https://ticktick.com/open/v1/task/${taskId}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      })
    },

    completeTask: (projectId, taskId) =>
      completeSpecifyTask({ client, path: { projectId, taskId } }),

    deleteTask: (projectId, taskId) => deleteSpecifyTask({ client, path: { projectId, taskId } }),
  }
}
