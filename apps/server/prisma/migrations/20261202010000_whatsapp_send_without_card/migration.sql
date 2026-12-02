-- TER-1228: the person's standing "send without a card" for send_whatsapp, apart for their own number and
-- for groups/contacts. New columns with a default only: the release still serving during the switch never reads them.

-- AlterTable
ALTER TABLE "whatsapp_settings" ADD COLUMN "send_own_without_card" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "send_others_without_card" BOOLEAN NOT NULL DEFAULT false;
