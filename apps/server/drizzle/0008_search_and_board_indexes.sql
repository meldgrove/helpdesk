-- Ships with PostgreSQL. A trusted extension: it needs no more rights than the migrations do.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
-- People can read while the indexes are built; changes wait. Without this lock, a reply that
-- holds its ticket and waits for the messages would block the DROP INDEX below for good.
LOCK TABLE "tickets" IN EXCLUSIVE MODE;--> statement-breakpoint
CREATE INDEX "idx_ticket_messages_body_search" ON "ticket_messages" USING gin ("body" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "idx_tickets_status_closed" ON "tickets" USING btree ("status","closed_at");--> statement-breakpoint
CREATE INDEX "idx_tickets_title_search" ON "tickets" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "idx_tickets_answers_search" ON "tickets" USING gin (("answers"::text) gin_trgm_ops);--> statement-breakpoint
-- Last, because it also stops reads of the tickets until the migration ends.
DROP INDEX "idx_tickets_status";
