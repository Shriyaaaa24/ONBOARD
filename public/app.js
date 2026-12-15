const content = document.querySelector('#content');
const notice = document.querySelector('#notice');
const dialog = document.querySelector('#editor');
const fields = document.querySelector('#editor-fields');
const form = document.querySelector('#editor-form');
const save = document.querySelector('#save');
const formError = document.querySelector('#form-error');
const login = document.querySelector('#login');
const loginForm = document.querySelector('#login-form');
const loginError = document.querySelector('#login-error');
const signOut = document.querySelector('#sign-out');
const pipelineFilters = { text: '', job: '', stage: '' };
const interviewStages = new Set(['Technical Round 1', 'Technical Round 2', 'Technical Round 3', 'Technical Round 4',
  'Engineering Leader or Leadership Round', 'Client Round 1', 'Client Round 2']);
const protectedStages = new Set(['Joining Kit Pending', 'Yet to Join', 'Hired']);
let configuring;
let state;
let onSave;
let noticeTimeout;

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter(child => child !== null && child !== undefined));
  return node;
}

const button = (label, handler, className = 'secondary') => el('button', { type: 'button', className, onclick: handler }, label);
const empty = message => el('p', { className: 'empty' }, message);
const pill = (label, color = '') => el('span', { className: 'pill ' + color }, label);
const titles = {
  pipeline: ['Hiring pipeline', 'Track applicants, interview rounds, offers, and joining by role.'],
  roles: ['Open roles', 'Manage the roles your team is hiring for.'],
  automations: ['Automations', 'Control what happens when a hiring event occurs.'],
  queue: ['Review queue', 'Work through generated tasks and candidate message drafts.'],
  staff: ['Staff accounts', 'Create individual accounts for recruiters and interviewers.'],
  interviews: ['My interviews', 'View your assigned rounds and record candidate feedback.']
};
const roleNames = { admin: 'Administrator', recruiter: 'Recruiter', interviewer: 'Interviewer' };

async function request(path, body) {
  const response = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error);
    error.status = response.status;
    throw error;
  }
  return result;
}

async function fetchState(path = '/api/state', body) {
  try {
    state = await request(path, body);
  } catch (error) {
    if (error.status === 401) {
      if (dialog.open) dialog.close();
      showLogin(false);
    }
    throw error;
  }
}

function setWorkspaceVisible(visible) {
  document.body.classList.toggle('signed-out', !visible);
  document.querySelector('#workspace').hidden = !visible;
  document.querySelector('#workspace-nav').hidden = !visible;
  login.hidden = visible;
}

function showLogin(needsSetup) {
  configuring = needsSetup;
  state = undefined;
  content.replaceChildren();
  document.querySelector('#login-title').textContent = needsSetup ? 'Set up Hiring Workbench' : 'Sign in to Hiring Workbench';
  document.querySelector('#login-copy').textContent = needsSetup
    ? 'Create the administrator account. Use a password of at least 12 characters.'
    : 'Open your jobs, candidate records, and hiring tasks.';
  const password = loginForm.elements.password;
  password.autocomplete = needsSetup ? 'new-password' : 'current-password';
  loginForm.reset();
  loginError.hidden = true;
  document.querySelector('#login-button').textContent = needsSetup ? 'Create workspace account' : 'Sign in';
  setWorkspaceVisible(false);
}

async function showWorkspace() {
  await fetchState();
  setWorkspaceVisible(true);
  render();
}

function notify(message) {
  notice.textContent = message;
  notice.hidden = false;
  clearTimeout(noticeTimeout);
  noticeTimeout = setTimeout(() => { notice.hidden = true; }, 5500);
}

async function mutate(path, input, message) {
  try {
    await fetchState(path, input);
    render();
    notify(message);
  } catch (error) {
    notify(error.message);
  }
}

function input(label, name, options = {}) {
  return el('label', {}, el('span', {}, label), el('input', { name, required: true, ...options }));
}

function select(label, name, options, selected = '') {
  const control = el('select', { name }, options.map(([value, title]) => el('option', { value }, title)));
  control.value = String(selected || options[0]?.[0] || '');
  return el('label', {}, el('span', {}, label), control);
}

function editor(title, controls, submit, label = 'Save') {
  document.querySelector('#editor-title').textContent = title;
  fields.replaceChildren(...controls);
  save.textContent = label;
  save.hidden = !submit;
  onSave = submit;
  formError.hidden = true;
  if (!dialog.open) dialog.showModal();
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!onSave) return;
  formError.hidden = true;
  save.disabled = true;
  try {
    const message = await onSave(Object.fromEntries(new FormData(form)));
    dialog.close();
    render();
    notify(message);
  } catch (error) {
    formError.textContent = error.message;
    formError.hidden = false;
  } finally {
    save.disabled = false;
  }
});
document.querySelector('#dismiss').addEventListener('click', () => dialog.close());

function addCandidate() {
  const jobs = state.jobs.filter(job => job.status === 'Open');
  if (!jobs.length) {
    addRole();
    return;
  }
  editor('Add candidate', [
    input('Full name', 'name', { maxLength: 120 }),
    input('Email', 'email', { type: 'email', maxLength: 254 }),
    select('Role', 'jobId', jobs.map(job => [job.id, job.title])),
    select('Source', 'source', ['Career site', 'Referral', 'Direct sourcing', 'Agency', 'Internal'].map(source => [source, source]))
  ], async values => {
    await fetchState('/api/candidates', values);
    return 'Candidate added.';
  }, 'Add candidate');
}

function addRole() {
  editor('Create role', [
    input('Role title', 'title'), input('Team', 'team'), input('Location', 'location'),
    input('Positions', 'positions', { type: 'number', value: 1, min: 1, max: 10000 }),
    input('Hiring lead', 'lead', { required: false })
  ], async values => {
    await fetchState('/api/jobs', values);
    return 'Role created.';
  }, 'Create role');
}

function candidateDetails(candidate) {
  const history = state.activity.filter(item => item.candidate_id === candidate.id);
  const stage = el('p', { className: 'candidate-stage' }, pill(candidate.stage), ' ', candidate.title);
  const controls = [stage, el('p', { className: 'detail-note' }, candidate.email + ' · ' + candidate.source)];
  if (candidate.interview_at) {
    controls.push(el('p', { className: 'detail-note' }, 'Interview: ' + new Date(candidate.interview_at).toLocaleString()));
  }
  const offer = state.offers.find(item => item.candidate_id === candidate.id);
  if (offer) controls.push(el('h3', {}, 'Offer terms'), el('p', { className: 'detail-note' }, offer.terms));
  const interviews = state.interviews.filter(item => item.candidate_id === candidate.id);
  if (interviews.length) {
    controls.push(el('h3', {}, 'Interview rounds'), ...interviews.map(interview => el('div', { className: 'detail-section' },
      el('strong', {}, interview.round),
      el('p', { className: 'detail-note' }, interviewTime(interview)),
      interview.interviewer_email ? el('p', { className: 'detail-note' }, interview.interviewer_email) : null,
      inviteControls(candidate, interview),
      interview.feedback ? el('p', {}, interview.feedback) : null,
      el('div', { className: 'action-row' },
        button(interview.feedback ? 'Edit feedback' : 'Record feedback', () => feedbackEditor(candidate, interview)),
        (['Applied', 'Screening'].includes(candidate.stage) || interviewStages.has(candidate.stage))
          ? button('Reschedule', () => schedule(candidate, interview)) : null)
    )));
  }
  const canMove = !protectedStages.has(candidate.stage);
  if (canMove) {
    const options = state.stages.filter(value => !protectedStages.has(value) && (value !== 'Offered' || candidate.stage === value));
    controls.push(select('Stage', 'stage', options.map(value => [value, value]), candidate.stage));
  }
  const actions = el('div', { className: 'action-row' });
  if (['Applied', 'Screening'].includes(candidate.stage) || interviewStages.has(candidate.stage)) {
    actions.append(button('Schedule interview', () => schedule(candidate)));
  }
  if (candidate.stage === 'Offer Negotiation TA') {
    actions.append(button(offer ? 'Edit offer draft' : 'Draft offer', () => editor('Draft offer', [
      textArea('Offer terms', 'terms', offer?.terms)
    ], async values => {
      await fetchState('/api/candidates/' + candidate.id, { action: 'draft-offer', terms: values.terms });
      return 'Offer draft saved to the review queue.';
    }, 'Save draft')));
    if (offer) actions.append(candidateAction(candidate, 'offer', 'Record offer sent'));
  }
  if (candidate.stage === 'Offered') {
    actions.append(button('Record offer acceptance', () => editor('Record offer acceptance', [
      el('p', {}, 'Record acceptance for ' + candidate.name + ' and start the enabled onboarding workflow.')
    ], async () => {
      await fetchState('/api/candidates/' + candidate.id, { action: 'accept' });
      return 'Offer acceptance recorded.';
    }, 'Record acceptance')));
  }
  if (candidate.stage === 'Joining Kit Pending') actions.append(candidateAction(candidate, 'kit', 'Mark joining kit complete'));
  if (candidate.stage === 'Yet to Join') actions.append(candidateAction(candidate, 'join', 'Mark candidate hired'));
  if (actions.childElementCount) controls.push(actions);
  controls.push(el('h3', {}, 'Activity'), el('ul', { className: 'activity' }, history.map(item => el('li', {}, item.message))));
  editor(candidate.name, controls, !canMove ? null : async values => {
    await fetchState('/api/candidates/' + candidate.id, { action: 'move', stage: values.stage });
    return 'Candidate updated.';
  }, 'Save stage');
}

function textArea(label, name, value = '') {
  return el('label', {}, el('span', {}, label), el('textarea', { name, value, maxLength: 4000, rows: 4, required: true }));
}

function interviewTime(interview) {
  return new Date(interview.scheduled_at).toLocaleString() + ' · ' + interview.duration + ' min' + (interview.location ? ' · ' + interview.location : '');
}

function inviteControls(candidate, interview) {
  const status = interview.invite_status;
  const label = { sent: 'Invite sent', changed: 'Update needed', failed: 'Delivery failed', sending: 'Sending or awaiting retry' }[status] ?? 'Invite unsent';
  const preview = candidate.email.endsWith('.test');
  const row = el('div', { className: 'action-row' }, pill(label, status === 'sent' ? 'green' : ''));
  if (status === 'sent' || new Date(interview.scheduled_at) <= new Date()) return row;
  if (!state.calendarConnected || preview) {
    row.append(el('p', { className: 'detail-note' }, preview ? 'Sample addresses cannot receive invites.' : 'Microsoft 365 calendar connection required.'));
    return row;
  }
  const action = status === 'changed' ? 'Send calendar update' : status === 'failed' || status === 'sending' ? 'Retry calendar invite' : 'Send calendar invite';
  row.append(button(action, () => editor(action, [
    el('p', {}, 'Recipients: ' + [candidate.email, interview.interviewer_email].filter(Boolean).join(', ')),
    el('p', { className: 'detail-note' }, interview.round + ' · ' + interviewTime(interview))
  ], async () => {
    try {
      await fetchState('/api/interviews/' + interview.id + '/invite', {});
    } catch (error) {
      if (error.status === 502) {
        await fetchState();
        render();
      }
      throw error;
    }
    return 'Microsoft Calendar accepted the invitation.';
  }, action)));
  return row;
}

function feedbackEditor(candidate, interview) {
  editor('Interview feedback', [textArea('Feedback for ' + interview.round, 'feedback', interview.feedback ?? '')], async values => {
    await fetchState('/api/candidates/' + candidate.id, { action: 'feedback', interviewId: interview.id, feedback: values.feedback });
    return 'Interview feedback saved.';
  });
}

function candidateAction(candidate, action, label) {
  return button(label, () => editor(label, [el('p', {}, candidate.name + ' · ' + candidate.title)], async () => {
    await fetchState('/api/candidates/' + candidate.id, { action });
    return 'Candidate updated.';
  }, 'Confirm'));
}

function schedule(candidate, interview) {
  const date = interview ? new Date(interview.scheduled_at) : null;
  const time = date ? new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : '';
  editor(interview ? 'Reschedule interview' : 'Schedule interview', [el('p', { className: 'detail-note' }, candidate.name + ' · ' + candidate.title),
    interview ? el('strong', {}, interview.round) : select('Round', 'round', [...interviewStages].map(round => [round, round]), interviewStages.has(candidate.stage) ? candidate.stage : ''),
    input('Date and time (your local time)', 'time', { type: 'datetime-local', value: time }),
    input('Duration (minutes)', 'duration', { type: 'number', min: 15, max: 240, value: interview?.duration ?? 30 }),
    select('Interviewer', 'interviewerId', [['', 'Unassigned'], ...state.interviewers.map(user => [user.id, user.email])], interview?.interviewer_id),
    input('Location or meeting link', 'location', { required: false, maxLength: 500, value: interview?.location ?? '' })
  ], async values => {
    await fetchState('/api/candidates/' + candidate.id, { ...values, action: 'schedule', round: interview?.round ?? values.round, time: new Date(values.time).toISOString() });
    return 'Interview saved.';
  }, 'Save interview');
}

function pipeline() {
  const active = state.candidates.filter(candidate => !['Hired', 'Closed'].includes(candidate.stage));
  const metrics = [
    ['Open roles', state.jobs.filter(job => job.status === 'Open').length],
    ['Active candidates', active.length],
    ['In interview', active.filter(candidate => interviewStages.has(candidate.stage)).length],
    ['Hired', state.candidates.filter(candidate => candidate.stage === 'Hired').length]
  ];
  const candidatesView = el('div', { className: 'rows', id: 'pipeline-candidates', 'aria-label': 'Filtered candidates' });
  const filter = select('Filter by role', 'filter', [['', 'All roles'], ...state.jobs.map(job => [job.id, job.title])], pipelineFilters.job);
  const jobControl = filter.querySelector('select');
  const stageFilter = select('Filter by stage', 'stage-filter', [['', 'All stages'], ...state.stages.map(stage => [stage, stage])], pipelineFilters.stage);
  const stageControl = stageFilter.querySelector('select');
  function drawCandidates() {
    const search = pipelineFilters.text.toLowerCase().trim();
    const candidates = state.candidates.filter(candidate =>
      (!pipelineFilters.job || String(candidate.job_id) === pipelineFilters.job) &&
      (!pipelineFilters.stage || candidate.stage === pipelineFilters.stage) &&
      [candidate.name, candidate.email, candidate.title].some(value => value.toLowerCase().includes(search))
    );
    candidatesView.replaceChildren(...(candidates.length ? candidates.map(candidate => el('article', { className: 'row' },
      el('div', {}, el('h3', {}, candidate.name), el('p', {}, candidate.title + ' · ' + candidate.source)),
      el('div', { className: 'action-row' }, pill(candidate.stage), button('Open record', () => candidateDetails(candidate)))
    )) : [empty('No candidates match these filters.')]));
  }
  const search = el('input', {
    type: 'search', placeholder: 'Search candidates', 'aria-label': 'Search candidates', value: pipelineFilters.text,
    oninput: event => { pipelineFilters.text = event.target.value; drawCandidates(); }
  });
  jobControl.addEventListener('change', () => {
    pipelineFilters.job = jobControl.value;
    drawCandidates();
  });
  stageControl.addEventListener('change', () => {
    pipelineFilters.stage = stageControl.value;
    drawCandidates();
  });
  const counts = new Map();
  for (const candidate of state.candidates) {
    const key = candidate.job_id + '/' + candidate.stage;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const header = el('thead', {}, el('tr', {}, ['Job title', 'Positions', 'Lead', ...state.stages].map(label => el('th', { scope: 'col' }, label))));
  const body = el('tbody', {}, state.jobs.map(job => el('tr', {},
    el('th', { scope: 'row' }, job.title), el('td', {}, String(job.positions)), el('td', {}, job.lead || '—'),
    ...state.stages.map(stage => {
      const count = counts.get(job.id + '/' + stage) ?? 0;
      return el('td', {}, count ? el('button', {
        type: 'button', className: 'stage-count', 'aria-label': job.title + ': ' + count + ' in ' + stage,
        onclick() {
          jobControl.value = pipelineFilters.job = String(job.id);
          stageControl.value = pipelineFilters.stage = stage;
          search.value = pipelineFilters.text = '';
          drawCandidates();
          candidatesView.scrollIntoView({ block: 'nearest' });
        }
      }, String(count)) : '0');
    })
  )));
  drawCandidates();
  return [
    el('div', { className: 'metrics' }, metrics.map(([name, value]) => el('article', { className: 'metric' }, el('p', {}, name), el('strong', {}, String(value))))),
    el('div', { className: 'section-bar' }, el('h2', {}, 'Hiring stages'), button('+ Create role', addRole)),
    el('div', { className: 'pipeline-scroll', tabIndex: 0, role: 'region', 'aria-label': 'Hiring stages by role' },
      el('table', { className: 'pipeline-table' }, header, body)),
    el('div', { className: 'section-bar candidate-bar' }, el('h2', {}, 'Candidates'), el('div', { className: 'filters' }, search, filter, stageFilter)),
    candidatesView
  ];
}

function roles() {
  return [
    el('div', { className: 'section-bar' }, el('h2', {}, 'Role inventory'), button('+ Create role', addRole)),
    el('div', { className: 'rows' }, state.jobs.map(job => el('article', { className: 'row' },
      el('div', {}, el('h3', {}, job.title), el('p', {}, job.team + ' · ' + job.location + ' · ' + job.positions + ' open position' + (job.positions === 1 ? '' : 's')),
        job.lead ? el('p', {}, 'Lead: ' + job.lead) : null),
      el('div', { className: 'action-row' }, pill(job.status, job.status === 'Open' ? 'green' : ''),
        button(job.status === 'Open' ? 'Close role' : 'Reopen role', () => mutate('/api/jobs/' + job.id,
          { status: job.status === 'Open' ? 'Closed' : 'Open' }, 'Role updated.')))
    )))
  ];
}

function automations() {
  return [el('div', { className: 'rows' }, state.workflows.map(workflow => el('article', { className: 'row' },
    el('div', {},
      el('h3', {}, workflow.name),
      el('p', {}, workflow.trigger + ' → ' + workflow.action),
      pill(workflow.tool)
    ),
    button(workflow.enabled ? 'Enabled' : 'Disabled', () => mutate('/api/workflows/' + workflow.id,
      { enabled: !workflow.enabled }, 'Workflow updated.'), workflow.enabled ? 'toggle enabled' : 'toggle')
  )))];
}

function queue() {
  if (!state.outbox.length) return [empty('Tasks and drafts will appear here as workflows run.')];
  return [el('div', { className: 'rows' }, state.outbox.map(item => el('article', { className: 'row queue-item' },
    el('div', {}, pill(item.kind, item.kind === 'Task' ? 'green' : ''), el('h3', {}, item.title), el('p', {}, item.name), el('p', { className: 'queue-body' }, item.body)),
    item.done ? pill('Completed', 'green') : button('Mark reviewed', () => mutate('/api/queue/' + item.id, {}, 'Item reviewed.'))
  )))];
}

function staff() {
  function addStaff() {
    editor('Create staff account', [
      input('Work email', 'email', { type: 'email', maxLength: 254, autocomplete: 'off' }),
      select('Account role', 'role', Object.entries(roleNames), 'recruiter'),
      input('Initial password', 'password', { type: 'password', minLength: 12, maxLength: 128, autocomplete: 'new-password' })
    ], async values => {
      await fetchState('/api/staff', values);
      return 'Staff account created.';
    }, 'Create account');
  }
  return [el('div', { className: 'section-bar' }, el('h2', {}, 'Workspace accounts'), button('+ Create account', addStaff)),
    el('div', { className: 'rows' }, state.staff.map(user => el('article', { className: 'row' },
      el('h3', {}, user.email), pill(roleNames[user.role])
    )))];
}

function interviews() {
  const candidates = new Map(state.candidates.map(candidate => [candidate.id, candidate]));
  if (!state.interviews.length) return [empty('No interviews are assigned to you.')];
  return [el('div', { className: 'rows' }, state.interviews.map(interview => {
    const candidate = candidates.get(interview.candidate_id);
    return el('article', { className: 'row' },
      el('div', {}, el('h3', {}, candidate.name), el('p', {}, candidate.title + ' · ' + interview.round),
        el('p', {}, interviewTime(interview)), interview.feedback ? el('p', {}, interview.feedback) : null),
      button(interview.feedback ? 'Edit feedback' : 'Record feedback', () => feedbackEditor(candidate, interview)));
  }))];
}

const views = { pipeline, roles, automations, queue, staff, interviews };
function render() {
  if (!state) return;
  const path = location.hash.slice(1);
  const isInterviewer = state.user.role === 'interviewer';
  const allowed = isInterviewer ? ['interviews'] : ['pipeline', 'roles', 'automations', 'queue'];
  if (state.user.role === 'admin') allowed.push('staff');
  const page = allowed.includes(path) ? path : allowed[0];
  document.querySelector('#workspace-account').textContent = roleNames[state.user.role] + ' · ' + state.user.email;
  document.querySelector('#add-candidate').hidden = isInterviewer;
  document.querySelector('.brand').href = '#' + allowed[0];
  document.querySelectorAll('[data-tab]').forEach(link => {
    link.hidden = !allowed.includes(link.dataset.tab);
    if (link.dataset.tab === page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  const [title, copy] = titles[page];
  content.replaceChildren(el('div', { className: 'page-head' }, el('h1', {}, title), el('p', {}, copy)), ...views[page]());
}

const addCandidateButton = document.querySelector('#add-candidate');
addCandidateButton.addEventListener('click', addCandidate);
window.addEventListener('hashchange', render);
document.querySelector('#change-password').addEventListener('click', () => {
  editor('Change password', [
    input('Current password', 'currentPassword', { type: 'password', autocomplete: 'current-password', maxLength: 128 }),
    input('New password', 'password', { type: 'password', autocomplete: 'new-password', minLength: 12, maxLength: 128 })
  ], async values => {
    await fetchState('/api/password', values);
    return 'Password changed.';
  });
});
loginForm.addEventListener('submit', async event => {
  event.preventDefault();
  const button = document.querySelector('#login-button');
  button.disabled = true;
  loginError.hidden = true;
  try {
    await request(configuring ? '/api/setup' : '/api/login', Object.fromEntries(new FormData(loginForm)));
    loginForm.reset();
    await showWorkspace();
  } catch (error) {
    if (error.status === 409) showLogin(false);
    loginError.textContent = error.message;
    loginError.hidden = false;
  } finally {
    button.disabled = false;
  }
});
signOut.addEventListener('click', async () => {
  try {
    await request('/api/logout', {});
    if (dialog.open) dialog.close();
    showLogin(false);
  } catch (error) {
    notify(error.message);
  }
});
try {
  const session = await request('/api/session');
  if (session.user) await showWorkspace();
  else showLogin(!session.configured);
} catch (error) {
  showLogin(false);
  loginError.textContent = error.message;
  loginError.hidden = false;
}
