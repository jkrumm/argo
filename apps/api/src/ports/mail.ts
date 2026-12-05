import type { MailCleanup, MailCore } from '../clients/mail-core.js'

/** The mail group: topics and the triage digest, and the owner's cleanup, at the mail core (`docs/api/mail.md`). */
export type MailPorts = { mail: MailCore; mailCleanup: MailCleanup }
