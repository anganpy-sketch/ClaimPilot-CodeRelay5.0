import { AppError } from './domain.ts';
const BASE = 'http://127.0.0.1:8790';
export const trueforgeBase = BASE;
export async function forgeRequest(path: string, body?: any) {
  try {
    const response = await fetch(BASE + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return await response.json() as any;
  } catch { throw new AppError(503, 'TRUEFORGE_UNAVAILABLE', 'TrueForge is not ready. Start its local runtime and run the setup script. Existing claim data is preserved.'); }
}
let cached: any = null, checkedAt = 0;
export async function forgeStatus() {
  if (cached && Date.now() - checkedAt < 15000) return cached;
  try {
    const [agents, tools] = await Promise.all([forgeRequest('/api/v1/agents'), forgeRequest('/api/v1/mcp-servers/claimpilot-evidence/tools')]);
    cached = { connected: !!agents.data?.some((a: any) => a.name === 'claimpilot-reviewer') && ['get_claim_evidence','get_expense_policy','get_trip_allocations','prepare_clarification'].every(name => tools.data?.some((t: any) => t.name === name)), url: BASE };
  } catch { cached = { connected: false, url: BASE }; }
  checkedAt = Date.now(); return cached;
}
export async function startForgeReview(claimId: string) {
  const session = await forgeRequest('/api/v1/sessions', { agent: { name: 'claimpilot-reviewer' } });
  const turn = await forgeRequest(`/api/v1/sessions/${session.data.id}/turns`, { input: [{ type: 'user.message', content: `Investigate synthetic/demo claim ${claimId}. Execute the evidence workflow and use the policy specialist. Prepare a clarification only if needed, pause for human tool approval, and finish with a concise actionable report. Do not decide or pay this claim.` }], stream: false });
  return { sessionId: session.data.id, turnId: turn.data.id, status: turn.data.state.status };
}
export async function syncForgeRun(store: any, run: any) {
  if (!['running','paused'].includes(run.status)) return run;
  try {
    const result = await forgeRequest(`/api/v1/sessions/${encodeURIComponent(run.sessionId)}/turns/${encodeURIComponent(run.turnId)}`), state = result.data.state;
    const output = typeof state.output?.content === 'string' ? state.output.content : '';
    store.run('UPDATE trueforge_runs SET status=?,output=?,error=?,updatedAt=? WHERE id=?', state.status, output, state.message || null, new Date().toISOString(), run.id);
    return { ...run, status: state.status, output, error: state.message || null };
  } catch { return { ...run, unavailable: true }; }
}
