CREATE TABLE "SoapDraft" (
  "id" TEXT PRIMARY KEY, "appointmentId" TEXT NOT NULL REFERENCES "Appointment"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "sourceRevision" INTEGER NOT NULL, "status" TEXT NOT NULL DEFAULT 'PENDING', "provider" TEXT NOT NULL,
  "content" TEXT, "sourceIds" TEXT, "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "SoapDraft_appointmentId_createdAt_idx" ON "SoapDraft"("appointmentId","createdAt");
CREATE TABLE "SignedClinicalNote" (
  "id" TEXT PRIMARY KEY, "appointmentId" TEXT NOT NULL REFERENCES "Appointment"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "draftId" TEXT NOT NULL REFERENCES "SoapDraft"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "signedBy" TEXT NOT NULL, "version" INTEGER NOT NULL, "content" TEXT NOT NULL,
  "signedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "SignedClinicalNote_draftId_key" ON "SignedClinicalNote"("draftId");
CREATE UNIQUE INDEX "SignedClinicalNote_appointmentId_version_key" ON "SignedClinicalNote"("appointmentId","version");
