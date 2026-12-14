import http from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { InputError, openWorkbench } from './workbench.mjs';

export function createWorkbenchServer(db) {
  const assets = new Map([
    ['/', ['index.html', 'text/html']],
    ['/style.css', ['style.css', 'text/css']],
    ['/app.js', ['app.js', 'text/javascript']]
  ]);

  function send(res, status, type, body) {
    res.writeHead(status, {
      'Content-Type': type + '; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
    });
    res.end(body);
  }

  async function readBody(req) {
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
      throw new InputError('Send a JSON request.');
    }
    let raw = '';
    for await (const chunk of req.setEncoding('utf8')) {
      raw += chunk;
      if (raw.length > 20_000) throw new InputError('Request is too large.');
    }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      return parsed;
    } catch {
      throw new InputError('Request must contain a JSON object.');
    }
  }

  return http.createServer(async (req, res) => {
    const json = (status, result) => send(res, status, 'application/json', JSON.stringify(result));
    const host = req.headers.host ?? '';
    if (!/^(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(host)) return json(403, { error: 'Use a localhost address.' });
    try {
      const path = new URL(req.url, 'http://' + host).pathname;
      if (req.method === 'GET') {
        if (path === '/api/session') return json(200, { configured: db.accounts.configured(), user: db.accounts.read(req.headers.cookie) });
        if (path === '/api/state') {
          return db.accounts.read(req.headers.cookie) ? json(200, db.snapshot()) : json(401, { error: 'Sign in to continue.' });
        }
        const asset = assets.get(path);
        if (asset) return send(res, 200, asset[1], readFileSync(new URL('./public/' + asset[0], import.meta.url)));
      }
      if (req.method === 'POST') {
        const origin = req.headers.origin;
        if (origin && origin !== 'http://' + host) return json(403, { error: 'Request origin is not authorized.' });
        const body = await readBody(req);
        if (path === '/api/setup' || path === '/api/login') {
          const result = db.accounts.start(body, path === '/api/setup');
          if (result.error) return json(result.status, { error: result.error });
          res.setHeader('Set-Cookie', result.cookie);
          return json(200, { user: { email: result.email } });
        }
        if (path === '/api/logout') {
          res.setHeader('Set-Cookie', db.accounts.end(req.headers.cookie));
          return json(200, {});
        }
        if (!db.accounts.read(req.headers.cookie)) return json(401, { error: 'Sign in to continue.' });
        const job = path.match(/^\/api\/jobs\/(\d+)$/);
        const candidate = path.match(/^\/api\/candidates\/(\d+)$/);
        const workflow = path.match(/^\/api\/workflows\/([a-z]+)$/);
        const item = path.match(/^\/api\/queue\/(\d+)$/);
        if (path === '/api/jobs') db.addJob(body);
        else if (path === '/api/candidates') db.addCandidate(body);
        else if (job) db.updateJob(Number(job[1]), body);
        else if (candidate) db.updateCandidate(Number(candidate[1]), body);
        else if (workflow) db.setWorkflow(workflow[1], body.enabled);
        else if (item) db.completeItem(Number(item[1]));
        else return json(404, { error: 'Route not found.' });
        return json(200, db.snapshot());
      }
      return json(404, { error: 'Route not found.' });
    } catch (error) {
      if (error instanceof InputError) return json(400, { error: error.message });
      console.error(error);
      return json(500, { error: 'Something went wrong while saving.' });
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  mkdirSync(new URL('./data/', import.meta.url), { recursive: true });
  const db = openWorkbench(fileURLToPath(new URL('./data/workbench.sqlite', import.meta.url)));
  db.seed();
  const port = Number(process.env.WORKBENCH_PORT || 4173);
  const server = createWorkbenchServer(db);
  server.listen(port, '127.0.0.1', () => console.log('Hiring Workbench: http://127.0.0.1:' + port));
}
