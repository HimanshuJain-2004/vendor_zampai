import type { Config } from '../config.js';

/**
 * n8n webhook notifier. Posts vendor lifecycle events to the n8n Vendor Onboarding
 * Email Workflow, which renders a per-event template and sends via Gmail.
 *
 * The call is always non-blocking: failures are logged and never propagate — a down
 * webhook must not block a vendor state transition.
 */

export type N8nEventType =
  | 'vendor_registration'
  | 'document_approved'
  | 'document_rejected'
  | 'invoice_submitted'
  | 'invoice_approved'
  | 'invoice_rejected'
  | 'payment_confirmation'
  | 'missing_document_reminder'
  | 'overdue_invoice_reminder'
  | 'admin_notification';

export interface N8nEvent {
  event_type: N8nEventType;
  to: string;
  cc?: string;
  vendor_name?: string;
  vendor_id?: string;
  document_name?: string;
  invoice_id?: string;
  amount?: string;
  currency?: string;
  payment_date?: string;
  due_date?: string;
  transaction_id?: string;
  reason?: string;
  reviewer?: string;
  message?: string;
  subject_tag?: string;
}

export interface N8nNotifier {
  readonly enabled: boolean;
  notify(event: N8nEvent): void;
}

export class HttpN8nNotifier implements N8nNotifier {
  readonly enabled = true;
  constructor(
    private readonly url: string,
    private readonly timeoutMs: number,
    private readonly secret: string,
    private readonly log: (line: string) => void,
  ) {}

  notify(event: N8nEvent): void {
    void this.post(event);
  }

  private async post(event: N8nEvent): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(this.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this.secret ? { 'x-webhook-secret': this.secret } : {}),
        },
        body: JSON.stringify(event),
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        this.log(`[n8n] ${event.event_type} to=${event.to} failed: ${res.status} ${text.slice(0, 200)}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`[n8n] ${event.event_type} to=${event.to} error: ${msg}`);
    } finally {
      clearTimeout(timer);
    }
  }
}

export class NullN8nNotifier implements N8nNotifier {
  readonly enabled = false;
  notify(): void {}
}

export function createN8nNotifier(
  cfg: Pick<Config, 'N8N_WEBHOOK_URL' | 'N8N_WEBHOOK_TIMEOUT_MS' | 'N8N_WEBHOOK_SECRET'>,
  log: (line: string) => void,
): N8nNotifier {
  if (!cfg.N8N_WEBHOOK_URL) return new NullN8nNotifier();
  return new HttpN8nNotifier(cfg.N8N_WEBHOOK_URL, cfg.N8N_WEBHOOK_TIMEOUT_MS, cfg.N8N_WEBHOOK_SECRET, log);
}
