import type {
  IChartApi,
  ISeriesApi,
  ISeriesPrimitive,
  Logical,
  SeriesType,
  Time,
} from 'lightweight-charts'

/**
 * The next execution of a savings plan: a dashed vertical line right of the newest bar, labelled with its day. No bar is
 * invented for it: it is placed by a bar slot past the last one (`logical`), so it moves with the chart's zoom and scroll.
 */

export type NextExecutionLine = { logical: number; label: string }

export type NextExecutionLook = { color: string; halo: string; font: string }

/** What a pane renderer's target offers; the package that types it is the library's own dependency. */
type MediaTarget = {
  useMediaCoordinateSpace<T>(
    f: (scope: {
      context: CanvasRenderingContext2D
      mediaSize: { width: number; height: number }
    }) => T,
  ): T
}

export function createNextExecutionLine(series: ISeriesApi<SeriesType>) {
  let line: NextExecutionLine | null = null
  let look: NextExecutionLook | null = null
  let chart: Pick<IChartApi, 'timeScale'> | null = null
  let update: (() => void) | null = null

  const view = {
    zOrder: () => 'top' as const,
    renderer: () => ({
      draw(target: MediaTarget) {
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
          if (line === null || look === null) return
          const x = chart?.timeScale().logicalToCoordinate(line.logical as Logical) ?? null
          if (x === null || x < 0 || x > mediaSize.width) return
          ctx.beginPath()
          ctx.setLineDash([5, 4])
          ctx.lineWidth = 1.5
          ctx.strokeStyle = look.color
          ctx.moveTo(x, 0)
          ctx.lineTo(x, mediaSize.height)
          ctx.stroke()
          ctx.setLineDash([])
          // Left of the line: it sits at the right edge, and the price axis starts there.
          ctx.font = look.font
          ctx.textAlign = 'right'
          ctx.textBaseline = 'bottom'
          ctx.lineJoin = 'round'
          ctx.lineWidth = 3
          ctx.strokeStyle = look.halo
          ctx.strokeText(line.label, x - 5, mediaSize.height - 4)
          ctx.fillStyle = look.color
          ctx.fillText(line.label, x - 5, mediaSize.height - 4)
          ctx.textAlign = 'start'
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
  }
  series.attachPrimitive(primitive)

  return {
    set(next: NextExecutionLine | null, nextLook: NextExecutionLook | null) {
      line = next
      look = nextLook
      update?.()
    },
    detach: () => series.detachPrimitive(primitive),
  }
}
