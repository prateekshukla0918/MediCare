BEGIN;
ALTER TABLE "Appointment" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;
CREATE TABLE "BookingRequest" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "userId" TEXT NOT NULL REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "key" TEXT NOT NULL,
  "digest" TEXT NOT NULL,
  "response" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "BookingRequest_userId_key_key" ON "BookingRequest" ("userId", "key");
CREATE INDEX "BookingRequest_createdAt_idx" ON "BookingRequest" ("createdAt");
COMMIT;
