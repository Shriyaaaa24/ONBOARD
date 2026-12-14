import { DatabaseSync } from 'node:sqlite';

export const stages = ['Applied', 'Screening', 'Interview', 'Offer', 'Hired', 'Closed'];
export const workflows = [
  { id: 'screen', name: 'Start screening', trigger: 'Application received', action: 'Move to Screening and draft next steps', tool: 'Local workflow and outbox' },
  { id: 'interview', name: 'Interview confirmation', trigger: 'Interview scheduled', action: 'Move to Interview and draft confirmation', tool: 'Local schedule and outbox' },
  { id: 'offer', name: 'Offer preparation', trigger: 'Candidate enters Offer', action: 'Create an offer review task', tool: 'Local task queue' },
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
  db.exec(
    'CREATE TABLE IF NOT EXISTS jobs (id INTEGER PRIMARY KEY, title TEXT NOT NULL, team TEXT NOT NULL, location TEXT NOT NULL, status TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS candidates (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, job_id INTEGER NOT NULL REFERENCES jobs(id), stage TEXT NOT NULL, source TEXT NOT NULL, interview_at TEXT, UNIQUE(email, job_id));' +
    'CREATE TABLE IF NOT EXISTS activity (id INTEGER PRIMARY KEY, candidate_id INTEGER NOT NULL REFERENCES candidates(id), message TEXT NOT NULL, created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);' +
    'CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY, candidate_id INTEGER NOT NULL REFERENCES candidates(id), kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0);' +
    'CREATE TABLE IF NOT EXISTS settings (id TEXT PRIMARY KEY, enabled INTEGER NOT NULL);'
  );
  const setDefault = db.prepare('INSERT OR IGNORE INTO settings VALUES (?, ?)');
  for (const workflow of workflows) setDefault.run(workflow.id, Number(workflow.id !== 'screen'));
  const addJob = db.prepare("INSERT INTO jobs (title, team, location, status) VALUES (?, ?, ?, 'Open')");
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
      const platform = addJob.run('Senior Platform Engineer', 'Engineering', 'Bengaluru · Hybrid').lastInsertRowid;
      const design = addJob.run('Product Designer', 'Design', 'Remote').lastInsertRowid;
      const analytics = addJob.run('People Analytics Lead', 'People', 'Mumbai · Hybrid').lastInsertRowid;
      const examples = [
        ['Maya Rao', 'maya.rao', design, 'Applied', 'Career site'],
        ['Dev Sharma', 'dev.sharma', platform, 'Applied', 'Referral'],
        ['Ira Mehta', 'ira.mehta', analytics, 'Screening', 'Career site'],
        ['Neel Desai', 'neel.desai', platform, 'Interview', 'Direct sourcing'],
        ['Ananya Sen', 'ananya.sen', design, 'Offer', 'Referral'],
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
        changeStage.run('Interview', person.id);
        enqueue(person, 'Draft', 'Interview confirmation', 'Hi ' + person.name + ', your interview for ' + person.title + ' is scheduled for ' + person.interview_at + ' (UTC).');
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

  function updateCandidate(id, input) {
    return transaction(() => {
      const person = requirePerson(id);
      if (input.action === 'schedule') {
        const date = new Date(input.time);
        if (typeof input.time !== 'string' || !Number.isFinite(date.valueOf()) || date <= new Date()) {
          throw new InputError('Choose a future interview date and time.');
        }
        if (!['Applied', 'Screening', 'Interview'].includes(person.stage)) throw new InputError('This candidate is past interview scheduling.');
        const time = date.toISOString();
        if (time === person.interview_at) return person;
        db.prepare('UPDATE candidates SET interview_at = ? WHERE id = ?').run(time, id);
        addActivity.run(id, person.interview_at ? 'Interview rescheduled' : 'Interview scheduled');
        runRule('interview', requirePerson(id));
        return requirePerson(id);
      }
      if (input.action === 'accept') {
        if (person.stage !== 'Offer') throw new InputError('Move the candidate to Offer before recording acceptance.');
        changeStage.run('Hired', id);
        addActivity.run(id, 'Offer accepted');
        runRule('onboard', requirePerson(id));
        return requirePerson(id);
      }
      if (input.action !== 'move' || !stages.includes(input.stage) || input.stage === 'Hired') {
        throw new InputError('Select a valid stage. To hire a candidate, record offer acceptance.');
      }
      if (person.stage === 'Hired') throw new InputError('The offer has already been accepted.');
      if (person.stage === input.stage) return person;
      changeStage.run(input.stage, id);
      addActivity.run(id, 'Moved from ' + person.stage + ' to ' + input.stage);
      if (input.stage === 'Offer') runRule('offer', requirePerson(id));
      if (input.stage === 'Closed') runRule('close', requirePerson(id));
      return requirePerson(id);
    });
  }

  function snapshot() {
    return {
      stages,
      jobs: db.prepare('SELECT * FROM jobs ORDER BY id DESC').all(),
      candidates: db.prepare('SELECT candidates.*, jobs.title FROM candidates JOIN jobs ON jobs.id = job_id ORDER BY candidates.id DESC').all(),
      activity: db.prepare('SELECT activity.*, candidates.name FROM activity JOIN candidates ON candidates.id = candidate_id ORDER BY activity.id DESC LIMIT 100').all(),
      outbox: db.prepare('SELECT outbox.*, candidates.name FROM outbox JOIN candidates ON candidates.id = candidate_id ORDER BY outbox.id DESC').all(),
      workflows: workflows.map(workflow => ({ ...workflow, enabled: Boolean(ruleEnabled.get(workflow.id).enabled) }))
    };
  }

  return {
    seed, snapshot, addCandidate, updateCandidate,
    addJob(input) {
      return addJob.run(field(input.title, 'Role title'), field(input.team, 'Team'), field(input.location, 'Location'));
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
