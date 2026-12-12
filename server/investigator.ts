import { randomUUID } from 'node:crypto';
import { AppError, POLICY, preflightFindings, score, normalizeInvoice, isFinal } from './domain.ts';
import type { Finding, ReceiptEvidence } from './domain.ts';
import { Store } from './db.ts';
import { extractReceipt, chooseNextTool } from './ai.ts';
import type { AIConfig } from './ai.ts';

export class Investigator {
  store: Store; config: AIConfig; busy = false; stopped = false; timer?: ReturnType<typeof setInterval>;
  constructor(store: Store, config: AIConfig) { this.store = store; this.config = config; }
  enqueue(claimId: string, actorId: string, scenario: string | null = null) {
    const active = this.store.get("SELECT id FROM jobs WHERE claimId=? AND status IN ('QUEUED','RUNNING','WAITING_CONFIG')", claimId);
    if (active) {
      if (active && this.config.key) this.store.run("UPDATE jobs SET status='QUEUED',nextAt=0 WHERE id=? AND status='WAITING_CONFIG'", active.id);
      return active.id;
    }
    const claim = this.store.claim(claimId);
    if (!claim || isFinal(claim.status)) throw new AppError(409, 'CLAIM_CLOSED', 'Only an open claim can be investigated.');
    const id = randomUUID(), now = new Date().toISOString();
    this.store.transaction(() => {
      this.store.run('INSERT INTO jobs(id,claimId,status,stage,scenario,createdAt) VALUES(?,?,?,?,?,?)', id, claimId, 'QUEUED', 'extract', scenario, now);
      this.store.run("UPDATE claims SET status='QUEUED',report=NULL,revision=revision+1,updatedAt=? WHERE id=?", now, claimId);
      this.store.run("UPDATE approvals SET status='SUPERSEDED' WHERE claimId=? AND status='PENDING'", claimId);
      this.store.audit(claimId, actorId, 'INVESTIGATION_QUEUED', { jobId: id, scenario: scenario || undefined });
    });
    return id;
  }
  start() { this.timer = setInterval(() => { void this.tick(); }, 700); this.timer.unref(); void this.tick(); }
  stop() { this.stopped = true; if (this.timer) clearInterval(this.timer); }
  async tick() {
    if (this.busy || this.stopped) return;
    const job = this.store.get("SELECT * FROM jobs WHERE status='QUEUED' AND nextAt<=? ORDER BY createdAt LIMIT 1", Date.now());
    if (!job) return; this.busy = true;
    this.store.run("UPDATE jobs SET status='RUNNING',attempts=attempts+1 WHERE id=?", job.id);
    try { await this.process(job); }
    catch (e: any) {
      const claim = this.store.claim(job.claimId); if (!claim || isFinal(claim.status)) return;
      if (e.code === 'AI_NOT_CONFIGURED') {
        this.store.run("UPDATE jobs SET status='WAITING_CONFIG',error=? WHERE id=?", e.message, job.id);
        this.store.run("UPDATE claims SET status='NEEDS_CONFIGURATION' WHERE id=?", job.claimId);
      } else {
        const attempts = this.store.get('SELECT attempts FROM jobs WHERE id=?', job.id).attempts;
        const retryable = e.status === 503 && attempts < 3;
        this.store.run('UPDATE jobs SET status=?,error=?,nextAt=? WHERE id=?', retryable ? 'QUEUED' : 'FAILED', e.message || 'Investigation failed', Date.now() + attempts * 2000, job.id);
        this.store.run('UPDATE claims SET status=? WHERE id=?', retryable ? 'RETRYING' : 'ANALYSIS_FAILED', job.claimId);
        this.store.audit(job.claimId, 'system', retryable ? 'RETRY_SCHEDULED' : 'INVESTIGATION_FAILED', { message: e.message || 'Investigation failed', attempt: attempts, checkpoint: this.store.get('SELECT stage FROM jobs WHERE id=?', job.id).stage });
      }
    } finally { this.busy = false; }
  }
  relatedClaims(claim: any, receipt: any) {
    const evidence: ReceiptEvidence | null = receipt.evidence ? JSON.parse(receipt.evidence) : null;
    const invoice = normalizeInvoice(evidence?.invoiceNumber);
    const candidates = this.store.all("SELECT c.id,c.amountMinor,c.employeeId,c.status,r.hash,r.evidence FROM claims c JOIN receipts r ON r.id=c.receiptId WHERE c.team=? AND c.id<>? AND c.status NOT IN ('REJECTED','WITHDRAWN') LIMIT 200", claim.team, claim.id);
    return candidates.filter(c => c.hash === receipt.hash || invoice && normalizeInvoice(c.evidence ? JSON.parse(c.evidence).invoiceNumber : null) === invoice).map(c => ({ id: c.id, amountMinor: c.amountMinor, employeeId: c.employeeId, status: c.status, reason: c.hash === receipt.hash ? 'Same receipt content' : 'Matching invoice reference' }));
  }
  async process(job: any) {
    let claim = this.store.claim(job.claimId); if (!claim || isFinal(claim.status)) { this.store.run("UPDATE jobs SET status='CANCELLED' WHERE id=?", job.id); return; }
    this.store.run("UPDATE claims SET status='INVESTIGATING' WHERE id=?", claim.id);
    let receipt = this.store.get('SELECT * FROM receipts WHERE id=?', claim.receiptId);
    if (!receipt.evidence) {
      const result = await extractReceipt(this.config, Buffer.from(receipt.bytes), receipt.mime);
      this.store.run('UPDATE receipts SET evidence=?,source=? WHERE id=?', JSON.stringify(result), 'gemini', receipt.id);
      this.store.audit(claim.id, 'evidence-specialist', 'RECEIPT_EXTRACTED', { receiptId: receipt.id, source: 'gemini' });
      receipt = this.store.get('SELECT * FROM receipts WHERE id=?', receipt.id);
    }
    let evidence: ReceiptEvidence = JSON.parse(receipt.evidence);
    const injected = this.store.get('SELECT scenarioUsed FROM jobs WHERE id=?', job.id).scenarioUsed;
    if (job.scenario === 'timeout_once' && !injected) {
      this.store.run("UPDATE jobs SET scenarioUsed=1,stage='policy' WHERE id=?", job.id);
      throw new AppError(503, 'TOOL_TIMEOUT', 'Failure drill: trip tool timed out once. Cached receipt evidence is retained.');
    }
    if (job.scenario === 'unreadable') evidence = { ...evidence, readable: false, totalMinor: null, notes: ['Failure drill: receipt fields are unreadable. Original file is preserved.'] };
    const checkpoint = claim.report?.checkpoint || { completed: [], toolCalls: [], related: [], trip: null, memory: [] };
    const available = ['lookup_policy', 'find_related_claims', 'lookup_trip_allocations'].filter(t => !checkpoint.completed.includes(t));
    let calls = 0;
    while (available.length) {
      if (++calls > 6) throw new AppError(502, 'TOOL_BUDGET', 'Tool budget reached. Manual review is required.');
      const next = evidence.source === 'gemini' && this.config.key ? await chooseNextTool(this.config, available, { claim: { category: claim.category, shared: claim.shared }, receipt: { readable: evidence.readable, invoiceNumber: evidence.invoiceNumber }, completed: checkpoint.completed }) : { tool: available[0], reason: 'Local rules run: retrieve the next missing evidence source.' };
      this.store.run('UPDATE jobs SET stage=? WHERE id=?', next.tool, job.id);
      if (next.tool === 'find_related_claims') checkpoint.related = this.relatedClaims(claim, receipt);
      if (next.tool === 'lookup_trip_allocations') {
        const trip = claim.tripId ? this.store.get('SELECT * FROM trips WHERE id=? AND team=?', claim.tripId, claim.team) : null;
        checkpoint.trip = trip ? { id: trip.id, name: trip.name, allocations: JSON.parse(trip.allocations) } : null;
        checkpoint.memory = this.store.all('SELECT fact,source,confirmedBy,createdAt FROM memory WHERE employeeId=? AND (tripId=? OR claimId=?) ORDER BY createdAt DESC LIMIT 12', claim.employeeId, claim.tripId || '', claim.id);
      }
      checkpoint.completed.push(next.tool); checkpoint.toolCalls.push({ tool: next.tool, reason: next.reason, at: new Date().toISOString() });
      this.store.run('UPDATE claims SET report=? WHERE id=?', JSON.stringify({ checkpoint }), claim.id);
      this.store.audit(claim.id, 'coordinator', 'TOOL_COMPLETED', { tool: next.tool, reason: next.reason, source: evidence.source === 'gemini' ? 'gemini_coordinator' : 'local_rules' });
      available.splice(available.indexOf(next.tool), 1);
    }
    claim = this.store.claim(claim.id);
    if (isFinal(claim.status)) { this.store.run("UPDATE jobs SET status='CANCELLED' WHERE id=?", job.id); return; }
    const findings: Finding[] = preflightFindings(claim);
    const gaps: string[] = [];
    if (!evidence.readable || evidence.totalMinor === null || !evidence.merchant || !evidence.date || !evidence.currency) {
      findings.push({ code: 'UNREADABLE', label: 'Receipt needs verification', points: POLICY.weights.UNREADABLE, kind: 'verification', detail: 'Receipt fields are missing or unreadable. Upload a clearer image or clarify the missing information.', evidence: ['receipt:' + receipt.id] });
      gaps.push('Please provide a clearer receipt showing the merchant, date, currency and full total.');
    }
    if (evidence.totalMinor !== null && (!claim.shared && claim.amountMinor !== evidence.totalMinor || claim.shared && claim.amountMinor > evidence.totalMinor)) {
      findings.push({ code: 'AMOUNT_MISMATCH', label: 'Amount does not reconcile', points: POLICY.weights.AMOUNT_MISMATCH, kind: 'violation', detail: `Declared ${(claim.amountMinor / 100).toFixed(2)} INR versus receipt total ${(evidence.totalMinor / 100).toFixed(2)} INR. Shared claims may be smaller than the full bill.`, evidence: ['receipt:' + receipt.id, 'declaration:amount'] });
      gaps.push('Explain the difference between the requested amount and the receipt total, or correct the amount.');
    }
    if (evidence.currency && evidence.currency !== claim.currency) findings.push({ code: 'CURRENCY_MISMATCH', label: 'Currency mismatch', points: POLICY.weights.CURRENCY_MISMATCH, kind: 'violation', detail: 'The receipt currency differs from the declared currency.', evidence: ['receipt:' + receipt.id] });
    if (checkpoint.related.length) {
      findings.push({ code: 'POSSIBLE_OVERLAP', label: 'Shared invoice needs reconciliation', points: POLICY.weights.POSSIBLE_OVERLAP, kind: 'verification', detail: 'Another active team claim references this invoice or receipt. Establish who paid and what each claim covers. This is not a finding of fraud.', evidence: ['receipt:' + receipt.id, ...checkpoint.related.map((r: any) => 'claim:' + r.id)] });
      gaps.push('This invoice also appears in another active claim. Who paid it, and does your requested amount include a cost already claimed by someone else?');
    }
    const results = score(findings), now = new Date().toISOString();
    const answered = this.store.all("SELECT question,reply,updatedAt FROM tasks WHERE claimId=? AND status='ANSWERED' ORDER BY updatedAt DESC LIMIT 5", claim.id);
    const question = gaps.join('\n\n');
    const needsQuestion = gaps.length > 0 && !answered.some((reply: any) => reply.question === question);
    const report = {
      title: gaps.length ? 'Evidence needs a closer look' : 'Evidence packet ready for review',
      summary: gaps.length ? 'The investigation found questions to resolve before a final decision.' : 'The configured checks found no unresolved issues. A manager must still verify and decide.',
      generatedAt: now, mode: evidence.source === 'demo_fixture' ? 'Local rules with synthetic receipt evidence' : 'Gemini extraction and tool selection',
      evidence, related: checkpoint.related, trip: checkpoint.trip, memory: checkpoint.memory, toolCalls: checkpoint.toolCalls,
      clarificationReplies: answered, unresolved: gaps, policyVersion: POLICY.version, ...results,
      nextAction: needsQuestion ? 'Review the proposed clarification or decide with an explicit rationale.' : answered.length ? 'Review the employee reply alongside the remaining findings, then record a manager decision.' : 'Verify the evidence and approve or reject the claim.', checkpoint,
    };
    this.store.transaction(() => {
      this.store.run('UPDATE claims SET status=?,riskScore=?,findings=?,report=?,revision=revision+1,updatedAt=? WHERE id=?', needsQuestion ? 'AWAITING_ACTION_APPROVAL' : 'READY_FOR_REVIEW', results.riskScore, JSON.stringify(results.findings), JSON.stringify(report), now, claim.id);
      this.store.run("UPDATE approvals SET status='SUPERSEDED' WHERE claimId=? AND status='PENDING'", claim.id);
      if (needsQuestion) {
        const revision = this.store.claim(claim.id).revision;
        this.store.run('INSERT INTO approvals VALUES(?,?,?,?,?,?,?)', randomUUID(), claim.id, revision, 'CLARIFICATION', JSON.stringify({ question }), 'PENDING', now);
      }
      this.store.run("UPDATE jobs SET status='COMPLETED',stage='report',error=NULL WHERE id=?", job.id);
      this.store.audit(claim.id, 'allocation-specialist', 'INVESTIGATION_COMPLETED', { riskScore: results.riskScore, unresolved: gaps.length, mode: report.mode });
    });
  }
}
