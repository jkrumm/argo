import { Elysia } from 'elysia'

/**
 * Routes removed from Argo, answered 410 Gone so an old caller learns the
 * route is gone instead of hitting a bare 404. Each is a [method, path] pair
 * with the path exactly as it was composed, so a span's http.route is unchanged.
 * Registered on a bare Elysia instance, so their types never reach the App's
 * Eden types, and hidden from OpenAPI. Mounted after authGuard: an
 * unauthenticated caller still gets 401.
 */
export const GONE_ROUTES = [
  ['GET', '/activities/summary'],
  ['GET', '/atlassian/confluence/spaces'],
  ['GET', '/atlassian/confluence/search'],
  ['GET', '/atlassian/confluence/pages/:id'],
  ['GET', '/atlassian/confluence/pages/:id/children'],
  ['GET', '/atlassian/confluence/recently-updated'],
  ['GET', '/daily-metrics'],
  ['GET', '/docker/homelab/containers'],
  ['GET', '/docker/homelab/stats'],
  ['GET', '/docker/homelab/logs/:name'],
  ['GET', '/docker/homelab/summary'],
  ['GET', '/docker/vps/containers'],
  ['GET', '/docker/vps/stats'],
  ['GET', '/docker/vps/logs/:name'],
  ['GET', '/docker/vps/summary'],
  ['GET', '/gitlab/me'],
  ['GET', '/gitlab/users/search'],
  ['GET', '/gitlab/users/by-username/:username'],
  ['GET', '/gitlab/merge-requests'],
  ['GET', '/gitlab/events/recent'],
  ['GET', '/gitlab/projects/:projectId/commits'],
  ['GET', '/gitlab/projects/:projectId/releases'],
  ['GET', '/gitlab/projects/:projectId/merge-requests/:iid'],
  ['GET', '/gitlab/projects/:projectId/merge-requests/:iid/approvals'],
  ['GET', '/gitlab/projects/:projectId/merge-requests/:iid/discussions'],
  ['GET', '/gmail/emails'],
  ['GET', '/gmail/emails/:id'],
  ['GET', '/atlassian/jira/me'],
  ['GET', '/atlassian/jira/my-issues'],
  ['GET', '/atlassian/jira/issue/:key'],
  ['GET', '/atlassian/jira/current-sprint'],
  ['GET', '/atlassian/jira/sprints'],
  ['GET', '/atlassian/jira/sprints/:sprintId'],
  ['GET', '/atlassian/jira/backlog'],
  ['GET', '/atlassian/jira/search'],
  ['GET', '/atlassian/jira/users/search'],
  ['GET', '/atlassian/jira/create-meta'],
  ['GET', '/atlassian/jira/issues/:key/transitions'],
  ['POST', '/atlassian/jira/issues'],
  ['PATCH', '/atlassian/jira/issues/:key'],
  ['POST', '/atlassian/jira/issues/:key/comments'],
  ['GET', '/m365/tools'],
  ['GET', '/m365/team'],
  ['POST', '/reading/stats'],
  ['POST', '/reading/reconcile'],
  ['POST', '/reading/want-to-read'],
  ['GET', '/summary'],
  ['POST', '/ticktick/tasks/:taskId'],
  ['POST', '/ticktick/projects/:projectId/tasks/:taskId/complete'],
  ['GET', '/uptime-kuma/status'],
  ['GET', '/usage/movers'],
  ['GET', '/usage/insights'],
  ['GET', '/usage/headline'],
  ['GET', '/usage/breakdown'],
  ['GET', '/weather/forecast'],
  ['GET', '/weight-log'],
  ['DELETE', '/weight-log/:id'],
  ['GET', '/workouts/:id'],
] as const

const REMOVED_ON = '2026-12-01'
const DOCS = 'https://argo.jkrumm.com/api/openapi/json'
const DISCOVERY = 'https://argo.jkrumm.com/api/'

const gone = new Elysia()

for (const [method, path] of GONE_ROUTES) {
  gone.route(
    method,
    path,
    ({ set }) => {
      set.status = 410
      return {
        error: 'Gone',
        message: `${method} ${path} was removed from Argo`,
        removedOn: REMOVED_ON,
        docs: DOCS,
        discovery: DISCOVERY,
      }
    },
    { detail: { hide: true } },
  )
}

export const goneRoutes = gone
