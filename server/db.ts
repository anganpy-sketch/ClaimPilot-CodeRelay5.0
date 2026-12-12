import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { POLICY, dateKey, receiptPdf, hash, preflightFindings, score } from './domain.ts';

export function encodePassword(password: string) { const salt = randomBytes(16).toString('hex'); return salt + ':' + scryptSync(password, salt, 64).toString('hex'); }
export function passwordMatches(password: string, encoded: string) { const [salt, key] = encoded.split(':'); const a = Buffer.from(key || '', 'hex'); return a.length === 64 && timingSafeEqual(a, scryptSync(password, salt, 64)); }
export class Store {
  db: DatabaseSync;
  constructor(path: string, seed = true) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path); this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT NOT NULL,email TEXT UNIQUE NOT NULL,password TEXT NOT NULL,role TEXT NOT NULL,team TEXT NOT NULL,title TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(tokenHash TEXT PRIMARY KEY,userId TEXT NOT NULL REFERENCES users(id),csrf TEXT NOT NULL,expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS trips(id TEXT PRIMARY KEY,team TEXT NOT NULL,name TEXT NOT NULL,allocations TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY,name TEXT NOT NULL,mime TEXT NOT NULL,bytes BLOB NOT NULL,hash TEXT NOT NULL,evidence TEXT,source TEXT);
      CREATE TABLE IF NOT EXISTS claims(id TEXT PRIMARY KEY,employeeId TEXT NOT NULL REFERENCES users(id),team TEXT NOT NULL,merchant TEXT NOT NULL,amountMinor INTEGER NOT NULL,currency TEXT NOT NULL,category TEXT NOT NULL,expenseDate TEXT NOT NULL,description TEXT NOT NULL,tripId TEXT,shared INTEGER NOT NULL,receiptId TEXT NOT NULL REFERENCES receipts(id),status TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,riskScore INTEGER NOT NULL DEFAULT 0,findings TEXT NOT NULL,report TEXT,policyVersion TEXT NOT NULL,createdAt TEXT NOT NULL,updatedAt TEXT NOT NULL,verification TEXT,decisionReason TEXT,decisionBy TEXT,idempotency TEXT,UNIQUE(employeeId,idempotency));
      CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,claimId TEXT NOT NULL REFERENCES claims(id),status TEXT NOT NULL,stage TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,nextAt INTEGER NOT NULL DEFAULT 0,scenario TEXT,scenarioUsed INTEGER NOT NULL DEFAULT 0,error TEXT,createdAt TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS active_claim_job ON jobs(claimId) WHERE status IN ('QUEUED','RUNNING','WAITING_CONFIG');
      CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,claimId TEXT NOT NULL REFERENCES claims(id),question TEXT NOT NULL,status TEXT NOT NULL,reply TEXT,replyBy TEXT,createdAt TEXT NOT NULL,updatedAt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS approvals(id TEXT PRIMARY KEY,claimId TEXT NOT NULL REFERENCES claims(id),revision INTEGER NOT NULL,kind TEXT NOT NULL,payload TEXT NOT NULL,status TEXT NOT NULL,createdAt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS memory(id TEXT PRIMARY KEY,claimId TEXT NOT NULL REFERENCES claims(id),tripId TEXT,employeeId TEXT NOT NULL REFERENCES users(id),fact TEXT NOT NULL,source TEXT NOT NULL,confirmedBy TEXT NOT NULL,createdAt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS audit(seq INTEGER PRIMARY KEY AUTOINCREMENT,claimId TEXT NOT NULL REFERENCES claims(id),actorId TEXT NOT NULL,event TEXT NOT NULL,detail TEXT NOT NULL,previousHash TEXT NOT NULL,hash TEXT NOT NULL,createdAt TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS immutable_audit_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'Audit entries are immutable'); END;
      CREATE TRIGGER IF NOT EXISTS immutable_audit_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'Audit entries are immutable'); END;
    `);
    if (seed && !this.get('SELECT id FROM users LIMIT 1')) this.transaction(() => this.seed());
    this.repairDemoHistory();
    this.run("UPDATE jobs SET status='QUEUED',error='Recovered interrupted investigation' WHERE status='RUNNING'");
  }
  get(sql: string, ...args: any[]): any { return this.db.prepare(sql).get(...args); }
  all(sql: string, ...args: any[]): any[] { return this.db.prepare(sql).all(...args) as any[]; }
  run(sql: string, ...args: any[]) { return this.db.prepare(sql).run(...args); }
  transaction<T>(fn: () => T): T { this.db.exec('BEGIN IMMEDIATE'); try { const r = fn(); this.db.exec('COMMIT'); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; } }
  claim(id: string) {
    const row = this.get('SELECT c.*,u.name employeeName,u.email employeeEmail FROM claims c JOIN users u ON u.id=c.employeeId WHERE c.id=?', id);
    if (!row) return null;
    return { ...row, shared: !!row.shared, findings: JSON.parse(row.findings), report: row.report ? JSON.parse(row.report) : null };
  }
  audit(claimId: string, actorId: string, event: string, detail: any) {
    const previous = this.get('SELECT hash FROM audit WHERE claimId=? ORDER BY seq DESC LIMIT 1', claimId)?.hash || 'GENESIS';
    const createdAt = new Date().toISOString(), value = JSON.stringify(detail);
    const digest = hash([claimId, actorId, event, value, previous, createdAt].join('\n'));
    this.run('INSERT INTO audit(claimId,actorId,event,detail,previousHash,hash,createdAt) VALUES(?,?,?,?,?,?,?)', claimId, actorId, event, value, previous, digest, createdAt);
  }
  history(employeeId: string) {
    const rows = this.all('SELECT status,verification,amountMinor FROM claims WHERE employeeId=?', employeeId);
    const verified = rows.filter(r => r.verification === 'VERIFIED_COMPLIANT').length;
    const violations = rows.filter(r => r.verification === 'CONFIRMED_VIOLATION').length;
    const corrected = rows.filter(r => r.verification === 'CORRECTED').length;
    const completed = verified + violations + corrected;
    return { total: rows.length, verified, violations, corrected, completed, pending: rows.filter(r => !['APPROVED','REJECTED','WITHDRAWN'].includes(r.status)).length, verifiedRate: completed ? Math.round(verified / completed * 100) : null, limitedHistory: completed < 5, approvedMinor: rows.filter(r => r.status === 'APPROVED').reduce((n, r) => n + r.amountMinor, 0) };
  }
  repairDemoHistory() {
    // Each synthetic historical expense needs its own invoice. Reusing the
    // sample taxi receipt would incorrectly create real overlap findings.
    for (const row of this.all("SELECT c.* FROM claims c JOIN receipts r ON r.id=c.receiptId WHERE c.id GLOB 'CP-H[1-4]' AND r.source='demo_fixture'")) {
      const receiptId = 'receipt-' + row.id;
      if (row.receiptId === receiptId) continue;
      this.transaction(() => {
        const invoice = 'HIST-' + row.id, bytes = receiptPdf(invoice, row.merchant, row.amountMinor, row.expenseDate);
        const evidence = { merchant: row.merchant, invoiceNumber: invoice, date: row.expenseDate, totalMinor: row.amountMinor, currency: 'INR', readable: true, notes: ['Synthetic historical receipt.'], source: 'demo_fixture' };
        this.run('INSERT OR IGNORE INTO receipts VALUES(?,?,?,?,?,?,?)', receiptId, invoice + '.pdf', 'application/pdf', bytes, hash(bytes), JSON.stringify(evidence), 'demo_fixture');
        this.run('UPDATE claims SET receiptId=? WHERE id=?', receiptId, row.id);
      });
    }
  }
  seed() {
    const password = encodePassword('RelayDemo!2026');
    for (const u of [
      ['emp-mira', 'Mira Sen', 'mira@claimpilot.demo', 'employee', 'studio', 'Product designer'],
      ['emp-dev', 'Dev Mehta', 'dev@claimpilot.demo', 'employee', 'studio', 'Software engineer'],
      ['mgr-farah', 'Farah Khan', 'farah@claimpilot.demo', 'manager', 'studio', 'Finance lead'],
      ['mgr-leon', 'Leon Dsouza', 'leon@claimpilot.demo', 'manager', 'studio', 'Alternate reviewer'],
      ['emp-arjun', 'Arjun Rao', 'arjun@claimpilot.demo', 'employee', 'field', 'Field coordinator'],
      ['mgr-saira', 'Saira Iyer', 'saira@claimpilot.demo', 'manager', 'field', 'Operations lead'],
    ]) this.run('INSERT INTO users VALUES(?,?,?,?,?,?,?)', u[0], u[1], u[2], password, u[3], u[4], u[5]);
    this.run('INSERT INTO trips VALUES(?,?,?,?)', 'trip-conf', 'studio', 'Bengaluru design conference', JSON.stringify([{ employeeId: 'emp-mira', allocatedMinor: 600000 }, { employeeId: 'emp-dev', allocatedMinor: 600000 }]));
    this.run('INSERT INTO trips VALUES(?,?,?,?)', 'trip-field', 'field', 'Regional field visit', '[]');
    const today = dateKey();
    const fixtures = [
      { id: 'CP-1001', employeeId: 'emp-mira', team: 'studio', merchant: 'Cedar House Hotel', amountMinor: 1200000, totalMinor: 1200000, category: 'ACCOMMODATION', invoice: 'H-108', tripId: 'trip-conf', shared: 1, status: 'SUBMITTED', description: 'Hotel stay for the team conference. I paid for the shared room.' },
      { id: 'CP-1002', employeeId: 'emp-dev', team: 'studio', merchant: 'Cedar House Hotel', amountMinor: 600000, totalMinor: 1200000, category: 'ACCOMMODATION', invoice: 'H-108', tripId: 'trip-conf', shared: 1, status: 'SUBMITTED', description: 'My share of the shared hotel room for the conference.' },
      { id: 'CP-1003', employeeId: 'emp-mira', team: 'studio', merchant: 'City Cab', amountMinor: 240000, totalMinor: 240000, category: 'TRAVEL', invoice: 'T-211', tripId: 'trip-conf', shared: 0, status: 'SUBMITTED', description: 'Airport transfer for the conference presentation.' },
      { id: 'CP-1004', employeeId: 'emp-dev', team: 'studio', merchant: 'North Cafe', amountMinor: 150000, totalMinor: 120000, category: 'MEALS', invoice: 'M-321', tripId: null, shared: 0, status: 'SUBMITTED', description: 'Client lunch after the product workshop.' },
      { id: 'CP-2001', employeeId: 'emp-arjun', team: 'field', merchant: 'Regional Transport', amountMinor: 80000, totalMinor: 80000, category: 'TRAVEL', invoice: 'F-101', tripId: 'trip-field', shared: 0, status: 'SUBMITTED', description: 'Travel to the regional field office for a site visit.' },
    ];
    for (const f of fixtures) {
      const receiptId = 'receipt-' + f.id, bytes = receiptPdf(f.invoice, f.merchant, f.totalMinor, today);
      const evidence = { merchant: f.merchant, invoiceNumber: f.invoice, date: today, totalMinor: f.totalMinor, currency: 'INR', readable: true, notes: ['Synthetic example. Evidence supplied by the demo fixture, not AI.'], source: 'demo_fixture' };
      this.run('INSERT INTO receipts VALUES(?,?,?,?,?,?,?)', receiptId, f.invoice + '.pdf', 'application/pdf', bytes, hash(bytes), JSON.stringify(evidence), 'demo_fixture');
      const base = score(preflightFindings({ ...f, expenseDate: today })); const now = new Date().toISOString();
      this.run('INSERT INTO claims(id,employeeId,team,merchant,amountMinor,currency,category,expenseDate,description,tripId,shared,receiptId,status,riskScore,findings,policyVersion,createdAt,updatedAt,idempotency) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', f.id, f.employeeId, f.team, f.merchant, f.amountMinor, 'INR', f.category, today, f.description, f.tripId, f.shared, receiptId, f.status, base.riskScore, JSON.stringify(base.findings), POLICY.version, now, now, 'seed-' + f.id);
      this.audit(f.id, f.employeeId, 'CLAIM_SUBMITTED', { source: 'synthetic_demo', amountMinor: f.amountMinor });
    }
    for (let i = 1; i <= 4; i++) {
      const id = 'CP-H' + i, f = fixtures[2], now = new Date(Date.now() - i * 86400000).toISOString();
      this.run('INSERT INTO claims(id,employeeId,team,merchant,amountMinor,currency,category,expenseDate,description,tripId,shared,receiptId,status,findings,policyVersion,createdAt,updatedAt,verification,decisionReason,decisionBy,idempotency) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', id, 'emp-mira', 'studio', 'Workshop travel', 65000 + i * 1000, 'INR', 'TRAVEL', now.slice(0, 10), 'Synthetic historical claim for a completed business trip.', null, 0, 'receipt-CP-1003', 'APPROVED', '[]', POLICY.version, now, now, 'VERIFIED_COMPLIANT', 'Synthetic history: evidence and policy compliance verified.', 'mgr-farah', 'seed-' + id);
      this.audit(id, 'mgr-farah', 'DEMO_HISTORY', { verification: 'VERIFIED_COMPLIANT' });
    }
  }
}
