import { writeFileSync } from 'node:fs';
const base = 'http://127.0.0.1:8790';
const claimId = process.argv[2] || 'CP-1004';
if (!/^CP-[A-Za-z0-9-]+$/.test(claimId)) throw new Error('Provide a ClaimPilot claim ID.');
async function request(path: string, body: any) {
  const response = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error('TrueForge returned HTTP ' + response.status);
  return response.json() as Promise<any>;
}
const session = await request('/api/v1/sessions', { agent: { name: 'claimpilot-reviewer' } });
const turn = await request(`/api/v1/sessions/${session.data.id}/turns`, { input: [{ type: 'user.message', content: `Investigate synthetic claim ${claimId}. Execute the evidence workflow with the policy specialist and prepare a clarification if necessary. Pause for human tool approval, then create only a pending manager approval and produce the final report. Do not decide or pay the claim.` }], stream: false });
const run = { claimId, sessionId: session.data.id, turnId: turn.data.id, startedAt: new Date().toISOString(), baseUrl: base };
writeFileSync('data/trueforge-last-run.json', JSON.stringify(run, null, 2));
console.log(JSON.stringify(run));
