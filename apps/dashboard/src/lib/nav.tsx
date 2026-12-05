/**
 * nav.tsx — Argo's single navigation definition. Every surface that needs to reach a page reads
 * THIS: the sidebar and the mobile bar (`BasaltShell nav={NAV}` in `routes/__root.tsx`), the Spotlight
 * "Go to …" commands (`flattenNav(NAV)` in `lib/commands.tsx`). A destination and its default search params
 * are stated once, here, and nowhere else.
 *
 * LEAF MODULE BY CONTRACT: it imports `@tanstack/react-router`, `basalt-ui`,
 * icons and `date-fns` — and NOTHING from this app. In particular never `routeTree.gen` or
 * `routes/__root.tsx`, because `lib/commands.tsx` imports this file and also imports
 * `lib/router.ts` → the generated route tree → `__root.tsx`; an edge back from here would close
 * exactly the cycle `commands.tsx`'s own header documents.
 *
 * `linkOptions` gives each `link` TanStack's full checking of `to` / `search` / `params`, and the
 * nav metadata (id, label, short, icon, mobile placement) rides OUTSIDE it in sibling keys — so a
 * typo in either half is a compile error and `navTarget(NAV, id)` returns the precise, spreadable
 * link options for that one id.
 *
 * ONE THING TYPESCRIPT DOES NOT CATCH (read before editing a `search`): argo's routes declare
 * `validateSearch: (raw: Record<string, unknown>) => T`, which makes every search key optional on
 * the INPUT side. Dropping a default search key here compiles clean and silently changes what the
 * page opens with — so for a HAND-WRITTEN key, diff against the route's own zod half by hand.
 *
 * Store-backed keys are the exception, and since basalt-ui 1.26.0 that is nearly all of them:
 * `lib/window-stores.ts` owns one `createSearchStore` per page, the links here pass its
 * `linkSearch` thunk BY REFERENCE, and the route hands the SAME store its `validateSearch` — so
 * the nav link and the route cannot disagree, and no fallback literal appears twice. Only a key the
 * store does not model (calendar's `date`, astro's three map params) is still written out here.
 */
import { linkOptions } from '@tanstack/react-router'
import { defineNav, navGroup } from 'basalt-ui'
import {
  astroStore,
  bodyCompStore,
  calendarStore,
  documentsStore,
  finStore,
  garminStore,
  lineStore,
  machinesStore,
  mailStore,
  modelsStore,
  strengthStore,
  usageStore,
  walkingStore,
} from './window-stores'
import { format } from 'date-fns'
import {
  IconArchive,
  IconBarbell,
  IconBook,
  IconBrandTeams,
  IconCalendar,
  IconChartDots,
  IconChartHistogram,
  IconChecklist,
  IconCoinEuro,
  IconCompass,
  IconCpu,
  IconFiles,
  IconHeartbeat,
  IconInbox,
  IconMail,
  IconMailOff,
  IconMoonStars,
  IconNetwork,
  IconRulerMeasure,
  IconScan,
  IconServer,
  IconShieldCheck,
  IconShoe,
  IconSunHigh,
  IconChartCandle,
} from '@tabler/icons-react'

const ICON = 18

/**
 * The four `mobile: 'tab'` destinations are the phone-first ones: Calendar (a daily glance, and
 * one of the two badge-carrying rows), Garmin Health and Strength Tracker (logged at the gym, on
 * the phone) and Scan (the phone is the scanner's remote). Everything else is either episodic (Astro Window, Reading) or a
 * desk-and-a-big-screen surface (Usage Tracking, M365 Explorer, Body Composition, WalkingPad) and
 * lives one tap deeper under More — the same two taps they cost before this migration.
 */
export const NAV = defineNav({
  groups: [
    navGroup({ id: 'overview', label: 'Overview', icon: <IconSunHigh size={ICON} /> }, [
      {
        id: 'today',
        label: 'Today',
        short: 'Today',
        icon: <IconSunHigh size={ICON} />,
        link: linkOptions({ to: '/' }),
      },
      {
        id: 'calendar',
        label: 'Calendar',
        short: 'Calendar',
        mobile: 'tab',
        icon: <IconCalendar size={ICON} />,
        // Thunk, not a literal: the Link re-evaluates it at click time, so "today" never goes
        // stale in a long-lived tab. `view` rides the store; `date` is this route's own key and
        // stays a literal, mirroring `routes/calendar.tsx`'s composed `validateSearch`.
        link: linkOptions({
          to: '/calendar',
          search: () => ({ ...calendarStore.linkSearch(), date: format(new Date(), 'yyyy-MM-dd') }),
        }),
      },
      {
        id: 'tasks',
        label: 'Tasks',
        short: 'Tasks',
        icon: <IconChecklist size={ICON} />,
        link: linkOptions({ to: '/tasks' }),
      },
      {
        id: 'mail',
        label: 'Mail',
        short: 'Mail',
        icon: <IconMail size={ICON} />,
        link: linkOptions({ to: '/mail', search: mailStore.linkSearch }),
      },
      {
        id: 'mail-cleanup',
        label: 'Mail cleanup',
        short: 'Cleanup',
        icon: <IconMailOff size={ICON} />,
        link: linkOptions({ to: '/mail/cleanup' }),
      },
    ]),
    navGroup({ id: 'health', label: 'Health', icon: <IconHeartbeat size={ICON} /> }, [
      {
        id: 'garmin',
        label: 'Garmin Health',
        short: 'Garmin',
        mobile: 'tab',
        icon: <IconHeartbeat size={ICON} />,
        // `linkSearch`, BY REFERENCE — the store's own click-time thunk (basalt-ui 1.21.0), so
        // arriving from outside the page restores the last window instead of forcing the factory
        // default back on. A module-scope literal here would pin the fallback on every click, and
        // the fallback itself now lives only in `window-stores.ts`.
        link: linkOptions({ to: '/garmin-health', search: garminStore.linkSearch }),
      },
      {
        id: 'strength',
        label: 'Strength Tracker',
        short: 'Strength',
        mobile: 'tab',
        icon: <IconBarbell size={ICON} />,
        // `linkSearch` by reference now covers all five params: `window`/`from`/`to`, `tab` and
        // `exercises` are all fields on one store since basalt-ui 1.26.0.
        link: linkOptions({ to: '/strength-tracker', search: strengthStore.linkSearch }),
      },
      {
        id: 'body-composition',
        label: 'Body Composition',
        short: 'Body',
        icon: <IconRulerMeasure size={ICON} />,
        link: linkOptions({ to: '/body-composition', search: bodyCompStore.linkSearch }),
      },
      {
        id: 'walkingpad',
        label: 'WalkingPad',
        short: 'Walk',
        icon: <IconShoe size={ICON} />,
        link: linkOptions({ to: '/walking-pad', search: walkingStore.linkSearch }),
      },
      {
        id: 'reading',
        label: 'Reading',
        short: 'Reading',
        icon: <IconBook size={ICON} />,
        link: linkOptions({ to: '/reading' }),
      },
    ]),
    navGroup({ id: 'outdoors', label: 'Outdoors', icon: <IconCompass size={ICON} /> }, [
      {
        id: 'astro-window',
        label: 'Astro Window',
        short: 'Astro',
        icon: <IconMoonStars size={ICON} />,
        // Astro Window is the one route whose composed zod half `.transform()`s three params,
        // which makes `lp`/`wx`/`terrain` REQUIRED on the link even though `site`/`nights`/`tab`
        // now come from the store. The values below hand the route the same absent/empty input it
        // used to receive, so its own
        // normalise-don't-reject codecs resolve the LIVE defaults — `parseLpParam('')` yields
        // `DEFAULT_LP_YEAR`, `parseWeatherParam(undefined)` no layers, `parseTerrainParam(undefined)`
        // `TERRAIN_DEFAULT` (all three pinned by `features/astro-window/map-layers.test.ts`).
        // Hardcoding `lp: '2025'` here would instead pin the vintage and silently drift.
        link: linkOptions({
          to: '/astro-window',
          search: () => ({
            ...astroStore.linkSearch(),
            lp: '',
            wx: undefined,
            terrain: undefined,
          }),
        }),
      },
    ]),
    navGroup({ id: 'finance', label: 'Finance', icon: <IconCoinEuro size={ICON} /> }, [
      {
        id: 'finance-month',
        label: 'This month',
        short: 'Finance',
        icon: <IconCoinEuro size={ICON} />,
        link: linkOptions({ to: '/finance', search: finStore.linkSearch }),
      },
      {
        id: 'finance-spending',
        label: 'Spending',
        short: 'Spending',
        icon: <IconChartHistogram size={ICON} />,
        link: linkOptions({ to: '/finance/spending', search: finStore.linkSearch }),
      },
      {
        id: 'finance-recurring',
        label: 'Recurring',
        short: 'Recurring',
        icon: <IconArchive size={ICON} />,
        link: linkOptions({ to: '/finance/recurring', search: finStore.linkSearch }),
      },
      {
        id: 'finance-transactions',
        label: 'Transactions',
        short: 'Bookings',
        icon: <IconBook size={ICON} />,
        link: linkOptions({ to: '/finance/transactions', search: finStore.linkSearch }),
      },
      {
        id: 'finance-net-worth',
        label: 'Net worth',
        short: 'Net worth',
        icon: <IconServer size={ICON} />,
        link: linkOptions({ to: '/finance/net-worth', search: finStore.linkSearch }),
      },
      {
        id: 'finance-depot',
        label: 'Depot chart',
        short: 'Depot',
        icon: <IconChartCandle size={ICON} />,
        link: linkOptions({ to: '/finance/depot', search: finStore.linkSearch }),
      },
      {
        id: 'finance-tax',
        label: 'Tax',
        short: 'Tax',
        icon: <IconShieldCheck size={ICON} />,
        link: linkOptions({ to: '/finance/tax', search: finStore.linkSearch }),
      },
    ]),
    // The index first (`/documents`); the phone is the scanner's remote, so Scan is a bottom tab.
    navGroup({ id: 'documents', label: 'Documents', icon: <IconScan size={ICON} /> }, [
      {
        id: 'documents-index',
        label: 'Index',
        short: 'Docs',
        icon: <IconFiles size={ICON} />,
        link: linkOptions({ to: '/documents', search: documentsStore.linkSearch }),
      },
      {
        id: 'documents-scan',
        label: 'Scan',
        short: 'Scan',
        mobile: 'tab',
        icon: <IconScan size={ICON} />,
        link: linkOptions({ to: '/documents/scan' }),
      },
      {
        id: 'documents-review',
        label: 'Review',
        short: 'Review',
        icon: <IconInbox size={ICON} />,
        link: linkOptions({ to: '/documents/review' }),
      },
    ]),
    navGroup({ id: 'system', label: 'System', icon: <IconServer size={ICON} /> }, [
      {
        id: 'usage',
        label: 'Usage Tracking',
        short: 'Usage',
        icon: <IconChartHistogram size={ICON} />,
        link: linkOptions({ to: '/usage-tracking', search: usageStore.linkSearch }),
      },
      {
        id: 'models',
        label: 'Models',
        short: 'Models',
        icon: <IconChartDots size={ICON} />,
        link: linkOptions({ to: '/models', search: modelsStore.linkSearch }),
      },
      {
        id: 'line',
        label: 'Line',
        short: 'Line',
        icon: <IconNetwork size={ICON} />,
        link: linkOptions({ to: '/line', search: lineStore.linkSearch }),
      },
      {
        id: 'machines',
        label: 'Machines',
        short: 'Machines',
        icon: <IconCpu size={ICON} />,
        link: linkOptions({ to: '/machines', search: machinesStore.linkSearch }),
      },
    ]),
    // No `mobile` key: the old `mobileTab: false` only suppressed a SECTION tab, which is already
    // the default now (sections opt IN via `mobile: { tab: true }`). Setting `mobile: false` here
    // would hide M365 Explorer from the phone entirely — a reachability regression.
    navGroup(
      {
        id: 'other',
        label: 'Other',
        icon: <IconArchive size={ICON} />,
        collapsible: true,
        defaultCollapsed: true,
      },
      [
        {
          id: 'm365',
          label: 'M365 Explorer',
          icon: <IconBrandTeams size={ICON} />,
          link: linkOptions({ to: '/m365-explorer' }),
        },
      ],
    ),
  ],
})
