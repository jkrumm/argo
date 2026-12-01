-- Agent observation and Warden tables: their routes are gone and nothing reads or writes them (restored-and-compared dump in ~/.argo/backups on the mini).
DROP TABLE "argo"."agent_narratives" CASCADE;--> statement-breakpoint
DROP TABLE "argo"."agent_overview_snapshots" CASCADE;--> statement-breakpoint
DROP TABLE "argo"."agent_review_stats_snapshots" CASCADE;--> statement-breakpoint
DROP TABLE "argo"."warden_actions" CASCADE;--> statement-breakpoint
DROP TABLE "argo"."warden_snapshots" CASCADE;