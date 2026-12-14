import { z } from 'zod';

export const bookingSchema = z.object({
  doctorId: z.string().min(1, 'Doctor ID is required'),
  dateTime: z.string().min(1, 'Date and time is required')
    .refine((value) => Number.isFinite(Date.parse(value)), 'Date and time is invalid'),
  consultationType: z.enum(['VIDEO', 'AUDIO', 'CLINIC']).default('VIDEO'),
  symptoms: z.string().optional(),
});

export type BookingInput = z.infer<typeof bookingSchema>;
