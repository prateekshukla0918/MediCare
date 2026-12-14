# MediConnect 2.0 technical walkthrough

MediConnect connects four stages of a virtual visit. A patient discovers and books care, the doctor conducts the consultation, both parties can see the appropriate follow-up records, and administrators manage the platform. The technical distinction is how the app coordinates those stages across transactions, realtime media, background workers, private storage, and optional AI while preserving who can read or change each piece of data.

**Try it first.** After starting the local demo, visit [http://localhost:3000](http://localhost:3000). Open **Demo** in the header to switch between synthetic patient, doctor, and admin accounts. [Start a fresh local demo](../README.md#quick-start-with-synthetic-data) or [inspect the screenshots](../README.md#screenshots).

## 1. The complete workflow

```mermaid
flowchart TD
    Public["Home, doctor directory, and public profiles"]
    Patient["Patient signs in"]
    Doctor["Doctor registers and submits professional details"]
    Review{"Administrator approves doctor?"}
    Schedule["Doctor sets weekly hours, timezone, duration, and buffer"]
    Slot["Patient selects an available slot"]
    Write{"Database accepts the reservation?"}
    Booking["Appointment confirmed and consultation linked"]
    Manage["Patient appointment list and doctor calendar"]
    Cancel["Cancellation frees slot"]
    Wait["Worker offers eligible patient a time-limited hold"]
    Visit["Authorized browser visit with video, audio, notes, and chat"]
    Consent{"Both participants enable optional recording?"}
    Transcribe["Worker transcribes authorized audio segments"]
    End["Doctor completes consultation"]
    Draft["Optional cited SOAP draft"]
    Sign["Treating doctor reviews, edits, and signs"]
    Care["Prescriptions, follow-ups, and patient timeline"]
    History["Optional authorized history search"]
    Ops["Admin oversight, audits, and analytics"]
    Doctor --> Review
    Review -->|Approved| Schedule
    Review -->|Rejected| Doctor
    Schedule --> Public
    Public --> Patient --> Slot --> Write
    Write -->|Conflict| Slot
    Write -->|Committed| Booking --> Manage
    Manage -->|Reschedule| Slot
    Manage -->|Cancel| Cancel --> Wait
    Wait -->|Claim approved| Booking
    Manage -->|Join| Visit --> Consent
    Consent -->|Yes| Transcribe --> End
    Consent -->|No| End
    End --> Care --> History
    End -->|If configured and requested| Draft --> Sign --> History
    Booking --> Ops
    End --> Ops
```

The HTTP request confirms the booking. A reminder or a waitlist offer can arrive afterward through workers. The call can finish without recording or AI. Prescriptions and follow-up instructions are created by the treating doctor through their own workflows.

## 2. Routes and what happens on each page

| Workspace | Route | What the page does and what it uses |
| --- | --- | --- |
| Public | `/` | Explains booking and in-browser visits, then routes name or specialty searches to the doctor directory. |
| Public | `/doctors` | Lists eligible verified profiles with search, filters and slot selection. Requests doctor and availability data before a patient submits a booking. |
| Public | `/doctors/:id` | Shows one doctor's credentials and available times. Provides a second booking entry point and a waitlist option for eligible patients. |
| Public | `/auth` | Handles registration and sign-in. Patients and doctors register through the same screen. Doctor applications require review. |
| Public | `/how-it-works` | Explains discovery, booking, joining the browser visit, and finding follow-up care. |
| Public | `/about` | Explains doctor verification, document sharing, and recording consent. |
| Patient | `/patient/dashboard` | Summarizes upcoming and completed visits, prescriptions, and pending follow-ups. |
| Patient | `/patient/appointments` | Shows visits by status, allows an eligible visit to be opened, moved, or cancelled, and lets the patient manage waitlist offers. |
| Patient | `/patient/records` | Manages health profile information, private uploads, authorized downloads, document sharing, and deletion. |
| Patient | `/patient/prescriptions` | Opens issued prescriptions and medication instructions, with browser printing. |
| Patient | `/patient/follow-ups` | Reads the treating doctor's follow-up instructions and current status. |
| Patient | `/patient/profile` | Saves identity fields such as name, phone, and date of birth through a validated profile API. |
| Doctor | `/doctor/dashboard` | Summarizes the schedule and provides access to the next consultation, patient chart, and prescription management. |
| Doctor | `/doctor/calendar` | Shows the schedule in day or week view and opens a linked consultation. |
| Doctor | `/doctor/patients` | Lists patients tied to eligible appointments and links to their charts. |
| Doctor | `/doctor/patients/:id` | Shows authorized chart data, timeline and records, supports follow-up creation, and exposes optional history search and reindexing. |
| Doctor | `/doctor/prescriptions` | Issues a prescription for an eligible encounter and saves medication rows, instructions, and the patient/doctor relationship. |
| Doctor | `/doctor/availability` | Sets working windows, visit duration, buffers, and clinic settings that feed appointment availability. |
| Doctor | `/doctor/profile` | Updates professional information displayed on the public profile. |
| Shared | `/consultation/:appointmentId` | Runs the authorized WebRTC call and durable chat. Shows recording consent and allows the treating doctor to save notes, finish the visit, and review an optional SOAP draft. |
| Admin | `/admin/overview` | Shows aggregate platform activity, verification backlog, and recent audit events. |
| Admin | `/admin/verification` | Reviews submitted doctor details and approves or rejects public booking access. |
| Admin | `/admin/users` | Searches accounts and administers account status. |
| Admin | `/admin/appointments` | Filters and monitors appointments across the platform for operational oversight. |
| Admin | `/admin/analytics` | Queries filtered aggregates, displays charts, and downloads authenticated CSV exports. |
| Admin | `/admin/audit-logs` | Shows events such as account decisions and recorded appointment or clinical actions. |

The header also provides the notification panel, account controls, and the development-only demo switcher. Authentication and role checks on the server apply even if the frontend can display a page. An administrator's oversight role does not grant general access to private charts. [React route definitions](../client/src/App.tsx) · [API registration](../server/src/index.ts) · [Clinical access policy](../server/src/modules/clinical/access.ts)

## 3. Architecture and technology map

```mermaid
flowchart LR
    Browser["React in the browser"]
    Vite["Vite development proxy"]
    Nginx["Nginx TLS edge in Compose"]
    Api["Express API and Socket.IO replicas"]
    SQLite[("SQLite for quick-start development")]
    PG[("PostgreSQL and optional pgvector")]
    Redis[("Redis for queues, replica fanout, and cache")]
    Worker["Relay and BullMQ worker"]
    Scan["ClamAV scanner"]
    Store[("Private MinIO or S3-compatible bucket")]
    Models["Whisper, SOAP LLM, and embedding endpoints"]
    TURN["coturn media relay"]
    Telemetry["Prometheus, Grafana, and optional OTLP"]

    Browser -->|Development REST and sockets| Vite --> Api
    Browser -->|HTTPS and sockets| Nginx --> Api
    Browser <-->|Media relay when needed| TURN
    Api -->|Development persistence| SQLite
    Api -->|Compose persistence| PG
    Api <--> Redis
    Api --> Scan
    Api --> Store
    PG -->|Committed outbox entries| Worker
    Worker <--> Redis
    Worker --> PG
    Worker --> Store
    Worker --> Models
    Api --> Telemetry
    Worker --> Telemetry
```

| Technology | Where it is used |
| --- | --- |
| React, React Router, TypeScript, Tailwind CSS, Inter | Role workspaces, lazy-loaded pages, consultation controls, and responsive UI. |
| Vite, TanStack Query, Recharts | Development bundling and HTTP/socket proxy, date-keyed slot and appointment caching, and admin charts. |
| Express, Zod, Prisma | HTTP routing, selected input validation, data access and transactions. The API and worker share domain logic. |
| bcrypt, JWT, HttpOnly cookies | Password verification and revocable browser sessions. The database records session state so a valid signature alone cannot revive a revoked session. |
| SQLite, PostgreSQL, pgvector | SQLite supports the quick-start demo. PostgreSQL supplies cross-request scheduling constraints, and pgvector powers optional semantic retrieval. |
| Socket.IO, WebRTC, coturn | Realtime application signaling and events, browser audio/video transport, and TURN relay when browsers need it. |
| Redis, BullMQ, transactional outbox | Shared event delivery, retries, waitlist expiry and reminder jobs. Redis also supports analytics cache and shared authentication throttling. |
| MinIO/S3, ClamAV | Private bytes and quarantine checks. Database rows retain metadata and permissions. |
| Whisper, Qwen, BGE | Speech transcription, structured SOAP note drafting, and semantic document embeddings. These are optional provider-backed features. |
| Docker Compose and Nginx | Build and run the split services, including API replicas, PostgreSQL, Redis and supporting profiles. |
| Pino, Prometheus, Grafana, OpenTelemetry, age | Redacted structured logs, metrics, dashboards, scoped traces, and encrypted backup rehearsal. |
| GitHub Actions, Playwright, axe, Vitest, Node tests, k6, Trivy | CI definitions, browser and accessibility tests, integration and unit checks, read-load measurement, and image scanning. |

The quick start uses Vite, Express and SQLite with synthetic data. Docker, the worker, TURN relay, document scanning, and model servers are separate capabilities. Each can be demonstrated with its own verified local setup or with the applicable Compose profiles. [Local setup](../README.md#quick-start-with-synthetic-data) · [Compose configuration](../compose.yaml)

## 4. How a booking stays correct under concurrent requests

1. The clinician sets availability. The backend computes clinic-local slots, applies the service duration and buffer, and stores visits as UTC instants. This avoids accepting ambiguous or nonexistent clinic times during daylight-saving changes.
2. The patient sees available times from the directory or doctor profile. The API recalculates availability at submission, because another request may have taken the displayed slot.
3. The booking transaction persists the appointment, associated consultation, audit information and outbox work. The idempotency key is scoped to the actor and operation, and a request digest binds it to the original input. Repeating a valid request can recover its prior result.
4. PostgreSQL uses a GiST exclusion constraint and a half-open time range for active appointments with the same doctor. The database checks overlapping ranges, including the buffer. Adjacent ranges can coexist. If two writers race for the same active interval, one commits and the conflicting request receives HTTP 409.
5. Rescheduling and cancellation check eligibility and expected version. A cancellation can queue release work for the next eligible waitlist entry. Claiming the resulting expiring hold is itself transactional.

```mermaid
sequenceDiagram
    participant A as Patient A
    participant B as Patient B
    participant API as Booking API
    participant PG as PostgreSQL
    participant W as Outbox worker
    A->>API: Request a slot with an idempotency key
    B->>API: Request the same slot
    API->>PG: Competing transactions for the same doctor and interval
    PG-->>API: One commit and one exclusion conflict
    API-->>A: Booking confirmed in this example
    API-->>B: Conflict and refresh availability
    W->>PG: Read committed reminder work
    W-->>A: Deliver or replay the notification
```

**Why it is challenging.** Read-then-write checks can both observe an empty slot. The final invariant must survive concurrency at the database. Clinic timezones, buffers, retries, and expiring waitlist holds all affect what counts as a valid reservation. [Scheduling service](../server/src/modules/appointments/schedule.ts) · [PostgreSQL constraint](../server/prisma/postgresql/migrations/202612130002_scheduling/migration.sql) · [Waitlist logic](../server/src/modules/waitlist/offers.ts)

## 5. How realtime consultation and background work fit together

### WebRTC call and persistent chat

1. The room authorizes the appointment participant and moves an eligible consultation into progress. The browser obtains ICE configuration from the API, including short-lived TURN credentials when configured.
2. Both browsers open microphone and camera tracks with permission. Offers, answers and ICE candidates travel through the authenticated Socket.IO room. Audio and video travel via the negotiated WebRTC path, either direct or relayed by coturn.
3. Screen sharing replaces the outgoing video track. Call statistics such as loss, round-trip time and jitter drive reduced video or audio-only behavior. Recovery can restore video and trigger ICE restart.
4. A chat message is authorized and saved with a client-generated identifier before acknowledgement. On reload or reconnect, the client replays persisted messages after its last checkpoint. Only authorized participants receive room events.
5. The treating doctor can save notes during the visit and explicitly complete both the appointment and consultation. The completion state is durable and guides what actions are allowed afterward.

**Why it is challenging.** HTTP, WebSockets, and media have separate connection lifecycles. A healthy website does not guarantee working peer media. Durable chat and room authorization must continue to work when a browser or API replica reconnects. [WebRTC hook](../client/src/features/consultation/usePeerCall.ts) · [Socket authorization](../server/src/socket.ts) · [Chat persistence](../server/src/modules/consultations/chat.ts)

### Outbox, Redis, and BullMQ

The transaction writes an outbox row beside the business change. A relay reads committed rows and schedules Redis-backed BullMQ jobs. Job IDs and processed-event checks let handlers retry without duplicating completed effects. A worker handles jobs such as appointment reminders, waitlist offers and expiry, AI processing, and history indexing. Redis also distributes socket activity between replicas. After a Redis outage, the API can still read durable records from the database, and clients can reload notification history.

**Why it is challenging.** The API can commit just before queue publication fails, or a worker can finish work just before its acknowledgement is lost. The project rehearsed a worker crash in that second window and checked for one logical notification on replay. [Outbox implementation](../server/src/modules/events/outbox.ts) · [BullMQ worker](../server/src/modules/events/worker.ts)

## 6. Where AI and medical search are used

| Stage | Input | Processing and output | Permission and safety checks |
| --- | --- | --- | --- |
| Optional consent | Patient and doctor selections in the room | The application associates each recording with a specific consent revision. | Both participants must consent. Withdrawal rejects stale uploads and prevents stale queued work from publishing. |
| Optional transcription | Bounded per-speaker audio segments | Whisper-compatible provider returns text. The worker attaches it to the authorized capture and removes raw audio after processing or purge. | The worker checks consent before publishing. A separate purge job covers pending audio. |
| Optional SOAP draft | Current transcript segments and, when enabled, bounded authorized history | An OpenAI-compatible model such as local Qwen returns structured Subjective, Objective, Assessment, and Plan sections with transcript references. | Output schema and citation IDs are validated. The treating doctor reviews or edits the draft and explicitly signs a separate saved revision. |
| Optional medical memory | Eligible visits, prescriptions, signed notes, and supported text PDFs | A worker extracts and splits text, generates optional BGE embeddings, and writes chunks to PostgreSQL with pgvector. | The API filters by patient and current source permission before ranking. A revoked record disappears from the doctor's results. |
| Search and citations | Doctor or patient history query | Keyword and optional vector scores retrieve passages. The response contains source-linked excerpts or reports insufficient evidence. | The API checks access again on citation access. Retrieved text is handled as untrusted input. |

```mermaid
flowchart TB
    Capture["Separate speaker audio with active consent revision"]
    Whisper["Whisper-compatible transcription"]
    Evidence["Transcript evidence for the completed visit"]
    Review["Treating doctor reviews a structured draft"]
    Signed["Signed clinical note"]
    Sources["Eligible visits, records, prescriptions, and signed notes"]
    Index["Text extraction, chunks and optional BGE embeddings"]
    Search["Patient and source permission filters, then hybrid ranking"]
    Citations["Cited excerpts or insufficient evidence"]
    Model["Qwen or another compatible SOAP model"]
    Capture --> Whisper --> Evidence --> Model --> Review --> Signed
    Signed --> Sources --> Index --> Search --> Citations
    Search -.->|Optional authorized background| Model
```

The search response is extractive. SOAP drafting is the generative step. Citations identify the source used and give the doctor a way to verify it. The tested providers were Whisper tiny.en, Qwen2.5-1.5B-Instruct, and BGE-small-en-v1.5 through local inference endpoints. The current evidence is from synthetic cases, and clinician review remains pending. [AI evaluation and release criteria](CLINICAL_EVALUATION.md) · [SOAP worker](../server/src/modules/copilot/soap.ts) · [Retrieval repository](../server/src/modules/memory/repository.ts)

## 7. Private records, identity, and the data model

**Document upload.** The patient submits bytes and metadata. The API checks type and size, sends the bytes to ClamAV when configured, stores approved bytes privately, and creates a PostgreSQL or SQLite record with metadata. Production fails closed when scanning or storage is unavailable. Downloads use a short-lived application-signed link bound to the authenticated actor. The link lasts 60 seconds, and sharing permission is checked again before delivery. A private bucket denies anonymous direct reads.

**Session and role access.** Sign-in uses bcrypt for password verification. The browser receives an HttpOnly, SameSite cookie carrying a signed credential tied to a persisted session. Production cookies require HTTPS. Revocation, credentialed origin checks, API membership checks, bounded authentication throttling, and socket authorization protect different entry points. Audit and tracing avoid clinical payloads and credentials.

| Data family | Representative entities | Why it is stored |
| --- | --- | --- |
| Identity | User, PatientProfile, DoctorProfile, AuthSession | Roles, profiles, verification, and revocable sessions. |
| Scheduling | DoctorAvailability, Appointment, Consultation, idempotency and waitlist records | Valid slots, lifecycle transitions, safe command retries, and expiring holds. |
| Care | MedicalRecord, Prescription, PrescriptionItem, FollowUp | Durable care outputs with patient and clinician relationships. |
| Realtime and asynchronous work | ConsultationMessage, Notification, OutboxEvent, ProcessedEvent, AuditLog | Message replay, user updates, retry deduplication, and an operational trail. |
| Clinical AI | ConsultationCapture, CaptureSegment, SoapDraft, SignedClinicalNote, medical memory chunks | Consent, evidence, drafts, signed records, and permission-aware search. |

[Document handling](../server/src/modules/records/documents.ts) · [Session implementation](../server/src/modules/identity/session.ts) · [Database relationship diagram](SYSTEM_DESIGN.md#implemented-data-relationships)

## 8. Exactly where Docker is used

| Compose service or profile | Responsibility |
| --- | --- |
| `postgres` and `redis` | PostgreSQL with pgvector support holds transactional application state. Redis provides durable queue transport, cache, and cross-replica events. |
| `app` profile with `migrate` | Runs the PostgreSQL migration process before the APIs and worker start. The Prisma CLI has its own image target. |
| `app` profile with `api` and `api-replica` | Runs two instances of the same API image. Both use PostgreSQL and Redis while the web edge routes requests and socket connections. |
| `app` profile with `worker` | Reuses the API image with the BullMQ worker as its entry command. Handles asynchronous work separately from HTTP traffic. |
| `app` profile with `web` | The client Dockerfile builds static React assets. Nginx serves the SPA and proxies HTTP and WebSocket traffic. The TLS override adds local HTTPS and keeps internal metrics private. |
| `app` profile with Prometheus and Grafana | Scrapes internal service metrics and displays operational dashboards. An OTLP endpoint can receive optional scoped traces. |
| `documents` profile | Runs private MinIO object storage and the ClamAV scanner. Named volumes keep storage and scanner data across container restarts. |
| `media` profile | Runs coturn for the WebRTC relay. Browser media uses the configured TURN listener and relay ports. |
| Configurable model endpoints | Whisper, chat, and embeddings can run separately on the host or another approved private service. Compose passes endpoint and model settings to the application and worker. |

Use `npm run dev` for the fast local demo. Use the full HTTPS rehearsal to see the split architecture in action.

```bash
npm ci --prefix server
MEDICONNECT_SMOKE_FULL=1 bash tests/deploy/compose-smoke.sh
```

The smoke script uses a separate Compose project, synthetic credentials and temporary TLS. It stops its containers at the end. The HTTPS URL during the rehearsal is [https://localhost:58443](https://localhost:58443). The main developer UI is [http://localhost:3000](http://localhost:3000). [Docker and staging guide](STAGING.md) · [Compose TLS override](../deploy/compose.tls.yaml)

## 9. What makes this project distinctive

| Engineering challenge | Design decision | Verified evidence |
| --- | --- | --- |
| Two people choose the same doctor and time | Put the overlap rule in PostgreSQL and add idempotency around commands. | One reservation and 999 expected conflicts across 1,000 competing requests at concurrency 40. |
| An API commits and a worker crashes before acknowledgement | Save the outbox in the same transaction and let downstream work retry with deduplication. | Local replay verified one logical notification and cross-replica delivery. |
| Two browsers must keep a visit usable on a changing connection | Separate WebRTC media from app signaling, use coturn as needed, and adapt media quality. | Forced relay, bounded loss simulation, ICE restart, video restoration, and persistent chat verified in Chromium. |
| Health records can become private again after uploading or indexing | Apply actor, care relationship, and current sharing checks when retrieving evidence and redeeming links. | Cross-patient access denied, a revoked record disappeared, and a no-evidence search abstained. |
| AI can generate incorrect drafts or receive untrusted text | Require consent, validate structure and citations, and require an explicit treating-doctor signature. | Four live synthetic workflows exercised consent and signing. A tested PDF instruction did not appear in the generated draft. |
| A replica restart or incompatible environment can break the user demo | Use one-time migrations, readiness checks, a split runtime, and a rollback rehearsal. | The local HTTPS session continued through a replica stop. The previous API image accepted the same session on the migrated fixture. |

The strongest interview example is an end-to-end visit. Explain how the database accepts exactly one appointment, how Socket.IO signals a WebRTC call, how chat persists across a reload, and how a signed note can only follow consent, validated evidence and a doctor's approval. These are linked through one appointment and tested at distinct failure points.

## 10. Results, limits, and a demonstration script

- **Frontend and API.** 11 Chromium checks, seven API tests, and two unit tests passed. The responsive sweep covered 27 route and auth variants at four widths. Ten representative accessibility scans passed. The minified shared bundle fell from 1,084.21 kB to 368.31 kB through route splitting and the frontend changes.
- **Read performance.** In the isolated final k6 run, 600 authenticated reads completed at 5.62 ms p95 with no HTTP failures or dropped iterations. An earlier run alongside Compose dropped three iterations. These are synthetic local measurements.
- **Recovery.** The final encrypted PostgreSQL restore took 121 ms on a small disposable dataset. It is an observation from the fixture.
- **AI.** The four synthetic cases produced two transcription word errors across 55 reference words, six of six expected facts in the right SOAP sections, and ten of ten claims linked to the active transcript. Live BGE returned three of three expected first results. These observations do not establish medical accuracy or release readiness.
- **Release status.** Local synthetic workflows and container rehearsals passed at the recorded scope. External staging, a remote CI record, and qualified clinical review remain open. [Verification and measurements](VERIFICATION.md)

### Show it in five minutes

1. As a **patient**, find a verified doctor and reserve a slot. Open the booked appointment, then use the appointment list to explain rescheduling or cancellation.
2. As a **doctor**, open the same visit from an independent browser session. Demonstrate video, mute controls, and chat after reload. Show the consent panel and explain the branch with recording disabled.
3. With the optional providers and worker running, complete a consented visit, inspect a cited AI draft, and demonstrate the treating doctor's review and sign action. Use a pre-indexed synthetic record to explain source citations and permission filtering.
4. As an **administrator**, open verification, appointment oversight, and analytics. Finish with the Docker diagram and the one-of-1,000 scheduling contention result.

## 11. Read the project in this order

| Start here | What to trace |
| --- | --- |
| [README](../README.md) | Installation, disposable demo data, infrastructure settings, and demonstration. |
| [App.tsx](../client/src/App.tsx) and [server entry](../server/src/index.ts) | Browser pages, route guards, server startup, API prefixes, and readiness. |
| [Scheduling and booking modules](../server/src/modules/appointments) | Availability math, transaction boundaries, conflict handling, and idempotency. |
| [Consultation and AI modules](../server/src/modules/copilot) and [WebRTC hook](../client/src/features/consultation/usePeerCall.ts) | The room controls, consent revisions, transcription, and review. |
| [Compose configuration](../compose.yaml) and [deployment files](../deploy) | Service topology, TLS, internal monitoring, storage, and backups. |
| [Clinical evaluation](CLINICAL_EVALUATION.md), [verification](VERIFICATION.md), and [screenshots](../README.md#screenshots) | Evidence, reproduction, and remaining verification boundaries. |
