import { DatabaseSync } from 'node:sqlite';
import { realpathSync, statSync } from 'node:fs';
import { Prisma, PrismaClient } from '@prisma/client';

const order = [
  'User', 'PatientProfile', 'DoctorProfile', 'DoctorAvailability', 'Appointment',
  'Consultation', 'Prescription', 'PrescriptionItem', 'MedicalRecord', 'FollowUp',
  'Notification', 'AuditLog', 'BookingRequest', 'OutboxEvent', 'ProcessedEvent', 'WaitlistEntry', 'WaitlistOffer', 'ConsultationMessage', 'ConsultationCapture', 'CaptureSegment', 'SoapDraft', 'SignedClinicalNote',
];

function parseInstant(value) {
  if (typeof value === 'number' || typeof value === 'bigint') return new Date(Number(value));
  if (typeof value !== 'string') throw new Error('Unsupported SQLite timestamp');
  const normalized = value.replace(' ', 'T');
  return new Date(/(Z|[+-]\d\d:\d\d)$/i.test(normalized) ? normalized : `${normalized}Z`);
}

function convert(row, fields) {
  return Object.fromEntries(fields.map(({ name, type }) => {
    const value = row[name];
    if (value === undefined && name === 'timeZone') return [name, 'UTC'];
    if (value === undefined && name === 'version') return [name, 0];
    if (value === undefined && name === 'blockedUntil') return [name, null];
    if (value === undefined) throw new Error(`Snapshot lacks required column ${name}`);
    if (value === null) return [name, null];
    if (type === 'DateTime') {
      const instant = parseInstant(value);
      if (!Number.isFinite(instant.getTime())) throw new Error(`Invalid timestamp in ${name}`);
      return [name, instant];
    }
    if (type === 'Boolean') {
      if (value !== 0 && value !== 1) throw new Error(`Invalid Boolean in ${name}`);
      return [name, value === 1];
    }
    if (type === 'Decimal') return [name, new Prisma.Decimal(value).toDecimalPlaces(2).toString()];
    return [name, value];
  }));
}

async function run() {
  const [flag, filename, ...extra] = process.argv.slice(2);
  const target = process.env.DATABASE_URL;
  if (flag !== '--from-snapshot' || !filename || extra.length || !/^postgres(?:ql)?:\/\//.test(target ?? '')) {
    throw new Error('Set DATABASE_URL to an empty PostgreSQL database and pass --from-snapshot PATH');
  }
  if (Prisma.dmmf.datamodel.models.find((model) => model.name === 'DoctorProfile')?.fields.find((field) => field.name === 'fee')?.type !== 'Decimal') {
    throw new Error('Generate the PostgreSQL Prisma Client before importing');
  }
  const sourcePath = realpathSync(filename);
  if (!statSync(sourcePath).isFile()) throw new Error('The snapshot must be a file');
  const source = new DatabaseSync(sourcePath, { readOnly: true });
  const db = new PrismaClient({ datasourceUrl: target });
  try {
    source.exec('BEGIN');
    if (source.prepare('PRAGMA foreign_key_check').get()) throw new Error('Snapshot contains invalid foreign keys');
    const counts = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        'LOCK TABLE "User","PatientProfile","DoctorProfile","DoctorAvailability","Appointment","Consultation","Prescription","PrescriptionItem","MedicalRecord","FollowUp","Notification","AuditLog","AuthSession","BookingRequest","OutboxEvent","ProcessedEvent","WaitlistEntry","WaitlistOffer","ConsultationMessage","ConsultationCapture","CaptureSegment","SoapDraft","SignedClinicalNote" IN SHARE ROW EXCLUSIVE MODE',
      );
      for (const table of [...order, 'AuthSession']) {
        const delegate = tx[table[0].toLowerCase() + table.slice(1)];
        if (await delegate.count()) throw new Error('PostgreSQL target is not empty');
      }

      const counts = {};
      for (const table of order) {
        if (['BookingRequest', 'OutboxEvent', 'ProcessedEvent', 'WaitlistEntry', 'WaitlistOffer', 'ConsultationMessage', 'ConsultationCapture', 'CaptureSegment', 'SoapDraft', 'SignedClinicalNote'].includes(table) &&
            !source.prepare("SELECT 1 FROM sqlite_master WHERE name = ? AND type = 'table'").get(table)) {
          counts[table] = 0;
          continue;
        }
        const fields = Prisma.dmmf.datamodel.models.find((model) => model.name === table).fields
          .filter((field) => field.kind === 'scalar' || field.kind === 'enum');
        const delegate = tx[table[0].toLowerCase() + table.slice(1)];
        const rows = source.prepare(`SELECT * FROM "${table}" ORDER BY "${({ ConsultationCapture: 'appointmentId', ProcessedEvent: 'eventId' })[table] ?? 'id'}"`).iterate();
        let pending = [];
        let count = 0;
        for (const row of rows) {
          const converted = convert(row, fields);
          if (table === 'OutboxEvent') converted.publishedAt = null;
          pending.push(converted);
          if (pending.length === 100) {
            count += (await delegate.createMany({ data: pending })).count;
            pending = [];
          }
        }
        if (pending.length) count += (await delegate.createMany({ data: pending })).count;
        const expected = source.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get().count;
        if (count !== expected || await delegate.count() !== expected) throw new Error(`Row count mismatch for ${table}`);
        counts[table] = count;
      }
      if (counts.ConsultationMessage) {
        await tx.$queryRawUnsafe(`SELECT setval(pg_get_serial_sequence('"ConsultationMessage"', 'id'), (SELECT MAX("id") FROM "ConsultationMessage"))`);
      }
      return counts;
    }, { timeout: 120_000 });
    console.log(JSON.stringify({ imported: counts, sessionsCopied: false }));
  } finally {
    source.close();
    await db.$disconnect();
  }
}

run().catch((error) => {
  // Prisma errors can include query parameters and records.
  console.error(error.code ? `Migration failed (${error.code})` :
    error.name === 'Error' ? error.message : 'Migration failed');
  process.exitCode = 1;
});
