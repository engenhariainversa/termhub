-- TER-1249 (spec 2026-12-09-support-ticket-pipeline-design.md): the triage of support tickets.
-- Additive only: nullable columns, so the release still serving during the blue/green switch ignores them.

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN "support_rules" JSONB;

-- AlterTable
ALTER TABLE "support_tickets" ADD COLUMN "severity_reason" TEXT,
ADD COLUMN "triage_source" TEXT,
ADD COLUMN "triage_action" TEXT,
ADD COLUMN "triaged_at" TIMESTAMP(3);

-- CreateIndex: the retry sweep reads untriaged tickets by age
CREATE INDEX "support_tickets_triaged_at_created_at_idx" ON "support_tickets"("triaged_at", "created_at");
