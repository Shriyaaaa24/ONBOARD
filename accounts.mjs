import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const sessionLength = 8 * 60 * 60 * 1000;
const cookieName = 'onboard_session';

const digest = token => createHash('sha256').update(token).digest('hex');

export function createAccounts(db) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS account (id INTEGER PRIMARY KEY CHECK(id = 1), email TEXT NOT NULL, salt TEXT NOT NULL, verifier TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);'
  );
  const account = db.prepare('SELECT email, salt, verifier FROM account WHERE id = 1');
  const session = db.prepare('SELECT 1 FROM sessions WHERE token_hash = ? AND expires > ?');
  const remove = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const addSession = db.prepare('INSERT INTO sessions (token_hash, expires) VALUES (?, ?)');
  let failures = [];

  function fromCookie(cookie = '') {
    const token = cookie.match(/(?:^|;\s*)onboard_session=([a-f0-9]{64})(?:;|$)/)?.[1];
    return token ? digest(token) : null;
  }

  return {
    configured: () => Boolean(account.get()),
    read(cookie) {
      const hash = fromCookie(cookie);
      if (!hash || !session.get(hash, Date.now())) return null;
      return { email: account.get().email };
    },
    start(input, setup = false) {
      const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
      const { password } = input;
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof password !== 'string' || password.length < 12 || password.length > 128) {
        return { status: 400, error: 'Enter an email address and a password of 12 to 128 characters.' };
      }
      const now = Date.now();
      failures = failures.filter(at => now - at < 60_000);
      if (failures.length >= 8) return { status: 429, error: 'Too many attempts. Try again in a minute.' };
      const existing = account.get();
      if (setup) {
        if (existing) return { status: 409, error: 'The workspace already has an account. Sign in instead.' };
        const salt = randomBytes(24).toString('hex');
        const verifier = scryptSync(password, salt, 64).toString('hex');
        const result = db.prepare('INSERT OR IGNORE INTO account VALUES (1, ?, ?, ?)').run(email, salt, verifier);
        if (!result.changes) return { status: 409, error: 'The workspace already has an account. Sign in instead.' };
      } else {
        const verifier = scryptSync(password, existing?.salt ?? 'onboard-missing-account', 64);
        if (!existing || !timingSafeEqual(verifier, Buffer.from(existing.verifier, 'hex')) || email !== existing.email) {
          failures.push(now);
          return { status: 401, error: 'The email or password is incorrect.' };
        }
      }
      failures = [];
      db.prepare('DELETE FROM sessions WHERE expires <= ?').run(now);
      const token = randomBytes(32).toString('hex');
      addSession.run(digest(token), now + sessionLength);
      return { email, cookie: cookieName + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800' };
    },
    end(cookie) {
      const hash = fromCookie(cookie);
      if (hash) remove.run(hash);
      return cookieName + '=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0';
    }
  };
}
