-- TER-1250 (spec 2026-12-09-support-dashboard-design.md): an approver's decision on a support ticket.
-- Additive only: nullable columns, so the release still serving during the blue/green switch ignores them.

-- AlterTable
ALTER TABLE "support_tickets" ADD COLUMN "decision" TEXT,
ADD COLUMN "decided_by" TEXT,
ADD COLUMN "decided_at" TIMESTAMP(3),
ADD COLUMN "refusal_reason" TEXT;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
