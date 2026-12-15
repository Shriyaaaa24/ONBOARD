import http from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { InputError, openWorkbench } from './workbench.mjs';
import { createMicrosoftCalendar } from './calendar.mjs';

export function createWorkbenchServer(db, { calendar = null, publicOrigin = null } = {}) {
  const site = publicOrigin ? new URL(publicOrigin) : null;
  if (site && (site.protocol !== 'https:' || site.origin !== publicOrigin || !db.accounts.configured())) {
    throw new Error('Shared mode requires an HTTPS origin and an existing administrator. Set up the administrator in local mode first.');
  }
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
    if (site ? host !== site.host : !/^(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(host)) {
      return json(403, { error: 'Use the configured ONBOARD address.' });
    }
    const origin = site?.origin ?? 'http://' + host;
    const setSession = cookie => res.setHeader('Set-Cookie', site ? cookie + '; Secure' : cookie);
    try {
      const path = new URL(req.url, origin).pathname;
      const user = db.accounts.read(req.headers.cookie);
      const state = () => ({ ...db.snapshot(user), user, calendarConnected: Boolean(calendar) });
      if (req.method === 'GET') {
        if (path === '/api/session') return json(200, { configured: db.accounts.configured(), user });
        if (path === '/api/state') {
          return user ? json(200, state()) : json(401, { error: 'Sign in to continue.' });
        }
        const asset = assets.get(path);
        if (asset) return send(res, 200, asset[1], readFileSync(new URL('./public/' + asset[0], import.meta.url)));
      }
      if (req.method === 'POST') {
        if (req.headers.origin && req.headers.origin !== origin) return json(403, { error: 'Request origin is not authorized.' });
        const body = await readBody(req);
        if (path === '/api/setup' || path === '/api/login') {
          if (site && path === '/api/setup') return json(403, { error: 'Account setup is available in local mode.' });
          const result = db.accounts.start(body, path === '/api/setup');
          if (result.error) return json(result.status, { error: result.error });
          setSession(result.cookie);
          return json(200, { user: result.user });
        }
        if (path === '/api/logout') {
          setSession(db.accounts.end(req.headers.cookie));
          return json(200, {});
        }
        if (!user) return json(401, { error: 'Sign in to continue.' });
        const job = path.match(/^\/api\/jobs\/(\d+)$/);
        const candidate = path.match(/^\/api\/candidates\/(\d+)$/);
        const workflow = path.match(/^\/api\/workflows\/([a-z]+)$/);
        const item = path.match(/^\/api\/queue\/(\d+)$/);
        const invite = path.match(/^\/api\/interviews\/(\d+)\/invite$/);
        if (path === '/api/password') {
          const result = db.accounts.changePassword(user, req.headers.cookie, body);
          return result.error ? json(result.status, { error: result.error }) : json(200, state());
        }
        if (user.role === 'interviewer' && !(candidate && body.action === 'feedback')) {
          return json(403, { error: 'Interviewers can submit feedback for their assigned interviews.' });
        }
        if (path === '/api/staff') {
          if (user.role !== 'admin') return json(403, { error: 'Only an administrator can create staff accounts.' });
          const result = db.accounts.create(body);
          if (result.error) return json(result.status, { error: result.error });
        } else if (invite) {
          if (!calendar) return json(503, { error: 'Connect a Microsoft 365 organizer mailbox before sending calendar invitations.' });
          const interviewId = Number(invite[1]);
          const pending = db.claimInvite(interviewId);
          if (pending) {
            let eventId;
            try {
              eventId = await calendar.invite(pending);
            } catch (error) {
              db.finishInvite(interviewId, null);
              return json(502, { error: error.message });
            }
            db.finishInvite(interviewId, eventId);
          }
        } else if (path === '/api/jobs') db.addJob(body);
        else if (path === '/api/candidates') db.addCandidate(body);
        else if (job) db.updateJob(Number(job[1]), body);
        else if (candidate) db.updateCandidate(Number(candidate[1]), body, user);
        else if (workflow) db.setWorkflow(workflow[1], body.enabled);
        else if (item) db.completeItem(Number(item[1]));
        else return json(404, { error: 'Route not found.' });
        return json(200, state());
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
  const dataPath = process.env.WORKBENCH_DATA_DIR || fileURLToPath(new URL('./data/', import.meta.url));
  mkdirSync(dataPath, { recursive: true });
  const db = openWorkbench(join(dataPath, 'workbench.sqlite'));
  db.seed();
  const port = Number(process.env.WORKBENCH_PORT || 4173);
  const publicOrigin = process.env.WORKBENCH_PUBLIC_URL;
  const host = publicOrigin ? process.env.WORKBENCH_BIND || '127.0.0.1' : '127.0.0.1';
  const server = createWorkbenchServer(db, { calendar: createMicrosoftCalendar(), publicOrigin });
  server.listen(port, host, () => console.log('Hiring Workbench: ' + (publicOrigin || 'http://127.0.0.1:' + port)));
}
