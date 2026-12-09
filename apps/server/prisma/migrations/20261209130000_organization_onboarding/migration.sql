-- TER-1269: the guided onboarding of an organization keeps which steps its admins skipped and when the
-- governance step was reviewed. A nullable column only: the release still serving during the switch never
-- reads it, and null means "nothing skipped yet".
ALTER TABLE "organizations" ADD COLUMN "onboarding" JSONB;
