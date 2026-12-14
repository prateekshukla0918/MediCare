BEGIN;
CREATE TABLE "OutboxEvent" (
  "id" TEXT PRIMARY KEY, "kind" TEXT NOT NULL, "resourceId" TEXT NOT NULL,
  "revision" INTEGER, "dueAt" TIMESTAMPTZ(3) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "publishedAt" TIMESTAMPTZ(3)
);
CREATE INDEX "OutboxEvent_publishedAt_createdAt_idx" ON "OutboxEvent" ("publishedAt", "createdAt");
CREATE TABLE "ProcessedEvent" (
  "eventId" TEXT PRIMARY KEY REFERENCES "OutboxEvent" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "processedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
COMMIT;
