-- Students choose who can see their portfolio. Additive only: no rows or columns are removed.
-- Every existing profile gets UNLISTED through the column default (link still works,
-- but hidden from Discover and the sitemap). New profiles are UNLISTED too.
-- Rollback (loses only the chosen settings):
--   DROP INDEX "StudentProfile_visibility_updatedAt_idx";
--   ALTER TABLE "StudentProfile" DROP COLUMN "visibility";
--   DROP TYPE "ProfileVisibility";

-- CreateEnum
CREATE TYPE "ProfileVisibility" AS ENUM ('PUBLIC', 'UNLISTED', 'PRIVATE');

-- AlterTable
ALTER TABLE "StudentProfile" ADD COLUMN "visibility" "ProfileVisibility" NOT NULL DEFAULT 'UNLISTED';

-- CreateIndex
CREATE INDEX "StudentProfile_visibility_updatedAt_idx" ON "StudentProfile"("visibility", "updatedAt");
