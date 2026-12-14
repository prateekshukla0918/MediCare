BEGIN;
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE IF NOT EXISTS "MedicalMemoryChunk" (
  "patientId" TEXT NOT NULL REFERENCES "PatientProfile"("id") ON DELETE CASCADE,
  "sourceType" TEXT NOT NULL CHECK ("sourceType" IN ('RECORD','VISIT','PRESCRIPTION','SIGNED_NOTE')),
  "sourceId" TEXT NOT NULL,
  "part" INTEGER NOT NULL CHECK ("part" >= 0),
  "text" TEXT NOT NULL,
  "embedding" vector(384),
  "terms" tsvector GENERATED ALWAYS AS (to_tsvector('simple', "text")) STORED,
  PRIMARY KEY ("patientId","sourceType","sourceId","part")
);
CREATE INDEX IF NOT EXISTS "MedicalMemoryChunk_terms_idx" ON "MedicalMemoryChunk" USING gin ("terms");
COMMIT;
