import { useInfiniteQuery } from '@tanstack/react-query';
import { useAuth } from '../../context/AuthContext';
import { requestJson } from '../../lib/api';

interface TimelinePage {
  entries: { id: string; kind: string; at: string; title: string; status?: string }[];
  nextCursor: string | null;
}

export function PatientTimeline({ patientId }: { patientId?: string }) {
  const { user } = useAuth();
  const timeline = useInfiniteQuery({
    queryKey: ['patient-timeline', user?.id, patientId],
    enabled: user?.role === 'PATIENT' || !!patientId && user?.role === 'DOCTOR',
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: '10' });
      if (patientId) params.set('patientId', patientId);
      if (pageParam) params.set('cursor', pageParam);
      return requestJson<TimelinePage>(`/api/timeline?${params}`, { signal });
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const entries = timeline.data?.pages.flatMap((page) => page.entries) ?? [];
  if (!entries.length && !timeline.error) return null;
  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-5">
      <h2 className="mb-3 text-base font-bold text-slate-900">Care timeline</h2>
      {timeline.error && <p role="alert" className="text-sm text-rose-700">Could not load the care timeline.</p>}
      <ol className="divide-y divide-slate-100">
        {entries.map((entry) => (
          <li key={`${entry.kind}-${entry.id}`} className="flex items-center justify-between gap-4 py-2 text-sm">
            <span>{entry.title}{entry.status && <span className="ml-2 text-xs text-slate-500">{entry.status.toLowerCase().replace(/_/g, ' ')}</span>}</span>
            <time dateTime={entry.at} className="shrink-0 text-xs text-slate-500">{new Date(entry.at).toLocaleDateString()}</time>
          </li>
        ))}
      </ol>
      {timeline.hasNextPage && (
        <button type="button" disabled={timeline.isFetchingNextPage} onClick={() => void timeline.fetchNextPage()} className="mt-3 text-sm font-semibold text-teal-700">
          Load earlier events
        </button>
      )}
    </section>
  );
}
