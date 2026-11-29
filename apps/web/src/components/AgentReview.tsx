/**
 * AgentReview: the live run view for the five AI agents on one vendor.
 *
 * Each agent is a card whose stages tick as they execute. When the run ends,
 * the drafted vendor email and the reviewer brief appear below. The agents
 * only advise: nothing here calls the workflow, so approvals still go through
 * QC, SCM and Finance with the existing rules.
 */
import clsx from 'clsx';
import { Check, CircleAlert, ClipboardCheck, Clock, Copy, FileSearch, Globe, KeyRound, Loader2, Mail, ShieldAlert, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Tone, VendorDTO } from '@vo/shared';
import {
  AGENTS,
  agentCache,
  aiKey,
  searchKey,
  runAll,
  type AgentEvent,
  type AgentKey,
  type Finding,
  type Severity,
  type Stage,
} from '../lib/agents';
import { Button, Panel, PanelHeader, Pill } from './ui';

const ORDER: AgentKey[] = ['credibility', 'doc_confidence', 'injection_defender', 'followup_email', 'reviewer_brief'];

const ICON: Record<AgentKey, typeof Globe> = {
  credibility: Globe,
  doc_confidence: FileSearch,
  injection_defender: ShieldAlert,
  followup_email: Mail,
  reviewer_brief: ClipboardCheck,
};

const TONE: Record<Severity, Tone> = { ok: 'success', info: 'neutral', warn: 'warning', fail: 'danger' };
const LABEL: Record<Severity, string> = { ok: 'pass', info: 'note', warn: 'check', fail: 'flag' };

interface AgentState {
  stages: Stage[];
  findings: Finding[];
  output: string | null;
  score: number | null;
  status: 'idle' | 'running' | 'done';
}

type States = Record<AgentKey, AgentState>;

const empty = (status: AgentState['status'] = 'idle'): AgentState => ({ stages: [], findings: [], output: null, score: null, status });
const allEmpty = (status: AgentState['status'] = 'idle') => Object.fromEntries(ORDER.map((k) => [k, empty(status)])) as States;

export function AgentReview({ vendor }: { vendor: VendorDTO }) {
  const [states, setStates] = useState<States>(() => allEmpty());
  const [running, setRunning] = useState(false);
  const [lastRun, setLastRun] = useState<string | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [keyInput, setKeyInput] = useState(() => aiKey.browser() ?? '');
  const [hasKey, setHasKey] = useState(() => aiKey.has());
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true; // React dev mode mounts twice; switch the flag back on after the first unmount
    return () => { alive.current = false; };
  }, []);

  // Show the last run for this vendor, if there was one.
  useEffect(() => {
    const c = agentCache.get(vendor.id);
    if (!c) { setStates(allEmpty()); setLastRun(null); return; }
    const s = allEmpty('done');
    for (const { agent, finding } of c.findings) s[agent].findings.push(finding);
    s.credibility.score = c.score;
    s.followup_email.output = c.email;
    s.reviewer_brief.output = c.brief;
    setStates(s);
    setLastRun(c.at);
  }, [vendor.id]);

  async function run() {
    if (running) return;
    setRunning(true);
    setStates(allEmpty('running'));
    const findings: { agent: AgentKey; finding: Finding }[] = [];
    let score = 0, email = '', brief = '';
    try {
      for await (const ev of runAll(vendor)) {
        if (!alive.current) return;
        setStates((prev) => apply(prev, ev));
        if (ev.kind === 'finding' && ev.finding) findings.push({ agent: ev.agent, finding: ev.finding });
        if (ev.kind === 'output') {
          if (ev.agent === 'credibility' && typeof ev.score === 'number') score = ev.score;
          if (ev.agent === 'followup_email' && ev.output) email = ev.output;
          if (ev.agent === 'reviewer_brief' && ev.output) brief = ev.output;
        }
      }
      const at = new Date().toISOString();
      agentCache.set(vendor.id, { at, score, findings, email, brief });
      setLastRun(at);
    } finally {
      if (alive.current) setRunning(false);
    }
  }

  function saveKey() {
    aiKey.set(keyInput.trim() || null);
    setHasKey(aiKey.has());
    setShowKey(false);
  }

  const score = states.credibility.score;
  const flags = ORDER.flatMap((k) => states[k].findings).filter((f) => f.severity === 'warn' || f.severity === 'fail').length;

  return (
    <Panel>
      <PanelHeader
        title={
          <span className="inline-flex items-center gap-2">
            <Sparkles className="size-[18px] text-accent" />
            AI agents
          </span>
        }
        description={
          <>
            Five agents research, check and write for the reviewer. They only advise: approval still goes through QC, SCM and Finance.
            {lastRun && !running && <span className="block text-ink-3">Last run {new Date(lastRun).toLocaleTimeString()}</span>}
          </>
        }
        action={
          <div className="flex flex-wrap items-center justify-end gap-2">
            {score != null && <Pill tone={score >= 70 ? 'success' : score >= 45 ? 'warning' : 'danger'}>Credibility {score}/100</Pill>}
            {states.reviewer_brief.status === 'done' && <Pill tone={flags ? 'warning' : 'success'}>{flags ? `${flags} to check` : 'Nothing to check'}</Pill>}
            <Pill tone={hasKey ? 'info' : 'neutral'}>{hasKey ? `${aiKey.label()} live${searchKey.has() ? ' + Tavily search' : ''}${aiKey.fromFile() ? ' · keys from .env.local' : ''}` : searchKey.has() ? 'Tavily search only' : 'Offline mode'}</Pill>
            <Button size="sm" variant="ghost" icon={<KeyRound className="size-4" />} onClick={() => setShowKey((x) => !x)}>
              Key
            </Button>
            <Button size="sm" variant="primary" loading={running} onClick={run} disabled={running}>
              {running ? 'Running' : lastRun ? 'Run again' : 'Run agents'}
            </Button>
          </div>
        }
      />

      {showKey && (
        <div className="mx-5 mb-4 rounded-(--radius-control) bg-[var(--field-bg)] p-3 text-[13px] sm:mx-6">
          <label htmlFor="gemini-key" className="block pb-1.5 text-ink-2">
            Groq (gsk_…), Tavily (tvly-…) or Gemini key, detected automatically. Paste one at a time. Stored only in this browser and sent only to that provider.
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id="gemini-key"
              className="min-w-0 flex-1 rounded-(--radius-control) bg-[var(--field-bg-hover)] px-3 py-2 outline-none"
              placeholder="Paste a key from console.groq.com, app.tavily.com or aistudio.google.com"
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              type="password"
              autoComplete="off"
            />
            <Button size="sm" variant="primary" onClick={saveKey}>Save</Button>
            {!!aiKey.browser() && (
              <Button size="sm" variant="secondary" onClick={() => { aiKey.set(null); setKeyInput(''); setHasKey(aiKey.has()); }}>
                Remove
              </Button>
            )}
          </div>
          <p className="pt-2 text-[12px] text-ink-3">
            Without a key, the rule-based checks still run, web search is skipped (and says so), and the email and brief use templates.
          </p>
        </div>
      )}

      <div className="grid gap-3 px-4 pb-4 sm:px-5 md:grid-cols-2 xl:grid-cols-5">
        {ORDER.map((k) => (
          <AgentCard key={k} agent={k} state={states[k]} />
        ))}
      </div>

      {(states.followup_email.output || states.reviewer_brief.output) && (
        <div className="grid gap-3 border-t border-[var(--glass-line)] p-4 sm:p-5 md:grid-cols-2">
          {states.reviewer_brief.output && (
            <Output title="Reviewer brief" note="For QC, SCM and Finance" icon={<ClipboardCheck className="size-4" />} body={states.reviewer_brief.output} />
          )}
          {states.followup_email.output && (
            <Output title="Email to the vendor" note="Draft. A person reviews and sends it" icon={<Mail className="size-4" />} body={states.followup_email.output} />
          )}
        </div>
      )}
    </Panel>
  );
}

// ─── pieces ────────────────────────────────────────────────────────────────

function AgentCard({ agent, state }: { agent: AgentKey; state: AgentState }) {
  const meta = AGENTS[agent];
  const Icon = ICON[agent];
  const [why, setWhy] = useState(false);
  const shown = state.findings.slice(0, 7);
  return (
    <section className="flex min-w-0 flex-col rounded-(--radius-control) border border-[var(--glass-line)] bg-[var(--field-bg)] p-3">
      <header className="flex items-start gap-2">
        <span
          className={clsx(
            'mt-0.5 grid size-6 shrink-0 place-items-center rounded-full',
            state.status === 'done' ? 'bg-ok text-white' : state.status === 'running' ? 'bg-accent text-white' : 'bg-[var(--field-bg-hover)] text-ink-2',
          )}
          aria-hidden
        >
          {state.status === 'done' ? <Check className="size-3.5" strokeWidth={3} /> : state.status === 'running' ? <Loader2 className="size-3.5 animate-spin" /> : <Icon className="size-3.5" />}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] leading-tight font-semibold">{meta.name}</h3>
          <p className="text-[12px] text-ink-3">{meta.purpose}</p>
        </div>
      </header>

      <button type="button" className="focus-ring mt-1.5 self-start text-[11px] text-accent hover:underline" onClick={() => setWhy((x) => !x)} aria-expanded={why}>
        {why ? 'Hide why' : 'Why this agent?'}
      </button>
      {why && <p className="mt-1 text-[12px] text-ink-2">{meta.why}</p>}

      {/* Stages: shown while running, then collapsed into a <details> once done so the card stays compact. */}
      {state.stages.length > 0 && state.status !== 'done' ? (
        <StageList stages={state.stages} label={meta.name} />
      ) : state.stages.length > 0 ? (
        <details className="mt-2 text-[11px] text-ink-3">
          <summary className="focus-ring cursor-pointer rounded hover:text-ink-2">
            {state.stages.length} stage{state.stages.length === 1 ? '' : 's'} · {totalSeconds(state.stages)}s
          </summary>
          <div className="mt-1.5">
            <StageList stages={state.stages} label={meta.name} />
          </div>
        </details>
      ) : null}

      {shown.length > 0 && (
        <ul className="mt-2 space-y-1.5 border-t border-[var(--glass-line)] pt-2">
          {shown.map((f, i) => (
            <li key={i} className="text-[12px] leading-snug">
              <Pill tone={TONE[f.severity]} dot>{LABEL[f.severity]}</Pill>{' '}
              <span className="text-ink-2">{f.text}</span>
              {f.evidence?.startsWith('http') && (
                <>
                  {' · '}
                  <a className="text-accent hover:underline" href={f.evidence} target="_blank" rel="noreferrer" title={f.evidence}>
                    {hostnameOf(f.evidence)}
                  </a>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {state.score != null && (
        <p className="mt-auto border-t border-[var(--glass-line)] pt-2 text-[12px]">
          <span className="text-ink-3">Score </span>
          <span className="tabular text-[15px] font-semibold">{state.score}</span>
          <span className="text-ink-3"> / 100</span>
        </p>
      )}
      {state.status === 'idle' && <p className="mt-2 text-[12px] text-ink-3">Not run yet</p>}
    </section>
  );
}

function StageList({ stages, label }: { stages: Stage[]; label: string }) {
  return (
    <ol className="space-y-1" aria-label={`${label} stages`}>
      {stages.map((s) => (
        <li key={s.label} className="flex items-start gap-1.5 text-[12px] text-ink-2">
          <span className="mt-0.5 shrink-0">
            {s.status === 'done' ? <Check className="size-3 text-ok" strokeWidth={3} />
              : s.status === 'running' ? <Loader2 className="size-3 animate-spin text-accent" />
              : s.status === 'failed' ? <CircleAlert className="size-3 text-bad" />
              : <Clock className="size-3 text-ink-3" />}
          </span>
          <span className={clsx('min-w-0', s.status === 'running' && 'text-ink')}>
            {s.label}
            {s.status === 'done' && s.startedAt && s.endedAt && <span className="tabular text-ink-3"> · {((s.endedAt - s.startedAt) / 1000).toFixed(1)}s</span>}
            {s.status === 'failed' && <span className="block text-bad">{s.detail?.slice(0, 120)}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

function totalSeconds(stages: Stage[]): string {
  const ms = stages.reduce((s, x) => s + (x.startedAt && x.endedAt ? x.endedAt - x.startedAt : 0), 0);
  return (ms / 1000).toFixed(1);
}

function hostnameOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return 'source'; }
}

function Output({ title, note, icon, body }: { title: string; note: string; icon: ReactNode; body: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="rounded-(--radius-control) border border-[var(--glass-line)] bg-[var(--field-bg)] p-3">
      <div className="flex items-center gap-2 pb-2">
        <span className="text-ink-2">{icon}</span>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold">{title}</p>
          <p className="text-[11px] text-ink-3">{note}</p>
        </div>
        <Button
          size="sm"
          variant="ghost"
          icon={copied ? <Check className="size-4" /> : <Copy className="size-4" />}
          onClick={() => {
            navigator.clipboard?.writeText(body).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {});
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <pre className="font-sans text-[13px] leading-relaxed whitespace-pre-wrap text-ink">{body}</pre>
    </div>
  );
}

// ─── apply one event ───────────────────────────────────────────────────────

function apply(prev: States, ev: AgentEvent): States {
  const cur: AgentState = { ...prev[ev.agent] };
  if (ev.kind === 'stage' && ev.stage) {
    const i = cur.stages.findIndex((s) => s.label === ev.stage!.label);
    cur.stages = i >= 0 ? cur.stages.map((s, j) => (j === i ? ev.stage! : s)) : [...cur.stages, ev.stage];
  } else if (ev.kind === 'finding' && ev.finding) {
    cur.findings = [...cur.findings, ev.finding];
  } else if (ev.kind === 'output') {
    if (ev.output !== undefined) cur.output = ev.output;
    if (ev.score !== undefined) cur.score = ev.score;
  } else if (ev.kind === 'done') {
    cur.status = 'done';
  }
  return { ...prev, [ev.agent]: cur };
}

