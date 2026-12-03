/**
 * Which inbound requests get a server span. A span carries the method, the route template and the status, never a path
 * value, a query or a body (`request-span.ts`); these prefixes get none at all, so that nothing of the finance vault, the
 * document index or the owner's mail reaches ClickStack on the VPS, not even its traffic. The relay's own upstream span
 * carries the path only (`routes/finance.ts`), `lib/paper.ts` logs each call's verb, outcome and duration instead.
 */
const UNTRACED_PREFIXES = ['/health', '/openapi', '/finance', '/paper', '/mail'] as const

export function shouldTraceRequest(request: { url: string }): boolean {
  const { pathname } = new URL(request.url)
  if (pathname === '/') return false
  return !UNTRACED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`))
}
