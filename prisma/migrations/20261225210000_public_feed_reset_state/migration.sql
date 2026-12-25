CREATE TABLE IF NOT EXISTS "PublicFeedState" (
    "id" TEXT NOT NULL DEFAULT 'main',
    "resetAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PublicFeedState_pkey" PRIMARY KEY ("id")
);

INSERT INTO "PublicFeedState" ("id", "resetAt", "updatedAt")
VALUES ('main', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;
