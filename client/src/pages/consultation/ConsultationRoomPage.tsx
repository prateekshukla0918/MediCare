import React, { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { 
  Video, 
  VideoOff, 
  Mic, 
  MicOff, 
  PhoneOff, 
  Share2, 
  FileText, 
  MessageSquare, 
  ShieldCheck, 
  Clock, 
  User, 
  Send,
  CheckCircle,
  AlertCircle,
  FilePlus,
  Activity
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useSocket } from '../../context/SocketContext';
import { requestJson } from '../../lib/api';
import { SoapReview } from '../../features/consultation/SoapReview';
import { RecordingConsent } from '../../features/consultation/RecordingConsent';
import { usePeerCall } from '../../features/consultation/usePeerCall';
import { Appointment } from '../../types';
import { Modal } from '../../components/common/Modal';

interface ChatMessage {
  id: number;
  appointmentId: string;
  clientId: string;
  sender: string;
  text: string;
  time: string;
  isDoctor: boolean;
}

export const ConsultationRoomPage: React.FC = () => {
  const { appointmentId } = useParams<{ appointmentId: string }>();
  const navigate = useNavigate();
  const { user, token } = useAuth();
  const { socket } = useSocket();

  const [appointment, setAppointment] = useState<Appointment | null>(null);
  const [loading, setLoading] = useState(true);

  // Video / Audio Media State
  const [isAudioMuted, setIsAudioMuted] = useState(false);
  const [isVideoOff, setIsVideoOff] = useState(false);
  const call = usePeerCall(socket, appointmentId, user?.role, appointment?.status === 'IN_PROGRESS');
  const isScreenSharing = call.sharing;
  const hasCameraPermission = !!call.localStream?.getVideoTracks().length;

  // Call state
  const [callDuration, setCallDuration] = useState(0);
  const isConnected = call.state === 'Connected';
  const [manualPlayback, setManualPlayback] = useState(false);
  const [activeTab, setActiveTab] = useState<'NOTES' | 'CHAT'>('NOTES');

  // Clinical Notes & Diagnosis (Doctor)
  const [clinicalNotes, setClinicalNotes] = useState('');
  const [diagnosis, setDiagnosis] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);
  const [saveNoteSuccess, setSaveNoteSuccess] = useState(false);
  const [confirmingCompletion, setConfirmingCompletion] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [completionError, setCompletionError] = useState<string | null>(null);

  // Live in-call chat
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [inputMessage, setInputMessage] = useState('');
  const [chatError, setChatError] = useState<string | null>(null);
  const [sendingChat, setSendingChat] = useState(false);
  const pendingChat = useRef<{ text: string; clientId: string } | null>(null);

  // Refs for video elements
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);


  // Fetch Appointment & Initialize consultation
  useEffect(() => {
    const initConsultation = async () => {
      if (!token || !appointmentId) return;
      try {
        // Start consultation endpoint
        const startRes = await fetch(`/api/consultations/${appointmentId}/start`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });

        if (startRes.ok) {
          const startData = await startRes.json();
          setAppointment(startData.appointment);
          if (startData.consultation?.clinicalNotes) {
            setClinicalNotes(startData.consultation.clinicalNotes);
          }
          if (startData.consultation?.diagnosis) {
            setDiagnosis(startData.consultation.diagnosis);
          }
        } else {
          // Fallback fetch appointment details
          const apptRes = await fetch(`/api/appointments/${appointmentId}`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (apptRes.ok) {
            const data = await apptRes.json();
            setAppointment(data.appointment);
          }
        }
      } catch (err) {
        console.error('Error starting consultation:', err);
      } finally {
        setLoading(false);
      }
    };

    initConsultation();
  }, [appointmentId, token]);

  useEffect(() => {
    if (localVideoRef.current) localVideoRef.current.srcObject = call.localStream;
  }, [call.localStream, loading]);

  useEffect(() => {
    const video = remoteVideoRef.current;
    if (!video) return;
    let current = true;
    video.srcObject = call.remoteStream;
    if (call.remoteStream?.getTracks().length) {
      void video.play().then(() => { if (current) setManualPlayback(false); })
        .catch(() => { if (current) setManualPlayback(true); });
    }
    return () => { current = false; };
  }, [call.remoteStream, loading]);

  // Timer
  useEffect(() => {
    const interval = setInterval(() => {
      setCallDuration((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (!socket || !appointmentId || !user?.id || !appointment) return;
    const controller = new AbortController();
    let cursor: number | undefined;
    let requesting = false;
    setChatMessages([]);
    pendingChat.current = null;

    const merge = (messages: ChatMessage[]) => {
      setChatMessages((previous) => {
        const combined = new Map(previous.map((item) => [item.id, item]));
        for (const item of messages) if (item.appointmentId === appointmentId) combined.set(item.id, item);
        return [...combined.values()].sort((a, b) => a.id - b.id);
      });
    };

    const load = async () => {
      if (requesting) return;
      requesting = true;
      try {
        let more = true;
        while (more && !controller.signal.aborted) {
          const query = cursor === undefined ? '' : `?after=${cursor}`;
          const page = await requestJson<{ messages: ChatMessage[]; hasMore: boolean }>(
            `/api/consultations/${appointmentId}/messages${query}`, { signal: controller.signal },
          );
          if (controller.signal.aborted) return;
          merge(page.messages);
          cursor = page.messages[page.messages.length - 1]?.id ?? cursor;
          more = page.hasMore;
        }
      } catch {
        if (!controller.signal.aborted) setChatError('Could not refresh chat history.');
      } finally {
        requesting = false;
      }
    };

    const receive = (message: ChatMessage) => merge([message]);
    socket.on('connect', load);
    socket.on('consultation_chat', receive);
    void load();
    return () => {
      controller.abort();
      socket.off('connect', load);
      socket.off('consultation_chat', receive);
    };
  }, [socket, appointmentId, user?.id, appointment?.id]);

  const toggleAudio = () => {
    if (call.localStream) {
      call.localStream.getAudioTracks().forEach((t) => (t.enabled = isAudioMuted));
    }
    setIsAudioMuted(!isAudioMuted);
  };

  const toggleVideo = () => {
    if (call.localStream) {
      call.localStream.getVideoTracks().forEach((t) => (t.enabled = isVideoOff));
    }
    setIsVideoOff(!isVideoOff);
  };

  const handleSendMessage = async (event: React.FormEvent) => {
    event.preventDefault();
    const text = inputMessage.trim();
    if (!text || !socket?.connected || !appointmentId || sendingChat) return;
    if (pendingChat.current?.text !== text) pendingChat.current = { text, clientId: crypto.randomUUID() };
    setSendingChat(true);
    setChatError(null);
    try {
      await socket.timeout(5000).emitWithAck('consultation_chat', {
        consultationId: appointmentId,
        message: pendingChat.current,
      });
      setInputMessage('');
      pendingChat.current = null;
    } catch {
      setChatError('Message could not be confirmed. Retry to avoid sending it twice.');
    } finally {
      setSendingChat(false);
    }
  };

  const handleSaveNotes = async () => {
    if (!token || !appointment?.consultation) return;
    setSavingNotes(true);
    try {
      const res = await fetch(`/api/consultations/${appointment.consultation.id}/notes`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ clinicalNotes, diagnosis }),
      });
      if (res.ok) {
        setSaveNoteSuccess(true);
        setTimeout(() => setSaveNoteSuccess(false), 2000);
      }
    } catch (err) {
      console.error('Failed to save notes:', err);
    } finally {
      setSavingNotes(false);
    }
  };

  const handleEndConsultation = () => {
    if (!token || !appointmentId) return;
    if (user?.role !== 'DOCTOR') {
      navigate('/patient/appointments');
      return;
    }
    if (appointment?.status === 'COMPLETED') {
      navigate('/doctor/calendar');
      return;
    }
    setCompletionError(null);
    setConfirmingCompletion(true);
  };

  const completeConsultation = async () => {
    if (!appointmentId || completing) return;
    setCompleting(true);
    try {
      const result = await requestJson<{ appointment: Appointment; consultation: Appointment['consultation'] }>(
        `/api/consultations/${appointmentId}/end`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clinicalNotes, diagnosis }),
        },
      );
      setAppointment((previous) => previous ? { ...previous, ...result.appointment, consultation: result.consultation } : previous);
      setConfirmingCompletion(false);
    } catch (err) {
      setCompletionError(err instanceof Error ? err.message : 'Could not complete the consultation');
    } finally {
      setCompleting(false);
    }
  };

  const formatTimer = (secs: number) => {
    const mins = Math.floor(secs / 60);
    const remainder = secs % 60;
    return `${String(mins).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex flex-col items-center justify-center space-y-3">
        <div className="w-10 h-10 border-4 border-teal-500 border-t-transparent rounded-full animate-spin"></div>
        <p className="text-xs text-slate-300 font-mono">Securing WebRTC signaling connection...</p>
      </div>
    );
  }

  const isDoctor = user?.role === 'DOCTOR';
  const remotePersonName = isDoctor ? appointment?.patient?.user?.name : appointment?.doctor?.user?.name;
  const remoteRoleLabel = isDoctor ? 'Patient' : 'Attending Physician';

  return (
    <div className="consultation-room">
      <Modal isOpen={confirmingCompletion} title="Complete consultation" onClose={() => {
        if (!completing) setConfirmingCompletion(false);
      }}>
        <p>This ends the call and saves the current clinical notes.</p>
        {completionError && <p role="alert" className="mt-3 text-rose-700">{completionError}</p>}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button type="button" className="btn btn-secondary" disabled={completing} onClick={() => setConfirmingCompletion(false)}>Keep visit open</button>
          <button type="button" className="btn btn-danger" disabled={completing} onClick={() => void completeConsultation()}>{completing ? 'Completing…' : 'Complete visit'}</button>
        </div>
      </Modal>
      
      {/* Top Session Bar */}
      <div className="consultation-header">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-teal-500/20 text-teal-400 flex items-center justify-center">
            <Video className="w-4 h-4" />
          </div>
          <div>
            <div className="consultation-heading">
              <h1>Consultation with {remotePersonName}</h1>
              <span className="consultation-state" role="status">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 "></span>
                <span>{call.state}</span>
              </span>
            </div>
            {appointment?.referenceId && <p className="text-xs text-slate-300">{appointment.referenceId}</p>}
          </div>
        </div>

        {/* Timer & Encryption Tag */}
        <div className="flex items-center gap-4">
          <div className="hidden sm:flex items-center gap-1.5 text-xs text-slate-300 font-mono">
            <Clock className="w-4 h-4 text-teal-400" />
            <span className="font-bold text-white text-sm">{formatTimer(callDuration)}</span>
          </div>

          <div className="consultation-quality">
            <ShieldCheck className="w-4 h-4" />
            <span title={`Loss ${call.metrics.lossPercent}% · RTT ${call.metrics.rttMs} ms · Jitter ${call.metrics.jitterMs} ms · ${call.metrics.bitrateKbps} kbps`}>{isConnected ? call.quality : 'Connecting'}</span>
          </div>

          <button
            onClick={handleEndConsultation}
            className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-semibold text-xs flex items-center gap-1.5 shadow-md  transition-all"
          >
            <PhoneOff className="w-4 h-4" />
            <span>{isDoctor ? appointment?.status === 'COMPLETED' ? 'Back to Calendar' : 'End & Finalize' : 'Leave Call'}</span>
          </button>
        </div>
      </div>

      {/* Main Grid: Video Stage & Contextual Panel */}
      <div className="consultation-layout">
        
        {/* Left Video Stage */}
        <div className="consultation-stage">
          
          {/* Main Remote Video Window */}
          <div className="consultation-video">
            
            <video
              ref={remoteVideoRef}
              data-testid="remote-media"
              autoPlay
              playsInline
              className={isConnected && call.remoteStream?.getVideoTracks().length ? 'absolute inset-0 h-full w-full object-cover' : 'sr-only'}
            />
            {(!isConnected || !call.remoteStream?.getVideoTracks().length) && (
              <div className="consultation-waiting">
                <div className="consultation-placeholder">
                  <span className="text-3xl font-bold">{remotePersonName?.charAt(0) || 'P'}</span>
                </div>
                <h3 className="font-semibold text-slate-100">{remotePersonName}</h3>
                <p className="text-xs text-teal-400">{remoteRoleLabel} · {call.state}</p>
              </div>
            )}

            {/* Self View (Picture-in-Picture) */}
            <div className="consultation-self">
              {hasCameraPermission ? (
                <video
                  ref={localVideoRef}
                  autoPlay
                  playsInline
                  muted
                  className={`w-full h-full object-cover ${isVideoOff ? 'hidden' : 'block'}`}
                />
              ) : null}

              {(!hasCameraPermission || isVideoOff) && (
                <div className="w-full h-full flex flex-col items-center justify-center bg-slate-800 text-slate-300 space-y-1">
                  <User className="w-6 h-6" />
                  <span className="text-[10px] font-semibold">{user?.name} (You)</span>
                  {isVideoOff && <span className="text-[9px] text-rose-400">Camera Off</span>}
                </div>
              )}

              <div className="absolute bottom-1 left-2 text-[9px] font-bold text-white drop-shadow">
                You
              </div>
            </div>

            {/* Remote Info Tag */}
            <div className="absolute top-4 left-4 px-3 py-1.5 rounded-xl bg-slate-900/80  border border-slate-700/60 text-xs flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
              <span className="font-semibold text-slate-200">{remotePersonName}</span>
            </div>
          </div>

          {manualPlayback && (
            <button type="button" className="mt-2 text-xs font-semibold text-teal-300" onClick={() => {
              void remoteVideoRef.current?.play().then(() => setManualPlayback(false)).catch(() => {});
            }}>Play remote media</button>
          )}
          {call.state === 'Connection failed' && (
            <button type="button" className="mt-2 text-xs font-semibold text-teal-300" onClick={call.retry}>Reconnect media</button>
          )}
          {call.mediaError && <p role="status" className="pt-2 text-center text-xs text-slate-300">{call.mediaError}</p>}

          {appointmentId && user && (
            <RecordingConsent appointmentId={appointmentId} userId={user.id} role={user.role} stream={call.localStream}
              active={appointment?.status === 'IN_PROGRESS'} />
          )}

          {appointment?.status === 'COMPLETED' && user?.role === 'DOCTOR' && appointmentId && (
            <div className="mt-3"><SoapReview appointmentId={appointmentId} userId={user.id} /></div>
          )}
          {/* Media Control Dock */}
          <div className="consultation-controls" aria-label="Media controls" role="group">
            <button
              onClick={toggleAudio}
              className={`p-3.5 rounded-lg border transition-all ${
                isAudioMuted
                  ? 'bg-rose-600/20 border-rose-500 text-rose-400'
                  : 'bg-slate-800 border-slate-700 text-white hover:bg-slate-700'
              }`}
              title={isAudioMuted ? 'Unmute Microphone' : 'Mute Microphone'}
              aria-label={isAudioMuted ? 'Unmute Microphone' : 'Mute Microphone'}
              aria-pressed={isAudioMuted}
            >
              {isAudioMuted ? <MicOff size={19} aria-hidden /> : <Mic size={19} aria-hidden />}<span>Mic</span>
            </button>

            <button
              onClick={toggleVideo}
              className={`p-3.5 rounded-lg border transition-all ${
                isVideoOff
                  ? 'bg-rose-600/20 border-rose-500 text-rose-400'
                  : 'bg-slate-800 border-slate-700 text-white hover:bg-slate-700'
              }`}
              title={isVideoOff ? 'Turn Camera On' : 'Turn Camera Off'}
              aria-label={isVideoOff ? 'Turn Camera On' : 'Turn Camera Off'}
              aria-pressed={isVideoOff}
            >
              {isVideoOff ? <VideoOff size={19} aria-hidden /> : <Video size={19} aria-hidden />}<span>Camera</span>
            </button>

            <button
              onClick={() => void call.shareScreen()}
              disabled={!isConnected}
              className={`p-3.5 rounded-lg border transition-all ${
                isScreenSharing
                  ? 'bg-teal-600/20 border-teal-500 text-teal-400'
                  : 'bg-slate-800 border-slate-700 text-white hover:bg-slate-700'
              }`}
              title={isScreenSharing ? 'Stop Sharing Screen' : 'Share Screen'}
              aria-label={isScreenSharing ? 'Stop Sharing Screen' : 'Share Screen'}
              aria-pressed={isScreenSharing}
            >
              <Share2 size={19} aria-hidden /><span>Share</span>
            </button>


          </div>

        </div>

        {/* Right Contextual Panel: Notes & Chat */}
        <div className="consultation-panel">
          
          {/* Panel Tabs */}
          <div className="p-3 border-b border-slate-800 grid grid-cols-2 gap-2 text-xs font-semibold">
            <button
              aria-pressed={activeTab === 'NOTES'}
              onClick={() => setActiveTab('NOTES')}
              className={`py-2 rounded-xl transition-all flex items-center justify-center gap-1.5 ${
                activeTab === 'NOTES' ? 'bg-slate-800 text-teal-400 shadow-sm' : 'text-slate-300 hover:text-white'
              }`}
            >
              <FileText className="w-4 h-4" />
              <span>{isDoctor ? 'Clinical Notes' : 'Visit Overview'}</span>
            </button>
            <button
              aria-pressed={activeTab === 'CHAT'}
              onClick={() => setActiveTab('CHAT')}
              className={`py-2 rounded-xl transition-all flex items-center justify-center gap-1.5 ${
                activeTab === 'CHAT' ? 'bg-slate-800 text-teal-400 shadow-sm' : 'text-slate-300 hover:text-white'
              }`}
            >
              <MessageSquare className="w-4 h-4" />
              <span>In-Call Chat</span>
            </button>
          </div>

          {/* Tab Content */}
          <div className="p-4 flex-1 overflow-y-auto space-y-4">
            
            {activeTab === 'NOTES' ? (
              <div className="space-y-4 text-xs">
                {isDoctor ? (
                  <>
                    <div className="space-y-1.5">
                      <label className="font-semibold text-slate-300 block">Provisional Diagnosis</label>
                      <input
                        type="text"
                        value={diagnosis}
                        onChange={(e) => setDiagnosis(e.target.value)}
                        placeholder="e.g. Essential Hypertension, Acute Bronchitis..."
                        className="w-full p-2.5 rounded-xl bg-slate-800 border border-slate-700 text-white text-xs focus:ring-2 focus:ring-teal-500/20"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="font-semibold text-slate-300 block">Consultation Notes & Observations</label>
                      <textarea
                        rows={8}
                        value={clinicalNotes}
                        onChange={(e) => setClinicalNotes(e.target.value)}
                        placeholder="Document patient chief complaint, vital signs, physical evaluation, and recommended care plan..."
                        className="w-full p-3 rounded-xl bg-slate-800 border border-slate-700 text-white text-xs focus:ring-2 focus:ring-teal-500/20"
                      />
                    </div>

                    {saveNoteSuccess && (
                      <div className="p-2.5 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 text-xs flex items-center gap-2">
                        <CheckCircle className="w-4 h-4" />
                        <span>Clinical notes saved to patient history.</span>
                      </div>
                    )}

                    <div className="flex items-center justify-between pt-2">
                      <Link
                        to={`/doctor/prescriptions?patientId=${appointment?.patientId}`}
                        target="_blank"
                        className="inline-flex items-center gap-1.5 text-xs text-teal-400 hover:text-teal-300 font-semibold"
                      >
                        <FilePlus className="w-4 h-4" />
                        <span>Prescribe Medications</span>
                      </Link>

                      <button
                        type="button"
                        disabled={savingNotes}
                        onClick={handleSaveNotes}
                        className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-semibold text-xs transition-colors"
                      >
                        {savingNotes ? 'Saving...' : 'Save Draft Notes'}
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="space-y-4">
                    <div className="p-4 rounded-lg bg-slate-800/80 border border-slate-700 space-y-2">
                      <span className="text-[10px] font-bold text-teal-400 uppercase tracking-wider">Your Doctor</span>
                      <h4 className="text-sm font-bold text-white">{appointment?.doctor.user.name}</h4>
                      <p className="text-xs text-slate-300">{appointment?.doctor.specialization}</p>
                      <p className="text-[11px] text-slate-300">{appointment?.doctor.qualifications}</p>
                    </div>

                    {appointment?.symptoms && (
                      <div className="p-4 rounded-lg bg-slate-800/80 border border-slate-700 space-y-1">
                        <span className="text-[10px] font-bold text-slate-600 uppercase tracking-wider">Your Reported Concern</span>
                        <p className="text-xs text-slate-300">"{appointment.symptoms}"</p>
                      </div>
                    )}

                    <div className="p-4 rounded-lg bg-teal-950/40 border border-teal-800/60 text-xs text-teal-300 space-y-1">
                      <span className="font-bold block">Patient Telemedicine Instructions:</span>
                      <p className="leading-relaxed">
                        Please remain in a quiet, well-lit room. Your doctor can issue prescriptions and diagnostic follow-up orders directly to your portal upon completing the visit.
                      </p>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              /* Live Chat */
              <div className="space-y-3">
                {chatMessages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`p-3 rounded-lg text-xs space-y-1 ${
                      msg.sender === user?.name
                        ? 'bg-teal-600 text-white ml-6'
                        : msg.sender === 'System'
                        ? 'bg-slate-800 text-slate-300 text-center'
                        : 'bg-slate-800 text-slate-200 mr-6'
                    }`}
                  >
                    <div className="flex justify-between items-center text-[10px] opacity-80">
                      <span className="font-bold">{msg.sender}</span>
                      <span>{new Date(msg.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                    </div>
                    <p className="leading-relaxed">{msg.text}</p>
                  </div>
                ))}
              </div>
            )}

          </div>

          {/* Chat Input if Chat Tab is Active */}
          {activeTab === 'CHAT' && (<>
            {chatError && <p role="alert" className="px-3 text-xs text-rose-300">{chatError}</p>}
            <form onSubmit={handleSendMessage} className="p-3 border-t border-slate-800 flex gap-2">
              <input
                type="text"
                value={inputMessage}
                maxLength={2000}
                onChange={(e) => setInputMessage(e.target.value)}
                placeholder="Write a message"
                aria-label="Consultation message"
                className="flex-1 p-2.5 rounded-xl bg-slate-800 border border-slate-700 text-xs text-white placeholder:text-slate-300 focus:outline-none focus:ring-1 focus:ring-teal-500"
              />
              <button
                type="submit"
                aria-label="Send message"
                disabled={sendingChat || !socket?.connected}
                className="p-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
          </>)}

        </div>

      </div>

    </div>
  );
};
