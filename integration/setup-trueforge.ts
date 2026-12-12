import { readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const base = 'http://127.0.0.1:8790';
async function api(path: string, body?: any, verb = 'POST') {
  const response = await fetch(base + path, { method: body ? verb : 'GET', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
  const result: any = await response.json();
  if (!response.ok) {
    let detail = JSON.stringify(result);
    for (const secret of [process.env.GEMINI_API_KEY, token]) if (secret) detail = detail.replaceAll(secret, '[redacted]');
    throw new Error(`TrueForge ${path}: HTTP ${response.status} ${detail.slice(0,1500)}`);
  }
  return result;
}
const key = process.env.GEMINI_API_KEY;
if (!key) throw new Error('Configure GEMINI_API_KEY locally first.');
let config = readFileSync('.env', 'utf8');
let token = process.env.AGENT_TOOL_TOKEN;
if (!token || token.length < 32) {
  token = randomBytes(32).toString('hex');
  config = /^AGENT_TOOL_TOKEN=.*$/m.test(config) ? config.replace(/^AGENT_TOOL_TOKEN=.*$/m, 'AGENT_TOOL_TOKEN=' + token) : config + '\nAGENT_TOOL_TOKEN=' + token + '\n';
  writeFileSync('.env', config);
  console.log('A private MCP token was saved locally. Restart ClaimPilot to load it.');
}
const providers = await api('/api/v1/settings/model-providers');
const existingProvider = providers.data?.some((p: any) => (p.manifest?.type || p.type) === 'google-gemini');
await api('/api/v1/settings/model-providers', { manifest: { type: 'google-gemini', base_url: 'http://127.0.0.1:4310/agent-model/v1beta', auth: { api_key: token }, models: [{ model_id: 'gemini-3.1-flash-lite', name: 'gemini-3-1-flash-lite', properties: { context_length: 1048576, max_output_tokens: 65536 } }] } }, existingProvider ? 'PUT' : 'POST');
console.log('Gemini Flash-Lite configured through the authenticated local model relay.');
const connectors = await api('/api/v1/settings/mcp-servers');
if (!connectors.data?.some((m: any) => m.name === 'claimpilot-evidence' || m.manifest?.name === 'claimpilot-evidence')) {
  await api('/api/v1/settings/mcp-servers', { manifest: { type: 'remote', name: 'claimpilot-evidence', url: 'http://127.0.0.1:4310/mcp', description: 'Team-scoped ClaimPilot evidence tools. Clarifications require human approval; no decision or payment tools.', auth: { type: 'header', headers: { Authorization: 'Bearer ' + token } } } });
  console.log('ClaimPilot MCP connector configured.');
}
const models = await api('/api/v1/models');
console.log('Configured model identifiers:', JSON.stringify(models.data?.map((m: any) => m.name || m.id || m.model)));
const definition = JSON.parse(readFileSync(new URL('./agent.json', import.meta.url), 'utf8'));
const agents = await api('/api/v1/agents');
if (!agents.data?.some((agent: any) => agent.name === definition.name)) {
  const saved = await api('/api/v1/agents', definition);
  console.log('ClaimPilot reviewer agent saved:', saved.data?.id || definition.name);
} else console.log('ClaimPilot reviewer already exists.');
