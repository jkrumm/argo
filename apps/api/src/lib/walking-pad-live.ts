import type { LiveSnapshot, LiveSnapshotStore } from '../ports/walking-pad.js'

/** The production live-snapshot store: one slot in the process's memory. */
export function createLiveSnapshotStore(): LiveSnapshotStore {
  let snapshot: LiveSnapshot | null = null
  return {
    get: () => snapshot,
    set: (next) => {
      snapshot = next
    },
    clear: () => {
      snapshot = null
    },
  }
}
