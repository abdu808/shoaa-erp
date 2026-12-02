-- AlterTable
ALTER TABLE "Counter" ADD COLUMN "oosCount" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN "oosReason" TEXT;
