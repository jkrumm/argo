import HyperDX from '@hyperdx/browser'
import { trace } from '@opentelemetry/api'
import { HYPERDX_BLOCK_CLASS, HYPERDX_IGNORE_URLS } from './hyperdx-options'
import { installDocumentPrivacy } from './private-telemetry'
import { installStaleBuildRecovery, sessionStore } from './stale-build'

// Self-initializing side-effect module — patches window.fetch on import.
// Must be the FIRST import in main.tsx so the fetch patch is in place
// before Eden Treaty or TanStack Query capture the original fetch.
if (typeof window !== 'undefined') {
  // Before HyperDX.init: this window capture listener must run ahead of HyperDX's document one.
  installStaleBuildRecovery(window, sessionStore(window))

  const apiKey = import.meta.env['VITE_HYPERDX_API_KEY']
  if (apiKey) {
    // Dev-only: filter Vite HMR client errors before HyperDX's unhandledrejection
    // listener sees them. @vite/client fires "send was called before connect" during
    // dep-optimizer rebuilds (WebSocket not yet open), generating false error spans.
    if (import.meta.env.DEV) {
      window.addEventListener(
        'unhandledrejection',
        (e) => {
          if ((e.reason as Error | undefined)?.stack?.includes('/@vite/')) {
            e.stopImmediatePropagation()
          }
        },
        { capture: true },
      )
    }

    HyperDX.init({
      apiKey,
      service: import.meta.env['VITE_HYPERDX_SERVICE_NAME'] ?? 'argo-dashboard',
      // SDK appends /v1/traces and /v1/logs. URL MUST be absolute — relative
      // paths silently fall back to HyperDX Cloud. window.location.origin works
      // because the dashboard origin proxies /v1/traces and /v1/logs to ClickStack
      // (Vite proxy in dev, Traefik in prod).
      url: import.meta.env['VITE_HYPERDX_ENDPOINT'] || window.location.origin,
      // Regex must match the absolute outgoing URL. Cover all three origins
      // the dashboard runs under so traceparent is injected on browser→API calls.
      tracePropagationTargets: [
        /argo\.jkrumm\.com\/api\//,
        /argo\.test\/api\//,
        /^https?:\/\/localhost:\d+\/api\//,
      ],
      consoleCapture: true,
      advancedNetworkCapture: false,
      // Session replay would record chat, calendar and health content; traces and logs
      // are enough for incident investigation.
      disableReplay: true,
      // Skip Vite dev-server probes so they don't appear as spans/errors.
      // Finance fetches and DOM never leave the mini: see `hyperdx-options.ts`.
      blockClass: HYPERDX_BLOCK_CLASS,
      ignoreUrls: HYPERDX_IGNORE_URLS,
      // Contract: vps docs/observability.md §Telemetry contract. VITE_APP_SHA is the short SHA, set by make deploy.
      otelResourceAttributes: {
        'service.namespace': 'argo',
        'service.version': import.meta.env['VITE_APP_SHA'] || 'dev',
        'deployment.environment.name': import.meta.env.PROD ? 'prod' : 'dev',
        // Injected by Vite at build time — see vite.config.ts `define`.
        'app.version': __APP_VERSION__,
      },
    })

    // Document titles and issuers in the page address never reach the exporter.
    if (!installDocumentPrivacy(trace.getTracerProvider())) {
      // oxlint-disable-next-line eslint/no-console -- a missing scrubber is only reported here, nothing else signals it
      console.warn('argo: the document address scrubber could not be installed')
    }

    // Single-user dashboard — stamp the user once at boot so every span/log
    // carries it. For multi-user apps, call identify() after auth instead.
    HyperDX.setGlobalAttributes({ userId: 'jkrumm' })
  }
}

export { HyperDX }
