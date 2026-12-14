import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { requestJson } from '../../lib/api';

interface CaptureStatus {
  provider: 'synthetic' | 'whisper' | null;
  patientAllows: boolean;
  doctorAllows: boolean;
  revision: number;
}

const type = () => ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4']
  .find((mime) => MediaRecorder.isTypeSupported(mime));

export function RecordingConsent({ appointmentId, userId, role, stream, active }: {
  appointmentId: string;
  userId: string;
  role: string;
  stream: MediaStream | null;
  active: boolean;
}) {
  const queryClient = useQueryClient();
  const key = ['capture-consent', userId, appointmentId];
  const path = `/api/consultations/${appointmentId}/capture`;
  const [recording, setRecording] = useState(false);
  const [recordingError, setRecordingError] = useState<string | null>(null);
  const status = useQuery({
    queryKey: key, refetchInterval: 1000, refetchIntervalInBackground: true, retry: false,
    queryFn: ({ signal }) => requestJson<CaptureStatus>(path, { signal }),
  });
  const decision = useMutation({
    mutationFn: (allowed: boolean) => requestJson<CaptureStatus>(path, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ allowed }),
    }),
    onSuccess: (updated) => queryClient.setQueryData(key, updated),
  });
  const patientAllows = status.data?.patientAllows ?? false;
  const doctorAllows = status.data?.doctorAllows ?? false;
  const consented = role === 'PATIENT' ? patientAllows : doctorAllows;
  const shouldCapture = active && !status.error && patientAllows && doctorAllows && !(decision.isPending && decision.variables === false);
  const revision = status.data?.revision;

  useEffect(() => {
    if (!shouldCapture || !stream || revision === undefined || !stream.getAudioTracks().length) {
      setRecording(false);
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      setRecordingError('This browser cannot record audio.');
      return;
    }
    const mime = type();
    if (!mime) {
      setRecordingError('This browser does not support a compatible recording format.');
      return;
    }
    const source = new MediaStream(stream.getAudioTracks());
    const controller = new AbortController();
    let recorder: MediaRecorder | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let buffered = 0;
    setRecordingError(null);

    function recordSegment() {
      if (controller.signal.aborted) return;
      try {
        const next = new MediaRecorder(source, { mimeType: mime, audioBitsPerSecond: 32000 });
        recorder = next;
        const chunks: Blob[] = [];
        next.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
        next.onstop = () => {
          if (controller.signal.aborted) return;
          const segment = new Blob(chunks, { type: next.mimeType.split(';')[0] });
          if (segment.size && buffered < 2) {
            buffered++;
            void fetch(`${path}/segments`, {
              method: 'POST', body: segment, signal: controller.signal,
              headers: { 'Capture-Id': crypto.randomUUID(), 'Consent-Revision': String(revision) },
            }).then((response) => {
              if (!response.ok && !controller.signal.aborted) {
                controller.abort();
                setRecording(false);
                setRecordingError('Audio submission stopped. Check the current consent and connection.');
              }
            }).catch(() => {
              if (!controller.signal.aborted) {
                controller.abort();
                setRecording(false);
                setRecordingError('Audio submission stopped after a connection error.');
              }
            }).finally(() => { buffered--; });
          }
          recordSegment();
        };
        next.start();
        setRecording(true);
        timer = setTimeout(() => { if (next.state === 'recording') next.stop(); }, 8000);
      } catch {
        setRecording(false);
        setRecordingError('Could not start audio recording.');
      }
    }
    recordSegment();
    return () => {
      controller.abort();
      clearTimeout(timer);
      if (recorder?.state === 'recording') recorder.stop();
      setRecording(false);
    };
  }, [path, revision, shouldCapture, stream]);

  if (!status.data?.provider && !status.data?.patientAllows && !status.data?.doctorAllows) return null;
  return (
    <section className="mt-3 rounded-xl border border-slate-700 p-3 text-xs text-slate-300">
      <p className="font-semibold text-white">Consultation transcription</p>
      {status.data.provider === 'synthetic' && (
        <p>Development mode produces synthetic fixture text. It does not transcribe speech.</p>
      )}
      <p>Both participants must agree before microphone audio is captured and processed. You can withdraw consent at any time.</p>
      <p role="status" className={recording ? 'font-bold text-rose-300' : ''}>
        {recording ? 'Recording your microphone' : patientAllows && doctorAllows ? 'Both participants consented' : 'Recording is off'}
      </p>
      {(active || consented) && <button type="button" disabled={decision.isPending} onClick={() => decision.mutate(!consented)} className="mt-2 font-semibold text-teal-300">
        {consented ? 'Withdraw recording consent' : 'Allow audio recording'}
      </button>}
      {(recordingError || decision.error) && <p role="alert" className="text-rose-300">{recordingError ?? decision.error?.message}</p>}
    </section>
  );
}
