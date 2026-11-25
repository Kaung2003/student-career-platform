-- The app is student-only now: company accounts, their companies and their activity are removed.
-- Company users are deleted first (their rows cascade), so no row still uses the EMPLOYER role.
DELETE FROM "User" WHERE "role" = 'EMPLOYER';
-- AlterEnum
BEGIN;
CREATE TYPE "Role_new" AS ENUM ('STUDENT', 'ADMIN');
ALTER TABLE "User" ALTER COLUMN "role" DROP DEFAULT;
ALTER TABLE "User" ALTER COLUMN "role" TYPE "Role_new" USING ("role"::text::"Role_new");
ALTER TYPE "Role" RENAME TO "Role_old";
ALTER TYPE "Role_new" RENAME TO "Role";
DROP TYPE "Role_old";
ALTER TABLE "User" ALTER COLUMN "role" SET DEFAULT 'STUDENT';
COMMIT;

-- DropForeignKey
ALTER TABLE "Company" DROP CONSTRAINT "Company_userId_fkey";

-- DropForeignKey
ALTER TABLE "CompanyActivity" DROP CONSTRAINT "CompanyActivity_companyId_fkey";

-- DropForeignKey
ALTER TABLE "CompanyActivity" DROP CONSTRAINT "CompanyActivity_profileId_fkey";

-- DropIndex
DROP INDEX "StudentProfile_companyVisibleSince_idx";

-- AlterTable
ALTER TABLE "StudentProfile" DROP COLUMN "companyVisibleSince";

-- DropTable
DROP TABLE "Company";

-- DropTable
DROP TABLE "CompanyActivity";

-- DropEnum
DROP TYPE "CompanyStatus";

-- DropEnum
DROP TYPE "CompanyActivityType";

