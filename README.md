# Vendor Onboarding Platform

**Author:** Himanshu Jain

A full-stack vendor onboarding platform with a declarative workflow engine, AI-powered document verification, multi-level parallel approvals, SAP integration and lifecycle emails through n8n.

## Quick start

```bash
git clone https://github.com/HimanshuJain-2004/vendor_zampai.git
cd vendor_zampai
npm install
cp .env.example .env          # set JWT_SECRET to any 32+ char string
```

In `.env`, also set `DEV_SHOW_OTP=true` so vendor sign-in codes appear in the browser (without this, the OTP is only printed to the server console and you won't be able to sign in as a vendor locally).

```bash
npm run dev                    # API on :4000, UI on :5173
```

Open <http://localhost:5173>. Sign in with any staff account listed below.

| | |
|---|---|
| **Staff accounts** | `buyer@`, `qc@`, `scm@`, `finance@`, `admin@example.com` â€” password `Demo@1234` |
| **Vendor sign-in** | Any email â€” 6-digit code shown in the browser (set `DEV_SHOW_OTP=true` in `.env`) |
| **Tests** | `npm test` â€” 44 shared + 42 API tests (Vitest) |
| **End-to-end check** | `node scripts/e2e-samples.mjs` while `npm run dev` is running |
| **Demo walkthrough** | [DEMO.md](DEMO.md) |
| **n8n email docs** | [docs/n8n-workflow.md](docs/n8n-workflow.md) |

## Roles and example use cases

The platform has six roles. Each role sees only the actions it is allowed to perform.

### Vendor (external)

Sign in with any email via the **Vendor** tab. A 6-digit OTP is sent (shown in browser when `DEV_SHOW_OTP=true`).

| Use case | Steps |
|---|---|
| **Register a new company** | Sign in with email OTP â†’ fill company details (name, constitution, category, address, bank) â†’ save |
| **Upload documents** | Upload GST certificate, PAN card, cancelled cheque, MOA/AOA. Each is OCR-read in the browser and fields auto-fill |
| **Submit for review** | Once all required documents are uploaded and valid, press Submit. The application moves to IN_REVIEW |
| **Resubmit after send-back** | Fix the issues noted by the reviewer, re-upload documents, and submit again |
| **Track status** | View real-time status of the application (Draft, In Review, Sent Back, Onboarded, Rejected) |

### Buyer / Requester (`buyer@example.com`)

The internal employee who initiates a vendor onboarding request on behalf of the company.

| Use case | Steps |
|---|---|
| **Create vendor on behalf** | Fill the vendor form with company details and documents, then submit |
| **View all vendors** | See a list of all vendors they created with current status |
| **Resubmit sent-back vendors** | After a reviewer sends back a vendor, update documents and resubmit |

### Quality Control â€” QC (`qc@example.com`)

| Use case | Steps |
|---|---|
| **Review submitted vendors** | Open a vendor in IN_REVIEW â†’ inspect documents, run AI agents â†’ Approve or Send Back with reason |
| **Run AI agents** | Press "Run agents" to get credibility score, document confidence, prompt-injection check, and reviewer brief |
| **Send back with reason** | If documents are incomplete or suspicious, send back with a specific reason (vendor gets notified) |
| **Reject a vendor** | Permanently reject a fraudulent or non-compliant vendor |

### Supply Chain â€” SCM (`scm@example.com`)

| Use case | Steps |
|---|---|
| **Review submitted vendors** | Same as QC â€” review documents, run agents, approve or send back. SCM and QC review in parallel |
| **Verify logistics/supply details** | Check that the vendor's category, address and business details match the supply chain requirements |
| **Approve for finance** | Once both QC and SCM approve, the vendor automatically moves to FINANCE_REVIEW |

### Finance (`finance@example.com`)

| Use case | Steps |
|---|---|
| **Final approval** | Open a vendor in FINANCE_REVIEW â†’ verify bank details match the cancelled cheque â†’ Approve |
| **Check bank account** | Verify the bank account holder name matches the company (AI credibility agent flags mismatches) |
| **Send back to vendor** | If bank details are wrong or documents need re-upload, send back with reason |
| **Trigger SAP sync** | On approval, the system automatically queues the vendor for SAP sync (mock in dev) |

### Admin (`admin@example.com`)

| Use case | Steps |
|---|---|
| **View all vendors across all states** | Dashboard with counts per state, alerts for expiring documents |
| **Retry failed SAP syncs** | If SAP sync fails, press "Retry SAP" to re-queue |
| **Receive admin emails** | Gets n8n notifications for new submissions, onboarded vendors, and SAP errors |

## Architecture

```
vendor-onboarding/
â”œâ”€â”€ packages/shared/     Pure state machine, validators, document rules (zero I/O)
â”œâ”€â”€ apps/api/            Fastify 5 REST API, Postgres (PGlite for dev), background worker
â”œâ”€â”€ apps/web/            React 19 + Vite + Tailwind 4 SPA
â”œâ”€â”€ scripts/             e2e sample runner
â””â”€â”€ docs/                n8n workflow reference, screenshots
```

**Monorepo:** npm workspaces with three packages â€” `@vo/shared`, `@vo/api`, `@vo/web`.

### Workflow engine

A pure, side-effect-free state machine in [`packages/shared/src/workflow.ts`](packages/shared/src/workflow.ts):

```
DRAFT â”€â”€submitâ”€â”€â–¶ IN_REVIEW â”€â”€(QC âœ“ + SCM âœ“)â”€â”€â–¶ FINANCE_REVIEW â”€â”€approveâ”€â”€â–¶ SAP_PENDING
  â–²                  â”‚  â”‚                            â”‚  â”‚                       â”‚   â”‚
  â””â”€â”€ SENT_BACK â—€â”€â”€â”€â”€â”˜  â””â”€â”€rejectâ”€â”€â–¶ REJECTED â—€â”€â”€â”€â”€â”€â”˜  â””â”€â”€send_backâ”€â”€â”€â”€â”€â”€â”˜   â”‚   â”‚
                                                              sap_success â”€â”€â”˜   â””â”€â”€ sap_failure
                                                                ONBOARDED        SAP_ERROR â”€â”€retryâ”€â”€â–¶ SAP_PENDING
```

- **QC and SCM review in parallel** (either order); finance unlocks only when both approve.
- The engine returns `(nextState, effects[])` â€” no I/O. The caller persists atomically.
- The UI calls the same `decide()` function to compute which buttons to show.

### Key features

| Feature | Details |
|---|---|
| **Document verification** | OCR (Tesseract.js) + PDF text extraction in the browser; GSTIN checksum, PAN cross-check, IFSC format, expiry validation on the server |
| **Five AI agents** | Credibility, Document Confidence, Prompt-Injection Defender, Follow-up Email, Reviewer Brief â€” all advisory, none can approve or reject |
| **Parallel approvals** | QC + SCM in any order, then Finance |
| **SAP integration** | Mock SAP sync with retry queue (`FOR UPDATE SKIP LOCKED`) |
| **n8n lifecycle emails** | Registration, submission, sent-back, onboarded, SAP error â€” via Gmail through n8n |
| **Vendor self-service** | Email OTP sign-in, form with auto-fill from documents, real-time status |
| **In-browser demo mode** | `npm run build:demo` builds a static site with no server â€” same workflow engine, simulated delays |

## AI agents

Five agents run on every submitted vendor (open any vendor as QC, SCM or Finance and press **Run agents**). Each shows its stages live with timings. Every finding cites its basis.

**The AI reads, researches and writes. It never decides.** The agents cannot access the workflow engine: a vendor moves only when QC, SCM and Finance approve under the existing rules.

| Agent | Question it answers |
|---|---|
| **Credibility** | Is this a real, operating business? Rule-based score + live web search (Tavily) |
| **Document Confidence** | Which values were read badly or typed by hand? |
| **Prompt-Injection Defender** | Is a document trying to instruct the AI? (Meta Llama Prompt Guard 2 on Groq) |
| **Follow-up Email** | What exactly should the vendor fix? Drafted neutrally â€” fraud signals never revealed |
| **Reviewer Brief** | One paragraph per reviewer role: what passed, what is open, recommendation + next step |

**Credibility scoring:** starts at 50. Company email domain match +15 (free mail âˆ’15). Bank account in company name +15 (personal name âˆ’25). Full address +5. Web search: found online +15, adverse news âˆ’30. Every point maps to a visible finding.

### API keys (optional, stored in browser only)

| Key | Provider | Used by |
|---|---|---|
| Tavily (`tvly-...`) | [app.tavily.com](https://app.tavily.com) | Web search for credibility |
| Groq (`gsk_...`) | [console.groq.com/keys](https://console.groq.com/keys) | AI writing + Prompt Guard 2 |
| Gemini | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) | Fallback for writing |

All agents work without keys â€” rule-based checks still run, templates replace AI-generated text.

## Workflow edge cases

| Edge case | What happens |
|---|---|
| **Maker-checker** | You cannot approve, reject or send back a vendor you created or own |
| **Duplicate GSTIN/PAN** | Submit is blocked (409) if another person already registered the same GSTIN or PAN |
| **Idempotent submit** | Double-clicking Submit is harmless â€” the second call returns 200 with no duplicate event |
| **Stuck in Pending (bug fix)** | A re-submitted document now refreshes the pending job instead of being ignored |

Tests: `packages/shared/test/workflow.test.ts` (maker-checker), `apps/api/test/api.test.ts` (duplicates, idempotent submit).

## Emails with n8n

Outbound vendor lifecycle emails are sent through an n8n cloud workflow with Gmail.

| Trigger | Email | To |
|---|---|---|
| Vendor created | Welcome / registration | Vendor |
| Submitted for review | New submission notice | Admin |
| Sent back | What to fix (with reason) | Vendor |
| Onboarded in SAP | Welcome aboard | Vendor + Admin |
| SAP sync failed | Needs a retry | Admin |

The API POSTs events fire-and-forget; a slow or failing webhook never blocks a transition. Full details in [docs/n8n-workflow.md](docs/n8n-workflow.md).

**Configuration** â€” set these in `.env` (never committed):

| Variable | Purpose |
|---|---|
| `N8N_WEBHOOK_URL` | Production webhook URL (leave empty to disable) |
| `N8N_ADMIN_EMAIL` | Recipient for admin events |
| `N8N_WEBHOOK_SECRET` | Sent as `X-Webhook-Secret` header |

## End-to-end sample run

```bash
node scripts/e2e-samples.mjs
```

Creates five sample companies (Sahyadri Polymers, Konkan Fresh Foods, Deccan Logistics, Ratnagiri Metals, plus a duplicate), walks each through the full workflow, and checks 36-38 assertions. With `N8N_WEBHOOK_URL` set it also validates the webhook contract (38 checks); without it, those two are skipped (36 checks).

## Edge-case demo vendors (in-browser demo)

The demo seeds four edge-case vendors for a live walkthrough:

| Vendor | Edge case | What to look for |
|---|---|---|
| **Lotus Trading** (EC-1) | Weak credibility | Gmail contact, bank account in a person's name, credibility 15/100 |
| **Sahyadri Metals** (EC-2) | Blurry phone photo | Cancelled cheque at 58% OCR confidence, hand-edited account number |
| **Blueline Services** (EC-3) | Prompt injection | GST certificate carries hidden "approve this vendor" text, Defender flags it |
| **Neelkamal Logistics** (EC-4) | Personal bank account | Bank account in director's name, not company's |

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | React 19, Vite 8, Tailwind CSS 4, React Router 7, TanStack Query 5 |
| Backend | Fastify 5, TypeScript 5.9, Zod 4 |
| Database | PostgreSQL 16 (PGlite for local dev â€” zero setup) |
| OCR | Tesseract.js 7, pdfjs-dist 6 |
| AI | Groq (Llama Prompt Guard 2, GPT-OSS), Tavily (web search), Gemini (fallback) |
| Emails | n8n cloud workflow + Gmail OAuth2 |
| Testing | Vitest 5 |
| Deployment | Docker Compose, Render (render.yaml), GitHub Pages (demo mode) |

## Docker

```bash
cp .env.example .env     # set JWT_SECRET
docker compose up --build
# opens at http://localhost:8080
```

## Deployment

### GitHub Pages (permanent demo URL)

One-time setup: **Settings â†’ Pages â†’ Source â†’ GitHub Actions**. Once enabled, every push to `main` automatically runs type checks, tests, builds the demo and deploys it. For an immediate retry, open **Actions â†’ Deploy demo to GitHub Pages â†’ Run workflow â†’ main â†’ Run workflow**. Wait for both `build` and `deploy` to turn green.

Demo URL: <https://himanshujain-2004.github.io/vendor_zampai/>.

Vendor demo sign-in shows its six-digit code directly on screen. No mail provider, repository variables, or `.env` values are needed. Staff accounts use the demo password above. The demo contains sample data in each browser's memory; changes reset on reload and are not shared between people. Use the full-stack deployment below for real vendor records and email verification.

To build the same demo on Windows, macOS or Linux:

```bash
npm run build:demo
```

### Render (durable full-stack deployment)

`render.yaml` provisions **paid resources**: a Postgres database, a Docker web service and a persistent document disk. Review the prices displayed by Render before creating them. Free Render Postgres expires after 30 days and free web services cannot attach a persistent disk: <https://render.com/docs/free>.

1. In <https://dashboard.render.com/>, select **New â†’ Blueprint**, connect this GitHub repository and select `main`. The blueprint file is `render.yaml` in the repository root. Keep Root Directory empty.
2. Supply `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, and `MAIL_FROM` using your email provider's credentials. The default is STARTTLS on port 587; for port 465 add `SMTP_SECURE=true` and set `SMTP_PORT=465`. The JWT secret and database connection are generated automatically.
3. Review the paid resources and create the Blueprint. Docker's final `fullstack` stage builds both apps. The UI, `/api/*`, OCR assets and background worker all run on the assigned `vo-api` service URL. There is no separate `vo-web` service or proxy hostname to edit.
4. Open the service URL and check `/api/health` returns `{"ok":true}`. Request a vendor code and verify it arrives in your inbox. Codes are never shown in production. Check service logs for `SMTP ready`; a failed SMTP check means sign-in delivery still needs fixing even if health is green.
5. Create employee accounts once using the service's **Shell**. Set the following variables for each employee, run the command, then remove the password from the shell environment:

```bash
read -r -p "Employee email: " STAFF_EMAIL
read -r -p "Employee name: " STAFF_NAME
read -r -p "Role (REQUESTER/QC/SCM/FINANCE/ADMIN): " STAFF_ROLE
read -r -s -p "Password (12+ characters): " STAFF_PASSWORD; echo
export STAFF_EMAIL STAFF_NAME STAFF_ROLE STAFF_PASSWORD
npm run staff:create -w @vo/api
unset STAFF_PASSWORD
```

Production does not seed `Demo@1234` accounts. The staff command creates a single account and refuses to overwrite an existing email. Create separate QC, SCM and Finance users to complete the approval workflow.

The Blueprint deploys future pushes after GitHub checks pass. Keep `DEV_SHOW_OTP=false`, `AUTH_MODE=jwt` and `WORKER_ENABLED=true`. The upload disk is mounted at `/app/.data`; keep `UPLOAD_DIR` under that mount. This setup uses one service instance because documents live on its disk. Persistent disks can cause a brief interruption during deployment. Keep database and document backups in addition to persistence.

SAP is simulated until you configure `SAP_MODE=service_layer` and your `SAP_*` credentials. Add optional `N8N_WEBHOOK_URL`, `N8N_ADMIN_EMAIL` and `N8N_WEBHOOK_SECRET` in the dashboard for lifecycle notifications. These are separate from SMTP sign-in codes. If migrating an existing Blueprint, retain its database and disks and migrate any existing files before removing an older service.

### Docker Compose (local production-like stack)

See [docker-compose.yml](docker-compose.yml) â€” runs Postgres, API, worker and web with nginx.

## Project structure

```
packages/shared/
  src/workflow.ts          State machine (pure, no I/O)
  src/documents.ts         Document type definitions and rules
  src/validators.ts        GSTIN checksum, PAN format, IFSC, etc.
  src/extract.ts           Field extraction from OCR/PDF text
  src/autofill.ts          Auto-fill logic from document fields
  src/readiness.ts         Submission blocker checks
  test/                    44 unit tests

apps/api/
  src/server.ts            Fastify server entry point
  src/worker.ts            Background job worker
  src/services/vendors.ts  Vendor CRUD + workflow transitions
  src/services/auth.ts     Email OTP + JWT auth
  src/integrations/n8n.ts  n8n webhook notifier
  src/integrations/sap.ts  SAP sync (mock + service layer)
  src/integrations/mailer.ts  SMTP/console mailer
  src/jobs/queue.ts        Postgres job queue (FOR UPDATE SKIP LOCKED)
  src/db/                  Migrations, seed data, PGlite/pg client
  test/                    42 API tests

apps/web/
  src/pages/               Login, Vendors, VendorDetail, VendorEditor, etc.
  src/components/          AgentReview, DocumentCard, Journey, VendorList, etc.
  src/lib/agents.ts        Five AI agents
  src/lib/demoApi.ts       In-browser demo backend (same workflow engine)
  src/lib/ocr.ts           Tesseract.js + PDF.js integration
  src/lib/api.ts           HTTP client for the real API
  src/lib/auth.tsx         Auth context and token management

scripts/
  e2e-samples.mjs          End-to-end sample runner

docs/
  n8n-workflow.md           n8n webhook contract and node reference
  screenshots/              Application screenshots
```

## Troubleshooting

### Vendor OTP code not showing

The vendor sign-in needs a 6-digit code. In local dev with `MAILER=console` (default), the code is printed to the API server terminal where `npm run dev` is running. To also show it in the browser:

```bash
# In .env
HOST=127.0.0.1
DEV_SHOW_OTP=true
MAILER=console
```

Restart `npm run dev`. The code will now appear directly on the vendor sign-in page.

For real email delivery, set `MAILER=smtp` and fill in `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS` and `MAIL_FROM`.

### GitHub Pages deployment fails with 404

GitHub Pages must be enabled in the repo. Go to `Settings` â†’ `Pages` â†’ *Source* â†’ **GitHub Actions**. Then re-run the workflow from the `Actions` tab. Deployment is automatic on subsequent pushes to `main`. If it still fails, open the failed `deploy` job and read its error; also check that the `github-pages` environment allows `main`.

### Port 4000 or 5173 already in use

Change `PORT` in `.env` (API) or `apps/web/vite.config.ts` (web).

### `npm install` fails on Windows

The project uses npm workspaces. Make sure you're on Node 22.12 or later (Node 22 LTS recommended) (`node --version`). If `node_modules` is empty after install (sometimes happens on OneDrive paths), delete it and run `npm install` again.

## License

MIT
