import { createPersistedState } from 'basalt-ui/state'

/**
 * The privacy screen: one switch that blurs every money figure in Argo. It is for a screen someone
 * else can see, not a security control (the text stays in the page). Off by default; the choice
 * survives a reload (`basalt:blur-amounts`).
 *
 * Money reaches the page as a string from the formatters (`eur`, `eurDe`, …) and lands in basalt
 * components that take strings (a stat strip's value, a chart's axis and tooltip, a table cell), so
 * no component can wrap every figure. While the switch is on, the figures are found instead: any
 * element whose text holds a currency sign next to a digit is marked `data-amount`, and the style
 * sheet blurs what is marked.
 */
export const useBlurAmounts = createPersistedState<boolean>({
  key: 'blur-amounts',
  version: 1,
  initial: false,
})

/** The attribute that marks the element holding a figure; the style sheet reads it. */
export const AMOUNT_ATTR = 'data-amount'
/** The attribute on `<html>` while the screen is up. */
export const BLUR_ATTR = 'data-blur-amounts'
/** Dispatched on `window` by the command: the switch's state lives in React, the command registry is outside it. */
export const TOGGLE_EVENT = 'argo:toggle-blur-amounts'

const CURRENCY = /[€$£]|\b(?:EUR|USD)\b/
const DIGIT = /\d/

/** A currency sign and a digit: `1.150 €`, `+€1,200`, `12K €`, `$42.10`. A bare percentage is no money. */
export const isMoneyText = (text: string): boolean => DIGIT.test(text) && CURRENCY.test(text)

/** Where the mark goes: the element holding the text; an SVG `tspan` is no filter target, its `text` is. */
function holder(node: Text): Element | null {
  const parent = node.parentElement
  if (parent === null) return null
  return parent.closest('text') ?? parent
}

/** Marks every figure at or under `root`. */
export function markAmounts(root: Node): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (!(node instanceof Text) || !isMoneyText(node.data)) continue
    holder(node)?.setAttribute(AMOUNT_ATTR, '')
  }
}

/** Drops the mark of an element whose text no longer holds a figure (the tooltip moved to a month). */
function refreshMark(element: Element): void {
  if (element.hasAttribute(AMOUNT_ATTR) && !isMoneyText(element.textContent ?? '')) {
    element.removeAttribute(AMOUNT_ATTR)
  }
}

/** Removes every mark. */
export function clearAmounts(root: ParentNode): void {
  for (const element of root.querySelectorAll(`[${AMOUNT_ATTR}]`))
    element.removeAttribute(AMOUNT_ATTR)
}

/**
 * Keeps the marks current while the screen is up: one pass now, then every change to the page,
 * batched to the next frame. Returns what stops it.
 */
export function watchAmounts(root: HTMLElement): () => void {
  const pending = new Set<Node>()
  let frame = 0
  const flush = () => {
    frame = 0
    for (const node of pending) {
      if (!node.isConnected) continue
      if (node instanceof Element) refreshMark(node)
      markAmounts(node)
    }
    pending.clear()
  }
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'characterData') {
        const parent = record.target.parentElement
        if (parent !== null) pending.add(parent)
      } else {
        pending.add(record.target)
      }
    }
    if (frame === 0) frame = requestAnimationFrame(flush)
  })
  markAmounts(root)
  observer.observe(root, { childList: true, characterData: true, subtree: true })
  return () => {
    observer.disconnect()
    cancelAnimationFrame(frame)
    clearAmounts(root)
  }
}
