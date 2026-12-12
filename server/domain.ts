import { createHash } from 'node:crypto';

export type Role = 'employee' | 'manager';
export type User = { id: string; name: string; email: string; role: Role; team: string; title: string };
export type ReceiptEvidence = {
  merchant: string | null; invoiceNumber: string | null; date: string | null;
  totalMinor: number | null; currency: string | null; readable: boolean;
  notes: string[]; source: 'gemini' | 'demo_fixture';
};
export type Finding = { code: string; label: string; points: number; kind: 'violation' | 'verification'; detail: string; evidence: string[] };
export type Policy = { version: string; currency: string; maxAgeDays: number; limits: Record<string, number>; weights: Record<string, number> };
export const POLICY: Policy = {
  version: '2026.12-v1', currency: 'INR', maxAgeDays: 30,
  limits: { MEALS: 100000, TRAVEL: 500000, ACCOMMODATION: 1500000, SUPPLIES: 300000 },
  weights: { OVER_LIMIT: 20, LATE: 10, AMOUNT_MISMATCH: 25, UNREADABLE: 15, POSSIBLE_OVERLAP: 30, CURRENCY_MISMATCH: 20 },
};
export class AppError extends Error {
  status: number; code: string; details: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message); this.status = status; this.code = code; this.details = details;
  }
}
export function requireThat(condition: unknown, status: number, code: string, message: string): asserts condition {
  if (!condition) throw new AppError(status, code, message);
}
export function dateKey(now = new Date()) { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now); }
export function safeText(v: unknown, max: number) { return typeof v === 'string' ? v.trim().slice(0, max) : ''; }
export function hash(v: string | Buffer) { return createHash('sha256').update(v).digest('hex'); }
export function minorUnits(value: unknown) {
  const s = String(value ?? '').trim();
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(s)) return null;
  const [whole, decimals = ''] = s.split('.');
  const amount = Number(whole) * 100 + Number(decimals.padEnd(2, '0'));
  return Number.isSafeInteger(amount) && amount > 0 && amount <= 100000000 ? amount : null;
}
export function validateClaim(input: Record<string, unknown>, today = dateKey()) {
  const errors: Record<string, string> = {};
  const amountMinor = minorUnits(input.amount);
  if (amountMinor === null) errors.amount = 'Enter an amount between INR 0.01 and INR 10,00,000, with at most two decimals.';
  const merchant = safeText(input.merchant, 120), description = safeText(input.description, 1500);
  if (merchant.length < 2) errors.merchant = 'Enter the merchant name.';
  if (description.length < 8) errors.description = 'Add at least eight characters describing the business purpose.';
  const category = safeText(input.category, 30), currency = safeText(input.currency, 3);
  if (!Object.hasOwn(POLICY.limits, category)) errors.category = 'Choose a supported expense category.';
  if (currency !== POLICY.currency) errors.currency = 'This prototype accepts INR claims.';
  const expenseDate = safeText(input.expenseDate, 10);
  const d = new Date(expenseDate + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate) || !Number.isFinite(+d) || d.toISOString().slice(0, 10) !== expenseDate) errors.expenseDate = 'Enter a valid expense date.';
  else if (expenseDate > today) errors.expenseDate = 'An expense date cannot be in the future.';
  if (Object.keys(errors).length) throw new AppError(422, 'VALIDATION_FAILED', 'Check the highlighted fields. No AI call was made.', errors);
  return { amountMinor: amountMinor!, merchant, description, category, currency, expenseDate, tripId: safeText(input.tripId, 60) || null, shared: input.shared === 'true' || input.shared === true };
}
export function validateFile(bytes: Buffer, type: string) {
  requireThat(bytes.length > 0 && bytes.length <= 8 * 1024 * 1024, 422, 'INVALID_FILE_SIZE', 'Upload a non-empty receipt smaller than 8 MB.');
  let actual = '';
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) actual = 'image/png';
  else if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) actual = 'image/jpeg';
  else if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') actual = 'image/webp';
  else if (bytes.subarray(0, 5).toString() === '%PDF-') actual = 'application/pdf';
  requireThat(actual && actual === type, 422, 'INVALID_FILE_TYPE', 'Use an actual JPEG, PNG, WebP or PDF receipt. The file contents must match its type.');
  return actual;
}
export function preflightFindings(claim: any, policy: Policy = POLICY, today = dateKey()): Finding[] {
  const findings: Finding[] = [];
  if (claim.amountMinor > policy.limits[claim.category]) findings.push({ code: 'OVER_LIMIT', label: 'Category limit exceeded', points: policy.weights.OVER_LIMIT, kind: 'violation', detail: `Requested ${(claim.amountMinor / 100).toFixed(2)} INR. ${claim.category.toLowerCase()} limit is ${(policy.limits[claim.category] / 100).toFixed(2)} INR.`, evidence: [`policy:${policy.version}`, 'declaration:amount'] });
  const age = Math.floor((+new Date(today + 'T00:00:00Z') - +new Date(claim.expenseDate + 'T00:00:00Z')) / 86400000);
  if (age > policy.maxAgeDays) findings.push({ code: 'LATE', label: 'Submission window exceeded', points: policy.weights.LATE, kind: 'violation', detail: `Expense is ${age} days old. Policy allows ${policy.maxAgeDays} days.`, evidence: [`policy:${policy.version}`, 'declaration:date'] });
  return findings;
}
export function score(findings: Finding[]) {
  const unique = [...new Map(findings.map(f => [f.code, f])).values()];
  return { findings: unique, riskScore: Math.min(100, unique.reduce((n, f) => n + f.points, 0)), violationPoints: Math.min(100, unique.filter(f => f.kind === 'violation').reduce((n, f) => n + f.points, 0)), verificationPoints: Math.min(100, unique.filter(f => f.kind === 'verification').reduce((n, f) => n + f.points, 0)) };
}
export function normalizeInvoice(s: string | null | undefined) { return (s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
export function canRead(user: User, claim: any) { return claim.employeeId === user.id || user.role === 'manager' && claim.team === user.team; }
export function isFinal(status: string) { return ['APPROVED', 'REJECTED', 'WITHDRAWN'].includes(status); }

export function receiptPdf(invoice: string, merchant: string, amount: number, date: string) {
  const esc = (s: string) => s.replace(/[()\\]/g, '\\$&');
  const lines = ['SYNTHETIC DEMO RECEIPT', merchant, 'Invoice: ' + invoice, 'Date: ' + date, 'Total: INR ' + (amount / 100).toFixed(2), 'Example data for prototype testing'];
  const stream = `BT /F1 16 Tf 50 750 Td ${lines.map((s, i) => `${i ? '0 -34 Td ' : ''}(${esc(s)}) Tj`).join('\n')} ET`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`];
  let doc = '%PDF-1.4\n'; const offsets = [0];
  objects.forEach((o, i) => { offsets.push(Buffer.byteLength(doc)); doc += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(doc); doc += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(doc);
}
