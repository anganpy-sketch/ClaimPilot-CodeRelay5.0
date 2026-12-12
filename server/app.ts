import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { Store, passwordMatches } from './db.ts';
import { Investigator } from './investigator.ts';
import { forgeStatus, startForgeReview, syncForgeRun, trueforgeBase } from './trueforge.ts';
import { AppError, requireThat, hash, safeText, validateClaim, validateFile, canRead, isFinal, POLICY, preflightFindings, score } from './domain.ts';
import type { User } from './domain.ts';

type Options = { dbPath?: string; seed?: boolean; key?: string; model?: string; toolToken?: string; publicDir?: string; startWorker?: boolean };
const publicRoot = fileURLToPath(new URL('../public/', import.meta.url));
const publicUser = (u: any): User => ({ id: u.id, name: u.name, email: u.email, role: u.role, team: u.team, title: u.title });
const finalVerification = ['VERIFIED_COMPLIANT', 'CONFIRMED_VIOLATION', 'CORRECTED', 'EXCEPTION_APPROVED', 'UNVERIFIED'];
async function readBody(req: IncomingMessage, max = 12 * 1024 * 1024) {
  const chunks: Buffer[] = []; let n = 0;
  for await (const chunk of req) { n += chunk.length; if (n > max) throw new AppError(413, 'REQUEST_TOO_LARGE', 'The request is too large. Receipts must be smaller than 8 MB.'); chunks.push(Buffer.from(chunk)); }
  return Buffer.concat(chunks);
}
async function jsonBody(req: IncomingMessage) { const b = await readBody(req, 100000); try { return JSON.parse(b.toString() || '{}'); } catch { throw new AppError(400, 'INVALID_JSON', 'Send valid JSON.'); } }
function send(res: ServerResponse, status: number, body: any, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }); res.end(JSON.stringify(body));
}
export function createApp(options: Options = {}) {
  const store = new Store(options.dbPath || resolve('data/claimpilot.sqlite'), options.seed !== false);
  store.run('CREATE TABLE IF NOT EXISTS trueforge_runs (id TEXT PRIMARY KEY, claimId TEXT NOT NULL, sessionId TEXT NOT NULL, turnId TEXT NOT NULL, status TEXT NOT NULL, output TEXT, error TEXT, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL)');
  const ai = { key: options.key ?? process.env.GEMINI_API_KEY ?? '', model: options.model || process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite' };
  const worker = new Investigator(store, ai), loginAttempts = new Map<string, { count: number; reset: number }>();
  const toolToken = options.toolToken ?? process.env.AGENT_TOOL_TOKEN ?? '';
  if (options.startWorker !== false) worker.start();
  function claimFor(user: User, id: string) { const c = store.claim(id); requireThat(c && canRead(user, c), 404, 'NOT_FOUND', 'Claim not found.'); return c; }
  function manager(user: User, claim?: any) { requireThat(user.role === 'manager' && (!claim || claim.team === user.team), 403, 'MANAGER_REQUIRED', 'An authorised team manager must perform this action.'); if (claim) requireThat(claim.employeeId !== user.id, 403, 'SELF_APPROVAL_BLOCKED', 'A different authorised manager must review your own claim.'); }
  function checkRevision(claim: any, revision: any) { requireThat(Number.isInteger(revision) && revision === claim.revision, 409, 'STALE_APPROVAL', 'Evidence changed after this preview. Refresh the claim and review the updated evidence before approving.'); }
  function serialiseClaim(claim: any, user: User) {
    const out = { ...claim }; delete out.idempotency;
    if (out.report) {
      out.report = { ...out.report }; delete out.report.checkpoint;
      if (user.role !== 'manager') {
        out.report.related = out.report.related.map((r: any) => ({ reason: r.reason }));
        out.report.trip = out.report.trip ? { id: out.report.trip.id, name: out.report.trip.name } : null;
        out.report.memory = out.report.memory.map((m: any) => ({ fact: m.fact, createdAt: m.createdAt }));
        out.report.findings = out.report.findings.map((f: any) => ({ ...f, evidence: f.evidence.filter((s: string) => !s.startsWith('claim:')) }));
      }
    }
    if (user.role !== 'manager') out.findings = out.findings.map((f: any) => ({ ...f, evidence: f.evidence.filter((s: string) => !s.startsWith('claim:')) }));
    return out;
  }
  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    try {
      const host = req.headers.host || '';
      const allowed = ['127.0.0.1:' + req.socket.localPort, 'localhost:' + req.socket.localPort];
      requireThat(allowed.includes(host), 403, 'INVALID_HOST', 'Use the local ClaimPilot address.');
      const url = new URL(req.url || '/', 'http://' + host), path = url.pathname, method = req.method || 'GET';
      if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
        requireThat(!req.headers.origin || ['http://127.0.0.1:' + req.socket.localPort, 'http://localhost:' + req.socket.localPort].includes(req.headers.origin), 403, 'INVALID_ORIGIN', 'Cross-origin writes are blocked.');
        requireThat(req.headers['sec-fetch-site'] !== 'cross-site', 403, 'INVALID_ORIGIN', 'Cross-site writes are blocked.');
      }
      if (path === '/health') return send(res, 200, { ok: true });
      // Keep the provider secret in ClaimPilot and expose only a loopback model relay to TrueForge.
      const modelRelay = path.match(/^\/agent-model\/v1beta\/models\/(gemini-3\.1-flash-lite):(generateContent|streamGenerateContent)$/);
      if (modelRelay && method === 'POST') {
        const supplied = String(req.headers['x-goog-api-key'] || '');
        requireThat(toolToken.length >= 32 && supplied.length === toolToken.length && timingSafeEqual(Buffer.from(supplied), Buffer.from(toolToken)), 401, 'INVALID_TOOL_TOKEN', 'Model relay authentication required.');
        requireThat(ai.key, 503, 'AI_NOT_CONFIGURED', 'Configure Gemini first.');
        const bytes = await readBody(req, 300000);
        let payload: any; try { payload = JSON.parse(bytes.toString()); } catch { throw new AppError(400, 'INVALID_JSON', 'Invalid model request.'); }
        requireThat(Array.isArray(payload.contents) && payload.contents.length <= 100, 422, 'INVALID_MODEL_REQUEST', 'Provide a bounded conversation.');
        payload.generationConfig = { ...payload.generationConfig, maxOutputTokens: Math.min(Number(payload.generationConfig?.maxOutputTokens) || 2400, 4000) };
        const upstream = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelRelay[1]}:${modelRelay[2]}${modelRelay[2] === 'streamGenerateContent' ? '?alt=sse' : ''}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': ai.key }, body: JSON.stringify(payload), signal: AbortSignal.timeout(60000) });
        res.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-store' });
        if (upstream.body) Readable.fromWeb(upstream.body as any).pipe(res); else res.end();
        return;
      }
      if (path === '/api/login' && method === 'POST') {
        const ip = req.socket.remoteAddress || 'local', attempt = loginAttempts.get(ip);
        requireThat(!attempt || Date.now() > attempt.reset || attempt.count < 20, 429, 'LOGIN_RATE_LIMIT', 'Too many login attempts. Try again in a minute.');
        const body = await jsonBody(req); const email = safeText(body.email, 200).toLowerCase();
        requireThat(typeof body.password === 'string' && body.password.length <= 200, 400, 'INVALID_LOGIN', 'Enter an email and password.');
        const user = store.get('SELECT * FROM users WHERE email=?', email);
        if (!user || !passwordMatches(body.password, user.password)) { loginAttempts.set(ip, { count: attempt && Date.now() < attempt.reset ? attempt.count + 1 : 1, reset: Date.now() + 60000 }); throw new AppError(401, 'INVALID_LOGIN', 'The email or password is incorrect.'); }
        loginAttempts.delete(ip); const token = randomBytes(32).toString('hex'), csrf = randomBytes(24).toString('hex');
        store.run('INSERT INTO sessions VALUES(?,?,?,?)', hash(token), user.id, csrf, Date.now() + 8 * 3600000);
        return send(res, 200, { user: publicUser(user), csrf }, { 'Set-Cookie': `cp_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800` });
      }
      if (path === '/mcp') {
        requireThat(method === 'POST', 405, 'METHOD_NOT_ALLOWED', 'Use JSON-RPC POST for this MCP tool endpoint.');
        const supplied = String(req.headers.authorization || '').replace(/^Bearer /, '');
        requireThat(toolToken.length >= 32 && supplied.length === toolToken.length && timingSafeEqual(Buffer.from(supplied), Buffer.from(toolToken)), 401, 'INVALID_TOOL_TOKEN', 'A configured agent tool token is required.');
        const body = await jsonBody(req);
        if (body.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
        const tools = [
          { name: 'get_claim_evidence', annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }, description: 'Read one claim, receipt fields and investigation status. Use only an explicitly provided claim ID.', inputSchema: { type: 'object', properties: { claimId: { type: 'string' } }, required: ['claimId'], additionalProperties: false } },
          { name: 'get_expense_policy', annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }, description: 'Read the configured expense policy and deterministic score weights.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
          { name: 'get_trip_allocations', annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }, description: 'Read allocations and confirmed case memory for an explicitly provided claim.', inputSchema: { type: 'object', properties: { claimId: { type: 'string' } }, required: ['claimId'], additionalProperties: false } },
          { name: 'prepare_clarification', annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }, description: 'Prepare a question for HUMAN APPROVAL. This tool cannot send a question or decide a claim.', inputSchema: { type: 'object', properties: { claimId: { type: 'string' }, question: { type: 'string' }, revision: { type: 'integer' } }, required: ['claimId', 'question', 'revision'], additionalProperties: false } },
        ];
        let result: any;
        if (body.method === 'initialize') result = { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'claimpilot-evidence-tools', version: '0.1.0' } };
        else if (body.method === 'ping') result = {};
        else if (body.method === 'tools/list') result = { tools };
        else if (body.method === 'tools/call') {
          const args = body.params?.arguments || {}, name = body.params?.name;
          requireThat(tools.some(t => t.name === name), 400, 'UNKNOWN_TOOL', 'Unknown tool.');
          let value: any;
          if (name === 'get_expense_policy') value = POLICY;
          else {
            const claim = store.claim(safeText(args.claimId, 100));
            requireThat(claim, 404, 'NOT_FOUND', 'Claim not found.');
            // A tool token is manager-scoped. Default scope is the synthetic studio team.
            requireThat(claim.team === (process.env.AGENT_TOOL_TEAM || 'studio'), 403, 'TOOL_SCOPE', 'This token cannot access that team.');
            if (name === 'get_claim_evidence') {
              const r = store.get('SELECT evidence,source,hash FROM receipts WHERE id=?', claim.receiptId);
              value = { id: claim.id, revision: claim.revision, merchant: claim.merchant, amountMinor: claim.amountMinor, currency: claim.currency, category: claim.category, status: claim.status, riskScore: claim.riskScore, expenseDate: claim.expenseDate, shared: claim.shared, purpose: claim.description, employee: { name: store.get('SELECT name FROM users WHERE id=?', claim.employeeId).name, history: store.history(claim.employeeId) }, findings: claim.findings, receipt: r.evidence ? JSON.parse(r.evidence) : null, relatedClaims: worker.relatedClaims(claim, r), replies: store.all('SELECT question,reply,status FROM tasks WHERE claimId=? ORDER BY updatedAt DESC LIMIT 5', claim.id) };
            } else if (name === 'get_trip_allocations') {
              const trip = claim.tripId ? store.get('SELECT id,name,allocations FROM trips WHERE id=? AND team=?', claim.tripId, claim.team) : null;
              value = { trip: trip ? { ...trip, allocations: JSON.parse(trip.allocations) } : null, memory: store.all('SELECT fact,source FROM memory WHERE claimId=? LIMIT 12', claim.id) };
            } else {
              checkRevision(claim, args.revision); requireThat(!isFinal(claim.status), 409, 'CLAIM_CLOSED', 'The claim is closed.');
              requireThat(!['QUEUED','INVESTIGATING','RETRYING'].includes(claim.status), 409, 'CLAIM_BUSY', 'Wait for the current investigation before preparing a question.');
              const question = safeText(args.question, 2000); requireThat(question.length >= 10, 422, 'QUESTION_REQUIRED', 'Provide a specific question.');
              const id = randomUUID(), now = new Date().toISOString();
              store.run('INSERT INTO approvals VALUES(?,?,?,?,?,?,?)', id, claim.id, claim.revision, 'CLARIFICATION', JSON.stringify({ question }), 'PENDING', now);
              store.audit(claim.id, 'external-agent', 'CLARIFICATION_PREPARED', { approvalId: id });
              value = { approvalId: id, status: 'PENDING_HUMAN_APPROVAL', sent: false };
            }
          }
          result = { content: [{ type: 'text', text: JSON.stringify(value) }] };
        } else return send(res, 200, { jsonrpc: '2.0', id: body.id ?? null, error: { code: -32601, message: 'Method not found' } });
        return send(res, 200, { jsonrpc: '2.0', id: body.id ?? null, result });
      }
      if (path.startsWith('/api/')) {
        const cookie = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('cp_session='))?.slice(11);
        const session = cookie ? store.get('SELECT * FROM sessions WHERE tokenHash=? AND expires>?', hash(cookie), Date.now()) : null;
        requireThat(session, 401, 'LOGIN_REQUIRED', 'Sign in to continue.');
        const user = publicUser(store.get('SELECT * FROM users WHERE id=?', session.userId));
        if (method !== 'GET') requireThat(req.headers['x-csrf-token'] === session.csrf, 403, 'CSRF_REQUIRED', 'Refresh the page and try again.');
        if (path === '/api/session' && method === 'GET') return send(res, 200, { user, csrf: session.csrf });
        if (path === '/api/logout' && method === 'POST') { store.run('DELETE FROM sessions WHERE tokenHash=?', session.tokenHash); return send(res, 200, { ok: true }, { 'Set-Cookie': 'cp_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' }); }
        if (path === '/api/system' && method === 'GET') return send(res, 200, { aiEnabled: !!ai.key, model: ai.model, coordinator: ai.key ? 'gemini' : 'local_rules', trueforgeConnected: !!ai.key && (await forgeStatus()).connected, trueforgeUrl: trueforgeBase, mcpEnabled: toolToken.length >= 32, mcpUrl: 'http://' + host + '/mcp', demo: true, maxReceiptMB: 8, acceptedTypes: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'], sourceLabel: 'Synthetic sample cases use fixture evidence. Uploaded receipts require Gemini.' });
        if (path === '/api/policy' && method === 'GET') return send(res, 200, POLICY);
        if (path === '/api/models' && method === 'GET') {
          manager(user); requireThat(ai.key, 409, 'KEY_REQUIRED', 'Configure a Gemini key before checking model access.');
          let response: Response;
          try { response = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', { headers: { 'x-goog-api-key': ai.key }, signal: AbortSignal.timeout(15000) }); }
          catch { throw new AppError(503, 'MODEL_LIST_UNAVAILABLE', 'Could not reach the model catalogue.'); }
          requireThat(response.ok, 502, 'MODEL_LIST_FAILED', `Model access check returned HTTP ${response.status}.`);
          const data: any = await response.json();
          return send(res, 200, { models: (data.models || []).filter((m: any) => m.supportedGenerationMethods?.includes('generateContent')).map((m: any) => ({ name: String(m.name).replace(/^models\//, ''), displayName: m.displayName })), current: ai.model });
        }
        if (path === '/api/model' && method === 'POST') {
          manager(user); const body = await jsonBody(req), model = safeText(body.model, 100);
          requireThat(/^gemini-[a-zA-Z0-9._-]+$/.test(model), 422, 'INVALID_MODEL', 'Choose a valid Gemini model identifier.');
          ai.model = model;
          return send(res, 200, { model, persisted: false });
        }
        if (path === '/api/demo-receipt' && method === 'GET') {
          const bytes = await readFile(resolve(options.publicDir || publicRoot, 'demo-receipt.png'));
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }); return res.end(bytes);
        }
        if (path === '/api/trips' && method === 'GET') return send(res, 200, store.all('SELECT id,name FROM trips WHERE team=?', user.team));
        if (path === '/api/claims' && method === 'GET') {
          const mine = user.role === 'employee' || url.searchParams.get('mine') === 'true';
          const rows = store.all('SELECT c.id FROM claims c WHERE ' + (mine ? 'c.employeeId=?' : 'c.team=?') + ' ORDER BY c.createdAt DESC', mine ? user.id : user.team).map(r => serialiseClaim(store.claim(r.id), user));
          return send(res, 200, { claims: rows, history: store.history(user.id) });
        }
        if (path === '/api/team' && method === 'GET') { manager(user); return send(res, 200, store.all('SELECT id,name,email,title,role FROM users WHERE team=?', user.team).map(u => ({ ...u, history: store.history(u.id) }))); }
        if (path === '/api/claims' && method === 'POST') {
          requireThat(String(req.headers['content-type'] || '').startsWith('multipart/form-data'), 415, 'MULTIPART_REQUIRED', 'Submit the form with a receipt file.');
          const bytes = await readBody(req);
          let form: FormData; try { form = await new Request('http://localhost/upload', { method: 'POST', headers: { 'Content-Type': String(req.headers['content-type']) }, body: bytes }).formData(); } catch { throw new AppError(400, 'INVALID_FORM', 'The upload form could not be read.'); }
          const input = Object.fromEntries([...form.entries()].filter(([k]) => k !== 'receipt'));
          const data = validateClaim(input); const file = form.get('receipt');
          requireThat(file instanceof File, 422, 'RECEIPT_REQUIRED', 'Attach a receipt photo or PDF. No AI call was made.');
          const content = Buffer.from(await file.arrayBuffer()), mime = validateFile(content, file.type);
          if (data.tripId) requireThat(store.get('SELECT id FROM trips WHERE id=? AND team=?', data.tripId, user.team), 422, 'INVALID_TRIP', 'Choose an authorised team trip.');
          const key = safeText(req.headers['idempotency-key'], 100); requireThat(key.length >= 8, 400, 'IDEMPOTENCY_REQUIRED', 'A submission identifier is required.');
          const existing = store.get('SELECT id FROM claims WHERE employeeId=? AND idempotency=?', user.id, key);
          if (existing) {
            const saved = store.claim(existing.id), previousReceipt = store.get('SELECT hash FROM receipts WHERE id=?', saved.receiptId);
            requireThat(saved.amountMinor === data.amountMinor && saved.merchant === data.merchant && saved.category === data.category && saved.expenseDate === data.expenseDate && saved.description === data.description && saved.tripId === data.tripId && saved.shared === data.shared && previousReceipt.hash === hash(content), 409, 'IDEMPOTENCY_CONFLICT', 'This submission identifier was already used for a different claim. Refresh the form.');
            return send(res, 200, { claim: serialiseClaim(saved, user), duplicateSubmission: true });
          }
          const id = 'CP-' + randomUUID().slice(0, 8).toUpperCase(), receiptId = randomUUID(), now = new Date().toISOString(), checks = score(preflightFindings(data));
          store.transaction(() => {
            store.run('INSERT INTO receipts VALUES(?,?,?,?,?,?,?)', receiptId, safeText(file.name, 100), mime, content, hash(content), null, null);
            store.run('INSERT INTO claims(id,employeeId,team,merchant,amountMinor,currency,category,expenseDate,description,tripId,shared,receiptId,status,riskScore,findings,policyVersion,createdAt,updatedAt,idempotency) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', id, user.id, user.team, data.merchant, data.amountMinor, data.currency, data.category, data.expenseDate, data.description, data.tripId, data.shared ? 1 : 0, receiptId, 'SUBMITTED', checks.riskScore, JSON.stringify(checks.findings), POLICY.version, now, now, key);
            store.audit(id, user.id, 'CLAIM_SUBMITTED', { amountMinor: data.amountMinor, receiptId, preflightFindings: checks.findings.map(f => f.code), aiCalled: false });
          });
          worker.enqueue(id, user.id); return send(res, 201, { claim: serialiseClaim(store.claim(id), user) });
        }
        const match = path.match(/^\/api\/claims\/([^/]+)(?:\/([^/]+))?$/);
        if (match) {
          const id = decodeURIComponent(match[1]), action = match[2], claim = claimFor(user, id);
          if (!action && method === 'GET') {
            const receipt = store.get('SELECT id,name,mime,hash,evidence,source FROM receipts WHERE id=?', claim.receiptId);
            const forgeRuns = user.role === 'manager' ? await Promise.all(store.all('SELECT * FROM trueforge_runs WHERE claimId=? ORDER BY createdAt DESC LIMIT 3', id).map((run: any) => syncForgeRun(store, run))) : [];
            return send(res, 200, { claim: serialiseClaim(claim, user), receipt: { ...receipt, evidence: receipt.evidence ? JSON.parse(receipt.evidence) : null }, tasks: store.all('SELECT * FROM tasks WHERE claimId=? ORDER BY createdAt', id), approvals: user.role === 'manager' ? store.all("SELECT * FROM approvals WHERE claimId=? AND status='PENDING' ORDER BY createdAt", id).map(a => ({ ...a, payload: JSON.parse(a.payload) })) : [], jobs: store.all('SELECT id,status,stage,attempts,error,scenario FROM jobs WHERE claimId=? ORDER BY createdAt DESC LIMIT 5', id), audit: store.all('SELECT seq,actorId,event,detail,hash,previousHash,createdAt FROM audit WHERE claimId=? ORDER BY seq', id).map(a => ({ ...a, detail: JSON.parse(a.detail) })), history: store.history(claim.employeeId), trueforge: forgeRuns, memory: store.all('SELECT id,fact,source,confirmedBy,createdAt FROM memory WHERE claimId=? ORDER BY createdAt', id) });
          }
          if (action === 'receipt' && method === 'GET') {
            const r = store.get('SELECT * FROM receipts WHERE id=?', claim.receiptId);
            res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'self'");
            res.writeHead(200, { 'Content-Type': r.mime, 'Cache-Control': 'private, no-store', 'Content-Disposition': 'inline; filename="receipt.' + (r.mime === 'application/pdf' ? 'pdf' : r.mime.split('/')[1]) + '"' }); return res.end(Buffer.from(r.bytes));
          }
          if (action === 'report' && method === 'GET') {
            const c = serialiseClaim(claim, user), report = c.report;
            const t = ['CLAIMPILOT DECISION PACKET', id, '', 'Employee: ' + c.employeeName, 'Requested: INR ' + (c.amountMinor / 100).toFixed(2), 'Status: ' + c.status, 'Review score: ' + c.riskScore + '/100 (not a fraud probability)', 'Policy: ' + c.policyVersion, '', report?.summary || 'Investigation has not completed.', ...c.findings.map((f: any) => `${f.label} (+${f.points}): ${f.detail}`), '', 'Decision: ' + (c.decisionReason || 'Pending manager review'), 'Verification: ' + (c.verification || 'Not completed'), 'Unresolved: ' + (report?.unresolved?.join(' / ') || 'See investigation evidence'), '', 'No payment is initiated by this prototype.'].join('\n');
            res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${id}-report.txt"`, 'Cache-Control': 'no-store' }); return res.end(t);
          }
          if (method === 'POST') {
            const body = await jsonBody(req);
            if (action === 'trueforge') {
              manager(user, claim);
              requireThat(!isFinal(claim.status), 409, 'CLAIM_CLOSED', 'The claim is already closed.');
              requireThat(!['QUEUED','INVESTIGATING','RETRYING'].includes(claim.status), 409, 'CLAIM_BUSY', 'Wait for receipt analysis to complete.');
              requireThat(store.get('SELECT evidence FROM receipts WHERE id=?', claim.receiptId).evidence, 409, 'EVIDENCE_REQUIRED', 'Extract or verify the receipt before starting the TrueForge review.');
              const active = store.get("SELECT * FROM trueforge_runs WHERE claimId=? AND status IN ('running','paused') ORDER BY createdAt DESC LIMIT 1", id);
              if (active && ['running','paused'].includes((await syncForgeRun(store, active)).status)) return send(res, 200, { run: active });
              const run = await startForgeReview(id), now = new Date().toISOString(), runId = randomUUID();
              store.run('INSERT INTO trueforge_runs VALUES(?,?,?,?,?,?,?,?,?)', runId, id, run.sessionId, run.turnId, run.status, '', null, now, now);
              store.audit(id, user.id, 'TRUEFORGE_REVIEW_STARTED', { sessionId: run.sessionId, turnId: run.turnId });
              return send(res, 202, { run: { id: runId, ...run } });
            }
            if (action === 'investigate') {
              if (user.role === 'employee') requireThat(claim.employeeId === user.id, 403, 'OWNER_REQUIRED', 'Only your own claim can be investigated.');
              const scenario = safeText(body.scenario, 30) || null;
              if (scenario) {
                manager(user, claim); requireThat(['timeout_once', 'unreadable'].includes(scenario), 422, 'INVALID_DRILL', 'Choose a supported drill.');
                requireThat(store.get('SELECT source FROM receipts WHERE id=?', claim.receiptId).source === 'demo_fixture', 409, 'DEMO_ONLY', 'Failure drills are limited to synthetic sample cases.');
              }
              return send(res, 202, { jobId: worker.enqueue(id, user.id, scenario) });
            }
            if (action === 'decision') {
              manager(user, claim); const reason = safeText(body.reason, 2000);
              requireThat(['APPROVED', 'REJECTED'].includes(body.decision), 422, 'INVALID_DECISION', 'Choose approve or reject.');
              requireThat(reason.length >= 12, 422, 'RATIONALE_REQUIRED', 'Explain the decision in at least twelve characters.');
              requireThat(finalVerification.includes(body.verification), 422, 'VERIFICATION_REQUIRED', 'Choose an evidence verification outcome.');
              requireThat(!['QUEUED', 'INVESTIGATING', 'RETRYING'].includes(claim.status) && !isFinal(claim.status), 409, 'CLAIM_NOT_READY', 'Wait for the investigation to finish or resolve the current state.');
              requireThat(body.verification !== 'VERIFIED_COMPLIANT' || body.decision === 'APPROVED' && claim.report && claim.findings.length === 0, 422, 'UNRESOLVED_EVIDENCE', 'Verified compliant requires a completed investigation without unresolved findings. Use an exception outcome for an explicit exception.');
              store.transaction(() => { const fresh = store.claim(id); checkRevision(fresh, body.revision); requireThat(!isFinal(fresh.status), 409, 'CLAIM_CLOSED', 'A final decision already exists.'); const now = new Date().toISOString(); store.run('UPDATE claims SET status=?,verification=?,decisionReason=?,decisionBy=?,revision=revision+1,updatedAt=? WHERE id=?', body.decision, body.verification, reason, user.id, now, id); store.run("UPDATE approvals SET status='SUPERSEDED' WHERE claimId=? AND status='PENDING'", id); store.run("UPDATE tasks SET status='CLOSED' WHERE claimId=? AND status='OPEN'", id); store.audit(id, user.id, 'MANAGER_DECISION', { decision: body.decision, verification: body.verification, reason, previewRevision: body.revision, amountMinor: fresh.amountMinor }); });
              return send(res, 200, { claim: serialiseClaim(store.claim(id), user) });
            }
            if (action === 'approve-action') {
              manager(user, claim); const approval = store.get("SELECT * FROM approvals WHERE id=? AND claimId=? AND status='PENDING'", safeText(body.approvalId, 100), id); requireThat(approval, 404, 'NOT_FOUND', 'Pending approval not found.');
              store.transaction(() => {
                const fresh = store.claim(id); checkRevision(fresh, body.revision); checkRevision(fresh, approval.revision);
                requireThat(!isFinal(fresh.status), 409, 'CLAIM_CLOSED', 'The claim is closed.');
                const question = JSON.parse(approval.payload).question, taskId = randomUUID(), now = new Date().toISOString();
                store.run('INSERT INTO tasks VALUES(?,?,?,?,?,?,?,?)', taskId, id, question, 'OPEN', null, null, now, now);
                store.run("UPDATE approvals SET status='APPROVED' WHERE id=?", approval.id);
                store.run("UPDATE approvals SET status='SUPERSEDED' WHERE claimId=? AND status='PENDING'", id);
                store.run("UPDATE claims SET status='NEEDS_INFO',revision=revision+1,updatedAt=? WHERE id=?", now, id);
                store.audit(id, user.id, 'CLARIFICATION_SENT', { approvalId: approval.id, taskId, question, approvedBy: user.id });
              });
              return send(res, 200, { ok: true });
            }
            if (action === 'clarification') {
              manager(user, claim); const question = safeText(body.question, 2000); requireThat(question.length >= 12, 422, 'QUESTION_REQUIRED', 'Ask a specific question with at least twelve characters.');
              requireThat(!['QUEUED','INVESTIGATING','RETRYING'].includes(claim.status), 409, 'CLAIM_BUSY', 'Wait for the current investigation to complete.');
              store.transaction(() => { const fresh = store.claim(id); checkRevision(fresh, body.revision); requireThat(!isFinal(fresh.status), 409, 'CLAIM_CLOSED', 'The claim is closed.'); const now = new Date().toISOString(); store.run('INSERT INTO tasks VALUES(?,?,?,?,?,?,?,?)', randomUUID(), id, question, 'OPEN', null, null, now, now); store.run("UPDATE claims SET status='NEEDS_INFO',revision=revision+1,updatedAt=? WHERE id=?", now, id); store.run("UPDATE approvals SET status='SUPERSEDED' WHERE claimId=? AND status='PENDING'", id); store.audit(id, user.id, 'CLARIFICATION_SENT', { question, approvedBy: user.id }); });
              return send(res, 201, { ok: true });
            }
            if (action === 'reply') {
              requireThat(claim.employeeId === user.id, 403, 'OWNER_REQUIRED', 'Only the submitting employee can reply.');
              const reply = safeText(body.reply, 3000); requireThat(reply.length >= 8, 422, 'REPLY_REQUIRED', 'Add a useful reply of at least eight characters.');
              const task = store.get("SELECT * FROM tasks WHERE id=? AND claimId=? AND status='OPEN'", safeText(body.taskId, 100), id); requireThat(task, 409, 'TASK_CLOSED', 'This question no longer needs a reply.');
              store.transaction(() => { const now = new Date().toISOString(); store.run("UPDATE tasks SET status='ANSWERED',reply=?,replyBy=?,updatedAt=? WHERE id=?", reply, user.id, now, task.id); store.run('UPDATE claims SET revision=revision+1,updatedAt=? WHERE id=?', now, id); store.audit(id, user.id, 'CLARIFICATION_REPLIED', { taskId: task.id, reply }); });
              worker.enqueue(id, user.id); return send(res, 202, { ok: true });
            }
            if (action === 'correct' || action === 'withdraw') {
              requireThat(claim.employeeId === user.id, 403, 'OWNER_REQUIRED', 'Only the submitting employee can change the claim.');
              requireThat(!isFinal(claim.status) && !['INVESTIGATING', 'QUEUED', 'RETRYING'].includes(claim.status), 409, 'CLAIM_LOCKED', 'Wait for the investigation to finish before changing this claim.');
              const reason = safeText(body.reason, 1500); requireThat(reason.length >= 8, 422, 'REASON_REQUIRED', 'Explain the change in at least eight characters.');
              let amountMinor = claim.amountMinor;
              if (action === 'correct') amountMinor = validateClaim({ ...claim, amount: body.amount }).amountMinor;
              store.transaction(() => { checkRevision(store.claim(id), body.revision); const now = new Date().toISOString(); store.run('UPDATE claims SET amountMinor=?,status=?,verification=?,report=NULL,revision=revision+1,updatedAt=? WHERE id=?', amountMinor, action === 'withdraw' ? 'WITHDRAWN' : 'SUBMITTED', action === 'withdraw' ? 'CORRECTED' : null, now, id); store.run("UPDATE approvals SET status='SUPERSEDED' WHERE claimId=? AND status='PENDING'", id); store.run("UPDATE tasks SET status='CLOSED' WHERE claimId=? AND status='OPEN'", id); store.audit(id, user.id, action === 'withdraw' ? 'CLAIM_WITHDRAWN' : 'CLAIM_CORRECTED', { beforeMinor: claim.amountMinor, afterMinor: amountMinor, reason }); });
              if (action === 'correct') worker.enqueue(id, user.id);
              const receipt = store.get('SELECT * FROM receipts WHERE id=?', claim.receiptId);
              for (const related of worker.relatedClaims(claim, receipt)) { const c = store.claim(related.id); if (!isFinal(c.status)) worker.enqueue(c.id, user.id); }
              return send(res, 200, { ok: true });
            }
            if (action === 'memory') {
              manager(user, claim); const fact = safeText(body.fact, 1500), source = safeText(body.source, 1000);
              requireThat(fact.length >= 12 && source.length >= 5, 422, 'EVIDENCE_REQUIRED', 'Add a confirmed fact and its evidence source.');
              const now = new Date().toISOString(); store.transaction(() => { checkRevision(store.claim(id), body.revision); store.run('INSERT INTO memory VALUES(?,?,?,?,?,?,?,?)', randomUUID(), id, claim.tripId, claim.employeeId, fact, source, user.id, now); store.run('UPDATE claims SET revision=revision+1,updatedAt=? WHERE id=?', now, id); store.audit(id, user.id, 'FACT_CONFIRMED', { fact, source }); });
              return send(res, 201, { ok: true });
            }
            if (action === 'drill-stale') {
              manager(user, claim); requireThat(store.get('SELECT source FROM receipts WHERE id=?', claim.receiptId).source === 'demo_fixture' && !isFinal(claim.status), 409, 'DEMO_ONLY', 'Use an open synthetic sample case.');
              store.run('UPDATE claims SET revision=revision+1 WHERE id=?', id); store.audit(id, user.id, 'FAILURE_DRILL_REVISION_CHANGED', { previousRevision: claim.revision });
              return send(res, 200, { previousRevision: claim.revision, currentRevision: claim.revision + 1, message: 'The evidence revision changed for this drill. Approving the previous preview will return HTTP 409.' });
            }
          }
        }
        throw new AppError(404, 'NOT_FOUND', 'API route not found.');
      }
      requireThat(method === 'GET' || method === 'HEAD', 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
      const staticMap: Record<string, string> = { '/': 'index.html', '/app.js': 'app.js', '/components.js': 'components.js', '/styles.css': 'styles.css', '/favicon.svg': 'favicon.svg', '/fonts/plex-400.ttf': 'fonts/plex-400.ttf', '/fonts/plex-500.ttf': 'fonts/plex-500.ttf', '/fonts/plex-600.ttf': 'fonts/plex-600.ttf', '/fonts/plex-700.ttf': 'fonts/plex-700.ttf' };
      const file = staticMap[path]; requireThat(file, 404, 'NOT_FOUND', 'Page not found.');
      const content = await readFile(resolve(options.publicDir || publicRoot, file));
      const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ttf': 'font/ttf' };
      res.writeHead(200, { 'Content-Type': types[extname(file)] + '; charset=utf-8', 'Cache-Control': 'no-cache' }); res.end(method === 'HEAD' ? undefined : content);
    } catch (e: any) {
      if (res.headersSent) return res.end();
      const known = e instanceof AppError;
      if (!known) console.error('Request failed:', e.message);
      send(res, known ? e.status : 500, { error: { code: known ? e.code : 'INTERNAL_ERROR', message: known ? e.message : 'The request could not be completed.', details: known ? e.details : undefined } });
    }
  });
  return { server, store, worker, close: async () => { worker.stop(); if (server.listening) await new Promise<void>(r => server.close(() => r())); while (worker.busy) await new Promise(r => setTimeout(r, 20)); store.db.close(); } };
}
