import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { requestJson } from '../../lib/api';
import { Appointment } from '../../types';

interface Slot {
  time: string;
  available: boolean;
}

export function useAppointmentSlots(doctorId?: string, date?: string) {
  return useQuery({
    queryKey: ['doctor-slots', doctorId, date],
    enabled: !!doctorId && !!date,
    queryFn: ({ signal }) => requestJson<{ slots: Slot[]; timeZone: string }>(
      `/api/doctors/${encodeURIComponent(doctorId!)}/slots?date=${encodeURIComponent(date!)}`, { signal },
    ),
  });
}

export function useAppointments(userId?: string) {
  return useQuery({
    queryKey: ['appointments', userId],
    enabled: !!userId,
    queryFn: ({ signal }) => requestJson<{ appointments: Appointment[] }>('/api/appointments', { signal }),
  });
}

export function useBookAppointment(userId?: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      doctorId: string;
      dateTime: string;
      consultationType: 'VIDEO' | 'AUDIO' | 'CLINIC';
      symptoms: string;
      requestKey: string;
    }) => requestJson<{ appointment: Appointment }>('/api/appointments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': input.requestKey },
      body: JSON.stringify({ ...input, requestKey: undefined }),
    }),
    onSettled: async (_data, _error, input) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['doctor-slots', input.doctorId] }),
        queryClient.invalidateQueries({ queryKey: ['appointments', userId] }),
      ]);
    },
  });
}
