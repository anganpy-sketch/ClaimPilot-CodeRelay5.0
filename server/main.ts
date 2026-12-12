import { createApp } from './app.ts';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
if ((process.env.AGENT_TOOL_TOKEN || '').length < 32) {
  const token = randomBytes(32).toString('hex');
  let text = existsSync('.env') ? readFileSync('.env','utf8') : readFileSync('.env.example','utf8');
  text = /^AGENT_TOOL_TOKEN=.*$/m.test(text) ? text.replace(/^AGENT_TOOL_TOKEN=.*$/m,'AGENT_TOOL_TOKEN='+token) : text+'\nAGENT_TOOL_TOKEN='+token+'\n';
  writeFileSync('.env',text); process.env.AGENT_TOOL_TOKEN = token;
}
const port = Number(process.env.PORT || 4310), host = process.env.HOST || '127.0.0.1';
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
if (!['127.0.0.1', 'localhost'].includes(host) && !(host === '0.0.0.0' && process.env.ALLOW_CONTAINER_BIND === 'true')) throw new Error('Use localhost, or explicitly enable a container bind with a loopback-only published port.');
const app = createApp({ seed: process.env.SEED_DEMO !== 'false' });
app.server.listen(port, host, () => console.log(`ClaimPilot is running at http://${host}:${port}\nSynthetic demo accounts are listed on the sign-in screen.\nGemini: ${process.env.GEMINI_API_KEY ? 'configured' : 'not configured; sample cases use local rules'}`));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { void app.close().then(() => process.exit(0)); });
