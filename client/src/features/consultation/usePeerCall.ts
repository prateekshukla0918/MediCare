import { useEffect, useRef, useState } from 'react';
import { Socket } from 'socket.io-client';
import { requestJson } from '../../lib/api';

type CallState = 'Waiting for participant' | 'Connecting' | 'Connected' | 'Reconnecting' | 'Connection failed';
type NetworkQuality = 'Measuring' | 'Good' | 'Reduced video' | 'Audio only';
type IceConfig = { iceServers: RTCIceServer[]; iceTransportPolicy?: RTCIceTransportPolicy };

export function usePeerCall(socket: Socket | null, appointmentId: string | undefined, role: string | undefined, enabled: boolean) {
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [state, setState] = useState<CallState>('Waiting for participant');
  const [quality, setQuality] = useState<NetworkQuality>('Measuring');
  const [metrics, setMetrics] = useState({ lossPercent: 0, rttMs: 0, jitterMs: 0, bitrateKbps: 0 });
  const [attempt, setAttempt] = useState(0);
  const [sharing, setSharing] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const shareAction = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    if (!enabled || !socket || !appointmentId) return;
    setMediaError(null);
    setLocalStream(null);
    setRemoteStream(null);
    setSharing(false);
    setState('Waiting for participant');
    const abort = new AbortController();
    let pc: RTCPeerConnection | undefined;
    let local: MediaStream | null = null;
    let remote: MediaStream | null = null;
    let screen: MediaStream | null = null;
    let camera: RTCRtpSender | undefined;
    let partner: string | null = null;
    let makingOffer = false;
    let ignoringOffer = false;
    let candidates: RTCIceCandidateInit[] = [];
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let statistics: ReturnType<typeof setInterval> | undefined;
    let generation = 0;
    let operations = Promise.resolve();
    let iceConfig: IceConfig | undefined;
    let stableReports = 0;
    let lastCounters: { received: number; lost: number; bytes: number; timestamp: number } | undefined;
    const room = { consultationId: appointmentId };
    const polite = role !== 'DOCTOR';

    function emit(event: string, fields: object = {}) {
      if (socket?.connected && !abort.signal.aborted) socket.emit(event, { ...room, ...fields });
    }

    function reportError() {
      if (!abort.signal.aborted) setState('Connection failed');
    }

    function serialize(operation: () => Promise<void>) {
      operations = operations.then(async () => {
        if (!abort.signal.aborted) await operation();
      }).catch(reportError);
    }

    function closePeer() {
      generation++;
      pc?.close();
      pc = undefined;
      camera = undefined;
      remote = null;
      candidates = [];
      ignoringOffer = false;
      lastCounters = undefined;
      stableReports = 0;
      clearTimeout(reconnect);
      clearInterval(statistics);
      if (!abort.signal.aborted) {
        setRemoteStream(null);
        setQuality('Measuring');
      }
    }

    async function collectStats(peer: RTCPeerConnection) {
      if (peer !== pc || peer.connectionState !== 'connected') return;
      const report = await peer.getStats();
      if (peer !== pc) return;
      let received = 0;
      let lost = 0;
      let bytes = 0;
      let jitter = 0;
      let rtt = 0;
      let timestamp = 0;
      report.forEach((row) => {
        if (row.type === 'inbound-rtp') {
          received += row.packetsReceived ?? 0;
          lost += row.packetsLost ?? 0;
          bytes += row.bytesReceived ?? 0;
          jitter = Math.max(jitter, row.jitter ?? 0);
          timestamp = Math.max(timestamp, row.timestamp);
        }
        if (row.type === 'candidate-pair' && row.nominated) rtt = row.currentRoundTripTime ?? 0;
      });
      const previous = lastCounters;
      lastCounters = { received, lost, bytes, timestamp };
      if (!previous || timestamp <= previous.timestamp) return;
      const lostDelta = Math.max(0, lost - previous.lost);
      const total = Math.max(1, received - previous.received + lostDelta);
      const loss = lostDelta / total;
      const bitrateKbps = Math.max(0, bytes - previous.bytes) * 8 / (timestamp - previous.timestamp);
      setMetrics({ lossPercent: Math.round(loss * 100), rttMs: Math.round(rtt * 1000), jitterMs: Math.round(jitter * 1000), bitrateKbps: Math.round(bitrateKbps) });
      if (screen || !camera || !local?.getVideoTracks().length) return;
      let settings: NetworkQuality;
      if (loss > 0.15 || rtt > 1 || jitter > 0.15) {
        stableReports = 0;
        await camera.replaceTrack(null);
        settings = 'Audio only';
      } else if (loss > 0.05 || rtt > 0.45 || jitter > 0.07) {
        stableReports = 0;
        await camera.replaceTrack(local.getVideoTracks()[0]);
        const parameters = camera.getParameters();
        if (parameters.encodings?.length) {
          parameters.encodings[0].maxBitrate = 180_000;
          parameters.encodings[0].scaleResolutionDownBy = 2;
          await camera.setParameters(parameters);
        }
        settings = 'Reduced video';
      } else {
        if (++stableReports < 3) return;
        await camera.replaceTrack(local.getVideoTracks()[0]);
        const parameters = camera.getParameters();
        if (parameters.encodings?.length) {
          parameters.encodings[0].maxBitrate = 1_500_000;
          parameters.encodings[0].scaleResolutionDownBy = 1;
          await camera.setParameters(parameters);
        }
        settings = 'Good';
      }
      if (peer === pc) setQuality(settings);
    }

    function createPeer() {
      if (!iceConfig) return;
      const peer = new RTCPeerConnection(iceConfig);
      pc = peer;
      remote = new MediaStream();
      setRemoteStream(remote);
      const audio = local?.getAudioTracks()[0];
      const video = screen?.getVideoTracks()[0] ?? local?.getVideoTracks()[0];
      if (audio && local) peer.addTrack(audio, local);
      else peer.addTransceiver('audio', { direction: 'recvonly' });
      camera = video && local
        ? peer.addTrack(video, screen ?? local)
        : peer.addTransceiver('video', { direction: 'sendrecv' }).sender;

      peer.ontrack = (event) => {
        if (peer !== pc || !remote) return;
        remote.addTrack(event.track);
        setRemoteStream(new MediaStream(remote.getTracks()));
      };
      peer.onicecandidate = (event) => {
        if (peer === pc && event.candidate) emit('webrtc_ice_candidate', { candidate: event.candidate.toJSON() });
      };
      peer.onnegotiationneeded = () => serialize(async () => {
        if (peer !== pc || !partner || peer.signalingState !== 'stable' || (polite && !peer.localDescription)) return;
        makingOffer = true;
        try {
          await peer.setLocalDescription();
          if (peer === pc) emit('webrtc_offer', { offer: peer.localDescription });
        } finally {
          makingOffer = false;
        }
      });
      peer.onconnectionstatechange = () => {
        if (peer !== pc) return;
        clearTimeout(reconnect);
        if (peer.connectionState === 'connected') {
          setState('Connected');
          return;
        }
        if (peer.connectionState === 'disconnected' || peer.connectionState === 'failed') {
          setState('Reconnecting');
          reconnect = setTimeout(() => {
            if (peer !== pc || !socket?.connected) return;
            peer.restartIce();
            reconnect = setTimeout(() => {
              if (peer === pc && peer.connectionState !== 'connected') reportError();
            }, 10_000);
          }, 1500);
        }
      };
      statistics = setInterval(() => { void collectStats(peer).catch(() => {}); }, 3000);
      return peer;
    }

    function setPartner(socketId: string) {
      if (!socketId || partner === socketId) return;
      closePeer();
      partner = socketId;
      setState('Connecting');
      createPeer();
    }

    const offer = ({ offer, senderId }: { offer: RTCSessionDescriptionInit; senderId: string }) => {
      serialize(async () => {
        if (!partner) setPartner(senderId);
        if (partner !== senderId || !pc) return;
        const peer = pc;
        const revision = generation;
        const collision = makingOffer || peer.signalingState !== 'stable';
        ignoringOffer = !polite && collision;
        if (ignoringOffer) return;
        await peer.setRemoteDescription(offer);
        for (const candidate of candidates.splice(0)) await peer.addIceCandidate(candidate);
        await peer.setLocalDescription();
        if (revision === generation) emit('webrtc_answer', { answer: peer.localDescription });
      });
    };
    const answer = ({ answer, senderId }: { answer: RTCSessionDescriptionInit; senderId: string }) => {
      serialize(async () => {
        const peer = pc;
        if (!peer || senderId !== partner || peer.signalingState !== 'have-local-offer') return;
        ignoringOffer = false;
        await peer.setRemoteDescription(answer);
        for (const candidate of candidates.splice(0)) await peer.addIceCandidate(candidate);
      });
    };
    const ice = ({ candidate, senderId }: { candidate: RTCIceCandidateInit; senderId: string }) => {
      serialize(async () => {
        if (!partner) setPartner(senderId);
        const peer = pc;
        if (!peer || senderId !== partner || ignoringOffer) return;
        if (!peer.remoteDescription) candidates.push(candidate);
        else await peer.addIceCandidate(candidate).catch(() => {});
      });
    };
    const peerPresent = ({ socketId }: { socketId: string }) => setPartner(socketId);
    const peerLeft = ({ socketId }: { socketId: string }) => {
      if (socketId !== partner) return;
      partner = null;
      closePeer();
      setState('Waiting for participant');
    };
    const join = () => { if (iceConfig) emit('join_consultation'); };
    const disconnected = () => {
      partner = null;
      closePeer();
      setState('Reconnecting');
    };

    socket.on('connect', join);
    socket.on('disconnect', disconnected);
    socket.on('peer_present', peerPresent);
    socket.on('peer_joined', peerPresent);
    socket.on('peer_left', peerLeft);
    socket.on('webrtc_offer', offer);
    socket.on('webrtc_answer', answer);
    socket.on('webrtc_ice_candidate', ice);

    shareAction.current = async () => {
      if (!navigator.mediaDevices?.getDisplayMedia || !camera || abort.signal.aborted) return;
      async function stopShare() {
        screen?.getTracks().forEach((track) => track.stop());
        screen = null;
        if (abort.signal.aborted) return;
        setSharing(false);
        await camera?.replaceTrack(local?.getVideoTracks()[0] ?? null);
      }
      try {
        if (screen) return await stopShare();
        const capture = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
        const track = capture.getVideoTracks()[0];
        if (!track || abort.signal.aborted || !camera) {
          capture.getTracks().forEach((item) => item.stop());
          return;
        }
        screen = capture;
        track.addEventListener('ended', () => { void stopShare().catch(reportError); }, { once: true });
        await camera.replaceTrack(track);
        setSharing(true);
      } catch {
        if (!abort.signal.aborted) setMediaError('Screen sharing could not start.');
      }
    };

    async function initialize() {
      try {
        iceConfig = await requestJson<IceConfig>(`/api/consultations/${appointmentId}/ice`, { signal: abort.signal });
        try {
          local = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
        } catch {
          if (abort.signal.aborted) return;
          try {
            local = await navigator.mediaDevices.getUserMedia({ audio: true });
            if (!abort.signal.aborted) setMediaError('Camera is unavailable. Your microphone is active.');
          } catch {
            if (!abort.signal.aborted) setMediaError('Camera and microphone access are unavailable. You can still receive media and use chat.');
          }
        }
        if (abort.signal.aborted) {
          local?.getTracks().forEach((track) => track.stop());
          return;
        }
        setLocalStream(local);
        if (socket?.connected) join();
      } catch {
        reportError();
      }
    }

    void initialize();

    return () => {
      emit('leave_consultation');
      abort.abort();
      closePeer();
      local?.getTracks().forEach((track) => track.stop());
      screen?.getTracks().forEach((track) => track.stop());
      shareAction.current = null;
      socket.off('connect', join);
      socket.off('disconnect', disconnected);
      socket.off('peer_present', peerPresent);
      socket.off('peer_joined', peerPresent);
      socket.off('peer_left', peerLeft);
      socket.off('webrtc_offer', offer);
      socket.off('webrtc_answer', answer);
      socket.off('webrtc_ice_candidate', ice);
    };
  }, [socket, appointmentId, enabled, role, attempt]);

  return { localStream, remoteStream, state, quality, metrics, sharing, mediaError, shareScreen: () => shareAction.current?.(), retry: () => setAttempt((value) => value + 1) };
}
