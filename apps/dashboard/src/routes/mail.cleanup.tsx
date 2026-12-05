import { createFileRoute } from '@tanstack/react-router'
import { CleanupPage } from '../features/mail/cleanup-page'

export const Route = createFileRoute('/mail/cleanup')({ component: CleanupPage })
