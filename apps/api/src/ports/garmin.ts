import type { Cron } from 'croner'

// Mirrors the columns we upsert into daily_metrics. All optional — a day's call can fail or
// come back empty, and the upsert only overwrites with non-null values.
export type DailyMetric = {
  date: string
  steps?: number | null
  distance_m?: number | null
  total_kcal?: number | null
  active_kcal?: number | null
  floors_ascended?: number | null
  moderate_intensity_min?: number | null
  vigorous_intensity_min?: number | null
  resting_hr?: number | null
  max_hr?: number | null
  min_hr?: number | null
  hrv_last_night_avg?: number | null
  hrv_last_night_5min_high?: number | null
  hrv_weekly_avg?: number | null
  hrv_status?: string | null
  sleep_score?: number | null
  sleep_duration_sec?: number | null
  deep_sleep_sec?: number | null
  light_sleep_sec?: number | null
  rem_sleep_sec?: number | null
  awake_sleep_sec?: number | null
  avg_sleep_stress?: number | null
  avg_sleep_hr?: number | null
  avg_sleep_respiration?: number | null
  avg_stress?: number | null
  max_stress?: number | null
  bb_highest?: number | null
  bb_lowest?: number | null
  bb_charged?: number | null
  bb_drained?: number | null
  avg_waking_respiration?: number | null
  avg_spo2?: number | null
  lowest_spo2?: number | null
  vo2_max?: number | null
}

export type ActivityRecord = {
  activity_id: number
  date: string
  start_time_local: string
  type_key: string
  activity_name?: string | null
  duration_sec?: number | null
  distance_m?: number | null
  calories?: number | null
  avg_hr?: number | null
  max_hr?: number | null
  aerobic_te?: number | null
  anaerobic_te?: number | null
  training_effect_label?: string | null
  training_load?: number | null
  moderate_intensity_min?: number | null
  vigorous_intensity_min?: number | null
  hr_zone_1_sec?: number | null
  hr_zone_2_sec?: number | null
  hr_zone_3_sec?: number | null
  hr_zone_4_sec?: number | null
  hr_zone_5_sec?: number | null
  bb_delta?: number | null
  steps?: number | null
  vo2_max?: number | null
}

/** What the sync asks of Garmin Connect: one call per kind of record, over an inclusive YYYY-MM-DD window. */
export type GarminSource = {
  /** Daily metrics, one day at a time (rate limits are unpublished). */
  dailyMetrics(opts: {
    from: string
    to: string
    /** Called when one of a day's endpoint calls failed, so its row is missing those fields. */
    onCallFailed?: (date: string) => void
    /** Called when not one call of the window succeeded: Garmin is down for these endpoints. */
    onOutage?: (failedCalls: number) => void
  }): Promise<DailyMetric[]>
  /** Activities, paged until a short page. */
  activities(opts: { from: string; to: string }): Promise<ActivityRecord[]>
}

export type GarminSyncResult = {
  errors: number
  message: string
  daysSynced: number
  activitiesSynced: number
}

/** The one sync of the process: the cron job and `POST /daily-metrics/refresh` share its single-flight guard. */
export type GarminSync = {
  /** Starts a sync in the background unless one is running; true while one runs. False where syncing is off. */
  refresh(): boolean
  run(reason: string): Promise<GarminSyncResult>
  /** Schedules the 6-hourly job; nothing without an API key. */
  registerCron(): Cron[]
}

export type GarminHealthPorts = {
  garmin: GarminSource
  garminSync: GarminSync
}
