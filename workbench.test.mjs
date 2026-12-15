import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createWorkbenchServer } from './server.mjs';
import { openWorkbench } from './workbench.mjs';
import { createMicrosoftCalendar } from './calendar.mjs';

test('candidate events run enabled workflows and preserve one record per application', () => {
  const store = openWorkbench(':memory:');
  try {
    store.addJob({ title: 'Engineer', team: 'Engineering', location: 'Remote' });
    store.setWorkflow('screen', true);
    const form = { name: 'Test Candidate', email: 'test@example.test', jobId: 1 };
    const candidate = store.addCandidate(form);
    assert.equal(candidate.stage, 'Screening');
    assert.throws(() => store.addCandidate(form), /already applied/);
    const time = new Date(Date.now() + 86400000).toISOString();
    const round = 'Technical Round 2';
    assert.equal(store.updateCandidate(candidate.id, { action: 'schedule', time, round }).stage, round);
    store.updateCandidate(candidate.id, { action: 'schedule', time, round });
    const interview = store.snapshot().interviews[0];
    store.updateCandidate(candidate.id, { action: 'feedback', interviewId: interview.id, feedback: 'Completed coding exercise.' });
    store.updateCandidate(candidate.id, { action: 'move', stage: 'Offer Negotiation TA' });
    assert.equal(store.updateCandidate(candidate.id, { action: 'draft-offer', terms: 'Approved offer terms.' }).stage, 'Offer Negotiation TA');
    assert.equal(store.updateCandidate(candidate.id, { action: 'offer' }).stage, 'Offered');
    assert.equal(store.updateCandidate(candidate.id, { action: 'accept' }).stage, 'Joining Kit Pending');
    assert.throws(() => store.updateCandidate(candidate.id, { action: 'accept' }), /Record an offer/);
    assert.throws(() => store.updateCandidate(candidate.id, { action: 'join' }), /Yet to Join/);
    assert.equal(store.updateCandidate(candidate.id, { action: 'kit' }).stage, 'Yet to Join');
    assert.equal(store.updateCandidate(candidate.id, { action: 'join' }).stage, 'Hired');
    const snapshot = store.snapshot();
    assert.equal(snapshot.candidates.length, 1);
    assert.equal(snapshot.outbox.length, 7);
    assert.equal(snapshot.activity.filter(item => item.message === 'Interview confirmation ran').length, 1);
    assert.equal(snapshot.interviews[0].feedback, 'Completed coding exercise.');
    assert.ok(snapshot.offers[0].accepted_at);
  } finally {
    store.close();
  }
});

test('local setup protects candidate data and mutating routes, and logout revokes access', async () => {
  const store = openWorkbench(':memory:');
  const server = createWorkbenchServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  try {
    const page = await fetch(origin);
    assert.match(await page.text(), /Hiring Workbench/);
    const path = pathname => origin + '/api/' + pathname;
    const post = (route, fields, cookie) => fetch(path(route), {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(fields)
    });
    assert.equal((await fetch(path('state'))).status, 401);
    assert.equal((await post('jobs', {})).status, 401);
    const credentials = { email: 'recruiter@example.test', password: 'fictional-password' };
    const setup = await post('setup', credentials);
    assert.equal(setup.status, 200);
    const cookie = setup.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly; SameSite=Strict/);
    const token = cookie.split(';')[0];
    assert.equal((await post('setup', credentials)).status, 409);
    assert.equal((await post('login', { ...credentials, password: 'different-password' })).status, 401);
    const state = await fetch(path('state'), { headers: { Cookie: token } });
    assert.equal((await state.json()).workflows.length, 5);
    const response = await post('jobs', { title: '' }, token);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Role title/);
    assert.equal((await post('logout', {}, token)).status, 200);
    assert.equal((await fetch(path('state'), { headers: { Cookie: token } })).status, 401);
  } finally {
    await new Promise(resolve => server.close(resolve));
    store.close();
  }
});

test('staff access stays scoped and calendar sends retry or reschedule without creating a second event', async () => {
  const store = openWorkbench(':memory:');
  const requests = [];
  let failFirst = true;
  const calendar = createMicrosoftCalendar({
    GRAPH_TENANT_ID: 'test-tenant', GRAPH_CLIENT_ID: 'test-app',
    GRAPH_CLIENT_SECRET: 'test-credential', GRAPH_ORGANIZER: 'calendar@example.com'
  }, async (url, options) => {
    if (url.startsWith('https://login.microsoftonline.com/')) {
      return Response.json({ access_token: 'simulated-access-token', expires_in: 3600 });
    }
    requests.push({ url, method: options.method, body: JSON.parse(options.body) });
    if (failFirst) {
      failFirst = false;
      return Response.json({}, { status: 503 });
    }
    return Response.json({ id: 'calendar-event-id' }, { status: options.method === 'POST' ? 201 : 200 });
  });
  const server = createWorkbenchServer(store, { calendar });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port + '/api/';
  const post = (path, body, cookie) => fetch(origin + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body)
  });
  const password = 'onboard-test-password';
  const token = response => response.headers.get('set-cookie').split(';')[0];
  try {
    const admin = token(await post('setup', { email: 'admin@example.com', password }));
    const createUser = async (email, role) => {
      const result = await post('staff', { email, password, role }, admin);
      assert.equal(result.status, 200);
      const { staff } = await result.json();
      return staff.find(item => item.email === email).id;
    };
    const interviewerId = await createUser('interviewer@example.com', 'interviewer');
    await createUser('recruiter@example.com', 'recruiter');
    const interviewer = token(await post('login', { email: 'interviewer@example.com', password }));
    const recruiter = token(await post('login', { email: 'recruiter@example.com', password }));
    assert.equal((await post('staff', { email: 'other@example.com', password, role: 'admin' }, recruiter)).status, 403);
    assert.equal((await post('jobs', {}, interviewer)).status, 403);

    store.addJob({ title: 'Engineer', team: 'Engineering', location: 'Remote' });
    const first = store.addCandidate({ name: 'Assigned applicant', email: 'assigned@example.com', jobId: 1 });
    const second = store.addCandidate({ name: 'Unassigned applicant', email: 'other@example.com', jobId: 1 });
    const time = new Date(Date.now() + 86_400_000).toISOString();
    store.updateCandidate(second.id, { action: 'schedule', time });
    const schedule = { action: 'schedule', time, interviewerId, duration: 45, location: 'Room 2' };
    const result = await post('candidates/' + first.id, schedule, recruiter);
    assert.equal(result.status, 200);
    const { interviews } = await result.json();
    const assigned = interviews.find(item => item.candidate_id === first.id);
    const unassigned = interviews.find(item => item.candidate_id === second.id);

    const view = await fetch(origin + 'state', { headers: { Cookie: interviewer } });
    const calendarView = await view.json();
    assert.deepEqual(calendarView.candidates.map(item => item.name), ['Assigned applicant']);
    assert.equal(calendarView.candidates[0].email, undefined);
    assert.equal(calendarView.offers, undefined);
    const feedback = { action: 'feedback', feedback: 'Interview completed.' };
    assert.equal((await post('candidates/' + second.id, { ...feedback, interviewId: unassigned.id }, interviewer)).status, 400);
    assert.equal((await post('candidates/' + first.id, { ...feedback, interviewId: assigned.id }, interviewer)).status, 200);

    const route = 'interviews/' + assigned.id + '/invite';
    assert.equal((await post(route, {}, interviewer)).status, 403);
    assert.equal((await post(route, {}, recruiter)).status, 502);
    assert.equal(store.snapshot().interviews.find(item => item.id === assigned.id).invite_status, 'failed');
    assert.equal((await post(route, {}, recruiter)).status, 200);
    assert.equal((await post(route, {}, recruiter)).status, 200);
    assert.equal(requests.length, 2);
    assert.ok(requests[0].body.transactionId);
    assert.equal(requests[0].body.transactionId, requests[1].body.transactionId);
    assert.deepEqual(requests[1].body.attendees.map(item => item.emailAddress.address), ['assigned@example.com', 'interviewer@example.com']);
    assert.equal(requests[1].body.start.timeZone, 'UTC');
    assert.equal(new Date(requests[1].body.end.dateTime + 'Z') - new Date(time), 45 * 60_000);

    const nextTime = new Date(Date.now() + 172_800_000).toISOString();
    assert.equal((await post('candidates/' + first.id, { ...schedule, time: nextTime }, recruiter)).status, 200);
    assert.equal((await post(route, {}, recruiter)).status, 200);
    assert.equal(requests[2].method, 'PATCH');
    assert.ok(requests[2].url.endsWith('/calendar-event-id'));
    assert.equal(store.snapshot().interviews.find(item => item.id === assigned.id).invite_status, 'sent');
  } finally {
    await new Promise(resolve => server.close(resolve));
    store.close();
  }
});
