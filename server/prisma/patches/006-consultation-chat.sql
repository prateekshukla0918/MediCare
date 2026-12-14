CREATE TABLE "ConsultationMessage" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "appointmentId" TEXT NOT NULL REFERENCES "Appointment"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "senderId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "clientId" TEXT NOT NULL, "senderName" TEXT NOT NULL, "senderRole" TEXT NOT NULL, "text" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "ConsultationMessage_appointmentId_senderId_clientId_key" ON "ConsultationMessage" ("appointmentId","senderId","clientId");
CREATE INDEX "ConsultationMessage_appointmentId_id_idx" ON "ConsultationMessage" ("appointmentId","id");
