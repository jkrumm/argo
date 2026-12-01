import type { CalendarEventItem } from '../clients/google.js'
import type {
  CalendarEvent,
  Channel,
  ChatMessage,
  ChatSummary,
  SeedTokens,
  Team,
} from '../clients/m365.js'
import type { Task } from '../generated/ticktick/types.gen'

/** The Google grant is gone or was never made: only a new consent at /oauth/google/init fixes it. */
export class GoogleReauthRequired extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GoogleReauthRequired'
  }
}

/** An upstream failure with the HTTP-style status it carried; routes map `.status`, never the message text. */
export class M365UpstreamError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'M365UpstreamError'
    this.status = status
  }
}

/** Google's consent and Calendar APIs, with the grant kept by the adapter. */
export type GoogleCalendar = {
  /** The consent URL for a pending `state`. */
  authUrl(state: string): string
  /** Trades the consent's code for tokens and keeps them; throws unless the account is on the allowlist. */
  exchangeCode(code: string): Promise<void>
  /** Events of every personal calendar in `[from, from + days)`, ascending; throws `GoogleReauthRequired` when the grant is gone. */
  listEvents(days?: number, from?: Date): Promise<CalendarEventItem[]>
}

/** The IU Microsoft 365 surface (Graph through an MCP server); a failed Graph call throws, `M365UpstreamError` when it carried a status. */
export type M365 = {
  seedTokens(tokens: SeedTokens): Promise<void>
  listUpcomingCalendarEvents(days: number, from?: Date): Promise<CalendarEvent[]>
  listJoinedTeams(): Promise<Team[]>
  listTeamChannels(teamId: string): Promise<Channel[]>
  listChats(opts?: { top?: number }): Promise<ChatSummary[]>
  listChatMessages(opts: {
    chatId: string
    top?: number
    includeSystem?: boolean
  }): Promise<ChatMessage[]>
  listChannelMessages(opts: {
    teamId: string
    channelId: string
    top?: number
    includeSystem?: boolean
  }): Promise<ChatMessage[]>
}

export type LabelKind = 'chat' | 'channel'

export interface LabelRecord {
  sourceId: string
  kind: LabelKind
  label: string
  displayName: string | null
  notes: string | null
  updatedAt: string
}

/** The user's tags on Teams chats and channels. */
export type LabelsStore = {
  /** Newest update first; `label` keeps an exact match. */
  listLabels(filter?: { label?: string }): LabelRecord[]
  upsertLabel(input: {
    sourceId: string
    kind: LabelKind
    label: string
    displayName: string | null
    notes: string | null
  }): Promise<LabelRecord>
  /** False when the source had no label. */
  deleteLabel(sourceId: string): Promise<boolean>
  /** The number of records moved to `to`. */
  renameTag(from: string, to: string): Promise<number>
  /** The number of records dropped. */
  deleteTag(tag: string): Promise<number>
}

/** What the SDK answers: a body or an error, and the upstream response that carried it. */
export type TickTickAnswer = { data?: unknown; error?: unknown; response?: Response | undefined }

/** TickTick's open API; a call answers TickTick's own status, it throws only when the network fails. */
export type TickTick = {
  getProjects(): Promise<TickTickAnswer>
  getProjectData(projectId: string): Promise<TickTickAnswer>
  createTask(body: Task): Promise<TickTickAnswer>
  updateTask(taskId: string, body: Task): Promise<Response>
  completeTask(projectId: string, taskId: string): Promise<TickTickAnswer>
  deleteTask(projectId: string, taskId: string): Promise<TickTickAnswer>
}

/** Pending Google consent flows: single-use `state` values (lib/oauth-state.ts). */
export type OAuthStates = {
  issue(): string
  /** True once per issued, unexpired value. */
  consume(state: string | undefined): boolean
}

export type ProductivityPorts = {
  googleCalendar: GoogleCalendar
  m365: M365
  m365Labels: LabelsStore
  ticktick: TickTick
  oauthStates: OAuthStates
}
