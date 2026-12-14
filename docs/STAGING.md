# MediConnect staging rehearsal and rollout

Run the local rehearsal against disposable project-scoped PostgreSQL and Redis. It uses temporary TLS and session configuration and a harmless scanner signature. The complete check needs Docker Compose, Node.js, installed server dependencies and free local ports.

```bash
npm ci --prefix server
MEDICONNECT_SMOKE_FULL=1 bash tests/deploy/compose-smoke.sh
```

Set `MEDICONNECT_SMOKE_PREVIOUS_API_IMAGE` to a previously built local API image to rehearse a replica rollback against the migrated disposable database.

## External staging procedure

1. Obtain deployment approval and an isolated TLS staging host, disposable PostgreSQL database, private Redis, private bucket and scoped service identity. Use synthetic records. Set the public origin and choose a TURN address and relay port range reachable by test clients.
2. Build and scan the web and API images and build the migration image separately. Record the image digests, previous deployed digests, migration version and database backup reference. Restore that backup into a disposable rehearsal database and confirm the prior API image can still read the incoming schema.
3. Set credentials outside the checkout. Use `APP_DATABASE_URL`, `APP_JWT_SECRET`, and `APP_ORIGINS` for Compose. Provision TLS certs through the deployment environment and mount the directory through `MEDICONNECT_TLS_DIRECTORY`. Pass S3/ClamAV, TURN, consented AI and telemetry settings only when those services are available. See [server environment examples](../server/.env.example) and [application Compose inputs](../compose.yaml).
4. Start the database and Redis and verify readiness. Run the versioned migration image once as a release job. Check that it exits successfully and that the schema matches the release. Start the worker and roll out the API replicas individually behind the TLS edge. Attach monitoring from the private network.
5. Run authorized synthetic registration, sign-in, booking, document upload/download and two-browser consultation checks. Verify a background job completes and the TLS edge rejects metrics access. Test relay connectivity from an external test client. Observe queue lag and errors during a replica restart.
6. To roll back a compatible application release, redeploy the recorded prior API, worker and web digests. Keep PostgreSQL and the outbox intact, change one API replica at a time and verify the existing session after each replacement. If migration compatibility fails, stop rollout and reconcile writes with the database operator before considering any restore.

With the bundled ClamAV profile, the initial start requires access to the signatures mirror. Persist the scanner database volume and schedule regular `freshclam --config-file=/etc/clamav/freshclam.conf` updates through the operator. The local rehearsal supplies a single harmless test signature and is evidence of scanner integration only. Use current signatures for an operational environment.

## Existing SQLite installations

Use [server/.env.example](../server/.env.example) as a reference for your untracked `server/.env`. Preserve your existing database URL. Set `JWT_SECRET` to a unique value generated with `openssl rand -hex 32`. Replacing the signing key requires users to sign in again. Enable the two optional demo settings only with a synthetic local database. Demo mode binds the API to localhost.

For a brand-new local SQLite database, set its path in `server/.env` and run `npm --prefix server run prisma:push` to create the schema. Seed only a disposable demo database.

For an existing SQLite database, back it up and apply the additive patches in order before starting the new API. Use fresh database credentials and configure `APP_ORIGINS` to the browser-facing HTTPS origins on production deployments.

```bash
cd server
npm run prisma:generate
npx prisma db execute --schema prisma/schema.prisma --file prisma/patches/001-auth-session.sql
npx prisma db execute --schema prisma/schema.prisma --file prisma/patches/002-clinic-scheduling.sql
npx prisma db execute --schema prisma/schema.prisma --file prisma/patches/003-booking-lifecycle.sql
npx prisma db execute --schema prisma/schema.prisma --file prisma/patches/004-outbox.sql
npx prisma db execute --schema prisma/schema.prisma --file prisma/patches/005-waitlist.sql
npx prisma db execute --schema prisma/schema.prisma --file prisma/patches/006-consultation-chat.sql
npx prisma db execute --schema prisma/schema.prisma --file prisma/patches/007-consent-capture.sql
npx prisma db execute --schema prisma/schema.prisma --file prisma/patches/008-soap-review.sql
cd ..
```

From the project root:
```bash
npm run dev
```
- **Frontend:** [http://localhost:3000](http://localhost:3000)
- **Backend API:** [http://localhost:5001](http://localhost:5001)

## Rehearse a PostgreSQL migration

The default local workflow still supports SQLite. For PostgreSQL, start the local `postgres` Compose service after setting `MEDICONNECT_POSTGRES_PASSWORD` in your shell, or use a separate PostgreSQL 17 server.

1. Make a consistent, protected SQLite snapshot. Use SQLite's backup facility or stop writes before creating a snapshot. Never use a live database as the import source.
2. Export `DATABASE_URL` for a new PostgreSQL database. Run `npm run prisma:postgres:generate` and `npm run prisma:postgres:deploy` from `server`.
3. Run `npm run prisma:postgres:import -- --from-snapshot /absolute/path/to/snapshot.db`. The importer requires an empty target, inserts in foreign-key order, checks counts, and rolls back the complete load on a failure. It preserves timestamps as UTC instants, rounds fees to two decimal places, and retires existing sessions.
4. Verify the migrated database before starting the application on it. Retain the SQLite snapshot for rollback. Writes after cutover need reconciliation before rolling back.
5. Run `npm run prisma:generate` before switching the generated client back to SQLite. Run `npm run prisma:postgres:check` to check schema synchronization.

To rehearse against a fresh disposable PostgreSQL cluster with native binaries, set `PG_BIN_DIR` to the directory containing `initdb` and `postgres`, generate the PostgreSQL Prisma client, then run `node --test tests/postgres-rehearsal.cjs` from `server`. The rehearsal includes a cold backup restore.

Clinic scheduling defaults to UTC for existing profiles. Slot times and buffer intervals follow each clinic's configured IANA time zone. PostgreSQL rejects overlapping active intervals even when requests race. Existing overlaps or invalid intervals cause the scheduling migration to roll back for operator review. Apply each numbered SQLite patch once and skip patches already applied.

### Private document storage

Development can use the protected local document directory. The optional Compose `documents` profile provides MinIO and a ClamAV scanner. Create a private bucket, configure an application identity with scoped bucket access, and set the application's `DOCUMENT_BUCKET`, `S3_ENDPOINT`, AWS credentials and scanner host/port. Production upload requires object storage and a reachable scanner. Configure encryption on the bucket and use `DOCUMENT_SSE=AES256` where the provider supports that header.

Existing data URLs are validated and scanned when downloaded. Old placeholder paths with no stored bytes are unavailable. Download links expire after 60 seconds, are tied to the authenticated actor, and recheck sharing permissions when redeemed.

### Background reminders and socket replicas

Start Redis, set `REDIS_URL` in API and worker environments, then run `npm run build` and `npm run worker` from `server`. Redis should use AOF persistence and a no-eviction policy. Failed jobs remain visible in BullMQ for operator retry. Booking commits the outbox row with the appointment even when Redis is offline. Reconnect reloads notifications from the API. Deploy Socket.IO replicas with WebSocket support and sticky routing for clients that use long polling.

Patients can join a doctor's waitlist from the doctor profile and claim or decline a slot in My Appointments. The worker offers newly released slots to the oldest eligible request, holding the time for up to 15 minutes. Decline or expiry allows the next eligible patient to receive an offer.

### Live consultations

For local peer calls, open the same appointment in separate patient and doctor browser contexts and grant microphone and camera access. Configure the optional coturn service for networks that need relaying. Set `TURN_URLS` and `TURN_SECRET` for the API, and use the same secret for coturn. `TURN_RELAY_ONLY=true` requires TURN for testing. Production TURN deployments need a public relay address, TLS and controlled ingress. Chat saves before acknowledgement and reloads from the authorized message history.

### Consent and transcription

Transcription is disabled by default. For a local Whisper-compatible service, configure `TRANSCRIPTION_PROVIDER=whisper` and `TRANSCRIPTION_ENDPOINT` with its audio transcription URL. The worker sends each consenting participant's microphone track as separately attributed segments. Use a provider and retention policy approved for the data being processed. `TRANSCRIPTION_PROVIDER=synthetic` is a development-only adapter with visibly labelled fixture output.

A consent revision ties each accepted segment to both participants' permission. Withdrawal rejects further uploads for that revision and queues deletion for pending audio. The worker checks consent again before publishing transcription results. It deletes raw audio after processing and schedules a purge after 15 minutes. That deadline depends on worker and storage availability.

Enable optional SOAP generation with `SOAP_PROVIDER=openai-compatible`, `SOAP_ENDPOINT` and `SOAP_MODEL`. The endpoint must accept the chat-completions request format. A clinician can review the draft and transcript citations from a completed consultation, edit the content and explicitly sign a version. Generation never saves an approved medical note or issues a prescription. `SOAP_PROVIDER=synthetic` produces review fixtures that cannot be signed.

### Patient history search

For PostgreSQL with pgvector, apply the base migrations first. Enable the optional index using `npx prisma db execute --schema prisma/postgresql/schema.prisma --file prisma/postgresql/enable-medical-memory.sql` from `server`, then set `MEDICAL_MEMORY_ENABLED=true` for the API and worker.

The verified care team's patient detail page supports a reindex request and cited history search. The worker indexes text PDFs, prior visit notes, prescriptions and signed clinical notes. The index checks patient and source permissions at retrieval time, including shared-document consent. Keyword search needs no model server. To enable semantic retrieval, configure a compatible 384-dimensional embeddings endpoint and rebuild the index. Summaries quote authorized passages. Scanned PDFs without extractable text require an OCR pipeline. `SOAP_USE_HISTORY=true` supplies bounded authorized background context with the current transcript still required for draft citations.

## Deployment and operations

- Build the server, worker and web edge with the Dockerfiles in the repository. The `app` Compose profile runs a one-time migration, two API replicas, the worker and Nginx. Build first with `docker compose --profile app build api migrate web`. Populate `APP_DATABASE_URL`, `APP_JWT_SECRET`, the PostgreSQL password and the Grafana admin password in your deployment environment. The `documents` and `media` profiles add optional supporting services.
- For HTTPS, combine `compose.yaml` and `deploy/compose.tls.yaml`. Mount your TLS certificate files and set `APP_ORIGINS` to the public HTTPS origin. The localhost HTTPS port in the override is 58443. Adapt routing and port mappings to your TLS termination design.
- Production can use ECS for the API and worker, an ALB for TLS, RDS PostgreSQL with approved extensions, ElastiCache Redis and a private S3 bucket. Keep metrics and Redis off public ingress. Configure sticky routing for Socket.IO long polling or use WebSocket-only clients behind the load balancer.
- Prometheus scrapes the internal API metrics. Grafana provisions the request-rate, latency, server-error and booking-conflict dashboard. Structured request logs omit request bodies, query strings and credentials.
- Run `deploy/postgres/backup.sh` and `deploy/postgres/restore.sh` with separate libpq connection settings, exposed through environment or a protected service/passfile. The restore command rejects a nonempty target. Use the matching `backup-encrypted.sh` and `restore-encrypted.sh` wrappers for streaming age encryption. Keep the recovery identity outside the source tree and rehearse recovery into a disposable database.
- GitHub Actions checks builds, API and browser tests and scans built images. This repository does not publish images or deploy externally by default.
