-- PJ PDF/images sur les commentaires discussion gift
ALTER TABLE "commentaires_gift"
  ADD COLUMN IF NOT EXISTS "attachmentUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "attachmentName" TEXT;
