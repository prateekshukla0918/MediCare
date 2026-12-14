import { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '../../prisma';

export const analyticsFilters = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
  specialization: z.string().max(100).optional(),
  consultationType: z.enum(['ALL', 'VIDEO', 'AUDIO', 'CLINIC']).optional(),
  status: z.enum(['ALL', 'PENDING', 'CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'NO_SHOW']).optional(),
});

export type Filters = z.infer<typeof analyticsFilters>;

const pg = /^postgres(?:ql)?:/.test(process.env.DATABASE_URL ?? '');
const now = () => new Date();
function calendarStart(days: number) {
  const start = now();
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - days + 1);
  return start;
}

function sqlInstant(column: Prisma.Sql) {
  return pg ? Prisma.sql`EXTRACT(EPOCH FROM ${column}) * 1000` :
    Prisma.sql`CASE WHEN typeof(${column}) = 'integer' THEN ${column} ELSE (julianday(${column}) - 2440587.5) * 86400000 END`;
}

function sqlDay(column: Prisma.Sql) {
  return pg ? Prisma.sql`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD')` :
    Prisma.sql`CASE WHEN typeof(${column}) = 'integer' THEN date(${column} / 1000, 'unixepoch') ELSE date(${column}) END`;
}

function dateBoundary(column: Prisma.Sql, date: Date, lower: boolean) {
  if (pg) return lower ? Prisma.sql`${column} >= ${date}` : Prisma.sql`${column} < ${date}`;
  const instant = sqlInstant(column);
  return lower ? Prisma.sql`${instant} >= ${date.getTime()}` : Prisma.sql`${instant} < ${date.getTime()}`;
}

function appointmentWhere(f: Filters, column: Prisma.Sql, includeFuture = true) {
  const clauses = [
    dateBoundary(column, calendarStart(f.days), true),
    dateBoundary(column, new Date(Date.now() + (includeFuture ? f.days : 0) * 86400000), false),
    Prisma.sql`a."status" <> 'HELD'`,
    Prisma.sql`NOT EXISTS (SELECT 1 FROM "WaitlistOffer" w WHERE w."appointmentId" = a."id" AND w."status" <> 'CLAIMED')`,
  ];
  if (f.specialization && f.specialization !== 'ALL') clauses.push(Prisma.sql`d."specialization" = ${f.specialization}`);
  if (f.consultationType && f.consultationType !== 'ALL') clauses.push(Prisma.sql`a."consultationType" = ${f.consultationType}`);
  if (f.status && f.status !== 'ALL') clauses.push(Prisma.sql`a."status" = ${f.status}`);
  return Prisma.join(clauses, ' AND ');
}

const from = Prisma.sql`FROM "Appointment" a JOIN "DoctorProfile" d ON d."id" = a."doctorId"`;
const startAt = Prisma.sql`a."dateTime"`;
const createdAt = Prisma.sql`a."createdAt"`;

function percent(numerator: number, denominator: number) {
  return denominator ? Math.round(numerator / denominator * 1000) / 10 : 0;
}

function buckets<T>(days: number, create: (date: string) => T) {
  const start = calendarStart(days).getTime();
  return new Map(Array.from({ length: days }, (_, index) => {
    const date = new Date(start + index * 86400000);
    return [date.toISOString().slice(0, 10), create(date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }))];
  }));
}

export async function overview(f: Filters) {
  const wait = Prisma.sql`${sqlInstant(startAt)} - ${sqlInstant(createdAt)}`;
  const [[row], verificationBacklog] = await Promise.all([
    prisma.$queryRaw<{ total: bigint; completed: bigint; cancelled: bigint; noShow: bigint; waitHours: number | null }[]>`
      SELECT COUNT(*) total,
        COUNT(CASE WHEN a."status" = 'COMPLETED' THEN 1 END) completed,
        COUNT(CASE WHEN a."status" = 'CANCELLED' THEN 1 END) cancelled,
        COUNT(CASE WHEN a."status" = 'NO_SHOW' THEN 1 END) "noShow",
        AVG(CASE WHEN (${wait}) > 0 THEN (${wait}) / 3600000.0 END) "waitHours"
      ${from} WHERE ${appointmentWhere(f, createdAt, false)}`,
    prisma.doctorProfile.count({ where: { verificationStatus: 'PENDING' } }),
  ]);
  const totalAppointments = Number(row.total);
  const completedConsultations = Number(row.completed);
  const cancelled = Number(row.cancelled);
  return { kpis: { totalAppointments, completedConsultations,
    cancellationRate: percent(cancelled, totalAppointments),
    completionRate: percent(completedConsultations, completedConsultations + cancelled + Number(row.noShow)),
    avgWaitHours: Math.round(Number(row.waitHours ?? 0) * 10) / 10, verificationBacklog,
  } };
}

export async function trends(f: Filters) {
  const day = sqlDay(startAt);
  const rows = await prisma.$queryRaw<{ day: string; status: string; total: bigint }[]>`
    SELECT ${day} day, a."status" status, COUNT(*) total
    ${from} WHERE ${appointmentWhere(f, startAt, false)} GROUP BY ${day}, a."status"`;
  const series = buckets(f.days, (date) => ({ date, booked: 0, completed: 0, cancelled: 0 }));
  for (const row of rows) {
    const value = series.get(row.day);
    if (!value) continue;
    value.booked += Number(row.total);
    if (row.status === 'COMPLETED') value.completed += Number(row.total);
    if (row.status === 'CANCELLED') value.cancelled += Number(row.total);
  }
  return { trends: [...series.values()] };
}

export async function distribution(f: Filters) {
  const rows = await prisma.$queryRaw<{ status: string; total: bigint }[]>`
    SELECT a."status" status, COUNT(*) total ${from}
    WHERE ${appointmentWhere(f, startAt)} GROUP BY a."status"`;
  const totals = new Map(rows.map((row) => [row.status, Number(row.total)]));
  return { distribution: [
    ['COMPLETED', 'Completed', '#10B981'], ['CONFIRMED', 'Confirmed', '#3B82F6'],
    ['CANCELLED', 'Cancelled', '#EF4444'], ['IN_PROGRESS', 'In Progress', '#F59E0B'],
    ['NO_SHOW', 'No-Show', '#8B5CF6'],
  ].map(([status, name, color]) => ({ name, color, value: totals.get(status) ?? 0 })) };
}

export async function specializations(f: Filters) {
  const rows = await prisma.$queryRaw<{ specialization: string; booked: bigint; completed: bigint }[]>`
    SELECT d."specialization", COUNT(*) booked, COUNT(CASE WHEN a."status" = 'COMPLETED' THEN 1 END) completed
    ${from} WHERE ${appointmentWhere(f, startAt)} GROUP BY d."specialization" ORDER BY booked DESC LIMIT 100`;
  return { specializations: rows.map((row) => ({ ...row, booked: Number(row.booked), completed: Number(row.completed) })) };
}

export async function workload(f: Filters) {
  const rows = await prisma.$queryRaw<{ doctor: string; specialization: string; total: bigint; completed: bigint; cancelled: bigint }[]>`
    SELECT u."name" doctor, d."specialization", COUNT(*) total,
      COUNT(CASE WHEN a."status" = 'COMPLETED' THEN 1 END) completed,
      COUNT(CASE WHEN a."status" = 'CANCELLED' THEN 1 END) cancelled
    ${from} JOIN "User" u ON u."id" = d."userId"
    WHERE ${appointmentWhere(f, startAt)} AND d."verificationStatus" = 'VERIFIED'
    GROUP BY d."id", u."name", d."specialization" ORDER BY total DESC LIMIT 100`;
  return { workload: rows.map((row) => ({
    doctor: row.doctor, specialization: row.specialization, appointments: Number(row.total),
    completed: Number(row.completed), cancellationRate: percent(Number(row.cancelled), Number(row.total)),
  })) };
}

export async function registrations(f: Filters) {
  const instant = Prisma.sql`"createdAt"`;
  const day = sqlDay(instant);
  const rows = await prisma.$queryRaw<{ day: string; role: string; total: bigint }[]>`
    SELECT ${day} day, "role", COUNT(*) total FROM "User"
    WHERE ${dateBoundary(instant, calendarStart(f.days), true)} AND ${dateBoundary(instant, new Date(), false)}
      AND "role" IN ('PATIENT', 'DOCTOR') GROUP BY ${day}, "role"`;
  const series = buckets(f.days, (date) => ({ date, patients: 0, doctors: 0 }));
  for (const row of rows) {
    const value = series.get(row.day);
    if (value) value[row.role === 'PATIENT' ? 'patients' : 'doctors'] = Number(row.total);
  }
  return { registrations: [...series.values()] };
}
