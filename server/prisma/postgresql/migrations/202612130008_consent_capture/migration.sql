CREATE TABLE "ConsultationCapture" (
  "appointmentId" TEXT PRIMARY KEY REFERENCES "Appointment"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "patientAllows" BOOLEAN NOT NULL DEFAULT false, "doctorAllows" BOOLEAN NOT NULL DEFAULT false,
  "revision" INTEGER NOT NULL DEFAULT 0, "updatedAt" TIMESTAMPTZ(3) NOT NULL
);
CREATE TABLE "CaptureSegment" (
  "id" TEXT PRIMARY KEY,
  "appointmentId" TEXT NOT NULL REFERENCES "ConsultationCapture"("appointmentId") ON DELETE CASCADE ON UPDATE CASCADE,
  "speakerId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "speakerRole" TEXT NOT NULL, "clientId" TEXT NOT NULL, "revision" INTEGER NOT NULL,
  "rawKey" TEXT, "mime" TEXT NOT NULL, "state" TEXT NOT NULL DEFAULT 'PENDING', "provider" TEXT,
  "transcript" TEXT, "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "CaptureSegment_appointmentId_speakerId_clientId_key" ON "CaptureSegment"("appointmentId","speakerId","clientId");
CREATE INDEX "CaptureSegment_appointmentId_state_createdAt_idx" ON "CaptureSegment"("appointmentId","state","createdAt");
