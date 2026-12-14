import { Server as SocketIOServer } from 'socket.io';
import { z } from 'zod';
import { isSessionActive, sessionCookie, verifySession } from './modules/identity/session';
import { chatInput, persistChat } from './modules/consultations/chat';
import prisma from './prisma';

const roomRequest = z.object({ consultationId: z.string().min(1).max(100) });
const identity = z.object({ sub: z.string(), jti: z.string(), exp: z.number() });

async function findSocketUser(userId: string) {
  return prisma.user.findFirst({
    where: { id: userId, status: { not: 'SUSPENDED' } },
    select: { id: true, role: true, name: true },
  });
}

export function setupSocketIO(io: SocketIOServer) {
  io.use(async (socket, next) => {
    try {
      const token = sessionCookie(socket.handshake.headers.cookie) ?? socket.handshake.auth.token;
      const claims = await verifySession(token);
      if (!claims) return next(new Error('Unauthorized'));
      socket.data.identity = claims;
      next();
    } catch {
      next(new Error('Unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    const claims = identity.parse(socket.data.identity);
    void socket.join(`user:${claims.sub}`);

    async function handleRoom(
      payload: unknown,
      requireJoined: boolean,
      handle: (room: string, user: NonNullable<Awaited<ReturnType<typeof findSocketUser>>>, recipients: string[]) => Promise<void> | void,
      otherParticipantOnly = false,
    ) {
      const parsed = roomRequest.safeParse(payload);
      if (!parsed.success) return;
      const appointmentId = parsed.data.consultationId;
      const room = `consultation:${appointmentId}`;
      if (requireJoined && !socket.rooms.has(room)) return;

      try {
        if (claims.exp <= Date.now() / 1000 || !(await isSessionActive(claims.jti, claims.sub))) {
          socket.disconnect();
          return;
        }
        const appointment = await prisma.appointment.findFirst({
          where: { id: appointmentId, status: { in: ['CONFIRMED', 'IN_PROGRESS'] } },
          select: {
            patient: { select: { user: { select: { id: true, status: true } } } },
            doctor: { select: { user: { select: { id: true, status: true } } } },
          },
        });
        if (!appointment) return;
        const participants = [appointment.patient.user, appointment.doctor.user]
          .filter((user) => user.status !== 'SUSPENDED');
        if (!participants.some((user) => user.id === claims.sub)) return;
        const user = await findSocketUser(claims.sub);
        if (!user || !socket.connected) return;

        const peers = await io.in(room).fetchSockets();
        const recipients = (await Promise.all(peers.map(async (peer) => {
          const result = identity.safeParse(peer.data.identity);
          if (!result.success) return null;
          const session = result.data;
          if ((otherParticipantOnly && session.sub === claims.sub) || session.exp <= Date.now() / 1000 || !participants.some((participant) => participant.id === session.sub)) return null;
          return await isSessionActive(session.jti, session.sub) ? peer.id : null;
        }))).filter((peerId): peerId is string => peerId !== null);
        await handle(room, user, recipients);
      } catch {
        socket.emit('consultation_error', { message: 'Consultation communication unavailable' });
      }
    }

    socket.on('join_consultation', (payload: unknown, acknowledge?: (joined: boolean) => void) => {
      void handleRoom(payload, false, async (room) => {
        if (socket.rooms.has(room)) {
          if (typeof acknowledge === 'function') acknowledge(true);
          return;
        }
        await socket.join(room);
        if (typeof acknowledge === 'function') acknowledge(true);
        await handleRoom(payload, true, async (_room, user, peers) => {
          if (peers.length) {
            socket.emit('peer_present', { socketId: peers[peers.length - 1] });
            io.to(peers).emit('peer_joined', { socketId: socket.id, role: user.role, name: user.name });
          }
        }, true);
      }, true);
    });

    socket.on('consultation_chat', (payload: unknown, acknowledge?: (ok: boolean) => void) => {
      const parsed = roomRequest.extend({ message: chatInput }).safeParse(payload);
      if (!parsed.success) return;
      void handleRoom(payload, true, async (_room, user, recipients) => {
        const message = await persistChat(parsed.data.consultationId, user, parsed.data.message);
        if (recipients.length) io.to(recipients).emit('consultation_chat', message);
        if (typeof acknowledge === 'function') acknowledge(true);
      });
    });

    for (const [event, field] of [
      ['webrtc_offer', 'offer'],
      ['webrtc_answer', 'answer'],
      ['webrtc_ice_candidate', 'candidate'],
    ] as const) {
      socket.on(event, (payload: unknown) => {
        const parsed = z.object({ [field]: z.record(z.string(), z.unknown()) }).safeParse(payload);
        if (!parsed.success) return;
        void handleRoom(payload, true, (_room, _user, recipients) => {
          if (recipients.length) io.to(recipients).except(socket.id).emit(event, {
            [field]: parsed.data[field], senderId: socket.id,
          });
        }, true);
      });
    }

    socket.on('media_state_change', (payload: unknown) => {
      const parsed = z.object({ isAudioMuted: z.boolean(), isVideoOff: z.boolean() }).safeParse(payload);
      if (!parsed.success) return;
      void handleRoom(payload, true, (_room, _user, recipients) => {
        if (recipients.length) io.to(recipients).except(socket.id).emit('peer_media_state', { ...parsed.data, senderId: socket.id });
      });
    });

    socket.on('leave_consultation', (payload: unknown) => {
      void handleRoom(payload, true, async (room, user, recipients) => {
        await socket.leave(room);
        if (recipients.length) io.to(recipients).except(socket.id).emit('peer_left', { socketId: socket.id, name: user.name });
      }, true);
    });
  });
}
