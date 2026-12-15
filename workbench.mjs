import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { createAccounts } from './accounts.mjs';

export const interviewStages = [
  'Technical Round 1', 'Technical Round 2', 'Technical Round 3', 'Technical Round 4',
  'Engineering Leader or Leadership Round', 'Client Round 1', 'Client Round 2'
];
export const stages = [
  'Applied', 'Screening', ...interviewStages, 'Offer Negotiation TA', 'Offered',
  'Joining Kit Pending', 'Yet to Join', 'Hired', 'Closed'
];
const joinedStages = ['Joining Kit Pending', 'Yet to Join', 'Hired'];
export const workflows = [
  { id: 'screen', name: 'Start screening', trigger: 'Application received', action: 'Move to Screening and draft next steps', tool: 'Local workflow and outbox' },
  { id: 'interview', name: 'Interview confirmation', trigger: 'Interview scheduled', action: 'Draft confirmation for the selected round', tool: 'Local schedule and outbox' },
  { id: 'offer', name: 'Offer preparation', trigger: 'Candidate enters Offer Negotiation TA', action: 'Create an offer review task', tool: 'Local task queue' },
  { id: 'onboard', name: 'Onboarding checklist', trigger: 'Offer accepted', action: 'Create document, verification, and start-date tasks', tool: 'Local task queue' },
  { id: 'close', name: 'Candidate closure', trigger: 'Candidate enters Closed', action: 'Draft a closure message for review', tool: 'Local outbox' }
];

export class InputError extends Error {}

function field(value, label, limit = 120, optional = false) {
  if (typeof value !== 'string' || value.trim().length > limit || (!optional && !value.trim())) {
    throw new InputError(label + ' must contain ' + (optional ? 'up to ' : '1 to ') + limit + ' characters.');
  }
  return value.trim();
}

export function openWorkbench(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  const accounts = createAccounts(db);
  db.exec(
    'CREATE TABLE IF NOT EXISTS jobs (id INTEGER PRIMARY KEY, title TEXT NOT NULL, team TEXT NOT NULL, location TEXT NOT NULL, status TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS candidates (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, job_id INTEGER NOT NULL REFERENCES jobs(id), stage TEXT NOT NULL, source TEXT NOT NULL, interview_at TEXT, UNIQUE(email, job_id));' +
    'CREATE TABLE IF NOT EXISTS activity (id INTEGER PRIMARY KEY, candidate_id INTEGER NOT NULL REFERENCES candidates(id), message TEXT NOT NULL, created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);' +
    'CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY, candidate_id INTEGER NOT NULL REFERENCES candidates(id), kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0);' +
    'CREATE TABLE IF NOT EXISTS settings (id TEXT PRIMARY KEY, enabled INTEGER NOT NULL);'
  );
  const jobColumns = db.prepare('PRAGMA table_info(jobs)').all().map(column => column.name);
  if (!jobColumns.includes('positions')) db.exec('ALTER TABLE jobs ADD COLUMN positions INTEGER NOT NULL DEFAULT 1');
  if (!jobColumns.includes('lead')) db.exec("ALTER TABLE jobs ADD COLUMN lead TEXT NOT NULL DEFAULT ''");
  db.exec(
    'CREATE TABLE IF NOT EXISTS interviews (id INTEGER PRIMARY KEY, candidate_id INTEGER NOT NULL REFERENCES candidates(id), round TEXT NOT NULL, scheduled_at TEXT NOT NULL, feedback TEXT, UNIQUE(candidate_id, round));' +
    'CREATE TABLE IF NOT EXISTS offers (candidate_id INTEGER PRIMARY KEY REFERENCES candidates(id), terms TEXT NOT NULL, offered_at TEXT, accepted_at TEXT);' +
    "UPDATE candidates SET stage = 'Technical Round 1' WHERE stage = 'Interview';" +
    "UPDATE candidates SET stage = 'Offered' WHERE stage = 'Offer';" +
    "INSERT OR IGNORE INTO interviews (candidate_id, round, scheduled_at) SELECT id, 'Technical Round 1', interview_at FROM candidates WHERE interview_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM interviews WHERE candidate_id = candidates.id);"
  );
  const interviewColumns = db.prepare('PRAGMA table_info(interviews)').all().map(column => column.name);
  if (!interviewColumns.includes('interviewer_id')) db.exec('ALTER TABLE interviews ADD COLUMN interviewer_id INTEGER REFERENCES staff(id)');
  if (!interviewColumns.includes('duration')) db.exec('ALTER TABLE interviews ADD COLUMN duration INTEGER NOT NULL DEFAULT 30');
  if (!interviewColumns.includes('location')) db.exec("ALTER TABLE interviews ADD COLUMN location TEXT NOT NULL DEFAULT ''");
  db.exec("CREATE TABLE IF NOT EXISTS calendar_invites (interview_id INTEGER PRIMARY KEY REFERENCES interviews(id), transaction_id TEXT NOT NULL, event_id TEXT, status TEXT NOT NULL, lease_until INTEGER NOT NULL DEFAULT 0, sent_at TEXT)");
  const setDefault = db.prepare('INSERT OR IGNORE INTO settings VALUES (?, ?)');
  for (const workflow of workflows) setDefault.run(workflow.id, Number(workflow.id !== 'screen'));
  const addJob = db.prepare("INSERT INTO jobs (title, team, location, status, positions, lead) VALUES (?, ?, ?, 'Open', ?, ?)");
  const addPerson = db.prepare('INSERT INTO candidates (name, email, job_id, stage, source) VALUES (?, ?, ?, ?, ?)');
  const findPerson = db.prepare('SELECT candidates.*, jobs.title FROM candidates JOIN jobs ON jobs.id = job_id WHERE candidates.id = ?');
  const changeStage = db.prepare('UPDATE candidates SET stage = ? WHERE id = ?');
  const addActivity = db.prepare('INSERT INTO activity (candidate_id, message) VALUES (?, ?)');
  const addOutbox = db.prepare('INSERT INTO outbox (candidate_id, kind, title, body) VALUES (?, ?, ?, ?)');
  const ruleEnabled = db.prepare('SELECT enabled FROM settings WHERE id = ?');

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function seed() {
    if (db.prepare('SELECT 1 FROM jobs LIMIT 1').get()) return;
    transaction(() => {
      const platform = addJob.run('Senior Platform Engineer', 'Engineering', 'Bengaluru · Hybrid', 2, 'Recruiting Team').lastInsertRowid;
      const design = addJob.run('Product Designer', 'Design', 'Remote', 1, 'Design Team').lastInsertRowid;
      const analytics = addJob.run('People Analytics Lead', 'People', 'Mumbai · Hybrid', 1, 'People Team').lastInsertRowid;
      const examples = [
        ['Maya Rao', 'maya.rao', design, 'Applied', 'Career site'],
        ['Dev Sharma', 'dev.sharma', platform, 'Applied', 'Referral'],
        ['Ira Mehta', 'ira.mehta', analytics, 'Screening', 'Career site'],
        ['Neel Desai', 'neel.desai', platform, 'Technical Round 1', 'Direct sourcing'],
        ['Ananya Sen', 'ananya.sen', design, 'Offered', 'Referral'],
        ['Arjun Nair', 'arjun.nair', analytics, 'Hired', 'Career site']
      ];
      for (const [name, address, job, stage, source] of examples) {
        const result = addPerson.run(name, address + '@example.test', job, stage, source);
        addActivity.run(result.lastInsertRowid, 'Demo candidate added to ' + stage);
      }
    });
  }

  function enqueue(person, kind, title, body) {
    addOutbox.run(person.id, kind, title, body);
  }

  function runRule(id, person) {
    if (!ruleEnabled.get(id).enabled) return;
    switch (id) {
      case 'screen':
        changeStage.run('Screening', person.id);
        enqueue(person, 'Draft', 'Screening next steps', 'Hi ' + person.name + ', thank you for applying for ' + person.title + '. We’d like to discuss the role with you.');
        break;
      case 'interview':
        enqueue(person, 'Draft', 'Interview confirmation', 'Hi ' + person.name + ', your ' + person.stage + ' for ' + person.title + ' is scheduled for ' + person.interview_at + ' (UTC).');
        break;
      case 'offer':
        enqueue(person, 'Task', 'Review offer details', 'Confirm the offer terms and obtain approval before contacting the candidate.');
        break;
      case 'onboard':
        enqueue(person, 'Task', 'Collect onboarding documents', 'Confirm which documents are required and request them from the new hire.');
        enqueue(person, 'Task', 'Coordinate background verification', 'Follow the company’s verification process and record the outcome.');
        enqueue(person, 'Task', 'Confirm start date', 'Confirm the agreed start date with the candidate and hiring team.');
        break;
      case 'close':
        enqueue(person, 'Draft', 'Candidate closure', 'Hi ' + person.name + ', thank you for your interest in ' + person.title + '. We appreciate the time you spent with our team.');
        break;
    }
    addActivity.run(person.id, workflows.find(workflow => workflow.id === id).name + ' ran');
  }

  function requirePerson(id) {
    const person = findPerson.get(id);
    if (!person) throw new InputError('Candidate could not be found.');
    return person;
  }

  function addCandidate(input) {
    const name = field(input.name, 'Name');
    const email = field(input.email, 'Email', 254).toLowerCase();
    const source = field(input.source ?? 'Career site', 'Source');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new InputError('Enter a valid email address.');
    const jobId = Number(input.jobId);
    if (!Number.isSafeInteger(jobId) || !db.prepare("SELECT 1 FROM jobs WHERE id = ? AND status = 'Open'").get(jobId)) {
      throw new InputError('Select an open role.');
    }
    return transaction(() => {
      if (db.prepare('SELECT 1 FROM candidates WHERE email = ? AND job_id = ?').get(email, jobId)) {
        throw new InputError('This candidate already applied for the selected role.');
      }
      const { lastInsertRowid: id } = addPerson.run(name, email, jobId, 'Applied', source);
      addActivity.run(id, 'Application received');
      runRule('screen', requirePerson(id));
      return requirePerson(id);
    });
  }

  function updateCandidate(id, input, actor) {
    return transaction(() => {
      const person = requirePerson(id);
      if (input.action === 'schedule') {
        const date = new Date(input.time);
        if (typeof input.time !== 'string' || !Number.isFinite(date.valueOf()) || date <= new Date()) {
          throw new InputError('Choose a future interview date and time.');
        }
        const round = input.round || (interviewStages.includes(person.stage) ? person.stage : interviewStages[0]);
        if (!interviewStages.includes(round)) throw new InputError('Select an interview round.');
        if (!['Applied', 'Screening', ...interviewStages].includes(person.stage)) throw new InputError('This candidate is past interview scheduling.');
        const time = date.toISOString();
        const existing = db.prepare('SELECT * FROM interviews WHERE candidate_id = ? AND round = ?').get(id, round);
        const interviewerId = input.interviewerId === undefined ? existing?.interviewer_id ?? null : Number(input.interviewerId) || null;
        const duration = Number(input.duration ?? existing?.duration ?? 30);
        const location = field(input.location ?? existing?.location ?? '', 'Location or meeting link', 500, true);
        if (interviewerId !== null && accounts.byId(interviewerId)?.role !== 'interviewer') throw new InputError('Select an interviewer account.');
        if (!Number.isInteger(duration) || duration < 15 || duration > 240) throw new InputError('Duration must be 15 to 240 minutes.');
        if (existing?.scheduled_at === time && existing.interviewer_id === interviewerId && existing.duration === duration && existing.location === location) return person;
        if (existing) {
          const pending = db.prepare("SELECT 1 FROM calendar_invites WHERE interview_id = ? AND status = 'sending' AND lease_until > ?").get(existing.id, Date.now());
          if (pending) throw new InputError('The calendar invite is sending. Try updating the interview again shortly.');
          db.prepare("UPDATE calendar_invites SET status = 'changed' WHERE interview_id = ?").run(existing.id);
        }
        db.prepare('INSERT INTO interviews (candidate_id, round, scheduled_at, interviewer_id, duration, location) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(candidate_id, round) DO UPDATE SET scheduled_at = excluded.scheduled_at, interviewer_id = excluded.interviewer_id, duration = excluded.duration, location = excluded.location').run(id, round, time, interviewerId, duration, location);
        db.prepare('UPDATE candidates SET interview_at = ? WHERE id = ?').run(time, id);
        changeStage.run(round, id);
        addActivity.run(id, round + (existing ? ' rescheduled' : ' scheduled'));
        runRule('interview', requirePerson(id));
        return requirePerson(id);
      }
      if (input.action === 'feedback') {
        const feedback = field(input.feedback, 'Interview feedback', 4000);
        const assignment = actor?.role === 'interviewer' ? actor.id : null;
        if (!db.prepare('UPDATE interviews SET feedback = ? WHERE candidate_id = ? AND id = ? AND (? IS NULL OR interviewer_id = ?)').run(feedback, id, Number(input.interviewId), assignment, assignment).changes) {
          throw new InputError('Interview could not be found.');
        }
        addActivity.run(id, 'Interview feedback saved');
        return requirePerson(id);
      }
      if (input.action === 'draft-offer') {
        if (person.stage !== 'Offer Negotiation TA') throw new InputError('Move the candidate to Offer Negotiation TA first.');
        const terms = field(input.terms, 'Offer terms', 4000);
        db.prepare('INSERT INTO offers (candidate_id, terms) VALUES (?, ?) ON CONFLICT(candidate_id) DO UPDATE SET terms = excluded.terms, offered_at = NULL, accepted_at = NULL').run(id, terms);
        db.prepare("UPDATE outbox SET done = 1 WHERE candidate_id = ? AND kind = 'Draft' AND title = 'Offer to review and send'").run(id);
        enqueue(person, 'Draft', 'Offer to review and send', 'Hi ' + person.name + ', we would like to offer you the role of ' + person.title + '. ' + terms);
        addActivity.run(id, 'Offer draft saved');
        return requirePerson(id);
      }
      if (input.action === 'offer') {
        if (person.stage !== 'Offer Negotiation TA') throw new InputError('Move the candidate to Offer Negotiation TA first.');
        if (!db.prepare('UPDATE offers SET offered_at = CURRENT_TIMESTAMP WHERE candidate_id = ?').run(id).changes) {
          throw new InputError('Save the offer terms before recording that it was sent.');
        }
        changeStage.run('Offered', id);
        db.prepare("UPDATE outbox SET done = 1 WHERE candidate_id = ? AND kind = 'Draft' AND title = 'Offer to review and send'").run(id);
        addActivity.run(id, 'Recorded that the offer was sent');
        return requirePerson(id);
      }
      if (input.action === 'accept') {
        if (person.stage !== 'Offered') throw new InputError('Record an offer before recording acceptance.');
        changeStage.run('Joining Kit Pending', id);
        db.prepare('UPDATE offers SET accepted_at = CURRENT_TIMESTAMP WHERE candidate_id = ?').run(id);
        addActivity.run(id, 'Offer accepted');
        runRule('onboard', requirePerson(id));
        return requirePerson(id);
      }
      if (input.action === 'kit' || input.action === 'join') {
        const completingKit = input.action === 'kit';
        const requiredStage = completingKit ? 'Joining Kit Pending' : 'Yet to Join';
        if (person.stage !== requiredStage) throw new InputError('The candidate must be at ' + requiredStage + '.');
        changeStage.run(completingKit ? 'Yet to Join' : 'Hired', id);
        addActivity.run(id, completingKit ? 'Joining kit completed' : 'Candidate joined');
        return requirePerson(id);
      }
      if (input.action === 'move' && input.stage === person.stage) return person;
      if (input.action !== 'move' || !stages.includes(input.stage) || ['Offered', ...joinedStages].includes(input.stage)) {
        throw new InputError('Select a valid stage or use the offer and joining actions.');
      }
      if (person.stage === 'Hired' || (joinedStages.includes(person.stage) && input.stage !== 'Closed')) {
        throw new InputError('Use the joining actions for this candidate.');
      }
      changeStage.run(input.stage, id);
      addActivity.run(id, 'Moved from ' + person.stage + ' to ' + input.stage);
      if (input.stage === 'Offer Negotiation TA') runRule('offer', requirePerson(id));
      if (input.stage === 'Closed') runRule('close', requirePerson(id));
      return requirePerson(id);
    });
  }

  const interviewQuery = 'SELECT interviews.*, staff.email AS interviewer_email, calendar_invites.status AS invite_status, calendar_invites.sent_at AS invite_sent_at FROM interviews LEFT JOIN staff ON staff.id = interviews.interviewer_id LEFT JOIN calendar_invites ON calendar_invites.interview_id = interviews.id';

  function snapshot(user) {
    if (user?.role === 'interviewer') {
      return {
        interviews: db.prepare(interviewQuery + ' JOIN candidates ON candidates.id = interviews.candidate_id JOIN jobs ON jobs.id = candidates.job_id WHERE interviewer_id = ? ORDER BY scheduled_at DESC').all(user.id),
        candidates: db.prepare('SELECT DISTINCT candidates.id, candidates.name, jobs.title FROM candidates JOIN interviews ON interviews.candidate_id = candidates.id JOIN jobs ON jobs.id = candidates.job_id WHERE interviews.interviewer_id = ?').all(user.id)
      };
    }
    return {
      stages,
      jobs: db.prepare('SELECT * FROM jobs ORDER BY id DESC').all(),
      candidates: db.prepare('SELECT candidates.*, jobs.title FROM candidates JOIN jobs ON jobs.id = job_id ORDER BY candidates.id DESC').all(),
      activity: db.prepare('SELECT activity.*, candidates.name FROM activity JOIN candidates ON candidates.id = candidate_id ORDER BY activity.id DESC LIMIT 100').all(),
      outbox: db.prepare('SELECT outbox.*, candidates.name FROM outbox JOIN candidates ON candidates.id = candidate_id ORDER BY outbox.id DESC').all(),
      interviews: db.prepare(interviewQuery + ' ORDER BY scheduled_at DESC').all(),
      offers: db.prepare('SELECT * FROM offers').all(),
      workflows: workflows.map(workflow => ({ ...workflow, enabled: Boolean(ruleEnabled.get(workflow.id).enabled) })),
      staff: user?.role === 'admin' ? accounts.list() : [],
      interviewers: accounts.list().filter(account => account.role === 'interviewer')
    };
  }

  function claimInvite(interviewId) {
    return transaction(() => {
      const interview = db.prepare('SELECT interviews.*, candidates.email AS candidate_email, jobs.title, staff.email AS interviewer_email FROM interviews JOIN candidates ON candidates.id = candidate_id JOIN jobs ON jobs.id = candidates.job_id LEFT JOIN staff ON staff.id = interviewer_id WHERE interviews.id = ?').get(interviewId);
      if (!interview || new Date(interview.scheduled_at) <= new Date()) throw new InputError('Select a future interview.');
      if (interview.candidate_email.endsWith('.test')) throw new InputError('Use a real candidate address. Sample addresses cannot receive invites.');
      const invite = db.prepare('SELECT * FROM calendar_invites WHERE interview_id = ?').get(interviewId);
      if (invite?.status === 'sent') return null;
      if (invite?.status === 'sending' && invite.lease_until > Date.now()) throw new InputError('The calendar invitation is already sending.');
      const transactionId = invite?.transaction_id || randomUUID();
      db.prepare("INSERT INTO calendar_invites (interview_id, transaction_id, status, lease_until) VALUES (?, ?, 'sending', ?) ON CONFLICT(interview_id) DO UPDATE SET status = 'sending', lease_until = excluded.lease_until").run(interviewId, transactionId, Date.now() + 60_000);
      return {
        savedEvent: invite?.event_id, transactionId, candidateEmail: interview.candidate_email,
        interviewerEmail: interview.interviewer_email, role: interview.title, round: interview.round,
        time: interview.scheduled_at, duration: interview.duration, location: interview.location
      };
    });
  }

  function finishInvite(interviewId, eventId) {
    db.prepare("UPDATE calendar_invites SET status = ?, event_id = COALESCE(?, event_id), sent_at = CASE WHEN ? IS NOT NULL THEN CURRENT_TIMESTAMP ELSE sent_at END, lease_until = 0 WHERE interview_id = ?").run(
      eventId ? 'sent' : 'failed', eventId, eventId, interviewId);
  }

  return {
    seed, snapshot, addCandidate, updateCandidate, accounts, claimInvite, finishInvite,
    addJob(input) {
      const positions = Number(input.positions ?? 1);
      if (!Number.isInteger(positions) || positions < 1 || positions > 10000) throw new InputError('Positions must be a whole number from 1 to 10,000.');
      return addJob.run(field(input.title, 'Role title'), field(input.team, 'Team'), field(input.location, 'Location'),
        positions, field(input.lead ?? '', 'Hiring lead', 120, true));
    },
    updateJob(id, input) {
      if (!['Open', 'Closed'].includes(input.status)) throw new InputError('Unknown role status.');
      if (!db.prepare('UPDATE jobs SET status = ? WHERE id = ?').run(input.status, id).changes) throw new InputError('Role could not be found.');
    },
    setWorkflow(id, enabled) {
      if (typeof enabled !== 'boolean' || !db.prepare('UPDATE settings SET enabled = ? WHERE id = ?').run(Number(enabled), id).changes) {
        throw new InputError('Unknown workflow setting.');
      }
    },
    completeItem(id) {
      if (!db.prepare('UPDATE outbox SET done = 1 WHERE id = ?').run(id).changes) throw new InputError('Queue item could not be found.');
    },
    close: () => db.close()
  };
}
