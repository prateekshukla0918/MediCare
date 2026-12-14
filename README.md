# MediConnect 2.0

MediConnect is a telemedicine application for booking appointments, conducting video visits and managing follow-up care. Patients control which records they share. Doctors can review a transcript and sign a cited clinical note when both participants consent to recording.

[Quick start](#quick-start-with-synthetic-data) · [Screenshots](#screenshots) · [Workflow and source guide](docs/PROJECT_WALKTHROUGH.md) · [Architecture](docs/SYSTEM_DESIGN.md) · [Test results](docs/VERIFICATION.md)

![MediConnect landing page](docs/screenshots/after/home.png)

## Quick start with synthetic data

Use Node.js 24+, npm, OpenSSL and a Bash or Zsh terminal. Run the following from the repository root in a fresh checkout. The demo uses SQLite and runs without Docker or model servers.

**Use synthetic data only.** The seed script clears the database it targets. Run the entire block together so it creates a new temporary database and keeps the demo settings inside a subshell.

```bash
(
set -e
npm ci
npm ci --prefix client
npm ci --prefix server
demo_dir=$(mktemp -d) || exit 1
export DATABASE_URL="file:$demo_dir/mediconnect.db"
export JWT_SECRET="$(openssl rand -hex 32)"
export NODE_ENV=development ENABLE_LOCAL_DEMO=true
node -e 'new (require("node:sqlite").DatabaseSync)(process.argv[1]).close()' "$demo_dir/mediconnect.db"
npm --prefix server run prisma:generate
npm --prefix server run prisma:push
npm --prefix server run prisma:seed
npm run dev
)
```

Open [localhost:3000](http://localhost:3000) and select **Demo** in the header. Use the account menu to switch roles. The [API readiness check](http://localhost:5001/api/ready) runs on port 5001. Press Ctrl+C to stop the servers.

## Try a visit

1. **Patient** — Choose Dr. Sarah Jenkins (the doctor demo account), select an available time and confirm the booking. Check **My Appointments**.
2. **Doctor** — In a separate browser profile or private window, open the doctor demo and check the schedule. Join the same eligible visit from both windows, allow camera and microphone access, then send a chat message and reload to see it restored.
3. **Admin** — Inspect the appointment and the audit log in the operations workspace.

The [configuration guide](docs/STAGING.md) covers PostgreSQL, background jobs, TURN, document scanning and monitoring. Transcription, clinical drafts and semantic search need additional providers. See the [local model checks](docs/VERIFICATION.md#live-model-checks) for tested configurations.

## Engineering highlights

| Problem | Implementation |
| --- | --- |
| Two people request the same slot | PostgreSQL exclusion constraints protect overlapping intervals, including buffers. An idempotency key lets a client retry a booking safely. |
| A worker fails after a booking | The same transaction stores the booking and its outbox event. Redis and BullMQ handle delivery and retries. |
| A video connection degrades | WebRTC adapts media quality and can fall back to audio. Socket.IO handles signaling and persisted chat replay. |
| Access changes during processing | Workers recheck consent before publishing transcripts. Search checks current source permissions before returning patient history. |

In a local PostgreSQL test, 1,000 requests competed for one slot at concurrency 40. One succeeded and 999 returned expected conflicts. [Benchmark conditions and results](docs/VERIFICATION.md#measured-results) include the failed and repeated load runs.

## Screenshots

| Patient | Doctor | Administration |
| --- | --- | --- |
| ![Patient dashboard](docs/screenshots/after/patient.png) | ![Doctor schedule](docs/screenshots/after/doctor.png) | ![Operations overview](docs/screenshots/after/admin.png) |

[Mobile landing page](docs/screenshots/after/home-mobile.png) · [Video consultation and chat](docs/screenshots/after/consultation.png)

## Automated tests

After installing dependencies, run these checks from the project root. The API and browser suites use isolated synthetic databases.

```bash
npm --prefix server run prisma:generate
npm --prefix client run lint
npm --prefix client run build
npm --prefix server run test:unit
npm run verify:api
npm exec playwright install chromium
npm run verify:browser
```

## Scope and limitations

This project has been tested locally with synthetic data. Browser tests use simulated media and controlled network conditions. The [clinical evaluation](docs/CLINICAL_EVALUATION.md) covers four synthetic English audio clips and a small retrieval dataset. Independent clinical review and external staging remain pending. Do not use real patient records.
