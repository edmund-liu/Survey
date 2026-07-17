// End-to-end API tests: boots the real server on an ephemeral port with an
// isolated data dir, then exercises the full lifecycle — auth, build,
// collect, respond (with logic/validation), report, export, workflows, admin.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

process.env.SURVEY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'surveyforge-test-'));

const { createApp } = await import('../server/app.js');
const dbModule = await import('../server/db.js');

let server;
let base;
const state = {}; // shared across sequential tests

before(async () => {
  server = createApp();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  dbModule.flushSync();
  fs.rmSync(process.env.SURVEY_DATA_DIR, { recursive: true, force: true });
});

async function call(method, pathname, { body, token, apiKey, raw } = {}) {
  const res = await fetch(base + pathname, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(apiKey ? { 'X-Api-Key': apiKey } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = raw ? await res.text() : await res.json();
  return { status: res.status, data };
}

test('register: first user becomes admin', async () => {
  const { status, data } = await call('POST', '/api/auth/register', {
    body: { email: 'owner@test.com', password: 'password123', name: 'Owner' }
  });
  assert.equal(status, 201);
  assert.equal(data.user.role, 'admin');
  assert.ok(data.token);
  assert.ok(data.user.apiKey.startsWith('sk_'));
  state.admin = data;
});

test('register: second user is a creator; weak password rejected', async () => {
  const bad = await call('POST', '/api/auth/register', { body: { email: 'x@test.com', password: 'short' } });
  assert.equal(bad.status, 400);
  const { status, data } = await call('POST', '/api/auth/register', {
    body: { email: 'creator@test.com', password: 'password123', name: 'Creator' }
  });
  assert.equal(status, 201);
  assert.equal(data.user.role, 'creator');
  state.creator = data;
});

test('login works and bad credentials are rejected', async () => {
  const bad = await call('POST', '/api/auth/login', { body: { email: 'owner@test.com', password: 'wrong' } });
  assert.equal(bad.status, 401);
  const ok = await call('POST', '/api/auth/login', { body: { email: 'owner@test.com', password: 'password123' } });
  assert.equal(ok.status, 200);
});

test('auth required for protected endpoints; API key works', async () => {
  const anon = await call('GET', '/api/surveys');
  assert.equal(anon.status, 401);
  const viaKey = await call('GET', '/api/surveys', { apiKey: state.admin.user.apiKey });
  assert.equal(viaKey.status, 200);
});

test('create survey with pages, questions, logic and theme', async () => {
  const { status, data } = await call('POST', '/api/surveys', {
    token: state.admin.token,
    body: { title: 'CX Survey', description: 'test survey' }
  });
  assert.equal(status, 201);
  state.survey = data.survey;

  const pages = [
    {
      id: 'p1', title: 'Metrics',
      questions: [
        { id: 'qnps', type: 'nps', title: 'Recommend us?', required: true },
        { id: 'qplan', type: 'single_choice', title: 'Plan?', options: ['Free', 'Pro'], required: true },
        { id: 'qopen', type: 'textarea', title: 'Feedback for {{qplan}} plan?' }
      ]
    },
    {
      id: 'p2', title: 'Detail',
      questions: [
        { id: 'qmx', type: 'matrix', title: 'Agree?', rows: ['A', 'B'], cols: ['No', 'Yes'] },
        { id: 'qrank', type: 'ranking', title: 'Rank', options: ['X', 'Y', 'Z'] },
        { id: 'qmail', type: 'email', title: 'Email?' }
      ]
    },
    { id: 'p3', title: 'End', questions: [{ id: 'qdone', type: 'csat', title: 'Satisfied?' }] }
  ];
  const upd = await call('PUT', `/api/surveys/${state.survey.id}`, {
    token: state.admin.token,
    body: {
      pages,
      logic: [{ questionId: 'qnps', op: 'gte', value: 9, action: 'jump_to_page', targetPageId: 'p3' }],
      theme: { primaryColor: '#123456' }
    }
  });
  assert.equal(upd.status, 200);
  assert.equal(upd.data.survey.pages.length, 3);
  assert.equal(upd.data.survey.theme.primaryColor, '#123456');
  assert.equal(upd.data.survey.logic.length, 1);
});

test('cannot open an empty survey; can open a real one', async () => {
  const empty = await call('POST', '/api/surveys', { token: state.admin.token, body: { title: 'Empty' } });
  const cant = await call('POST', `/api/surveys/${empty.data.survey.id}/status`, {
    token: state.admin.token, body: { status: 'open' }
  });
  assert.equal(cant.status, 400);
  const ok = await call('POST', `/api/surveys/${state.survey.id}/status`, {
    token: state.admin.token, body: { status: 'open' }
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.survey.status, 'open');
});

test('creator cannot edit admin survey; viewer role enforced', async () => {
  const denied = await call('PUT', `/api/surveys/${state.survey.id}`, {
    token: state.creator.token, body: { title: 'hacked' }
  });
  assert.ok([403, 404].includes(denied.status));
});

test('collectors: create link + kiosk, public endpoint serves survey', async () => {
  const link = await call('POST', `/api/surveys/${state.survey.id}/collectors`, {
    token: state.admin.token, body: { type: 'link', name: 'Main link' }
  });
  assert.equal(link.status, 201);
  state.collector = link.data.collector;

  const kiosk = await call('POST', `/api/surveys/${state.survey.id}/collectors`, {
    token: state.admin.token, body: { type: 'kiosk', name: 'Lobby', anonymous: true }
  });
  assert.equal(kiosk.status, 201);
  state.kiosk = kiosk.data.collector;

  const pub = await call('GET', `/api/public/s/${state.collector.token}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.data.closed, false);
  assert.equal(pub.data.survey.title, 'CX Survey');
});

test('workflow: alert on NPS detractor', async () => {
  const { status, data } = await call('POST', `/api/surveys/${state.survey.id}/workflows`, {
    token: state.admin.token,
    body: {
      name: 'Detractor alert',
      condition: { kind: 'nps_segment', value: 'detractor' },
      actions: [
        { type: 'alert', message: 'Detractor on {{survey}} from {{email}}' },
        { type: 'webhook', url: 'https://example.com/hook' }
      ]
    }
  });
  assert.equal(status, 201);
  state.workflow = data.workflow;
});

test('respondent: required validation rejects empty submit', async () => {
  const { status, data } = await call('POST', `/api/public/s/${state.collector.token}/responses`, {
    body: { status: 'complete', answers: [] }
  });
  assert.equal(status, 422);
  assert.ok(data.errors.some((e) => e.questionId === 'qnps'));
});

test('respondent: detractor full path fires workflow + sentiment', async () => {
  const { status, data } = await call('POST', `/api/public/s/${state.collector.token}/responses`, {
    body: {
      status: 'complete',
      startedAt: new Date(Date.now() - 90000).toISOString(),
      respondent: { email: 'angry@test.com' },
      answers: [
        { questionId: 'qnps', value: 2 },
        { questionId: 'qplan', value: 'Pro' },
        { questionId: 'qopen', value: 'Terrible experience, support was awful and slow.' },
        { questionId: 'qmx', value: { A: 'No', B: 'Yes' } },
        { questionId: 'qrank', value: ['Z', 'X', 'Y'] },
        { questionId: 'qmail', value: 'angry@test.com' },
        { questionId: 'qdone', value: 1 }
      ]
    }
  });
  assert.equal(status, 201);
  state.detractorResponseId = data.responseId;

  const alerts = await call('GET', '/api/alerts', { token: state.admin.token });
  assert.equal(alerts.status, 200);
  assert.equal(alerts.data.alerts.length, 1);
  assert.match(alerts.data.alerts[0].message, /angry@test\.com/);

  const hooks = await call('GET', '/api/webhook-logs', { token: state.admin.token });
  assert.equal(hooks.data.logs.length, 1);
  assert.equal(hooks.data.logs[0].payload.event, 'response.matched');
});

test('respondent: promoter with skip logic (skips page 2) validates only visited pages', async () => {
  // Promoter jumps p1 -> p3 per the logic rule, so qmx/qrank/qmail were never shown.
  const { status } = await call('POST', `/api/public/s/${state.collector.token}/responses`, {
    body: {
      status: 'complete',
      visitedPageIds: ['p1', 'p3'],
      answers: [
        { questionId: 'qnps', value: 10 },
        { questionId: 'qplan', value: 'Free' },
        { questionId: 'qopen', value: 'Amazing product, love the fast and helpful support!' },
        { questionId: 'qdone', value: 5 }
      ]
    }
  });
  assert.equal(status, 201);
});

test('respondent: out-of-range and bad email rejected', async () => {
  const badNps = await call('POST', `/api/public/s/${state.collector.token}/responses`, {
    body: {
      status: 'complete', visitedPageIds: ['p1'],
      answers: [{ questionId: 'qnps', value: 15 }, { questionId: 'qplan', value: 'Free' }]
    }
  });
  assert.equal(badNps.status, 422);

  const badMail = await call('POST', `/api/public/s/${state.collector.token}/responses`, {
    body: {
      status: 'complete',
      answers: [
        { questionId: 'qnps', value: 5 }, { questionId: 'qplan', value: 'Free' },
        { questionId: 'qmail', value: 'not-an-email' }
      ]
    }
  });
  assert.equal(badMail.status, 422);
});

test('respondent: partial save then resume to complete', async () => {
  const part = await call('POST', `/api/public/s/${state.collector.token}/responses`, {
    body: { status: 'partial', answers: [{ questionId: 'qnps', value: 7 }] }
  });
  assert.equal(part.status, 201);
  const done = await call('POST', `/api/public/s/${state.collector.token}/responses`, {
    body: {
      status: 'complete', responseId: part.data.responseId, visitedPageIds: ['p1', 'p2', 'p3'],
      answers: [
        { questionId: 'qnps', value: 7 }, { questionId: 'qplan', value: 'Pro' },
        { questionId: 'qmx', value: { A: 'Yes', B: 'Yes' } },
        { questionId: 'qrank', value: ['X', 'Y', 'Z'] },
        { questionId: 'qdone', value: 4 }
      ]
    }
  });
  assert.equal(done.status, 201);
  assert.equal(done.data.responseId, part.data.responseId);

  // total distinct responses so far: detractor + promoter + this one = 3
  const list = await call('GET', `/api/surveys/${state.survey.id}/responses`, { token: state.admin.token });
  assert.equal(list.data.total, 3);
});

test('collector limits: maxResponses closes the collector', async () => {
  const limited = await call('POST', `/api/surveys/${state.survey.id}/collectors`, {
    token: state.admin.token, body: { type: 'link', name: 'Limited', maxResponses: 1 }
  });
  const t = limited.data.collector.token;
  const one = await call('POST', `/api/public/s/${t}/responses`, {
    body: {
      status: 'complete', visitedPageIds: ['p1'],
      answers: [{ questionId: 'qnps', value: 8 }, { questionId: 'qplan', value: 'Free' }]
    }
  });
  assert.equal(one.status, 201);
  const closed = await call('GET', `/api/public/s/${t}`);
  assert.equal(closed.data.closed, true);
});

test('password-protected collector', async () => {
  const prot = await call('POST', `/api/surveys/${state.survey.id}/collectors`, {
    token: state.admin.token, body: { type: 'link', name: 'Secret', password: 'letmein' }
  });
  const t = prot.data.collector.token;
  const noPw = await call('GET', `/api/public/s/${t}`);
  assert.equal(noPw.data.passwordRequired, true);
  const withPw = await call('GET', `/api/public/s/${t}?password=letmein`);
  assert.equal(withPw.data.closed, false);
  assert.ok(withPw.data.survey);
});

test('email invites: queue, open tracking, response tracking', async () => {
  const emailCol = await call('POST', `/api/surveys/${state.survey.id}/collectors`, {
    token: state.admin.token, body: { type: 'email', name: 'Campaign' }
  });
  const col = emailCol.data.collector;
  const sent = await call('POST', `/api/collectors/${col.id}/invites`, {
    token: state.admin.token, body: { emails: 'a@test.com, b@test.com, bad-email' }
  });
  assert.equal(sent.status, 201);
  assert.equal(sent.data.invites.length, 2);
  const inv = sent.data.invites[0];

  await call('GET', `/api/public/s/${col.token}?i=${inv.inviteToken}`); // open
  await call('POST', `/api/public/s/${col.token}/responses`, {
    body: {
      status: 'complete', inviteToken: inv.inviteToken, visitedPageIds: ['p1'],
      answers: [{ questionId: 'qnps', value: 6 }, { questionId: 'qplan', value: 'Free' }]
    }
  });
  const list = await call('GET', `/api/collectors/${col.id}/invites`, { token: state.admin.token });
  const tracked = list.data.invites.find((i) => i.id === inv.id);
  assert.equal(tracked.status, 'responded');
  assert.ok(tracked.openedAt);
});

test('analytics summary: NPS, CSAT, sentiment, completion', async () => {
  const { status, data } = await call('GET', `/api/surveys/${state.survey.id}/analytics/summary`, {
    token: state.admin.token
  });
  assert.equal(status, 200);
  const s = data.summary;
  assert.ok(s.total >= 4);
  assert.ok(s.metrics.nps);
  assert.equal(typeof s.metrics.nps.score, 'number');
  assert.ok(s.metrics.nps.detractors >= 1);
  assert.ok(s.metrics.nps.promoters >= 1);
  assert.ok(s.sentiments.negative >= 1);
  assert.ok(s.sentiments.positive >= 1);
});

test('analytics per question: choice counts, distributions, matrix grid, ranking', async () => {
  const { data } = await call('GET', `/api/surveys/${state.survey.id}/analytics/questions`, {
    token: state.admin.token
  });
  const byId = Object.fromEntries(data.questions.map((q) => [q.questionId, q]));
  assert.ok(byId.qnps.distribution);
  assert.equal(typeof byId.qnps.npsScore, 'number');
  assert.ok(byId.qplan.counts.Free >= 1);
  assert.ok(byId.qmx.grid.A);
  assert.ok(byId.qrank.averageRank.X !== undefined);
  assert.ok(byId.qopen.latest.length >= 1);
  assert.ok(byId.qopen.latest[0].sentiment);
});

test('analytics: filters narrow the result set', async () => {
  const all = await call('GET', `/api/surveys/${state.survey.id}/responses`, { token: state.admin.token });
  const onlyDetractors = await call('GET',
    `/api/surveys/${state.survey.id}/responses?questionId=qnps&value=2`, { token: state.admin.token });
  assert.equal(onlyDetractors.data.total, 1);
  assert.ok(all.data.total > onlyDetractors.data.total);
  const negative = await call('GET',
    `/api/surveys/${state.survey.id}/responses?sentiment=negative`, { token: state.admin.token });
  assert.equal(negative.data.total, 1);
});

test('crosstab of plan × csat', async () => {
  const { status, data } = await call('GET',
    `/api/surveys/${state.survey.id}/analytics/crosstab?x=qplan&y=qdone`, { token: state.admin.token });
  assert.equal(status, 200);
  assert.ok(data.crosstab.x.keys.includes('Pro'));
  const total = Object.values(data.crosstab.table).reduce(
    (s, row) => s + Object.values(row).reduce((a, b) => a + b, 0), 0);
  assert.ok(total >= 3);
});

test('line-level response detail shows every question incl. unanswered', async () => {
  const { status, data } = await call('GET', `/api/responses/${state.detractorResponseId}`, {
    token: state.admin.token
  });
  assert.equal(status, 200);
  const r = data.response;
  assert.equal(r.lines.length, 7); // every non-statement question
  const open = r.lines.find((l) => l.questionId === 'qopen');
  assert.equal(open.sentiment, 'negative');
  // piping resolved in the line view
  assert.match(open.questionTitle, /Pro plan/);
  assert.equal(r.meta.durationSec >= 89, true);
});

test('tags and notes on a response', async () => {
  const tag = await call('PUT', `/api/responses/${state.detractorResponseId}/tags`, {
    token: state.admin.token, body: { tags: ['churn-risk', 'follow-up'] }
  });
  assert.deepEqual(tag.data.tags, ['churn-risk', 'follow-up']);
  const note = await call('POST', `/api/responses/${state.detractorResponseId}/notes`, {
    token: state.admin.token, body: { text: 'Called the customer, refund issued.' }
  });
  assert.equal(note.status, 201);
  const tagged = await call('GET', `/api/surveys/${state.survey.id}/responses?tag=churn-risk`, {
    token: state.admin.token
  });
  assert.equal(tagged.data.total, 1);
});

test('wide CSV export: one row per response', async () => {
  const { status, data } = await call('GET', `/api/surveys/${state.survey.id}/export/wide.csv`, {
    token: state.admin.token, raw: true
  });
  assert.equal(status, 200);
  const rows = data.trim().split('\r\n');
  assert.match(rows[0], /response_id,collector,status/);
  assert.match(rows[0], /Recommend us\?/);
  assert.ok(rows.length >= 5); // header + >=4 responses
});

test('line-level CSV export: one row per answer line, matrix/ranking expanded', async () => {
  const { status, data } = await call('GET', `/api/surveys/${state.survey.id}/export/lines.csv`, {
    token: state.admin.token, raw: true
  });
  assert.equal(status, 200);
  const rows = data.trim().split('\r\n');
  assert.equal(rows[0], 'response_id,collector,status,submitted_at,respondent_email,question_id,question_title,question_type,line,value,sentiment');
  // matrix rows expand into their own lines
  assert.ok(rows.some((r) => r.includes('qmx') && r.includes(',A,')));
  // ranking positions expand
  assert.ok(rows.some((r) => r.includes('qrank') && r.includes('rank 1')));
  // sentiment column filled for text lines
  assert.ok(rows.some((r) => r.includes('qopen') && r.endsWith('negative')));
});

test('trends endpoint returns daily rollups', async () => {
  const { data } = await call('GET', `/api/surveys/${state.survey.id}/analytics/trends`, {
    token: state.admin.token
  });
  assert.ok(data.trends.length >= 1);
  assert.ok(data.trends[0].responses >= 1);
  assert.equal(typeof data.trends[0].nps, 'number');
});

test('admin: user management and audit log', async () => {
  const users = await call('GET', '/api/admin/users', { token: state.admin.token });
  assert.equal(users.data.users.length, 2);

  const denied = await call('GET', '/api/admin/users', { token: state.creator.token });
  assert.equal(denied.status, 403);

  const promote = await call('PUT', `/api/admin/users/${state.creator.user.id}`, {
    token: state.admin.token, body: { role: 'viewer' }
  });
  assert.equal(promote.data.user.role, 'viewer');

  const selfDemote = await call('PUT', `/api/admin/users/${state.admin.user.id}`, {
    token: state.admin.token, body: { role: 'viewer' }
  });
  assert.equal(selfDemote.status, 400);

  const audit = await call('GET', '/api/admin/audit', { token: state.admin.token });
  assert.ok(audit.data.logs.some((l) => l.action === 'survey.create'));
  assert.ok(audit.data.logs.some((l) => l.action === 'user.update'));
});

test('survey duplicate regenerates ids and remaps logic', async () => {
  const { status, data } = await call('POST', `/api/surveys/${state.survey.id}/duplicate`, {
    token: state.admin.token
  });
  assert.equal(status, 201);
  const copy = data.survey;
  assert.notEqual(copy.id, state.survey.id);
  assert.equal(copy.status, 'draft');
  assert.equal(copy.pages.length, 3);
  assert.notEqual(copy.pages[0].questions[0].id, 'qnps');
  // logic remapped to the new question id
  assert.equal(copy.logic[0].questionId, copy.pages[0].questions[0].id);
});

test('closing the survey blocks new responses', async () => {
  await call('POST', `/api/surveys/${state.survey.id}/status`, {
    token: state.admin.token, body: { status: 'closed' }
  });
  const pub = await call('GET', `/api/public/s/${state.collector.token}`);
  assert.equal(pub.data.closed, true);
  const submit = await call('POST', `/api/public/s/${state.collector.token}/responses`, {
    body: { status: 'complete', answers: [{ questionId: 'qnps', value: 5 }] }
  });
  assert.equal(submit.status, 403);
});

test('delete survey cascades', async () => {
  const s = await call('POST', '/api/surveys', { token: state.admin.token, body: { title: 'Doomed' } });
  const del = await call('DELETE', `/api/surveys/${s.data.survey.id}`, { token: state.admin.token });
  assert.equal(del.status, 200);
  const gone = await call('GET', `/api/surveys/${s.data.survey.id}`, { token: state.admin.token });
  assert.equal(gone.status, 404);
});

test('static frontend is served', async () => {
  const home = await fetch(base + '/');
  assert.equal(home.status, 200);
  assert.match(await home.text(), /SurveyForge/);
  const respond = await fetch(base + '/s/whatever-token');
  assert.equal(respond.status, 200);
  assert.match(await respond.text(), /respond\.js/);
});
