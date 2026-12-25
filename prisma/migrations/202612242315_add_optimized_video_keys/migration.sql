ALTER TABLE "Video"
  ADD COLUMN IF NOT EXISTS "optimizedMediaUrl" TEXT;

ALTER TABLE "Video"
  ADD COLUMN IF NOT EXISTS "optimizedThumbnailUrl" TEXT;
