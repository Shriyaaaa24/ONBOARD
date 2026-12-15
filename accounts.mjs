import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const sessionLength = 8 * 60 * 60 * 1000;
const cookieName = 'onboard_session';
export const staffRoles = ['admin', 'recruiter', 'interviewer'];

const digest = token => createHash('sha256').update(token).digest('hex');

export function createAccounts(db) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS staff (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, salt TEXT NOT NULL, verifier TEXT NOT NULL, role TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS staff_sessions (token_hash TEXT PRIMARY KEY, staff_id INTEGER NOT NULL REFERENCES staff(id), expires INTEGER NOT NULL);'
  );
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'account'").get()) {
    db.exec("INSERT OR IGNORE INTO staff (id, email, salt, verifier, role) SELECT id, email, salt, verifier, 'admin' FROM account WHERE id = 1");
  }
  const account = db.prepare('SELECT * FROM staff WHERE email = ?');
  const session = db.prepare('SELECT staff.id, staff.email, staff.role FROM staff_sessions JOIN staff ON staff.id = staff_id WHERE token_hash = ? AND expires > ?');
  const remove = db.prepare('DELETE FROM staff_sessions WHERE token_hash = ?');
  const addSession = db.prepare('INSERT INTO staff_sessions (token_hash, staff_id, expires) VALUES (?, ?, ?)');
  const anyStaff = db.prepare('SELECT 1 FROM staff LIMIT 1');
  const publicAccount = (row) => ({ id: row.id, email: row.email, role: row.role });
  let failures = [];

  function fromCookie(cookie = '') {
    const token = cookie.match(/(?:^|;\s*)onboard_session=([a-f0-9]{64})(?:;|$)/)?.[1];
    return token ? digest(token) : null;
  }

  function credentials(input) {
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    const { password } = input;
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof password !== 'string' || password.length < 12 || password.length > 128) {
      return { status: 400, error: 'Enter an email address and a password of 12 to 128 characters.' };
    }
    return { email, password };
  }

  function passwordFields(password) {
    const salt = randomBytes(24).toString('hex');
    return [salt, scryptSync(password, salt, 64).toString('hex')];
  }

  return {
    configured: () => Boolean(anyStaff.get()),
    list: () => db.prepare('SELECT id, email, role FROM staff ORDER BY email').all(),
    byId: id => db.prepare('SELECT id, email, role FROM staff WHERE id = ?').get(id),
    create(input) {
      const parsed = credentials(input);
      if (parsed.error) return parsed;
      if (!staffRoles.includes(input.role)) return { status: 400, error: 'Select an account role.' };
      const result = db.prepare('INSERT OR IGNORE INTO staff (email, salt, verifier, role) VALUES (?, ?, ?, ?)').run(
        parsed.email, ...passwordFields(parsed.password), input.role);
      if (!result.changes) return { status: 409, error: 'That email already has an account.' };
      return { user: publicAccount(account.get(parsed.email)) };
    },
    read(cookie) {
      const hash = fromCookie(cookie);
      return hash ? session.get(hash, Date.now()) ?? null : null;
    },
    start(input, setup = false) {
      const parsed = credentials(input);
      if (parsed.error) return parsed;
      const { email, password } = parsed;
      const now = Date.now();
      failures = failures.filter(at => now - at < 60_000);
      if (failures.length >= 8) return { status: 429, error: 'Too many attempts. Try again in a minute.' };
      let existing = account.get(email);
      if (setup) {
        if (anyStaff.get()) return { status: 409, error: 'The workspace already has an account. Sign in instead.' };
        const result = db.prepare("INSERT INTO staff (email, salt, verifier, role) SELECT ?, ?, ?, 'admin' WHERE NOT EXISTS (SELECT 1 FROM staff)").run(
          email, ...passwordFields(password));
        if (!result.changes) return { status: 409, error: 'The workspace already has an account. Sign in instead.' };
        existing = account.get(email);
      } else {
        const verifier = scryptSync(password, existing?.salt ?? 'onboard-missing-account', 64);
        if (!existing || !timingSafeEqual(verifier, Buffer.from(existing.verifier, 'hex'))) {
          failures.push(now);
          return { status: 401, error: 'The email or password is incorrect.' };
        }
      }
      db.prepare('DELETE FROM staff_sessions WHERE expires <= ?').run(now);
      const token = randomBytes(32).toString('hex');
      addSession.run(digest(token), existing.id, now + sessionLength);
      return { user: publicAccount(existing), cookie: cookieName + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800' };
    },
    changePassword(user, cookie, input) {
      const parsed = credentials({ email: user.email, password: input.password });
      if (parsed.error) return parsed;
      const current = typeof input.currentPassword === 'string' ? input.currentPassword : '';
      if (current.length > 128) return { status: 400, error: 'The current password is incorrect.' };
      const now = Date.now();
      failures = failures.filter(at => now - at < 60_000);
      if (failures.length >= 8) return { status: 429, error: 'Too many attempts. Try again in a minute.' };
      const row = account.get(user.email);
      if (!timingSafeEqual(scryptSync(current, row.salt, 64), Buffer.from(row.verifier, 'hex'))) {
        failures.push(now);
        return { status: 400, error: 'The current password is incorrect.' };
      }
      const [salt, verifier] = passwordFields(parsed.password);
      db.prepare('UPDATE staff SET salt = ?, verifier = ? WHERE id = ?').run(salt, verifier, user.id);
      db.prepare('DELETE FROM staff_sessions WHERE staff_id = ? AND token_hash <> ?').run(user.id, fromCookie(cookie));
      return {};
    },
    end(cookie) {
      const hash = fromCookie(cookie);
      if (hash) remove.run(hash);
      return cookieName + '=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0';
    }
  };
}
