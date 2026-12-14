import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../context/AuthContext';
import { requestJson } from '../../lib/api';

interface Entry {
  id: string;
  doctor: { user: { name: string } };
  status: string;
  offers: { id: string; expiresAt: string; appointment: { dateTime: string } }[];
}

export function WaitlistRequest({ doctorId, date }: { doctorId: string; date: string }) {
  const { user } = useAuth();
  const [requested, setRequested] = useState(false);
  const query = useQueryClient();
  const mutation = useMutation({
    mutationFn: () => requestJson('/api/waitlist', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ doctorId, date }),
    }),
    onSuccess: () => {
      setRequested(true);
      void query.invalidateQueries({ queryKey: ['waitlist', user?.id] });
    },
  });

  if (user?.role !== 'PATIENT' || !date) return null;
  return (
    <div className="space-y-1 text-xs">
      <button type="button" disabled={mutation.isPending} onClick={() => mutation.mutate()} className="font-semibold text-teal-700 underline">
        Join waitlist for this date
      </button>
      {requested && !mutation.isPending && !mutation.error && <p role="status">You’re on the waitlist. Offers appear in My Appointments.</p>}
      {mutation.error && <p role="alert" className="text-rose-700">{mutation.error.message}</p>}
    </div>
  );
}

export function WaitlistOffers() {
  const { user } = useAuth();
  const query = useQueryClient();
  const entries = useQuery({
    queryKey: ['waitlist', user?.id],
    enabled: user?.role === 'PATIENT',
    refetchInterval: 30000,
    queryFn: ({ signal }) => requestJson<{ entries: Entry[] }>('/api/waitlist', { signal }),
  });
  const reply = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'claim' | 'decline' }) =>
      requestJson(`/api/waitlist/offers/${id}/${action}`, { method: 'POST' }),
    onSettled: () => Promise.all([
      query.invalidateQueries({ queryKey: ['waitlist', user?.id] }),
      query.invalidateQueries({ queryKey: ['appointments', user?.id] }),
    ]),
  });
  if (!entries.data?.entries.length) return null;

  return (
    <section className="mb-6 rounded-2xl border border-slate-200 bg-white p-4 text-xs">
      <h2 className="mb-3 text-sm font-bold">Appointment waitlist</h2>
      {entries.data.entries.map((entry) => (
        <article key={entry.id} className="border-t border-slate-100 py-2">
          <p>{entry.doctor.user.name} · {entry.status.toLowerCase()}</p>
          {entry.offers.map((offer) => (
            <div key={offer.id} className="mt-2 flex flex-wrap items-center gap-3">
              <span>{new Date(offer.appointment.dateTime).toLocaleString()} · Claim by {new Date(offer.expiresAt).toLocaleTimeString()}</span>
              <button type="button" disabled={reply.isPending} onClick={() => reply.mutate({ id: offer.id, action: 'claim' })} className="font-bold text-teal-700">Claim slot</button>
              <button type="button" disabled={reply.isPending} onClick={() => reply.mutate({ id: offer.id, action: 'decline' })} className="text-slate-600">Decline</button>
            </div>
          ))}
        </article>
      ))}
      {reply.error && <p role="alert" className="text-rose-700">{reply.error.message}</p>}
    </section>
  );
}
