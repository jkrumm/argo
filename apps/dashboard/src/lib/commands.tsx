/**
 * commands.ts — Argo's single global command registry (see basalt-ui/commands: `defineCommands`'s
 * contract is "call it once — the app's single command registry; the last call wins"). Imported
 * eagerly (side-effect) by main.tsx, before `BasaltProvider` mounts, so Spotlight/ShortcutsHelp see
 * the full registry from boot.
 *
 * Navigation is not registered here: the provider builds the "go to" Spotlight entries from the
 * active `NAV` itself.
 *
 * `help:shortcuts`'s `run` carries an explicit `: void` return-type annotation — without it, TS
 * must INFER the return type from `overlays.open(...)`, which resolves through `BasaltRegister`,
 * which this very file is also augmenting (`commands: typeof COMMANDS`, declared below) — a
 * self-referential cycle ("`COMMANDS` implicitly has type `any`... referenced in its own
 * initializer"). The explicit annotation gives TS a concrete type up front and breaks it.
 */
import {
  defineCommands,
  defineOverlays,
  overlays,
  setColorScheme,
  ShortcutsHelp,
  toggleSidebar,
} from 'basalt-ui/commands'
import { lazy, Suspense } from 'react'
import { TOGGLE_EVENT } from './amount-blur'

// Lazy: the log forms pull the query layer (and `window`) in, which this eagerly-imported registry must not.
const WeightLogForm = lazy(() =>
  import('../features/body-composition/components/weight-log-modal').then((m) => ({
    default: m.WeightLogForm,
  })),
)
const SkinfoldLogForm = lazy(() =>
  import('../features/body-composition/components/skinfold-log-modal').then((m) => ({
    default: m.SkinfoldLogForm,
  })),
)

const PrintForm = lazy(() =>
  import('../features/documents/library/print-modal').then((m) => ({ default: m.PrintForm })),
)

const OVERLAYS = defineOverlays({
  'documents:print': {
    title: 'Print',
    render: (p: { id: string; title: string }) => (
      <Suspense fallback={null}>
        <PrintForm id={p.id} title={p.title} />
      </Suspense>
    ),
  },
  'body-comp:log-weight': {
    title: 'Log weight',
    render: (p: { lastWeight: number | null }) => (
      <Suspense fallback={null}>
        <WeightLogForm lastWeight={p.lastWeight} />
      </Suspense>
    ),
  },
  'body-comp:log-skinfold': {
    title: 'Log skinfold',
    render: (_p: Record<string, never>) => (
      <Suspense fallback={null}>
        <SkinfoldLogForm />
      </Suspense>
    ),
  },
  'help:shortcuts': {
    title: 'Keyboard shortcuts',
    render: () => <ShortcutsHelp title="Keyboard shortcuts" />,
  },
})

// No "Go to …" commands here: the provider's Spotlight already lists every enabled NAV destination
// (`nav.<id>`, grouped by nav section, from `getActiveNav()`), so registering them again would show
// each twice.
export const COMMANDS = defineCommands({
  'ui:toggle-sidebar': {
    label: 'Toggle sidebar',
    group: 'View',
    shortcut: 'Mod+B',
    run: () => toggleSidebar(),
  },
  'privacy:toggle-amounts': {
    label: 'Blur amounts',
    group: 'View',
    shortcut: 'Mod+Shift+K',
    run: (): void => {
      window.dispatchEvent(new Event(TOGGLE_EVENT))
    },
  },
  'theme:light': {
    label: 'Theme: Light',
    group: 'Theme',
    run: () => setColorScheme('light'),
  },
  'theme:dark': {
    label: 'Theme: Dark',
    group: 'Theme',
    run: () => setColorScheme('dark'),
  },
  'theme:auto': {
    label: 'Theme: System',
    group: 'Theme',
    run: () => setColorScheme('auto'),
  },
  'help:shortcuts': {
    label: 'Keyboard shortcuts',
    group: 'Help',
    shortcut: 'Mod+/',
    run: (): void => {
      overlays.open('help:shortcuts', {})
    },
  },
})

declare module 'basalt-ui' {
  interface BasaltRegister {
    commands: typeof COMMANDS
    overlays: typeof OVERLAYS
  }
}
