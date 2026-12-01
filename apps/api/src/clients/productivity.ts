import type { Config } from '../env.js'
import { createOAuthStates } from '../lib/oauth-state.js'
import type { ProductivityPorts } from '../ports/productivity.js'
import { createGoogleCalendar } from './google.js'
import { createLabelsStore, LABELS_SEED_FILE } from './m365-labels-store.js'
import { createM365 } from './m365.js'
import { createTokenStore } from './oauth-token-store.js'
import { createTickTick } from './ticktick.js'

/** The real adapters of the productivity group; one token file under `DATA_DIR` holds both OAuth grants. */
export function createProductivityPorts(config: Config): ProductivityPorts {
  const tokenStore = createTokenStore(config.DATA_DIR)
  return {
    googleCalendar: createGoogleCalendar({ config, tokenStore }),
    m365: createM365({ config, tokenStore }),
    m365Labels: createLabelsStore(config.DATA_DIR, LABELS_SEED_FILE),
    ticktick: createTickTick({ config }),
    oauthStates: createOAuthStates(),
  }
}
