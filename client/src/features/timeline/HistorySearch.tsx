import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { requestJson } from '../../lib/api';

interface Evidence {
  sourceType: string;
  sourceId: string;
  part: number;
  text: string;
  citation: string;
}

export function HistorySearch({ patientId }: { patientId: string }) {
  const [query, setQuery] = useState('');
  const status = useQuery({ queryKey: ['history-status'], queryFn: ({ signal }) => requestJson<{ enabled: boolean }>('/api/history/status', { signal }) });
  const path = `/api/history/${patientId}`;
  const search = useMutation({
    mutationFn: () => requestJson<{ evidence: Evidence[]; message?: string }>(`${path}/search`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query }),
    }),
  });
  const index = useMutation({ mutationFn: () => requestJson(`${path}/index`, { method: 'POST' }) });
  if (!status.data?.enabled) return null;
  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-5">
      <h2 className="mb-2 font-bold text-slate-900">Search patient history</h2>
      <form onSubmit={(event) => { event.preventDefault(); search.mutate(); }} className="flex flex-wrap gap-2">
        <input aria-label="History search" value={query} onChange={(event) => setQuery(event.target.value)} maxLength={200}
          className="min-w-40 flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm" />
        <button type="submit" disabled={query.trim().length < 2 || search.isPending}
          className="rounded-xl bg-teal-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">Search</button>
        <button type="button" disabled={index.isPending} onClick={() => index.mutate()} className="text-sm font-semibold text-teal-700">
          Rebuild index
        </button>
      </form>
      {index.isSuccess && <p role="status" className="mt-2 text-sm">Index refresh queued.</p>}
      {(search.error || index.error) && <p role="alert" className="mt-2 text-sm text-rose-700">{(search.error || index.error)?.message}</p>}
      {!!search.data?.message && <p className="mt-2 text-sm">{search.data.message}</p>}
      <ol className="mt-2 divide-y divide-slate-100">
        {search.data?.evidence.map((entry) => (
          <li className="py-2 text-sm" key={`${entry.sourceType}:${entry.sourceId}:${entry.part}`}>
            <p>{entry.text}</p>
            <a href={entry.citation} target="_blank" rel="noreferrer" className="font-semibold text-teal-700">Open {entry.sourceType.toLowerCase().replace(/_/g, ' ')} source</a>
          </li>
        ))}
      </ol>
    </section>
  );
}
