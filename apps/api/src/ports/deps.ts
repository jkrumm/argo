import type { Db } from '../db/index.js'
import type { Config } from '../env.js'
import type { AstroPorts } from './astro.js'
import type { MailPorts } from './mail.js'
import type { ProductivityPorts } from './productivity.js'
import type { Health } from 'basalt-server/lifecycle'
import type { log } from '../telemetry.js'
import type { GarminHealthPorts } from './garmin.js'
import type { OpsPorts } from './ops.js'
import type { ReadingPorts } from './reading.js'
import type { RelaysPorts } from './relays.js'
import type { WalkingPadPorts } from './walking-pad.js'
import type { StrengthPorts } from './strength.js'
import type { UsagePorts } from './usage.js'

export type Clock = () => Date

export type Logger = Pick<typeof log, 'debug' | 'info' | 'warn' | 'error'>

/** What every group shares. */
export type CoreDeps = {
  config: Config
  db: Db
  clock: Clock
  log: Logger
  /** What `/health` answers: the lifecycle's, in memory. */
  health: Pick<Health, 'response'>
}

/** Everything `createApp` takes. A group adds its ports: `CoreDeps & StrengthPorts & …` (apps/api/AGENTS.md). */
export type AppDeps = CoreDeps &
  AstroPorts &
  OpsPorts &
  ReadingPorts &
  RelaysPorts &
  GarminHealthPorts &
  WalkingPadPorts &
  ProductivityPorts &
  MailPorts &
  StrengthPorts &
  UsagePorts
