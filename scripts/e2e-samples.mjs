// End-to-end sample run against a running dev API (`npm run dev`). Prints PASS/FAIL per check.
//
//   node scripts/e2e-samples.mjs
//
// Optional environment:
//   E2E_API          API base URL (default http://localhost:4000)
//   E2E_INBOX        your own mailbox, e.g. you@gmail.com. Sample vendor contacts become
//                    plus-aliases of it (you+sahyadri@gmail.com …). Set this when the API has
//                    N8N_WEBHOOK_URL configured, so real emails only ever reach you.
//   N8N_WEBHOOK_URL  also run the direct n8n validation checks (they send no email).
const API = process.env.E2E_API || 'http://localhost:4000';
const N8N = process.env.N8N_WEBHOOK_URL || '';
const PASSWORD = process.env.SEED_STAFF_PASSWORD || 'Demo@1234';
const INBOX = (tag) => {
  const inbox = process.env.E2E_INBOX;
  if (!inbox) return `accounts+${tag}@example.com`;
  const [user, domain] = inbox.split('@');
  return `${user}+${tag}@${domain}`;
};
const PDF = new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};
const section = (t) => console.log(`\n=== ${t} ===`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tokens = {};
async function login(who, email) {
  const r = await fetch(`${API}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const b = await r.json();
  if (!r.ok) throw new Error(`login ${email}: ${JSON.stringify(b)}`);
  tokens[who] = b.token;
}
async function call(who, method, path, body) {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${tokens[who]}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, body: json };
}
async function upload(who, id, key, fields) {
  const fd = new FormData();
  fd.append('fields', JSON.stringify(fields));
  fd.append('file', new Blob([PDF], { type: 'application/pdf' }), `${key}.pdf`);
  const r = await fetch(`${API}/api/vendors/${id}/documents/${key}`, {
    method: 'PUT', headers: { authorization: `Bearer ${tokens[who]}` }, body: fd,
  });
  return { status: r.status, body: await r.json() };
}
async function waitFor(who, id, pred, label, timeoutMs = 30000) {
  const t0 = Date.now();
  let v;
  while (Date.now() - t0 < timeoutMs) {
    v = (await call(who, 'GET', `/api/vendors/${id}`)).body;
    if (pred(v)) return v;
    await sleep(500);
  }
  throw new Error(`timeout waiting for ${label}; last state=${v?.state}`);
}
const docsSettled = (v) => v.documents.length > 0 && v.documents.every((d) => d.status !== 'PENDING');
const docStatus = (v) => Object.fromEntries(v.documents.map((d) => [d.key, d.status]));

function profile({ name, trade, category, isMsme = false, food = false, tag, city, pincode, ifsc, acct, phone }) {
  return {
    legalName: name, tradeName: trade, constitution: 'private_limited', category,
    isMsme, isImportExport: false, isFoodBusiness: food, paymentTermsDays: 45,
    contact: { name: 'Accounts Desk', email: INBOX(tag), phone },
    address: { line1: 'Plot 7, Industrial Estate', line2: '', city, state: 'Maharashtra', pincode, country: 'IN' },
    bank: { accountHolder: name, accountNumber: acct, ifsc },
  };
}
async function createWithDocs(who, prof, docs) {
  const c = await call(who, 'POST', '/api/vendors', { profile: prof });
  if (c.status !== 201) throw new Error(`create failed ${c.status} ${JSON.stringify(c.body)}`);
  for (const [k, f] of Object.entries(docs)) {
    const u = await upload(who, c.body.id, k, f);
    if (u.status !== 200) throw new Error(`upload ${k} failed ${u.status} ${JSON.stringify(u.body)}`);
  }
  return waitFor(who, c.body.id, docsSettled, 'document verification');
}
const transitions = async (id) =>
  (await call('admin', 'GET', `/api/vendors/${id}/events`)).body.filter((e) => e.toState).map((e) => `${e.action}:${e.toState}`);

// ---------------- sample data ----------------
const A = {
  prof: profile({ name: 'Sahyadri Polymers Private Limited', trade: 'Sahyadri Poly', category: 'raw_material', isMsme: true,
    tag: 'sahyadri', city: 'Pune', pincode: '411019', ifsc: 'ICIC0000104', acct: '010405001234', phone: '9822012345' }),
  docs: {
    gst: { gstin: '27AAECS4821K1Z6', legalName: 'Sahyadri Polymers Private Limited' },
    pan: { pan: 'AAECS4821K', nameOnPan: 'Sahyadri Polymers Private Limited' },
    bank_proof: { ifsc: 'ICIC0000104', accountNumber: '010405001234' },
    moa_aoa: { cin: 'U25200MH2016PTC284512' },
    msme: { udyamNumber: 'UDYAM-MH-26-0012345', enterpriseType: 'Small' },
  },
};
const B = {
  prof: profile({ name: 'Konkan Fresh Foods Private Limited', trade: 'Konkan Fresh', category: 'food_ingredients', food: true,
    tag: 'konkan', city: 'Ratnagiri', pincode: '415612', ifsc: 'SBIN0000456', acct: '30112233445', phone: '9765011122' }),
  docs: {
    gst: { gstin: '27AAFCK7310M1ZB', legalName: 'Konkan Fresh Foods Private Limited' },
    pan: { pan: 'AAFCK7310M', nameOnPan: 'Konkan Fresh Foods Private Limited' },
    bank_proof: { ifsc: 'SBIN0000456', accountNumber: '30112233445' },
    moa_aoa: { cin: 'U15400MH2019PTC321098' },
    fssai: { licenseNumber: '11521999000123', expiryDate: '2028-03-31' },
  },
};
const C = {
  prof: profile({ name: 'Deccan Logistics Private Limited', trade: 'Deccan Logi', category: 'logistics',
    tag: 'deccan', city: 'Aurangabad', pincode: '431001', ifsc: 'HDFC0001234', acct: '50100223344', phone: '9890077665' }),
  docs: {
    gst: { gstin: '27AABCD5512Q1ZE', legalName: 'Deccan Logistics Private Limited' },
    pan: { pan: 'AABCD5512Q', nameOnPan: 'Deccan Logistics Private Limited' },
    bank_proof: { ifsc: 'HDFC0001234', accountNumber: '50100223344' },
    moa_aoa: { cin: 'U63000MH2012PTC229871' },
  },
};
const D = {
  prof: profile({ name: 'Ratnagiri Metals Private Limited', trade: 'RM Metals', category: 'capital_goods',
    tag: 'ratnagiri', city: 'Kolhapur', pincode: '416234', ifsc: 'HDFC0004321', acct: '50200998877', phone: '9922334455' }),
  docs: {
    // Deliberately wrong: a FIRM PAN for a private limited company, and a GSTIN carrying a different PAN.
    gst: { gstin: '27AAGCR9876T1ZY', legalName: 'Ratnagiri Metals Private Limited' },
    pan: { pan: 'AAGFR1234B', nameOnPan: 'Ratnagiri Metals Private Limited' },
    bank_proof: { ifsc: 'HDFC0004321', accountNumber: '50200998877' },
    moa_aoa: { cin: 'U27100MH2018PTC305566' },
  },
};

async function main() {
  section('Setup');
  const statsBefore = { ONBOARDED: 0, REJECTED: 0, IN_REVIEW: 0 };
  await login('buyer', 'buyer@example.com');
  await login('qc', 'qc@example.com');
  await login('scm', 'scm@example.com');
  await login('finance', 'finance@example.com');
  await login('admin', 'admin@example.com');
  check('all five demo roles can sign in', Object.keys(tokens).length === 5);
  Object.assign(statsBefore, (await call('finance', 'GET', '/api/stats')).body.byState);

  // ---------- Scenario 1: happy path + permission guards ----------
  section('1. Sahyadri Polymers — full happy path (MSME vendor)');
  let a = await createWithDocs('buyer', A.prof, A.docs);
  check('all 5 required docs (incl. MSME) VERIFIED', Object.values(docStatus(a)).every((s) => s === 'VERIFIED'), JSON.stringify(docStatus(a)));
  check('bank resolved from IFSC', a.documents.find((d) => d.key === 'bank_proof')?.derived?.bankName === 'ICICI Bank');
  check('no submission blockers', a.blockers.length === 0, a.blockers.join('; '));
  let r = await call('buyer', 'POST', `/api/vendors/${a.id}/actions/submit`, { version: a.version });
  check('submit → IN_REVIEW, pending QC + SCM', r.status === 200 && r.body.state === 'IN_REVIEW' && r.body.pendingWith.join() === 'QC,SCM', `${r.status} ${r.body.state}`);
  r = await call('finance', 'POST', `/api/vendors/${a.id}/actions/approve`, {});
  check('finance cannot approve before QC/SCM (403)', r.status === 403, `${r.status}`);
  r = await call('qc', 'POST', `/api/vendors/${a.id}/actions/send_back`, {});
  check('send_back without a reason is refused (422)', r.status === 422, `${r.status}`);
  r = await call('qc', 'POST', `/api/vendors/${a.id}/actions/approve`, {});
  check('QC approves, still waiting on SCM', r.body.state === 'IN_REVIEW' && r.body.pendingWith.join() === 'SCM');
  r = await call('qc', 'POST', `/api/vendors/${a.id}/actions/approve`, {});
  check('QC cannot approve twice (403)', r.status === 403, `${r.status}`);
  r = await call('scm', 'POST', `/api/vendors/${a.id}/actions/approve`, {});
  check('SCM approves → FINANCE_REVIEW', r.body.state === 'FINANCE_REVIEW', r.body.state);
  r = await call('finance', 'POST', `/api/vendors/${a.id}/actions/approve`, {});
  check('finance approves → SAP_PENDING with card code', r.body.state === 'SAP_PENDING' && !!r.body.sap?.cardCode, `${r.body.state} ${r.body.sap?.cardCode}`);
  a = await waitFor('finance', a.id, (v) => v.state === 'ONBOARDED' || v.state === 'SAP_ERROR', 'SAP sync');
  check('SAP worker syncs → ONBOARDED', a.state === 'ONBOARDED' && a.sap?.status === 'SYNCED', `${a.state} ${a.sap?.status} ${a.sap?.cardCode}`);
  const tA = await transitions(a.id);
  check('audit trail is complete and ordered', tA.join(' > ') ===
    'created:DRAFT > submit:IN_REVIEW > approve:IN_REVIEW > approve:FINANCE_REVIEW > approve:SAP_PENDING > sap_success:ONBOARDED', tA.join(' > '));
  r = await call('buyer', 'PATCH', `/api/vendors/${a.id}`, { profile: { tradeName: 'changed' } });
  check('onboarded vendor is locked for edits (403)', r.status === 403, `${r.status}`);

  // ---------- Scenario 2: food vendor, double-click submit, send back, resubmit ----------
  section('2. Konkan Fresh Foods — FSSAI, double-click submit, send back, resubmit');
  let b = await createWithDocs('buyer', B.prof, B.docs);
  check('FSSAI required and VERIFIED for a food vendor', docStatus(b).fssai === 'VERIFIED', JSON.stringify(docStatus(b)));
  const [s1, s2] = await Promise.all([
    call('buyer', 'POST', `/api/vendors/${b.id}/actions/submit`, { version: b.version }),
    call('buyer', 'POST', `/api/vendors/${b.id}/actions/submit`, { version: b.version }),
  ]);
  check('edge: double-click submit → both 200, no error', s1.status === 200 && s2.status === 200, `${s1.status}/${s2.status}`);
  check('edge: only ONE submit event logged', (await transitions(b.id)).filter((t) => t.startsWith('submit')).length === 1);
  r = await call('qc', 'GET', '/api/vendors?queue=true');
  check('Konkan appears in QC inbox', r.body.items.some((i) => i.id === b.id));
  await call('qc', 'POST', `/api/vendors/${b.id}/actions/approve`, {});
  r = await call('scm', 'POST', `/api/vendors/${b.id}/actions/send_back`, { reason: 'Cancelled cheque is unsigned — please upload a signed copy' });
  check('SCM sends back with reason → SENT_BACK, approvals cleared', r.body.state === 'SENT_BACK' && r.body.approvals.length === 0, `${r.body.state} approvals=${r.body.approvals?.length}`);
  r = await call('buyer', 'PATCH', `/api/vendors/${b.id}`, { profile: { tradeName: 'Konkan Fresh Foods' }, version: r.body.version });
  check('buyer can edit after send back', r.status === 200, `${r.status}`);
  await upload('buyer', b.id, 'bank_proof', B.docs.bank_proof);
  b = await waitFor('buyer', b.id, docsSettled, 're-verification');
  r = await call('buyer', 'POST', `/api/vendors/${b.id}/actions/submit`, { version: b.version });
  check('resubmit → IN_REVIEW, needs QC + SCM again', r.body.state === 'IN_REVIEW' && r.body.pendingWith.join() === 'QC,SCM', `${r.body.state} ${r.body.pendingWith}`);
  await call('scm', 'POST', `/api/vendors/${b.id}/actions/approve`, {});
  await call('qc', 'POST', `/api/vendors/${b.id}/actions/approve`, {});
  await call('finance', 'POST', `/api/vendors/${b.id}/actions/approve`, {});
  b = await waitFor('finance', b.id, (v) => v.state === 'ONBOARDED' || v.state === 'SAP_ERROR', 'SAP sync');
  check('Konkan ends ONBOARDED', b.state === 'ONBOARDED', b.state);
  check('Konkan got a different SAP card code than Sahyadri', b.sap?.cardCode && b.sap.cardCode !== a.sap.cardCode, `${a.sap.cardCode} vs ${b.sap?.cardCode}`);

  // ---------- Scenario 3: rejection ----------
  section('3. Deccan Logistics — rejected by QC');
  let c = await createWithDocs('buyer', C.prof, C.docs);
  await call('buyer', 'POST', `/api/vendors/${c.id}/actions/submit`, { version: c.version });
  r = await call('qc', 'POST', `/api/vendors/${c.id}/actions/reject`, { reason: 'Vendor is on the group compliance blacklist' });
  check('QC rejects with reason → REJECTED', r.body.state === 'REJECTED', r.body.state);
  check('no further actions possible on a rejected vendor', (await call('admin', 'GET', `/api/vendors/${c.id}`)).body.allowedActions.length === 0);
  r = await call('buyer', 'PATCH', `/api/vendors/${c.id}`, { profile: { tradeName: 'x' } });
  check('rejected vendor cannot be edited (403)', r.status === 403, `${r.status}`);

  // ---------- Scenario 4: failed verification, then fixed ----------
  section('4. Ratnagiri Metals — wrong PAN, blocked, then corrected');
  let d = await createWithDocs('buyer', D.prof, D.docs);
  const panDoc = d.documents.find((x) => x.key === 'pan');
  const gstDoc = d.documents.find((x) => x.key === 'gst');
  check('firm PAN on a company → PAN FAILED with reason', panDoc.status === 'FAILED' && /holder type/i.test(panDoc.reasons.join()), panDoc.reasons.join('; '));
  check('GSTIN carrying another PAN → GST FAILED with reason', gstDoc.status === 'FAILED' && /does not match/i.test(gstDoc.reasons.join()), gstDoc.reasons.join('; '));
  r = await call('buyer', 'POST', `/api/vendors/${d.id}/actions/submit`, {});
  check('submit blocked until fixed (422 GUARD_FAILED)', r.status === 422 && r.body.error?.code === 'GUARD_FAILED', `${r.status} ${r.body.error?.code}`);
  await upload('buyer', d.id, 'pan', { pan: 'AAGCR9876T', nameOnPan: 'Ratnagiri Metals Private Limited' });
  d = await waitFor('buyer', d.id, (v) => docsSettled(v) && v.documents.find((x) => x.key === 'gst').status !== 'FAILED', 'GST re-check after PAN fix');
  check('fixing PAN automatically re-verifies GST → both VERIFIED', docStatus(d).pan === 'VERIFIED' && docStatus(d).gst === 'VERIFIED', JSON.stringify(docStatus(d)));
  r = await call('buyer', 'POST', `/api/vendors/${d.id}/actions/submit`, { version: d.version });
  check('corrected vendor can now be submitted', r.status === 200 && r.body.state === 'IN_REVIEW', `${r.status} ${r.body.state}`);

  // ---------- Scenario 5: duplicate company from a different person ----------
  section('5. Duplicate — admin re-registers Sahyadri Polymers');
  const e = await createWithDocs('admin', { ...A.prof, contact: { ...A.prof.contact, email: INBOX('sahyadri-dup') } }, A.docs);
  r = await call('admin', 'POST', `/api/vendors/${e.id}/actions/submit`, {});
  check('edge: duplicate GSTIN/PAN blocked (409) and points at an existing record', r.status === 409 && /already registered as VO-/.test(String(r.body.error?.message)), `${r.status} ${r.body.error?.message}`);

  // ---------- Scenario 6: input validation ----------
  section('6. Input validation');
  r = await call('buyer', 'POST', '/api/vendors', { profile: { legalName: 'Bad Email Co', contact: { email: 'not-an-email' } } });
  check('invalid contact email rejected (400)', r.status === 400, `${r.status} ${r.body.error?.code}`);
  r = await call('buyer', 'POST', '/api/vendors', { profile: { constitution: 'sole-trader' } });
  check('unknown constitution rejected (400)', r.status === 400, `${r.status}`);
  r = await call('buyer', 'GET', `/api/vendors/00000000-0000-0000-0000-000000000000`);
  check('unknown vendor id → 404', r.status === 404, `${r.status}`);

  // ---------- Scenario 7: n8n workflow validates on its own ----------
  section('7. n8n webhook — direct validation (sends no email)');
  if (!N8N) console.log('SKIP  set N8N_WEBHOOK_URL to run these checks');
  else {
  const n = await fetch(N8N, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event_type: 'invoice_submitted', to: 'not-an-email', vendor_name: 'X' }) });
  const nb = await n.json().catch(() => ({}));
  check('n8n rejects bad payload with 400 + errors list', n.status === 400 && nb.ok === false && Array.isArray(nb.errors), `${n.status} ${JSON.stringify(nb.errors)}`);
  const n2 = await fetch(N8N, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event_type: 'teleport_vendor', to: INBOX('x') }) });
  const n2b = await n2.json().catch(() => ({}));
  check('n8n rejects unknown event_type (400)', n2.status === 400 && /Unknown event_type/.test((n2b.errors || []).join()), `${n2.status} ${JSON.stringify(n2b.errors)}`);
  }

  // ---------- Dashboard ----------
  section('Dashboard numbers');
  const stats = (await call('finance', 'GET', '/api/stats')).body;
  const delta = (k) => (stats.byState[k] ?? 0) - (statsBefore[k] ?? 0);
  check('stats moved by +2 onboarded, +1 rejected, +1 in review', delta('ONBOARDED') === 2 && delta('REJECTED') === 1 && delta('IN_REVIEW') === 1, JSON.stringify(stats.byState));

  const failed = results.filter((x) => !x.ok);
  console.log(`\nRESULT: ${results.length - failed.length}/${results.length} checks passed`);
  console.log(`Vendors: ${a.reference} Sahyadri, ${b.reference} Konkan, ${c.reference} Deccan, ${d.reference} Ratnagiri, ${e.reference} duplicate`);
  if (failed.length) process.exitCode = 1;
}
main().catch((err) => { console.error('CRASH', err); process.exitCode = 2; });
