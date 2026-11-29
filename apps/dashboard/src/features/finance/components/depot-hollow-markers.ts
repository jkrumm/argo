import type {
  IChartApi,
  ISeriesApi,
  ISeriesPrimitive,
  SeriesType,
  Time,
  UTCTimestamp,
} from 'lightweight-charts'

/**
 * Hollow trade markers: what is not booked yet (a provisional trade, an order the market's prices have met). The
 * library's markers are solid only, so a series primitive draws the arrow's outline over the card colour. With
 * `depot-chart.tsx` the only importer of `lightweight-charts`.
 */

export type HollowMarker = {
  /** What the pointer reports while it is on the marker. */
  id: string
  time: number
  /** A buy points up from below its price, a sale down from above. */
  buy: boolean
  price: number
  /** Marker heights away from the price: 0 puts the tip on it, 1 or more clears a bar. */
  offset: number
  count: number
}

export type HollowLook = { buy: string; sell: string; fill: string; font: string }

/** The arrow's width and height in px. */
const SIZE = 14

/** What a pane renderer's target offers; the package that types it is the library's own dependency. */
type MediaTarget = {
  useMediaCoordinateSpace<T>(f: (scope: { context: CanvasRenderingContext2D }) => T): T
}

export function createHollowMarkers(series: ISeriesApi<SeriesType>) {
  let markers: readonly HollowMarker[] = []
  let look: HollowLook | null = null
  let chart: Pick<IChartApi, 'timeScale'> | null = null
  let update: (() => void) | null = null

  /** Where each marker's tip is now; one outside the pane has no place. */
  const placed = () =>
    markers.flatMap((marker) => {
      const x = chart?.timeScale().timeToCoordinate(marker.time as UTCTimestamp) ?? null
      const y = series.priceToCoordinate(marker.price)
      if (x === null || y === null) return []
      const away = marker.offset * (SIZE + 2)
      return [{ marker, x, tip: marker.buy ? y + away : y - away }]
    })

  const view = {
    zOrder: () => 'top' as const,
    renderer: () => ({
      draw(target: MediaTarget) {
        target.useMediaCoordinateSpace(({ context: ctx }) => {
          if (look === null) return
          for (const { marker, x, tip } of placed()) {
            // The head at the tip, the stem behind it: the booked arrow's shape.
            const back = marker.buy ? SIZE : -SIZE
            const neck = tip + back / 2
            const half = SIZE / 2
            const stem = SIZE / 4
            ctx.beginPath()
            ctx.moveTo(x, tip)
            ctx.lineTo(x + half, neck)
            ctx.lineTo(x + stem, neck)
            ctx.lineTo(x + stem, tip + back)
            ctx.lineTo(x - stem, tip + back)
            ctx.lineTo(x - stem, neck)
            ctx.lineTo(x - half, neck)
            ctx.closePath()
            ctx.fillStyle = look.fill
            ctx.fill()
            ctx.lineWidth = 1.5
            ctx.lineJoin = 'round'
            ctx.strokeStyle = marker.buy ? look.buy : look.sell
            ctx.stroke()
            if (marker.count > 1) {
              ctx.font = look.font
              ctx.textAlign = 'center'
              ctx.textBaseline = marker.buy ? 'top' : 'bottom'
              ctx.fillStyle = marker.buy ? look.buy : look.sell
              ctx.fillText(String(marker.count), x, tip + back + (marker.buy ? 2 : -2))
              ctx.textAlign = 'start'
            }
          }
        })
      },
    }),
  }

  const primitive: ISeriesPrimitive<Time> = {
    attached: (params) => {
      chart = params.chart
      update = params.requestUpdate
    },
    detached: () => {
      chart = null
      update = null
    },
    paneViews: () => [view],
    hitTest: (x, y) => {
      const hit = placed().find(
        (at) =>
          Math.abs(x - at.x) <= SIZE &&
          Math.abs(y - (at.tip + (at.marker.buy ? SIZE : -SIZE) / 2)) <= SIZE,
      )
      return hit === undefined
        ? null
        : { externalId: hit.marker.id, cursorStyle: 'pointer', zOrder: 'top' }
    },
  }
  series.attachPrimitive(primitive)

  return {
    set(next: readonly HollowMarker[], nextLook: HollowLook | null) {
      markers = next
      look = nextLook
      update?.()
    },
    detach: () => series.detachPrimitive(primitive),
  }
}
