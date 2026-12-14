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
    assert.equal(store.updateCandidate(candidate.id, { action: 'schedule', time }).stage, 'Interview');
    store.updateCandidate(candidate.id, { action: 'schedule', time });
    store.updateCandidate(candidate.id, { action: 'move', stage: 'Offer' });
    assert.equal(store.updateCandidate(candidate.id, { action: 'accept' }).stage, 'Hired');
    assert.throws(() => store.updateCandidate(candidate.id, { action: 'accept' }), /Move the candidate/);
    const snapshot = store.snapshot();
    assert.equal(snapshot.candidates.length, 1);
    assert.equal(snapshot.outbox.length, 6);
    assert.equal(snapshot.activity.filter(item => item.message === 'Interview confirmation ran').length, 1);
  } finally {
    store.close();
  }
});

test('the local HTTP server serves the UI and rejects invalid API changes', async () => {
  const store = openWorkbench(':memory:');
  const server = createWorkbenchServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  try {
    const page = await fetch(origin);
    assert.match(await page.text(), /Hiring Workbench/);
    const state = await fetch(origin + '/api/state');
    assert.equal((await state.json()).workflows.length, 5);
    const response = await fetch(origin + '/api/jobs', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"title":""}'
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Role title/);
  } finally {
    await new Promise(resolve => server.close(resolve));
    store.close();
  }
});
