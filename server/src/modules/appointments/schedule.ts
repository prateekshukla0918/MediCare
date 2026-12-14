import { Temporal } from '@js-temporal/polyfill';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { HttpError } from '../../http/errors';

export const activeAppointmentStatuses = ['PENDING', 'CONFIRMED', 'IN_PROGRESS', 'HELD'];

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const availabilitySchema = z.object({
  schedule: z.array(z.object({
    dayOfWeek: z.coerce.number().int().min(0).max(6),
    startTime: clock,
    endTime: clock,
    slotDuration: z.coerce.number().int().min(5).max(720),
    bufferTime: z.coerce.number().int().min(0).max(120).default(10),
    isActive: z.boolean().default(true),
  }).refine((slot) => slot.endTime > slot.startTime, 'Clinic closing time must be after opening time')).max(7)
    .refine((slots) => new Set(slots.map((slot) => slot.dayOfWeek)).size === slots.length, 'Availability days must be unique'),
});

export const timeZoneSchema = z.string().max(100).refine((value) => {
  try {
    return !/^[+-]/.test(value) && !!new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return false;
  }
}, 'Clinic time zone must be a valid IANA time zone');

interface Slot {
  time: string;
  start: Date;
  end: Date;
  blockedUntil: Date;
}

type Window = z.input<typeof availabilitySchema.shape.schedule>[number];
type ScheduleWindow = Pick<Window, 'startTime' | 'endTime'> & { slotDuration: number; bufferTime: number };

function toDate(value: Temporal.ZonedDateTime) {
  return new Date(value.epochMilliseconds);
}

export function slotsForDay(date: Temporal.PlainDate, timeZone: string, window: ScheduleWindow) {
  const open = clock.safeParse(window.startTime);
  const close = clock.safeParse(window.endTime);
  if (!open.success || !close.success) return [];

  const minute = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  const stride = window.slotDuration + window.bufferTime;
  if (!Number.isInteger(stride) || window.slotDuration < 5 || window.bufferTime < 0) return [];

  const results: Slot[] = [];
  for (let start = minute(open.data); start + stride <= minute(close.data); start += stride) {
    const time = `${String(Math.floor(start / 60)).padStart(2, '0')}:${String(start % 60).padStart(2, '0')}`;
    const local = date.toPlainDateTime(time);
    try {
      const zoned = local.toZonedDateTime(timeZone, { disambiguation: 'reject' });
      const blocked = local.add({ minutes: stride }).toZonedDateTime(timeZone, { disambiguation: 'reject' });
      if (blocked.epochMilliseconds - zoned.epochMilliseconds !== stride * 60_000) continue;
      results.push({
        time,
        start: toDate(zoned),
        end: toDate(zoned.add({ minutes: window.slotDuration })),
        blockedUntil: toDate(blocked),
      });
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      // Skip slots touching nonexistent or ambiguous clock times.
    }
  }
  return results;
}

async function daySlots(db: Prisma.TransactionClient, doctorId: string, date: Temporal.PlainDate, timeZone: string) {
  const availability = await db.doctorAvailability.findFirst({
    where: { doctorId, dayOfWeek: date.dayOfWeek % 7, isActive: true },
    orderBy: { id: 'asc' },
  });
  return availability ? slotsForDay(date, timeZone, availability) : [];
}

export async function resolveClinicSlot(db: Prisma.TransactionClient, doctorId: string, input: string, timeZone: string) {
  let start: Temporal.ZonedDateTime;
  try {
    start = /(?:Z|[+-]\d{2}:\d{2})$/i.test(input)
      ? Temporal.Instant.from(input).toZonedDateTimeISO(timeZone)
      : Temporal.PlainDateTime.from(input).toZonedDateTime(timeZone, { disambiguation: 'reject' });
  } catch {
    throw new HttpError(400, 'Date and time is invalid in the clinic time zone');
  }
  if (start.epochMilliseconds <= Date.now()) throw new HttpError(400, 'Appointment must be scheduled for a future time');
  const slots = await daySlots(db, doctorId, start.toPlainDate(), timeZone);
  const slot = slots.find((item) => item.start.getTime() === start.epochMilliseconds);
  if (!slot) throw new HttpError(400, 'Choose a time on the clinic schedule');
  return slot;
}

export async function availableClinicSlots(db: Prisma.TransactionClient, doctorId: string, input: string, timeZone: string) {
  const parsed = z.iso.date().safeParse(input);
  if (!parsed.success) throw new HttpError(400, 'Date query parameter is required (YYYY-MM-DD)');
  const slots = await daySlots(db, doctorId, Temporal.PlainDate.from(parsed.data), timeZone);
  if (!slots.length) return [];
  const held = await db.appointment.findMany({
    where: {
      doctorId,
      status: { in: activeAppointmentStatuses },
      dateTime: { lt: slots[slots.length - 1].blockedUntil },
      OR: [{ blockedUntil: { gt: slots[0].start } }, { blockedUntil: null, endTime: { gt: slots[0].start } }],
    },
    select: { dateTime: true, endTime: true, blockedUntil: true },
  });
  return slots.map((slot) => ({
    time: slot.time,
    available: slot.start.getTime() > Date.now() && !held.some((item) =>
      item.dateTime < slot.blockedUntil && (item.blockedUntil ?? item.endTime) > slot.start,
    ),
  }));
}

export function translateSlotConflict(error: unknown): never {
  if (error instanceof Error && /appointment_doctor_active_exclusion/.test(error.message)) {
    throw new HttpError(409, 'This time slot is no longer available.');
  }
  if (error && typeof error === 'object' && 'code' in error && error.code === 'P2034') {
    throw new HttpError(409, 'The appointment changed. Refresh to try again.');
  }
  throw error;
}
