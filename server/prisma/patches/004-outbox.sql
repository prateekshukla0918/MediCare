BEGIN;
CREATE TABLE "OutboxEvent" (
  "id" TEXT PRIMARY KEY, "kind" TEXT NOT NULL, "resourceId" TEXT NOT NULL,
  "revision" INTEGER, "dueAt" DATETIME NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "publishedAt" DATETIME
);
CREATE INDEX "OutboxEvent_publishedAt_createdAt_idx" ON "OutboxEvent" ("publishedAt", "createdAt");
CREATE TABLE "ProcessedEvent" (
  "eventId" TEXT PRIMARY KEY REFERENCES "OutboxEvent" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "processedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
COMMIT;
