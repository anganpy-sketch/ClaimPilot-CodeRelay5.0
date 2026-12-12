import { Readable } from 'node:stream';
import type { Server } from 'node:http';

// Exercise the actual async HTTP request handler without a socket. This also
// permits the same integration suite to run in network-isolated environments.
export function inProcessFetch(server: Server): typeof fetch {
  return (async (input: any, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const request = new Request(url, init);
    const bytes = Buffer.from(await request.arrayBuffer());
    const req: any = Readable.from(bytes.length ? [bytes] : []);
    req.url = url.pathname + url.search; req.method = request.method;
    req.headers = Object.fromEntries(request.headers.entries()); req.headers.host = url.host;
    req.socket = { localPort: Number(url.port || 80), remoteAddress: '127.0.0.1' };
    const headers = new Headers(); let status = 200;
    return await new Promise<Response>((resolve, reject) => {
      const res: any = {
        headersSent: false,
        setHeader(name: string, value: string) { headers.set(name, value); },
        writeHead(code: number, entries: Record<string, string> = {}) { status = code; for (const [k, v] of Object.entries(entries)) headers.set(k, v); this.headersSent = true; },
        end(body?: string | Buffer) { resolve(new Response(body || null, { status, headers })); },
      };
      Promise.resolve((server.listeners('request')[0] as any)(req, res)).catch(reject);
    });
  }) as typeof fetch;
}
