import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { requestJson } from '../../lib/api';

const sections = ['subjective', 'objective', 'assessment', 'plan'] as const;
type Field = typeof sections[number];
type Note = Record<Field, { text: string; sourceIds: string[] }[]>;

interface ReviewPayload {
  provider: string | null;
  sources: { id: string; transcript: string; speakerRole: string; provider: string }[];
  drafts: { id: string; status: string; content: string | null; provider: string }[];
  signedNotes: { id: string; version: number; signedAt: string; content: string }[];
}

export function SoapReview({ appointmentId, userId }: { appointmentId: string; userId: string }) {
  const path = `/api/consultations/${appointmentId}/soap`;
  const queries = useQueryClient();
  const key = ['soap-review', userId, appointmentId];
  const [selected, setSelected] = useState<{ id: string; note: Note; provider: string } | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const review = useQuery({
    queryKey: key, refetchInterval: 3000,
    queryFn: ({ signal }) => requestJson<ReviewPayload>(path, { signal }),
  });
  const generate = useMutation({
    mutationFn: () => requestJson(path, { method: 'POST' }),
    onSuccess: () => queries.invalidateQueries({ queryKey: key }),
  });
  const approve = useMutation({
    mutationFn: ({ id, note }: { id: string; note: Note }) => requestJson(`${path}/${id}/approve`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(note),
    }),
    onSuccess: async () => {
      setSelected(null);
      setReviewed(false);
      await queries.invalidateQueries({ queryKey: key });
    },
  });
  const data = review.data;
  return (
    <section className="space-y-3 rounded-2xl border border-slate-700 bg-slate-900 p-4 text-sm text-slate-200">
      <h2 className="font-bold text-white">SOAP note review</h2>
      {review.isLoading && <p>Loading review…</p>}
      {data && !data.provider && <p>Draft generation is disabled.</p>}
      {data?.provider && (
        <button type="button" disabled={!data.sources.length || generate.isPending}
          onClick={() => generate.mutate()} className="rounded-lg bg-teal-700 px-3 py-2 font-semibold disabled:opacity-50">
          Generate SOAP draft
        </button>
      )}
      {data?.drafts.map((draft) => (
        <div key={draft.id} className="flex items-center gap-3 text-xs">
          <span>{draft.provider === 'synthetic' ? 'Synthetic fixture' : 'Generated draft'} · {draft.status.toLowerCase()}</span>
          {draft.status === 'READY' && draft.content && (
            <button type="button" className="font-semibold text-teal-300" onClick={() => {
              setSelected({ id: draft.id, note: JSON.parse(draft.content!) as Note, provider: draft.provider });
              setReviewed(false);
            }}>Review draft</button>
          )}
        </div>
      ))}
      {selected && data?.drafts.some((draft) => draft.id === selected.id && draft.content) && (
        <div className="space-y-3">
          {sections.map((field) => (
            <div key={field}>
              <label htmlFor={`soap-${field}`} className="block font-semibold capitalize">{field}</label>
              <textarea id={`soap-${field}`} rows={3}
                className="w-full rounded-lg border border-slate-700 bg-slate-800 p-2"
                defaultValue={selected.note[field].map((item) => item.text).join('\n')}
                key={`${selected.id}-${field}`}
                onChange={(event) => {
                  const before = selected.note[field];
                  const lines = event.target.value.split('\n').map((text) => text.trim()).filter(Boolean);
                  setSelected({ ...selected, note: { ...selected.note, [field]: lines.map((text) => ({
                    text, sourceIds: before.find((item) => item.text === text)?.sourceIds ?? [],
                  })) } });
                }}
              />
              {[...new Set(selected.note[field].flatMap((item) => item.sourceIds))].map((id) => {
                const source = data.sources.find((item) => item.id === id);
                return source && <details key={id} className="text-xs"><summary>Source · {source.speakerRole.toLowerCase()}</summary><p>{source.transcript}</p></details>;
              })}
            </div>
          ))}
          {selected.provider === 'synthetic' ? <p>Synthetic fixture drafts are for review practice and cannot be signed.</p> : (
            <>
              <label className="flex gap-2"><input type="checkbox" checked={reviewed} onChange={(event) => setReviewed(event.target.checked)} />I reviewed the note and its sources.</label>
              <button type="button" disabled={!reviewed || approve.isPending}
                onClick={() => approve.mutate(selected)} className="rounded-lg bg-teal-700 px-3 py-2 font-semibold disabled:opacity-50">Approve and sign</button>
            </>
          )}
        </div>
      )}
      {data?.signedNotes.map((note) => (
        <details className="text-xs" key={note.id}>
          <summary>Signed version {note.version} · {new Date(note.signedAt).toLocaleString()}</summary>
          {sections.map((field) => <p className="mt-2" key={field}><strong className="capitalize">{field}</strong> · {(JSON.parse(note.content) as Note)[field].map((item) => item.text).join(' ')}</p>)}
        </details>
      ))}
      {(approve.error || generate.error || review.error) && <p role="alert" className="text-rose-300">{(approve.error || generate.error || review.error)?.message}</p>}
    </section>
  );
}
