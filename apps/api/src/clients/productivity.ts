import type { Config } from '../env.js'
import type { ProductivityPorts } from '../ports/productivity.js'
import { createGoogleCalendar } from './google-calendar.js'
import { createLabelsStore, LABELS_SEED_FILE } from './m365-labels-store.js'
import { createM365 } from './m365.js'
import { createTokenStore } from './oauth-token-store.js'
import { createTickTick } from './ticktick.js'

/** The real adapters of the productivity group; the token file under `DATA_DIR` holds the M365 grant. */
export function createProductivityPorts(config: Config): ProductivityPorts {
  const tokenStore = createTokenStore(config.DATA_DIR)
  return {
    googleCalendar: createGoogleCalendar({ config }),
    m365: createM365({ config, tokenStore }),
    m365Labels: createLabelsStore(config.DATA_DIR, LABELS_SEED_FILE),
    ticktick: createTickTick({ config }),
  }
}
