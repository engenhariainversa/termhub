-- TER-1247 (spec 2026-12-07-organizations-design.md): organizations as a layer over the per-owner scope.
-- Additive only: new tables, nullable columns and a default, so the release still serving during the
-- blue/green switch never reads or misses any of it.

-- CreateEnum
CREATE TYPE "OrganizationRole" AS ENUM ('admin', 'approver', 'collaborator');

-- CreateTable
CREATE TABLE "organizations" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "domains" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organization_members" (
    "organization_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "role" "OrganizationRole" NOT NULL,
    "invited_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organization_members_pkey" PRIMARY KEY ("organization_id","user_id")
);

-- AlterTable
ALTER TABLE "projects" ADD COLUMN "organization_id" TEXT,
ADD COLUMN "support_enabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "integrations" ADD COLUMN "organization_id" TEXT;

-- AlterTable
ALTER TABLE "ai_accounts" ADD COLUMN "exclusive_organization_id" TEXT;

-- CreateIndex
CREATE INDEX "organization_members_user_id_idx" ON "organization_members"("user_id");

-- CreateIndex
CREATE INDEX "projects_organization_id_idx" ON "projects"("organization_id");

-- CreateIndex
CREATE INDEX "integrations_organization_id_idx" ON "integrations"("organization_id");

-- CreateIndex
CREATE INDEX "ai_accounts_exclusive_organization_id_idx" ON "ai_accounts"("exclusive_organization_id");

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integrations" ADD CONSTRAINT "integrations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_accounts" ADD CONSTRAINT "ai_accounts_exclusive_organization_id_fkey" FOREIGN KEY ("exclusive_organization_id") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_invited_by_fkey" FOREIGN KEY ("invited_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The instance role of a person who exists only because an organization invited them: no grant at all,
-- so they see nothing of the main app; what they reach goes through their membership (orgs/scope.ts).
INSERT INTO "roles" ("id", "name", "label", "description", "is_system", "is_admin", "created_at", "updated_at")
SELECT 'role_org_member', 'ORG_MEMBER', 'Membro de organização',
       'Quem entrou só por convite de uma organização: sem acesso ao app principal, só ao que a organização libera.',
       true, false, now(), now()
WHERE NOT EXISTS (SELECT 1 FROM "roles" WHERE "name" = 'ORG_MEMBER');
