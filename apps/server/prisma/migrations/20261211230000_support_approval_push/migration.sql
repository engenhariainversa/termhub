-- TER-1306: push to an organization's admins and approvers when a support ticket enters "Aguardando aprovação".
-- Additive only: a nullable column and a new table, so the release still serving during the blue/green switch
-- ignores them.

-- AlterTable
ALTER TABLE "support_tickets" ADD COLUMN "approval_notified_at" TIMESTAMP(3);

-- Tickets already awaiting approval (or decided) when this ships are not pushed: the approvers have already seen them.
UPDATE "support_tickets" SET "approval_notified_at" = CURRENT_TIMESTAMP WHERE "triage_action" = 'pr';

-- CreateTable
CREATE TABLE "support_approval_pushes" (
    "id" TEXT NOT NULL,
    "ticket_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMP(3),

    CONSTRAINT "support_approval_pushes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "support_approval_pushes_ticket_id_user_id_key" ON "support_approval_pushes"("ticket_id", "user_id");

-- CreateIndex
CREATE INDEX "support_approval_pushes_status_user_id_idx" ON "support_approval_pushes"("status", "user_id");

-- CreateIndex
CREATE INDEX "support_approval_pushes_user_id_sent_at_idx" ON "support_approval_pushes"("user_id", "sent_at");

-- AddForeignKey
ALTER TABLE "support_approval_pushes" ADD CONSTRAINT "support_approval_pushes_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_approval_pushes" ADD CONSTRAINT "support_approval_pushes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
