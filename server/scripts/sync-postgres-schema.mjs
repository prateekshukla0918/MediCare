import { readFileSync, writeFileSync } from 'node:fs';

const sqlite = new URL('../prisma/schema.prisma', import.meta.url);
const destination = new URL('../prisma/postgresql/schema.prisma', import.meta.url);
const schema = readFileSync(sqlite, 'utf8')
  .replace('provider = "sqlite"', 'provider = "postgresql"')
  .replace(/^(\s+\w+\s+DateTime\??[^\n]*?)(\s*\/\/[^\n]*)?$/gm, (_, line, comment) => `${line.trimEnd()} @db.Timestamptz(3)${comment ?? ''}`)
  .replace(/^(\s+fee\s+)Float(\s+@default\(50\))/m, '$1Decimal$2 @db.Decimal(12, 2)')
  .replace(/(model Appointment \{[^}]*)(\n})/, '$1\n\n  @@index([doctorId, dateTime])\n  @@index([patientId, dateTime])\n  @@index([dateTime])\n  @@index([createdAt])$2')
  .replace(/(model User \{[^}]*)(\n})/, '$1\n\n  @@index([createdAt])$2')
  .replace(/(model Notification \{[^}]*)(\n})/, '$1\n\n  @@index([userId, isRead, createdAt])$2');
const output = '// Generated from ../schema.prisma by scripts/sync-postgres-schema.mjs.\n' + schema;
if (process.argv.includes('--check')) {
  if (readFileSync(destination, 'utf8') !== output) throw new Error('PostgreSQL schema is out of sync');
} else {
  writeFileSync(destination, output);
}
