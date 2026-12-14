BEGIN;
CREATE TABLE "WaitlistEntry" (
  "id" TEXT PRIMARY KEY, "patientId" TEXT NOT NULL REFERENCES "PatientProfile" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "doctorId" TEXT NOT NULL REFERENCES "DoctorProfile" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "earliest" TIMESTAMPTZ(3) NOT NULL, "latest" TIMESTAMPTZ(3) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING', "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "WaitlistEntry_patientId_doctorId_key" ON "WaitlistEntry" ("patientId", "doctorId");
CREATE INDEX "WaitlistEntry_doctorId_status_createdAt_idx" ON "WaitlistEntry" ("doctorId", "status", "createdAt");
CREATE TABLE "WaitlistOffer" (
  "id" TEXT PRIMARY KEY, "entryId" TEXT NOT NULL REFERENCES "WaitlistEntry" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "appointmentId" TEXT NOT NULL REFERENCES "Appointment" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL, "status" TEXT NOT NULL DEFAULT 'OPEN'
);
CREATE UNIQUE INDEX "WaitlistOffer_appointmentId_key" ON "WaitlistOffer" ("appointmentId");
CREATE INDEX "WaitlistOffer_entryId_status_idx" ON "WaitlistOffer" ("entryId", "status");
ALTER TABLE "Appointment" DROP CONSTRAINT "appointment_doctor_active_exclusion";
ALTER TABLE "Appointment" ADD CONSTRAINT "appointment_doctor_active_exclusion"
  EXCLUDE USING gist (
    "doctorId" WITH =,
    tstzrange("dateTime", COALESCE("blockedUntil", "endTime"), '[)') WITH &&
  ) WHERE ("status" IN ('PENDING', 'CONFIRMED', 'IN_PROGRESS', 'HELD'));
COMMIT;
