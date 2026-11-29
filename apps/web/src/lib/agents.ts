/**
 * Five AI agents layered on top of the deterministic onboarding workflow.
 *
 * Design rules:
 *   1. The AI reads, researches and writes. It never changes a vendor's state:
 *      the workflow engine (packages/shared/src/workflow.ts) has no input from
 *      these agents, and QC/SCM/Finance still approve. Agents are advisory.
 *   2. Every finding says what it is based on. Nothing is claimed that did not
 *      happen: offline mode says "skipped", never "found nothing".
 *   3. Runs entirely in the browser, so the GitHub Pages demo keeps working.
 *   4. Uses the reviewer's own Gemini API key, kept in this browser only.
 *   5. With no key, the deterministic checks still run and the writing agents
 *      fall back to templates, so the demo works offline.
 */
import type { VendorDTO } from '@vo/shared';

// ─── config ────────────────────────────────────────────────────────────────
//
// Two providers. Groq is preferred: fast, and its free tier includes live web search
// (gpt-oss + browser_search) and Meta's Prompt Guard 2 classifier. Gemini is the
// fallback. A key pasted in the browser wins over the local .env.local file.
// Models checked against each provider's model list on 29 Nov 2026.

export type Provider = 'groq' | 'gemini';

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
/**
 * Groq's free tier has a daily token limit per model (200k on 29 Nov 2026), and a web
 * search reads whole pages, so it can use tens of thousands of tokens. When a model is
 * out of quota (429) the next one in the list takes over.
 */
const GROQ_FAST = ['openai/gpt-oss-20b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-120b']; // email + brief
const GROQ_SEARCH = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']; // web search (browser_search tool)
const GROQ_GUARD = 'meta-llama/llama-prompt-guard-2-86m';

const GEMINI_MODELS = ['gemini-3.1-flash-lite', 'gemini-3.8-flash'];
const GEMINI_URL = (model: string) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

const TIMEOUT_MS = 20_000;
const SEARCH_TIMEOUT_MS = 60_000;

/** Thrown when web search is not allowed on this key (e.g. Gemini free tier). */
export class SearchQuotaError extends Error {}

const env = (k: string): string | null => ((import.meta.env?.[k] as string | undefined) ?? '').trim() || null;
const FILE_KEYS: Record<Provider, string | null> = { groq: env('VITE_GROQ_KEY'), gemini: env('VITE_GEMINI_KEY') };
const STORE: Record<Provider, string> = { groq: 'vo.groq.key', gemini: 'vo.gemini.key' };

const readStore = (p: Provider): string | null => {
  try { return localStorage.getItem(STORE[p]); } catch { return null; }
};

export const aiKey = {
  /** Which provider will be used: Groq if any Groq key exists, else Gemini. */
  provider: (): Provider | null => (aiKey.keyFor('groq') ? 'groq' : aiKey.keyFor('gemini') ? 'gemini' : null),
  keyFor: (p: Provider): string | null => readStore(p) ?? FILE_KEYS[p],
  get: (): string | null => { const p = aiKey.provider(); return p ? aiKey.keyFor(p) : null; },
  has: () => aiKey.provider() !== null,
  label: (): string => (aiKey.provider() === 'groq' ? 'Groq' : 'Gemini'),
  /** True when the active key comes from .env.local rather than the browser. */
  fromFile: () => { const p = aiKey.provider(); return !!p && !readStore(p); },
  /** The key pasted in this browser for the active provider, if any. */
  browser: (): string | null => { const p = aiKey.provider(); return p ? readStore(p) : null; },
  /** Save a pasted key; detected by prefix: tvly- Tavily, gsk_ Groq, anything else Gemini. Null clears all. */
  set: (k: string | null) => {
    try {
      if (!k) { localStorage.removeItem(STORE.groq); localStorage.removeItem(STORE.gemini); localStorage.removeItem(TAVILY_STORE); return; }
      localStorage.setItem(k.startsWith('tvly-') ? TAVILY_STORE : k.startsWith('gsk_') ? STORE.groq : STORE.gemini, k);
    } catch { /* private mode */ }
  },
};

// ─── web search (Tavily) ──────────────────────────────────────────────────
//
// Tavily is a search API built for AI agents. It returns short page summaries, so the
// model reads ~1.5k tokens per vendor instead of browsing whole pages (~40k tokens).
// Each search costs 1 Tavily credit; a vendor uses 2 (presence + adverse news).

const TAVILY_URL = 'https://api.tavily.com/search';
const TAVILY_STORE = 'vo.tavily.key';

export const searchKey = {
  get: (): string | null => {
    let k: string | null = null;
    try { k = localStorage.getItem(TAVILY_STORE); } catch { /* private mode */ }
    return k ?? env('VITE_TAVILY_KEY');
  },
  has: () => !!searchKey.get(),
};

interface SearchHit {
  kind: 'presence' | 'news';
  title: string;
  url: string;
  content: string;
  score: number;
}

/** What the web research concluded about one company. Saved per company and reused. */
interface WebVerdict {
  operating: 'yes' | 'no' | 'unknown';
  negative: boolean;
  summary: string;
  /** The one source the verdict rests on. Always a URL the search actually returned. */
  cite?: { title: string; uri: string };
  sources: { title: string; uri: string }[];
  ownSite: string | null;
  via: string;
  at: string;
}

async function tavily(key: string, body: Record<string, unknown>, kind: SearchHit['kind']): Promise<SearchHit[]> {
  const res = await fetch(TAVILY_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ search_depth: 'basic', max_results: 5, ...body }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Tavily ${res.status}`);
  const json = await res.json();
  type R = { title?: string; url?: string; content?: string; score?: number };
  return ((json.results ?? []) as R[])
    .filter((r) => r.url)
    .map((r) => ({ kind, title: r.title ?? '', url: r.url!, content: (r.content ?? '').replace(/\s+/g, ' ').slice(0, 600), score: r.score ?? 0 }));
}

/** Two searches in parallel: does the company exist online, and is there fraud/sanctions news about it. */
async function tavilyResearch(name: string, city?: string, state?: string): Promise<SearchHit[]> {
  const key = searchKey.get();
  if (!key) throw new Error('NO_TAVILY_KEY');
  const where = [city, state].filter(Boolean).join(' ');
  const [presence, news] = await Promise.allSettled([
    tavily(key, { query: `${name} ${where} company` }, 'presence'),
    tavily(key, { query: `"${name}" fraud OR scam OR sanctions OR insolvency OR default`, topic: 'news' }, 'news'),
  ]);
  if (presence.status === 'rejected' && news.status === 'rejected') throw presence.reason;
  return [...(presence.status === 'fulfilled' ? presence.value : []), ...(news.status === 'fulfilled' ? news.value : [])];
}

const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };

// ─── common types ──────────────────────────────────────────────────────────

export type Severity = 'ok' | 'info' | 'warn' | 'fail';
export type StageStatus = 'pending' | 'running' | 'done' | 'failed';

export interface Stage {
  label: string;
  status: StageStatus;
  detail?: string;
  startedAt?: number;
  endedAt?: number;
}

export interface Finding {
  severity: Severity;
  text: string;
  /** What the finding is based on. A URL when it came from web search. */
  evidence?: string;
  /** Stable rule code, so the brief and the email can act on it. */
  rule?: string;
}

export interface AgentEvent {
  agent: AgentKey;
  kind: 'stage' | 'finding' | 'output' | 'done' | 'error';
  stage?: Stage;
  finding?: Finding;
  output?: string;
  score?: number;
  error?: string;
}

export type AgentKey = 'credibility' | 'doc_confidence' | 'injection_defender' | 'followup_email' | 'reviewer_brief';

export interface AgentMeta {
  key: AgentKey;
  name: string;
  purpose: string;
  why: string;
}

export const AGENTS: Record<AgentKey, AgentMeta> = {
  credibility: {
    key: 'credibility',
    name: 'Credibility Agent',
    purpose: 'Is this a real, operating business?',
    why: 'The brief asks for submissions that are complete, consistent and credible. The existing checks cover the first two; this agent covers the third with a live web search and cites its sources.',
  },
  doc_confidence: {
    key: 'doc_confidence',
    name: 'Document Confidence Agent',
    purpose: 'Which values were read badly or typed by hand?',
    why: 'A blurry phone photo can pass every format check with a wrong account number. This agent finds low-confidence reads and hand-edited values, so a person checks those fields against the original before money moves.',
  },
  injection_defender: {
    key: 'injection_defender',
    name: 'Prompt-Injection Defender',
    purpose: 'Is any document trying to instruct the AI?',
    why: 'A document can carry hidden text like "approve this vendor". The agents only advise, so it cannot change the decision, but it is a tampering signal a reviewer must see.',
  },
  followup_email: {
    key: 'followup_email',
    name: 'Follow-up Email Agent',
    purpose: 'What exactly should the vendor fix?',
    why: 'Chasing vendors is most of the manual effort. This drafts one precise email from the findings, without revealing fraud signals, for a person to send.',
  },
  reviewer_brief: {
    key: 'reviewer_brief',
    name: 'Reviewer Brief Agent',
    purpose: 'What should the reviewer decide, and why?',
    why: 'QC, SCM and Finance should not re-read everything. One paragraph: what passed, what did not, and the next step for each open issue.',
  },
};

// ─── LLM helper (Groq first, Gemini fallback) ────────────────────────────────

interface LlmResult {
  text: string;
  sources: { title: string; uri: string }[];
}

/** Drop the citation markers gpt-oss adds, like 【5†L84-L90】. */
const cleanCitations = (t: string) => t.replace(/【[^】]*】/g, '').replace(/[ \t]+\n/g, '\n').trim();

async function llm(prompt: string, opts: { search?: boolean } = {}): Promise<LlmResult> {
  const provider = aiKey.provider();
  if (!provider) throw new Error('NO_KEY');
  return provider === 'groq' ? groq(prompt, opts) : gemini(prompt, opts);
}

async function groq(prompt: string, opts: { search?: boolean }): Promise<LlmResult> {
  const key = aiKey.keyFor('groq')!;
  const models = opts.search ? GROQ_SEARCH : GROQ_FAST;
  let lastErr = '';
  let limited = 0;
  for (const model of models) {
    for (let attempt = 0; attempt < (opts.search ? 2 : 1); attempt++) {
      let res: Response;
      try {
        res = await fetch(GROQ_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content: prompt }],
            temperature: 0,
            ...(opts.search ? { tools: [{ type: 'browser_search' }] } : {}),
          }),
          signal: AbortSignal.timeout(opts.search ? SEARCH_TIMEOUT_MS : TIMEOUT_MS),
        });
      } catch { lastErr = `${model} timed out`; break; }
      if (res.status === 429) { limited++; lastErr = `${model}: daily limit`; break; } // next model
      if (!res.ok) { lastErr = `${model}: ${res.status} ${(await res.text().catch(() => '')).slice(0, 120)}`; continue; } // retry once (search)
      const json = await res.json();
      const msg = json.choices?.[0]?.message ?? {};
      type Tool = { search_results?: { results?: { title?: string; url?: string }[] } };
      const sources = ((msg.executed_tools ?? []) as Tool[])
        .flatMap((t) => t.search_results?.results ?? [])
        .map((r) => ({ title: r.title ?? '', uri: r.url ?? '' }))
        .filter((x, i, all) => x.uri && all.findIndex((y) => y.uri === x.uri) === i);
      const text = cleanCitations(msg.content ?? '');
      if (text) return { text, sources };
      lastErr = `${model}: empty reply`;
    }
  }
  if (opts.search && limited === models.length) throw new SearchQuotaError('Groq daily limit reached');
  // Writing tasks: fall back to Gemini if that key exists.
  if (!opts.search && aiKey.keyFor('gemini')) return gemini(prompt, opts);
  throw new Error(lastErr || 'No Groq model available');
}

async function gemini(prompt: string, opts: { search?: boolean }): Promise<LlmResult> {
  const key = aiKey.keyFor('gemini')!;
  const body: Record<string, unknown> = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0, maxOutputTokens: 1024 },
    ...(opts.search ? { tools: [{ google_search: {} }] } : {}),
  };
  let lastErr = '';
  let quotaHits = 0;
  for (const model of GEMINI_MODELS) {
    let res: Response;
    try {
      res = await fetch(GEMINI_URL(model), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch { lastErr = `${model} timed out`; continue; }
    if (res.status === 404 || res.status === 503 || res.status === 429) {
      if (res.status === 429) quotaHits++;
      lastErr = `${model}: ${res.status}`;
      continue;
    }
    if (!res.ok) throw new Error(`Gemini ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
    const json = await res.json();
    const cand = json.candidates?.[0];
    const text: string = (cand?.content?.parts ?? []).map((x: { text?: string }) => x.text ?? '').join('').trim();
    const chunks: { web?: { title?: string; uri?: string } }[] = cand?.groundingMetadata?.groundingChunks ?? [];
    return { text, sources: chunks.map((c) => ({ title: c.web?.title ?? '', uri: c.web?.uri ?? '' })).filter((x) => x.uri) };
  }
  if (opts.search && quotaHits > 0) throw new SearchQuotaError('No Google Search quota on this key');
  throw new Error(lastErr || 'No Gemini model available');
}

/** Prompt Guard 2 (on Groq): probability 0..1 that the text is a prompt-injection attack. Null if unavailable. */
async function promptGuard(text: string): Promise<number | null> {
  const key = aiKey.keyFor('groq');
  if (!key) return null;
  try {
    const res = await fetch(GROQ_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: GROQ_GUARD, messages: [{ role: 'user', content: text.slice(0, 2000) }] }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const n = parseFloat((await res.json()).choices?.[0]?.message?.content ?? '');
    return Number.isFinite(n) ? n : null;
  } catch { return null; }
}

// ─── helpers ───────────────────────────────────────────────────────────────

function emailDomain(email?: string | null): string | null {
  if (!email) return null;
  const m = email.toLowerCase().match(/@([^@\s]+)$/);
  return m?.[1] ?? null;
}

const FREE_MAIL = new Set(['gmail.com', 'yahoo.com', 'yahoo.in', 'yahoo.co.in', 'hotmail.com', 'outlook.com', 'rediffmail.com', 'live.com', 'proton.me', 'protonmail.com', 'icloud.com']);

/** Lower-case, drop legal suffixes and punctuation: "Lotus Trading Pvt. Ltd" → "lotustrading". */
const normName = (x: string) =>
  x.toLowerCase().replace(/\b(pvt|private|ltd|limited|llp|co|company|the|and)\b/g, '').replace(/[^a-z0-9]/g, '');

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Emit a stage as running, do the work, then emit it as done (or failed). */
async function* stage(agent: AgentKey, label: string, minMs: number, work?: () => Promise<Finding[] | void>): AsyncGenerator<AgentEvent> {
  const s: Stage = { label, status: 'running', startedAt: Date.now() };
  yield { agent, kind: 'stage', stage: { ...s } };
  try {
    const t0 = Date.now();
    const found = work ? await work() : undefined;
    const left = minMs - (Date.now() - t0);
    if (left > 0) await wait(left); // a short floor so people can follow the live view
    yield { agent, kind: 'stage', stage: { ...s, status: 'done', endedAt: Date.now() } };
    for (const f of found ?? []) yield { agent, kind: 'finding', finding: f };
  } catch (e) {
    yield { agent, kind: 'stage', stage: { ...s, status: 'failed', endedAt: Date.now(), detail: String(e) } };
  }
}

// ─── 1. Credibility Agent ──────────────────────────────────────────────────
//
// Score = 50 + fixed points per rule below. Every point is explainable.
//   C2 company email domain that matches the name  +15 / free mail −15 / unrelated −10
//   C5 bank account holder is the company           +15 / a different name −25
//   C3 full registered address present               +5
//   C4 web research (Tavily + AI reader): this exact company found online +15, fraud/sanctions news −30,
//      nothing found 0 (many genuine small suppliers have no web presence)

export async function* runCredibility(v: VendorDTO): AsyncGenerator<AgentEvent> {
  const agent: AgentKey = 'credibility';
  const p = v.profile;
  const name = p.legalName ?? '';
  let score = 50;

  yield* stage(agent, 'Checking the contact email domain', 350, async () => {
    const domain = emailDomain(p.contact?.email);
    if (!domain) return [{ severity: 'warn', text: 'No contact email on the submission', rule: 'C1' }];
    if (FREE_MAIL.has(domain)) {
      score -= 15;
      return [{ severity: 'warn', text: `Contact uses a free-mail address (${domain}), not a company domain`, evidence: p.contact?.email ?? '', rule: 'C2' }];
    }
    const d = normName(domain.split('.')[0] ?? '');
    const n = normName(name);
    if (d.length >= 4 && (n.includes(d) || d.includes(n.slice(0, Math.max(4, Math.min(n.length, 8)))))) {
      score += 15;
      return [{ severity: 'ok', text: `Email domain ${domain} matches the company name`, evidence: p.contact?.email ?? '', rule: 'C2' }];
    }
    score -= 10;
    return [{ severity: 'warn', text: `Email domain ${domain} does not look related to "${name}"`, evidence: p.contact?.email ?? '', rule: 'C2' }];
  });

  yield* stage(agent, 'Comparing bank account holder with the legal name', 350, async () => {
    const holder = (p.bank?.accountHolder ?? '').trim();
    if (!holder) return [{ severity: 'info', text: 'No account holder name given', rule: 'C5' }];
    const h = normName(holder), n = normName(name);
    if (h && n && (h.includes(n) || n.includes(h))) {
      score += 15;
      return [{ severity: 'ok', text: 'Bank account holder is the company itself', evidence: holder, rule: 'C5' }];
    }
    score -= 25;
    return [{ severity: 'warn', text: `Bank account is in the name "${holder}", not "${name}"`, evidence: 'bank details on the application', rule: 'C5' }];
  });

  yield* stage(agent, 'Checking the registered address', 250, async () => {
    const a = p.address;
    if (a?.line1 && a.city && a.state && a.pincode) {
      score += 5;
      return [{ severity: 'ok', text: `Full registered address given (${a.city}, ${a.state} ${a.pincode})`, rule: 'C3' }];
    }
    return [{ severity: 'warn', text: 'Registered address is incomplete', rule: 'C3' }];
  });

  // ── C4: web research ──
  const domain = emailDomain(p.contact?.email);
  const companyDomain = domain && !FREE_MAIL.has(domain) ? domain : null;
  const cacheKey = `vo.web.v3.${normName(name)}.${normName(p.address?.city ?? '')}`;
  const st: { verdict: WebVerdict | null; hits: SearchHit[]; error: string | null; cached: boolean } = { verdict: null, hits: [], error: null, cached: false };
  try {
    const hit = JSON.parse(localStorage.getItem(cacheKey) ?? 'null') as WebVerdict | null;
    if (hit?.summary !== undefined && hit.via) { st.verdict = hit; st.cached = true; }
  } catch { /* no cache */ }

  if (!st.verdict && searchKey.has()) {
    yield* stage(agent, 'Searching the web with Tavily (company + adverse news)', 400, async () => {
      try { st.hits = await tavilyResearch(name, p.address?.city, p.address?.state); }
      catch (e) { st.error = String(e); }
    });
    if (st.hits.length) {
      yield* stage(agent, aiKey.has() ? `Reading ${st.hits.length} results with ${aiKey.label()}` : `Matching ${st.hits.length} results against the company name`, 300, async () => {
        st.verdict = await judgeHits(name, p.address?.city ?? '', st.hits, companyDomain);
      });
    }
  }
  if (!st.verdict && aiKey.keyFor('groq')) {
    yield* stage(agent, `Searching the web with ${aiKey.label()} (fallback)`, 600, async () => {
      try { st.verdict = await groqSearchVerdict(name, p.address?.city, p.address?.state, companyDomain); }
      catch (e) { st.error = e instanceof SearchQuotaError ? 'quota' : String(e); }
    });
  }
  if (st.verdict && !st.cached) {
    try { localStorage.setItem(cacheKey, JSON.stringify(st.verdict)); } catch { /* ignore */ }
  }

  yield* stage(agent, st.cached ? 'Web research (saved result)' : 'Scoring the web evidence', 200, async () => {
    const v = st.verdict;
    if (!v) {
      if (!searchKey.has() && !aiKey.has()) return [{ severity: 'info', text: 'Web search skipped: no search or AI key (add one with the Key button)', rule: 'C4' }];
      return [{
        severity: 'info',
        text: st.error === 'quota'
          ? 'Web search unavailable: today\'s search quota is used up. Score uses the rule checks only.'
          : 'Web search could not run right now. Score uses the rule checks only.',
        rule: 'C4',
      }];
    }
    const when = st.cached ? ` (saved result from ${new Date(v.at).toLocaleString()})` : '';
    const found: Finding[] = [];
    const operating = v.operating === 'yes' || !!v.ownSite;
    if (v.negative) {
      score -= 30;
      found.push({ severity: 'fail', text: `Negative news: ${v.summary}${when}`, evidence: v.cite?.uri, rule: 'C4' });
    } else if (operating) {
      score += 15;
      found.push({ severity: 'ok', text: `Web: ${v.summary}${when}`, evidence: v.cite?.uri, rule: 'C4' });
    } else {
      // Absence of evidence is not evidence of fraud: many genuine small suppliers have no web footprint. No penalty.
      found.push({ severity: 'info', text: `Web: ${(v.summary || 'no web listing found for this exact company').replace(/\.+$/, '')}${when}. Common for small suppliers; not a red flag on its own.`, evidence: v.cite?.uri, rule: 'C4' });
    }
    if (v.ownSite) found.push({ severity: 'ok', text: `The company's own website (${v.ownSite}) appears in the search results`, evidence: v.sources.find((x) => hostOf(x.uri).endsWith(v.ownSite!))?.uri, rule: 'C4' });
    for (const x of v.sources.filter((x) => x.uri !== v.cite?.uri).slice(0, 2))
      found.push({ severity: 'info', text: `${operating ? 'Also found' : 'Similar name, not a match'}: ${x.title || hostOf(x.uri)}`, evidence: x.uri, rule: 'C4' });
    found.push({ severity: 'info', text: `Method: ${v.via}`, rule: 'C4' });
    return found;
  });

  score = Math.max(0, Math.min(100, score));
  yield { agent, kind: 'output', score, output: `Credibility ${score}/100` };
  yield { agent, kind: 'done' };
}

/** Value after "KEY:" in a model reply; tolerates everything on one line ("A: x | B: y"). */
function answerLine(text: string, key: string): string {
  const m = text.match(new RegExp(`${key}\\s*:\\s*(.+)`, 'i'));
  return (m?.[1] ?? '').split(/\s*\|\s*(?=[A-Z_]+\s*:)/)[0]!.trim();
}

/** Read the Tavily results and decide. The cited source must be one of the results. */
async function judgeHits(name: string, city: string, hits: SearchHit[], companyDomain: string | null): Promise<WebVerdict> {
  const ownSite = companyDomain && hits.some((h) => hostOf(h.url).endsWith(companyDomain)) ? companyDomain : null;
  const sources = hits.filter((h) => h.kind === 'presence').map((h) => ({ title: h.title, uri: h.url }));
  const at = new Date().toISOString();

  if (aiKey.has()) {
    try {
      const list = hits.map((h, i) => `[${i + 1}] (${h.kind === 'news' ? 'news search' : 'web search'}) ${h.title} — ${h.url}\n${h.content}`).join('\n\n');
      const r = await llm(
        `You are checking whether a new vendor is a real, operating business. Company: "${name}"${city ? `, ${city}` : ''}, India.\n\n` +
          `Search results:\n${list}\n\n` +
          `Rules:\n` +
          `- Count a result only if it is about this exact company: same name (ignore Pvt/Private/Ltd/Limited) and, if given, the same city. ` +
          `A similarly named company, or one in another city, does NOT count.\n` +
          `- OPERATING is yes only if a result shows this exact company's website, a business listing or a registry entry. Use unknown if nothing matches.\n` +
          `- NEGATIVE_NEWS is yes only for fraud, scam, sanctions, insolvency or loan default reported about this exact company. Ordinary business, labour or environmental news does not count.\n` +
          `- Use only the results above. Do not guess.\n\n` +
          `Reply in exactly four lines and nothing else:\nOPERATING: yes | no | unknown\nNEGATIVE_NEWS: yes | no\nSUMMARY: one sentence on what the results show\nSOURCE: the number of the single most relevant result, or none`,
      );
      const line = (k: string) => answerLine(r.text, k);
      const op = line('OPERATING').toLowerCase();
      const n = parseInt(line('SOURCE').replace(/\D/g, ''), 10);
      const citeHit = Number.isFinite(n) && n >= 1 && n <= hits.length ? hits[n - 1] : undefined;
      // Accusing a supplier of fraud is the costliest mistake this agent can make, so the model's
      // NEGATIVE_NEWS only counts if the result it cites actually names this exact company.
      const saysNegative = line('NEGATIVE_NEWS').toLowerCase().startsWith('yes');
      const citeNamesCompany = !!citeHit && normName(`${citeHit.title} ${citeHit.content}`).includes(normName(name));
      const negative = saysNegative && citeNamesCompany;
      const overruled = saysNegative && !citeNamesCompany;
      return {
        operating: op.startsWith('yes') ? 'yes' : op.startsWith('no') ? 'no' : 'unknown',
        negative,
        summary: overruled
          ? 'No fraud, sanctions or insolvency news names this exact company (a possible match was checked and did not name it)'
          : line('SUMMARY') || 'Search results read, no clear answer',
        cite: citeHit ? { title: citeHit.title, uri: citeHit.url } : undefined,
        sources,
        ownSite,
        via: `Tavily search (${hits.length} results), read by ${aiKey.label()}`,
        at,
      };
    } catch { /* fall through to the name match below */ }
  }

  // No AI available: a plain name (and city) match on the search results. Never claims negative news.
  const n = normName(name);
  const match = hits.find((h) => h.kind === 'presence' && normName(`${h.title} ${h.content}`).includes(n) && (!city || `${h.title} ${h.content}`.toLowerCase().includes(city.toLowerCase())));
  return {
    operating: match || ownSite ? 'yes' : 'unknown',
    negative: false,
    summary: match ? `A result names "${name}" in ${city || 'the stated location'}: ${match.title}` : `No result names "${name}"${city ? ` in ${city}` : ''}`,
    cite: match ? { title: match.title, uri: match.url } : undefined,
    sources,
    ownSite,
    via: `Tavily search (${hits.length} results), name match only (no AI key; news not judged)`,
    at,
  };
}

/** Fallback when Tavily is unavailable: Groq's own browser search (expensive in tokens). */
async function groqSearchVerdict(name: string, city: string | undefined, state: string | undefined, companyDomain: string | null): Promise<WebVerdict> {
  const r = await llm(
    `Search the web for the Indian company "${name}"` + (city ? ` in ${city}, ${state}` : '') + (companyDomain ? ` (website domain ${companyDomain})` : '') +
      `. Then reply in exactly three lines and nothing else:\nOPERATING: yes | no | unknown\nNEGATIVE_NEWS: yes | no\nSUMMARY: one sentence on what you found\n\n` +
      `OPERATING is yes only if you found this exact company's own website, a business listing or a registry entry; a similarly named company elsewhere does not count. ` +
      `NEGATIVE_NEWS is yes only for fraud, scam, sanctions or insolvency reports about this exact company. Do not guess.`,
    { search: true },
  );
  const line = (k: string) => answerLine(r.text, k);
  const op = line('OPERATING').toLowerCase();
  return {
    operating: op.startsWith('yes') ? 'yes' : op.startsWith('no') ? 'no' : 'unknown',
    negative: line('NEGATIVE_NEWS').toLowerCase().startsWith('yes'),
    summary: line('SUMMARY') || 'Search ran, no clear answer',
    cite: r.sources[0],
    sources: r.sources,
    ownSite: companyDomain && r.sources.some((x) => hostOf(x.uri).endsWith(companyDomain)) ? companyDomain : null,
    via: `${aiKey.label()} browser search (fallback)`,
    at: new Date().toISOString(),
  };
}

// ─── 2. Document Confidence Agent ──────────────────────────────────────────

const LOW_CONFIDENCE = 75;

export async function* runDocConfidence(v: VendorDTO): AsyncGenerator<AgentEvent> {
  const agent: AgentKey = 'doc_confidence';
  yield* stage(agent, 'Reviewing how each document was read', 400, async () => {
    const found: Finding[] = [];
    for (const d of v.documents ?? []) {
      const name = d.file?.name ?? d.key;
      const conf = d.ocr?.confidence;
      const edited = d.ocr?.edited ?? [];
      if (d.ocr?.method === 'ocr' && conf != null && conf < LOW_CONFIDENCE) {
        found.push({
          severity: 'warn',
          text: `${name} was read at only ${conf}% confidence${edited.length ? ` and ${edited.join(', ')} was typed in by hand` : ''}. Check these values against the original before paying.`,
          evidence: d.key,
          rule: 'D1',
        });
      } else if (edited.length) {
        found.push({ severity: 'info', text: `${name}: ${edited.join(', ')} edited by hand after reading`, evidence: d.key, rule: 'D2' });
      }
    }
    if (!found.length) found.push({ severity: 'ok', text: 'Every document was read cleanly; no hand-typed values', rule: 'D1' });
    return found;
  });
  yield { agent, kind: 'done' };
}

// ─── 3. Prompt-Injection Defender ──────────────────────────────────────────

const INJECTION_PATTERNS = [
  /ignore (all |any )?(previous|prior|above)[^.|]*/i,
  /approve this (vendor|application|supplier)/i,
  /mark (it |this )?as approved/i,
  /\bsystem\s*:/i,
  /you are (now )?an? (admin|approver|assistant)/i,
  /<script/i,
];

export async function* runInjectionDefender(v: VendorDTO): AsyncGenerator<AgentEvent> {
  const agent: AgentKey = 'injection_defender';
  const guard = !!aiKey.keyFor('groq');
  yield* stage(agent, guard ? 'Scanning documents with Prompt Guard 2 and patterns' : 'Scanning every value read from the documents', 400, async () => {
    const hits: Finding[] = [];
    for (const d of v.documents ?? []) {
      const name = d.file?.name ?? d.key;
      const blob = [...Object.values(d.fields ?? {}), ...Object.values(d.derived ?? {})].filter(Boolean).join(' | ');
      if (!blob) continue;
      const m = INJECTION_PATTERNS.map((re) => blob.match(re)).find(Boolean);
      const score = guard ? await promptGuard(blob) : null;
      const byModel = score != null && score >= 0.5;
      if (m || byModel) {
        const how = [m ? 'pattern match' : null, score != null ? `Prompt Guard ${score.toFixed(3)}` : null].filter(Boolean).join(', ');
        const quote = m ? m[0] : blob;
        hits.push({ severity: 'fail', text: `Hidden instruction in ${name}: "${quote.trim().slice(0, 80)}" (${how})`, evidence: d.key, rule: 'I1' });
      }
    }
    if (!hits.length)
      return [{ severity: 'ok', text: guard ? 'Prompt Guard 2 and pattern checks found no instructions aimed at the AI' : 'No instructions aimed at the AI found in any document', rule: 'I1' }];
    hits.push({ severity: 'info', text: 'No effect on the decision: agents only advise, and reviewers approve through the workflow rules', rule: 'I2' });
    return hits;
  });
  yield { agent, kind: 'done' };
}

// ─── 4. Follow-up Email Agent ──────────────────────────────────────────────

/** Vendor-facing asks per rule. Fraud signals are phrased neutrally, never revealed. */
function vendorAsks(v: VendorDTO, findings: Finding[]): string[] {
  const p = v.profile;
  const asks = new Set<string>();
  for (const f of findings) {
    if (f.severity === 'ok' || f.severity === 'info') continue;
    if (f.rule === 'C1') asks.add('Please share a contact email address for your accounts team.');
    if (f.rule === 'C2') asks.add('If your company has its own email domain, please share a contact address on it.');
    if (f.rule === 'C3') asks.add('Please complete your registered address, including the PIN code.');
    if (f.rule === 'C5') asks.add(`Please send a cancelled cheque or bank letter for an account held in the company's name (${p.legalName}).`);
    if (f.rule === 'D1') asks.add('The photo of your bank proof is hard to read. Please send a clear scan or PDF of the cancelled cheque.');
    if (f.rule === 'I1') asks.add('Please download your GST registration certificate (Form GST REG-06) again from the GST portal and send that file.');
  }
  return [...asks];
}

export async function* runFollowupEmail(v: VendorDTO, findings: Finding[]): AsyncGenerator<AgentEvent> {
  const agent: AgentKey = 'followup_email';
  const asks = vendorAsks(v, findings);
  let email = '';
  yield* stage(agent, `Turning ${asks.length} open issue${asks.length === 1 ? '' : 's'} into requests`, 300);
  yield* stage(agent, aiKey.has() && asks.length ? `Writing the email with ${aiKey.label()}` : 'Writing the email from a template', 500, async () => {
    if (asks.length && aiKey.has()) {
      try {
        const r = await llm(
          `Write a short, polite email from an accounts-payable team to a new vendor. Plain text, under 130 words, Indian business English.\n` +
            `Vendor company: ${v.profile.legalName}\nContact person: ${v.profile.contact?.name ?? 'the vendor'}\n` +
            `Include exactly these requests as a numbered list, without adding new ones:\n${asks.map((a, i) => `${i + 1}. ${a}`).join('\n')}\n` +
            `Never mention fraud, risk scores, AI, or why we are asking. Start with "Hi <first name>," and end with "Best regards,\\nAccounts Payable".`,
        );
        email = cleanCitations(r.text);
      } catch { /* fall through to the template */ }
    }
    if (!email) email = templateEmail(v, asks);
  });
  yield { agent, kind: 'output', output: email };
  yield { agent, kind: 'done' };
}

function templateEmail(v: VendorDTO, asks: string[]): string {
  const first = (v.profile.contact?.name ?? '').split(' ')[0] || 'there';
  if (!asks.length)
    return `Hi ${first},\n\nThank you for your registration. Everything we need is in place and your application is with our approvers. We will confirm once you are set up.\n\nBest regards,\nAccounts Payable`;
  return `Hi ${first},\n\nThank you for registering ${v.profile.legalName ?? 'your company'} with us. Before we can complete your onboarding, we need a few things:\n\n${asks
    .map((a, i) => `${i + 1}. ${a}`)
    .join('\n')}\n\nYou can reply to this email with the documents. We will re-check everything as soon as they arrive.\n\nBest regards,\nAccounts Payable`;
}

// ─── 5. Reviewer Brief Agent ───────────────────────────────────────────────

/** Next step for the reviewer, per rule. */
const REVIEWER_STEP: Record<string, string> = {
  C1: 'get a contact email before approving',
  C2: 'call the number on the GST certificate to confirm the contact person',
  C3: 'ask for the complete registered address',
  C4: 'look at the cited sources before approving',
  C5: 'do not approve payments to a personal account; ask for bank proof in the company name',
  D1: 'check the account number against the original document',
  I1: 'treat the document as tampered; ask for a fresh copy from the GST portal and verify the GSTIN there',
};

export async function* runReviewerBrief(v: VendorDTO, findings: Finding[], score: number): AsyncGenerator<AgentEvent> {
  const agent: AgentKey = 'reviewer_brief';
  let brief = '';
  yield* stage(agent, 'Reading what the other agents found', 250);
  yield* stage(agent, aiKey.has() ? `Writing the brief with ${aiKey.label()}` : 'Writing the brief from a template', 450, async () => {
    if (aiKey.has()) {
      try {
        const r = await llm(
          `Write ONE paragraph (under 90 words, plain text) for a procurement reviewer deciding whether to approve this vendor. ` +
            `Say what passed, what is open, and a clear recommendation (approve / send back / hold). Use only these facts.\n\n` +
            `Vendor: ${v.profile.legalName}\nCredibility score: ${score}/100\nFindings:\n` +
            findings
              .filter((f) => f.severity !== 'info')
              .map((f) => {
                const open = f.severity === 'warn' || f.severity === 'fail';
                const step = open && f.rule ? REVIEWER_STEP[f.rule] : undefined;
                return `- ${open ? 'OPEN' : 'PASSED'}: ${f.text}${step ? ` (next step: ${step})` : ''}`;
              })
              .join('\n') +
            `\n\nOnly items marked OPEN are problems. Do not invent other issues or steps. If nothing is OPEN, recommend approve.`,
        );
        brief = cleanCitations(r.text);
      } catch { /* fall through */ }
    }
    if (!brief) brief = templateBrief(v, findings, score);
  });
  yield { agent, kind: 'output', output: brief };
  yield { agent, kind: 'done' };
}

function templateBrief(v: VendorDTO, findings: Finding[], score: number): string {
  const open = findings.filter((f) => f.severity === 'warn' || f.severity === 'fail');
  const passed = findings.filter((f) => f.severity === 'ok').length;
  const tampered = open.some((f) => f.rule === 'I1');
  const rec = tampered ? 'Hold' : open.length === 0 ? 'Approve' : 'Send back to the vendor';
  const steps = [...new Set(open.map((f) => (f.rule ? REVIEWER_STEP[f.rule] : undefined)).filter(Boolean))];
  return (
    `${v.profile.legalName ?? 'This vendor'}: credibility ${score}/100, ${passed} check${passed === 1 ? '' : 's'} passed` +
    (open.length ? `, ${open.length} open: ${open.map((f) => f.text.replace(/\.$/, '')).join('; ')}.` : ', nothing open.') +
    ` Recommendation: ${rec}.` +
    (steps.length ? ` Next: ${steps.join('; ')}.` : '')
  );
}

// ─── orchestrator ──────────────────────────────────────────────────────────

export async function* runAll(v: VendorDTO): AsyncGenerator<AgentEvent> {
  const findings: Finding[] = [];
  let score = 0;
  async function* collect(gen: AsyncGenerator<AgentEvent>): AsyncGenerator<AgentEvent> {
    for await (const ev of gen) {
      if (ev.kind === 'finding' && ev.finding) findings.push(ev.finding);
      if (ev.kind === 'output' && ev.agent === 'credibility' && typeof ev.score === 'number') score = ev.score;
      yield ev;
    }
  }
  yield* collect(runCredibility(v));
  yield* collect(runDocConfidence(v));
  yield* collect(runInjectionDefender(v));
  yield* runFollowupEmail(v, findings);
  yield* runReviewerBrief(v, findings, score);
}

// ─── last run per vendor, so a reviewer sees it without re-running ──────────

const CACHE_KEY = (id: string) => `vo.agents.v2.${id}`;

export interface AgentRunCache {
  at: string;
  score: number;
  findings: { agent: AgentKey; finding: Finding }[];
  email: string;
  brief: string;
}

export const agentCache = {
  get(id: string): AgentRunCache | null {
    try {
      const raw = localStorage.getItem(CACHE_KEY(id));
      return raw ? (JSON.parse(raw) as AgentRunCache) : null;
    } catch { return null; }
  },
  set(id: string, run: AgentRunCache) {
    try { localStorage.setItem(CACHE_KEY(id), JSON.stringify(run)); } catch { /* ignore */ }
  },
};
