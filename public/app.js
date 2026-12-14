const content = document.querySelector('#content');
const notice = document.querySelector('#notice');
const dialog = document.querySelector('#editor');
const fields = document.querySelector('#editor-fields');
const form = document.querySelector('#editor-form');
const save = document.querySelector('#save');
const formError = document.querySelector('#form-error');
const pipelineFilters = { text: '', job: '' };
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
  pipeline: ['Candidate pipeline', 'Track every candidate from application to offer acceptance.'],
  roles: ['Open roles', 'Manage the roles your team is hiring for.'],
  automations: ['Automations', 'Control what happens when a hiring event occurs.'],
  queue: ['Review queue', 'Work through generated tasks and candidate message drafts.']
};

async function fetchState(path = '/api/state', body) {
  const response = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  state = result;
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
  editor('Create role', [input('Role title', 'title'), input('Team', 'team'), input('Location', 'location')], async values => {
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
  if (candidate.stage !== 'Hired') {
    controls.push(select('Stage', 'stage', state.stages.filter(value => value !== 'Hired').map(value => [value, value]), candidate.stage));
  }
  const actions = el('div', { className: 'action-row' });
  if (['Applied', 'Screening', 'Interview'].includes(candidate.stage)) {
    actions.append(button(candidate.interview_at ? 'Reschedule' : 'Schedule interview', () => schedule(candidate)));
  }
  if (candidate.stage === 'Offer') {
    actions.append(button('Record offer acceptance', () => editor('Record offer acceptance', [
      el('p', {}, 'Record acceptance for ' + candidate.name + ' and start the enabled onboarding workflow.')
    ], async () => {
      await fetchState('/api/candidates/' + candidate.id, { action: 'accept' });
      return 'Offer acceptance recorded.';
    }, 'Record acceptance')));
  }
  if (actions.childElementCount) controls.push(actions);
  controls.push(el('h3', {}, 'Activity'), el('ul', { className: 'activity' }, history.map(item => el('li', {}, item.message))));
  editor(candidate.name, controls, candidate.stage === 'Hired' ? null : async values => {
    await fetchState('/api/candidates/' + candidate.id, { action: 'move', stage: values.stage });
    return 'Candidate updated.';
  }, 'Save stage');
}

function schedule(candidate) {
  editor('Schedule interview', [el('p', { className: 'detail-note' }, candidate.name + ' · ' + candidate.title),
    input('Date and time (your local time)', 'time', { type: 'datetime-local' })
  ], async values => {
    await fetchState('/api/candidates/' + candidate.id, { action: 'schedule', time: new Date(values.time).toISOString() });
    return 'Interview saved.';
  }, 'Save interview');
}

function pipeline() {
  const active = state.candidates.filter(candidate => !['Hired', 'Closed'].includes(candidate.stage));
  const metrics = [
    ['Open roles', state.jobs.filter(job => job.status === 'Open').length],
    ['Active candidates', active.length],
    ['In interview', active.filter(candidate => candidate.stage === 'Interview').length],
    ['Offers accepted', state.candidates.filter(candidate => candidate.stage === 'Hired').length]
  ];
  const board = el('div', { className: 'board', 'aria-label': 'Candidate stages' });
  function drawBoard() {
    const search = pipelineFilters.text.toLowerCase().trim();
    const candidates = state.candidates.filter(candidate =>
      (!pipelineFilters.job || String(candidate.job_id) === pipelineFilters.job) &&
      [candidate.name, candidate.email, candidate.title].some(value => value.toLowerCase().includes(search))
    );
    board.replaceChildren(...state.stages.map((stage, index) => {
      const matches = candidates.filter(candidate => candidate.stage === stage);
      return el('section', { className: 'lane lane-' + index },
        el('h2', {}, el('span', { className: 'lane-dot' }), stage, el('span', { className: 'lane-count' }, String(matches.length))),
        matches.length ? matches.map(candidate => el('button', {
          className: 'candidate', type: 'button', onclick: () => candidateDetails(candidate)
        },
        el('span', { className: 'initials', 'aria-hidden': 'true' }, candidate.name.split(/\s+/).slice(0, 2).map(word => word[0]).join('')),
        el('strong', {}, candidate.name), el('span', { className: 'role-name' }, candidate.title),
        pill(candidate.source), candidate.interview_at ? el('small', {}, new Date(candidate.interview_at).toLocaleDateString()) : null
        )) : empty('No candidates')
      );
    }));
  }
  const search = el('input', {
    type: 'search', placeholder: 'Search candidates', 'aria-label': 'Search candidates', value: pipelineFilters.text,
    oninput: event => { pipelineFilters.text = event.target.value; drawBoard(); }
  });
  const filter = select('Filter by role', 'filter', [['', 'All roles'], ...state.jobs.map(job => [job.id, job.title])], pipelineFilters.job);
  filter.querySelector('select').addEventListener('change', event => {
    pipelineFilters.job = event.target.value;
    drawBoard();
  });
  drawBoard();
  return [
    el('div', { className: 'metrics' }, metrics.map(([name, value]) => el('article', { className: 'metric' }, el('p', {}, name), el('strong', {}, String(value))))),
    el('div', { className: 'section-bar' }, el('h2', {}, 'Hiring stages'), el('div', { className: 'filters' }, search, filter)),
    board
  ];
}

function roles() {
  return [
    el('div', { className: 'section-bar' }, el('h2', {}, 'Role inventory'), button('+ Create role', addRole)),
    el('div', { className: 'rows' }, state.jobs.map(job => el('article', { className: 'row' },
      el('div', {}, el('h3', {}, job.title), el('p', {}, job.team + ' · ' + job.location)),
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

const views = { pipeline, roles, automations, queue };
function render() {
  if (!state) return;
  const path = location.hash.slice(1);
  const page = Object.hasOwn(views, path) ? path : 'pipeline';
  document.querySelectorAll('[data-tab]').forEach(link => {
    if (link.dataset.tab === page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  const [title, copy] = titles[page];
  content.replaceChildren(el('div', { className: 'page-head' }, el('h1', {}, title), el('p', {}, copy)), ...views[page]());
}

const addCandidateButton = document.querySelector('#add-candidate');
addCandidateButton.disabled = true;
addCandidateButton.addEventListener('click', addCandidate);
window.addEventListener('hashchange', render);
try {
  await fetchState();
  addCandidateButton.disabled = false;
  render();
} catch (error) {
  content.replaceChildren(empty('Could not load the workspace. ' + error.message));
}
