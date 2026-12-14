import helmet from 'helmet';
import prisma from './prisma';
import { stopTracing } from './ops/tracing';
import { logger, observeHttp, registry } from './ops/telemetry';
import express from 'express';
import http from 'http';
import cors from 'cors';
import { authConfig } from './config/auth';
import { Server as SocketIOServer } from 'socket.io';

import memoryRoutes from './modules/memory/routes';
import timelineRoutes from './modules/timeline/routes';
import waitlistRoutes from './modules/waitlist/routes';
import authRoutes from './routes/auth.routes';
import doctorRoutes from './routes/doctor.routes';
import appointmentRoutes from './routes/appointment.routes';
import consultationRoutes from './routes/consultation.routes';
import prescriptionRoutes from './routes/prescription.routes';
import medicalRecordRoutes from './routes/medical-record.routes';
import followUpRoutes from './routes/followup.routes';
import notificationRoutes from './routes/notification.routes';
import adminRoutes from './routes/admin.routes';
import analyticsRoutes from './routes/analytics.routes';
import { setupSocketIO } from './socket';
import { invalidateAnalyticsOnWrite, disconnectAnalyticsCache } from './modules/analytics/cache';
import { connectSocketRedis } from './modules/events/redis';
import { handleHttpError } from './http/errors';
import { openApi } from './http/openapi';
import { disconnectAuthLimiter, isAllowedOrigin, protectRequestOrigin } from './modules/identity/request-policy';

const app = express();
const proxyHops = Number(process.env.TRUST_PROXY_HOPS ?? 0);
if (!Number.isInteger(proxyHops) || proxyHops < 0 || proxyHops > 3) {
  throw new Error('TRUST_PROXY_HOPS must be an integer from 0 to 3');
}
if (proxyHops) app.set('trust proxy', proxyHops);
app.disable('x-powered-by');
app.use(helmet());
app.use(observeHttp);
const server = http.createServer(app);

const io = new SocketIOServer(server, {
  allowRequest: (req, callback) => callback(null, !req.headers.origin || isAllowedOrigin(req.headers.origin)),
  cors: {
    origin: (origin, callback) => callback(null, !origin || isAllowedOrigin(origin)),
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
  },
});

setupSocketIO(io);
const disconnectRedis = process.env.REDIS_URL ? connectSocketRedis(io, process.env.REDIS_URL) : undefined;
server.once('close', () => { disconnectRedis?.(); disconnectAnalyticsCache(); disconnectAuthLimiter(); });

// Middleware
app.use(cors({ origin: (origin, callback) => callback(null, !origin || isAllowedOrigin(origin)), credentials: true }));
app.use(protectRequestOrigin);
app.use(invalidateAnalyticsOnWrite);
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Health Check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    service: 'MediConnect Telemedicine Backend API',
    version: '1.0.0',
  });
});

app.get('/api/ready', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ready' });
  } catch {
    res.status(503).json({ status: 'unavailable' });
  }
});

app.get('/internal/metrics', async (_req, res) => {
  res.set('Content-Type', registry.contentType).send(await registry.metrics());
});

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/doctors', doctorRoutes);
app.use('/api/appointments', appointmentRoutes);
app.use('/api/waitlist', waitlistRoutes);
app.use('/api/timeline', timelineRoutes);
app.use('/api/history', memoryRoutes);
app.use('/api/consultations', consultationRoutes);
app.use('/api/prescriptions', prescriptionRoutes);
app.use('/api/medical-records', medicalRecordRoutes);
app.use('/api/follow-ups', followUpRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/admin/analytics', analyticsRoutes);

app.get('/api/openapi.json', (_req, res) => res.json(openApi));
app.use(handleHttpError);

const port = Number(process.env.PORT ?? 5001);
const host = authConfig.demoEnabled ? 'localhost' : process.env.HOST ?? 'localhost';
server.listen(port, host, () => {
  const address = server.address();
  console.log(`🚀 MediConnect API Server listening on port ${typeof address === 'object' ? address?.port : port}`);
  console.log(`📡 WebSocket & WebRTC Signaling active`);
});


let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Server shutting down');
  const timer = setTimeout(() => process.exit(1), 10000);
  timer.unref();
  io.local.disconnectSockets(true);
  server.close(async () => {
    await Promise.allSettled([prisma.$disconnect(), stopTracing()]);
    clearTimeout(timer);
    process.exitCode = 0;
  });
  server.closeIdleConnections();
}
process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));
