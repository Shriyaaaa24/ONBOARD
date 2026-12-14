import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createWorkbenchServer } from './server.mjs';
import { openWorkbench } from './workbench.mjs';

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
