-- TER-1215: the person's own hourly quotas of the open model (flag chat_open_permissions). A new table the
-- previous release never reads, so the migration is backward compatible.
CREATE TABLE "chat_open_quotas" (
  "user_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "per_hour" INTEGER NOT NULL,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "chat_open_quotas_pkey" PRIMARY KEY ("user_id", "kind")
);

ALTER TABLE "chat_open_quotas" ADD CONSTRAINT "chat_open_quotas_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
