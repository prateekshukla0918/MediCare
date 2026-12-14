BEGIN;
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE "DoctorProfile" ADD COLUMN "timeZone" TEXT NOT NULL DEFAULT 'UTC';
ALTER TABLE "Appointment" ADD COLUMN "blockedUntil" TIMESTAMPTZ(3);
ALTER TABLE "Appointment" ADD CONSTRAINT "appointment_valid_interval"
  CHECK ("endTime" > "dateTime" AND COALESCE("blockedUntil", "endTime") >= "endTime");
ALTER TABLE "Appointment" ADD CONSTRAINT "appointment_doctor_active_exclusion"
  EXCLUDE USING gist (
    "doctorId" WITH =,
    tstzrange("dateTime", COALESCE("blockedUntil", "endTime"), '[)') WITH &&
  ) WHERE ("status" IN ('PENDING', 'CONFIRMED', 'IN_PROGRESS'));
COMMIT;
