-- TER-1333: when a card entered its current column, so the worktree collector acts as soon as a card goes to an
-- "aguardando" column (Esperando validação), as `done_at` already tells it for done. Nullable and stamped by a
-- trigger: the previous release keeps moving cards during a blue/green switch, and its writes are stamped too.
ALTER TABLE "tasks" ADD COLUMN "column_since" TIMESTAMP(3);

-- Best effort for cards already in a column: their last write.
UPDATE "tasks" SET "column_since" = "updated_at" WHERE "column_id" IS NOT NULL;

CREATE FUNCTION "tasks_track_column_since"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."column_id" IS NULL THEN
    NEW."column_since" := NULL;
  ELSIF TG_OP = 'INSERT' OR NEW."column_id" IS DISTINCT FROM OLD."column_id" THEN
    NEW."column_since" := now();
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "tasks_track_column_since" BEFORE INSERT OR UPDATE OF "column_id" ON "tasks"
  FOR EACH ROW EXECUTE FUNCTION "tasks_track_column_since"();
