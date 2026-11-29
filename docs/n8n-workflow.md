# n8n email workflow

Vendor lifecycle emails are sent by an n8n workflow, **Vendor Onboarding Email Workflow**. The API posts an event to its webhook. n8n validates the event, renders a per-event template and sends it through Gmail.

```mermaid
flowchart LR
  API[Onboarding API<br>state transition] -->|POST JSON| W[Webhook<br>/webhook/vendor-events]
  W --> V[Validate & build email<br>Code node]
  V --> OK{valid?}
  OK -->|yes| G[Send via Gmail]
  G --> L[Log success]
  L --> R1[200 ok:true]
  OK -->|no| R2[400 ok:false + errors]
  E[Error Trigger] --> EL[Log error]
```

## What the API sends, and when

The notifier lives in [`apps/api/src/integrations/n8n.ts`](../apps/api/src/integrations/n8n.ts). It is called after the database transaction commits, never inside it.

| Trigger in the app | `event_type` | Sent to |
|---|---|---|
| Vendor created with a contact email | `vendor_registration` | vendor |
| Submitted for review | `admin_notification` (tag *vendor submitted*) | admin |
| Sent back with a reason | `admin_notification` (tag *application sent back*) | vendor |
| SAP sync succeeds → Onboarded | `admin_notification` (tag *onboarded*) | vendor and admin |
| SAP sync fails for good → SAP error | `admin_notification` (tag *SAP sync failed*) | admin |

Calls are fire-and-forget with a timeout (default 5 s). A slow or failing webhook is logged as `[n8n] … failed` and never blocks or rolls back a vendor transition. Re-submits that the API treats as idempotent send nothing.

## Configuration

All optional. Leave `N8N_WEBHOOK_URL` empty and the integration is off, which is the default for local runs and tests.

| Variable | Meaning |
|---|---|
| `N8N_WEBHOOK_URL` | Production webhook URL of the workflow |
| `N8N_ADMIN_EMAIL` | Recipient of admin events; falls back to `MAIL_FROM` |
| `N8N_WEBHOOK_SECRET` | Sent as `X-Webhook-Secret`. The current workflow does not check it yet; add an If node on `{{ $json.headers['x-webhook-secret'] }}` to reject unknown callers |
| `N8N_WEBHOOK_TIMEOUT_MS` | Per-call timeout, default `5000` |

Put real values in `.env` (git-ignored) or your host's secret settings, never in the repository.

## Webhook contract

`POST <N8N_WEBHOOK_URL>` with `Content-Type: application/json`.

`event_type` and `to` are always required. `to` and the optional `cc` must be valid email addresses.

| `event_type` | Required fields besides `to` | Optional |
|---|---|---|
| `vendor_registration` | `vendor_name` | `vendor_id` |
| `document_approved` | `vendor_name`, `document_name` | `reviewer` |
| `document_rejected` | `vendor_name`, `document_name`, `reason` | — |
| `invoice_submitted` | `vendor_name`, `invoice_id`, `amount` | `currency` |
| `invoice_approved` | `vendor_name`, `invoice_id` | `amount`, `currency`, `payment_date` |
| `invoice_rejected` | `vendor_name`, `invoice_id`, `reason` | — |
| `payment_confirmation` | `vendor_name`, `invoice_id`, `amount` | `currency`, `transaction_id` |
| `missing_document_reminder` | `vendor_name`, `document_name` | `due_date` |
| `overdue_invoice_reminder` | `vendor_name`, `invoice_id` | `amount`, `currency`, `due_date` |
| `admin_notification` | `message` | `vendor_name`, `vendor_id`, `subject_tag` |

Example:

```json
{
  "event_type": "document_rejected",
  "to": "vendor@example.com",
  "vendor_name": "Acme Inc",
  "document_name": "GST Certificate",
  "reason": "scan unreadable"
}
```

Responses:

- `200` `{ "ok": true, "event_type", "to", "subject", "execution_id", "timestamp", "message" }`
- `400` `{ "ok": false, "errors": ["…"], "error_message", "event_type", "execution_id", "timestamp" }`

## Building the workflow in n8n

| Node | Type | Setting |
|---|---|---|
| Vendor Event Webhook | Webhook | `POST`, path `vendor-events`, respond using *Respond to Webhook* |
| Validate & Build Email | Code (JavaScript) | Checks `event_type`, required fields and email formats; builds `subject` and `body` per event |
| Valid Request? | If | `{{ $json.valid }}` is true |
| Send Email via Gmail | Gmail → Message → Send | `sendTo={{ $json.to }}`, `subject={{ $json.subject }}`, `message={{ $json.body }}`, `ccList={{ $json.cc }}`, text email |
| Log Success | Set | `ok`, `event_type`, `to`, `subject`, `execution_id`, `timestamp` |
| Success Response | Respond to Webhook | JSON, code `200` |
| Invalid Request Response | Respond to Webhook | JSON, code `400`, includes `errors` |
| On Workflow Error → Log Error | Error Trigger → Code | Records execution id, failed node and message for production runs |

Safety rules used when it was built:

- The workflow was created inactive with the Gmail node disabled, and tested with Gmail off before it was activated.
- Gmail uses an n8n OAuth2 credential. No secret is stored in the workflow or this repository.
- Test with the `/webhook-test/vendor-events` URL while the editor is listening, and point the sample vendors' contacts at your own inbox. `scripts/e2e-samples.mjs` does this with `E2E_INBOX`.

To share the workflow itself, export it from n8n (**⋯ → Download**) and remove the credential IDs before committing the JSON.
