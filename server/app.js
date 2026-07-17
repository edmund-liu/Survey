// SurveyForge application: REST API + static frontend + public respondent pages.
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as db from './db.js';
import * as auth from './auth.js';
import * as analytics from './analytics.js';
import { runWorkflows } from './workflows.js';
import { Router, sendJson, sendError, sendText, readBody, serveStatic } from './http-utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const QUESTION_TYPES = [
  'single_choice', 'multi_choice', 'dropdown', 'yes_no', 'image_choice',
  'text', 'textarea', 'email', 'number', 'date',
  'rating', 'nps', 'csat', 'ces', 'slider',
  'matrix', 'ranking', 'statement'
];

const router = new Router();

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
function requireAuth(handler, roles = null) {
  return async (req, res, params, ctx) => {
    const user = auth.userForRequest(req);
    if (!user) return sendError(res, 401, 'authentication required');
    if (user.disabled) return sendError(res, 403, 'account disabled');
    if (roles && !roles.includes(user.role)) return sendError(res, 403, 'insufficient role');
    ctx.user = user;
    return handler(req, res, params, ctx);
  };
}

function canEditSurvey(user, survey) {
  return user.role === 'admin' || survey.ownerId === user.id ||
    (survey.collaborators || []).includes(user.id);
}

function getSurveyOr404(res, id, user, { write = false } = {}) {
  const survey = db.byId('surveys', id);
  if (!survey) { sendError(res, 404, 'survey not found'); return null; }
  if (user && user.role !== 'admin' && survey.ownerId !== user.id &&
      !(survey.collaborators || []).includes(user.id) && user.role !== 'viewer') {
    // viewers may read any survey in the workspace; others need ownership
    sendError(res, 403, 'no access to this survey'); return null;
  }
  if (write && user && !canEditSurvey(user, survey)) {
    sendError(res, 403, 'read-only access'); return null;
  }
  return survey;
}

function normalizeQuestion(q) {
  const type = QUESTION_TYPES.includes(q.type) ? q.type : 'text';
  return {
    id: q.id || db.id('q'),
    type,
    title: String(q.title || 'Untitled question').slice(0, 500),
    description: String(q.description || '').slice(0, 1000),
    required: !!q.required,
    options: Array.isArray(q.options) ? q.options.map(String).slice(0, 50) : [],
    rows: Array.isArray(q.rows) ? q.rows.map(String).slice(0, 20) : [],
    cols: Array.isArray(q.cols) ? q.cols.map(String).slice(0, 20) : [],
    scale: Number(q.scale) || 5,
    min: q.min !== undefined ? Number(q.min) : undefined,
    max: q.max !== undefined ? Number(q.max) : undefined,
    allowOther: !!q.allowOther,
    allowComment: !!q.allowComment,
    randomize: !!q.randomize,
    labels: q.labels && typeof q.labels === 'object' ? q.labels : {}
  };
}

function normalizePages(pages) {
  if (!Array.isArray(pages) || !pages.length) {
    return [{ id: db.id('page'), title: 'Page 1', questions: [] }];
  }
  return pages.slice(0, 50).map((p, i) => ({
    id: p.id || db.id('page'),
    title: String(p.title || `Page ${i + 1}`).slice(0, 200),
    description: String(p.description || '').slice(0, 1000),
    questions: Array.isArray(p.questions) ? p.questions.slice(0, 100).map(normalizeQuestion) : []
  }));
}

const DEFAULT_THEME = {
  primaryColor: '#00bf6f',
  backgroundColor: '#f7f7f8',
  textColor: '#1f2430',
  font: 'system-ui',
  logoUrl: '',
  buttonLabel: 'Next',
  submitLabel: 'Submit',
  thankYouMessage: 'Thank you! Your response has been recorded.',
  showProgressBar: true,
  oneQuestionPerPage: false
};

function normalizeLogicRules(rules, survey) {
  if (!Array.isArray(rules)) return [];
  return rules.slice(0, 100).map((r) => ({
    id: r.id || db.id('rule'),
    questionId: String(r.questionId || ''),
    op: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'answered'].includes(r.op) ? r.op : 'eq',
    value: r.value,
    action: ['jump_to_page', 'end_survey', 'disqualify'].includes(r.action) ? r.action : 'jump_to_page',
    targetPageId: r.targetPageId || null
  }));
}

// piping: replace {{questionId}} tokens with the respondent's earlier answer
function pipeText(text, answers) {
  return String(text || '').replace(/\{\{([\w-]+)\}\}/g, (_, qid) => {
    const a = (answers || []).find((x) => x.questionId === qid);
    if (!a || a.value === null || a.value === undefined) return '…';
    return Array.isArray(a.value) ? a.value.join(', ') : String(a.value);
  });
}

// ---------------------------------------------------------------------------
// auth & users
// ---------------------------------------------------------------------------
router.add('POST', '/api/auth/register', async (req, res) => {
  const body = await readBody(req) || {};
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const name = String(body.name || '').trim() || email.split('@')[0];
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return sendError(res, 400, 'valid email required');
  if (password.length < 8) return sendError(res, 400, 'password must be at least 8 characters');
  if (db.findOne('users', (u) => u.email === email)) return sendError(res, 409, 'email already registered');
  const isFirst = db.all('users').length === 0;
  const user = db.insert('users', {
    id: db.id('user'), email, name,
    passwordHash: auth.hashPassword(password),
    role: isFirst ? 'admin' : 'creator', // first user bootstraps the workspace
    apiKey: 'sk_' + db.token(24),
    disabled: false,
    createdAt: db.now()
  });
  const session = auth.createSession(user.id);
  db.audit(user.id, 'user.register', user.id, { email });
  sendJson(res, 201, { token: session.token, user: auth.publicUser(user) });
});

router.add('POST', '/api/auth/login', async (req, res) => {
  const body = await readBody(req) || {};
  const email = String(body.email || '').trim().toLowerCase();
  const user = db.findOne('users', (u) => u.email === email);
  if (!user || !auth.verifyPassword(String(body.password || ''), user.passwordHash)) {
    return sendError(res, 401, 'invalid email or password');
  }
  if (user.disabled) return sendError(res, 403, 'account disabled');
  const session = auth.createSession(user.id);
  db.audit(user.id, 'user.login', user.id, {});
  sendJson(res, 200, { token: session.token, user: auth.publicUser(user) });
});

router.add('POST', '/api/auth/logout', requireAuth(async (req, res) => {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers['authorization'] || '');
  if (m) auth.destroySession(m[1]);
  sendJson(res, 200, { ok: true });
}));

router.add('GET', '/api/auth/me', requireAuth(async (req, res, params, ctx) => {
  sendJson(res, 200, { user: auth.publicUser(ctx.user) });
}));

router.add('POST', '/api/auth/apikey', requireAuth(async (req, res, params, ctx) => {
  const apiKey = 'sk_' + db.token(24);
  db.update('users', ctx.user.id, { apiKey });
  db.audit(ctx.user.id, 'user.apikey_rotate', ctx.user.id, {});
  sendJson(res, 200, { apiKey });
}));

// ---------------------------------------------------------------------------
// surveys
// ---------------------------------------------------------------------------
router.add('GET', '/api/surveys', requireAuth(async (req, res, params, ctx) => {
  const mine = ctx.user.role === 'admin' || ctx.user.role === 'viewer'
    ? db.all('surveys')
    : db.find('surveys', (s) => s.ownerId === ctx.user.id || (s.collaborators || []).includes(ctx.user.id));
  const summaries = mine.map((s) => {
    const responses = db.find('responses', (r) => r.surveyId === s.id);
    return {
      id: s.id, title: s.title, status: s.status, updatedAt: s.updatedAt, createdAt: s.createdAt,
      ownerId: s.ownerId,
      questionCount: analytics.allQuestions(s).length,
      responseCount: responses.length,
      lastResponseAt: responses.reduce((m, r) => (r.meta.submittedAt > m ? r.meta.submittedAt : m), '') || null
    };
  }).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  sendJson(res, 200, { surveys: summaries });
}));

router.add('POST', '/api/surveys', requireAuth(async (req, res, params, ctx) => {
  if (ctx.user.role === 'viewer') return sendError(res, 403, 'viewers cannot create surveys');
  const body = await readBody(req) || {};
  const survey = db.insert('surveys', {
    id: db.id('svy'),
    ownerId: ctx.user.id,
    collaborators: [],
    title: String(body.title || 'Untitled survey').slice(0, 300),
    description: String(body.description || '').slice(0, 2000),
    status: 'draft',
    theme: { ...DEFAULT_THEME, ...(body.theme || {}) },
    pages: normalizePages(body.pages),
    logic: [],
    settings: {
      anonymous: false, allowMultiple: true, showQuestionNumbers: true,
      closeAt: null, responseLimit: null, language: 'en'
    },
    createdAt: db.now(),
    updatedAt: db.now()
  });
  db.audit(ctx.user.id, 'survey.create', survey.id, { title: survey.title });
  sendJson(res, 201, { survey });
}));

router.add('GET', '/api/surveys/:id', requireAuth(async (req, res, params, ctx) => {
  const survey = getSurveyOr404(res, params.id, ctx.user);
  if (!survey) return;
  sendJson(res, 200, { survey });
}));

router.add('PUT', '/api/surveys/:id', requireAuth(async (req, res, params, ctx) => {
  const survey = getSurveyOr404(res, params.id, ctx.user, { write: true });
  if (!survey) return;
  const body = await readBody(req) || {};
  const patch = { updatedAt: db.now() };
  if (body.title !== undefined) patch.title = String(body.title).slice(0, 300);
  if (body.description !== undefined) patch.description = String(body.description).slice(0, 2000);
  if (body.pages !== undefined) patch.pages = normalizePages(body.pages);
  if (body.theme !== undefined) patch.theme = { ...DEFAULT_THEME, ...survey.theme, ...body.theme };
  if (body.logic !== undefined) patch.logic = normalizeLogicRules(body.logic, survey);
  if (body.settings !== undefined) patch.settings = { ...survey.settings, ...body.settings };
  if (body.collaborators !== undefined && Array.isArray(body.collaborators)) {
    patch.collaborators = body.collaborators.filter((uid) => db.byId('users', uid));
  }
  const updated = db.update('surveys', survey.id, patch);
  db.audit(ctx.user.id, 'survey.update', survey.id, {});
  sendJson(res, 200, { survey: updated });
}));

router.add('POST', '/api/surveys/:id/status', requireAuth(async (req, res, params, ctx) => {
  const survey = getSurveyOr404(res, params.id, ctx.user, { write: true });
  if (!survey) return;
  const body = await readBody(req) || {};
  if (!['draft', 'open', 'closed'].includes(body.status)) return sendError(res, 400, 'status must be draft|open|closed');
  if (body.status === 'open' && !analytics.allQuestions(survey).length) {
    return sendError(res, 400, 'cannot open a survey with no questions');
  }
  db.update('surveys', survey.id, { status: body.status, updatedAt: db.now() });
  db.audit(ctx.user.id, 'survey.status', survey.id, { status: body.status });
  sendJson(res, 200, { survey: db.byId('surveys', survey.id) });
}));

router.add('POST', '/api/surveys/:id/duplicate', requireAuth(async (req, res, params, ctx) => {
  const survey = getSurveyOr404(res, params.id, ctx.user);
  if (!survey) return;
  const copy = JSON.parse(JSON.stringify(survey));
  copy.id = db.id('svy');
  copy.title = survey.title + ' (copy)';
  copy.status = 'draft';
  copy.ownerId = ctx.user.id;
  copy.createdAt = db.now();
  copy.updatedAt = db.now();
  // regenerate page/question ids and remap logic targets
  const pageMap = {}; const qMap = {};
  for (const p of copy.pages) {
    const newPid = db.id('page'); pageMap[p.id] = newPid; p.id = newPid;
    for (const q of p.questions) { const nq = db.id('q'); qMap[q.id] = nq; q.id = nq; }
  }
  copy.logic = (copy.logic || []).map((r) => ({
    ...r, id: db.id('rule'),
    questionId: qMap[r.questionId] || r.questionId,
    targetPageId: pageMap[r.targetPageId] || r.targetPageId
  }));
  db.insert('surveys', copy);
  db.audit(ctx.user.id, 'survey.duplicate', copy.id, { from: survey.id });
  sendJson(res, 201, { survey: copy });
}));

router.add('DELETE', '/api/surveys/:id', requireAuth(async (req, res, params, ctx) => {
  const survey = getSurveyOr404(res, params.id, ctx.user, { write: true });
  if (!survey) return;
  db.remove('surveys', (s) => s.id === survey.id);
  db.remove('collectors', (c) => c.surveyId === survey.id);
  db.remove('responses', (r) => r.surveyId === survey.id);
  db.remove('workflows', (w) => w.surveyId === survey.id);
  db.remove('alerts', (a) => a.surveyId === survey.id);
  db.audit(ctx.user.id, 'survey.delete', survey.id, { title: survey.title });
  sendJson(res, 200, { ok: true });
}));

// ---------------------------------------------------------------------------
// collectors & distribution
// ---------------------------------------------------------------------------
router.add('GET', '/api/surveys/:id/collectors', requireAuth(async (req, res, params, ctx) => {
  const survey = getSurveyOr404(res, params.id, ctx.user);
  if (!survey) return;
  const collectors = db.find('collectors', (c) => c.surveyId === survey.id).map((c) => ({
    ...c,
    responseCount: db.find('responses', (r) => r.collectorId === c.id).length
  }));
  sendJson(res, 200, { collectors });
}));

router.add('POST', '/api/surveys/:id/collectors', requireAuth(async (req, res, params, ctx) => {
  const survey = getSurveyOr404(res, params.id, ctx.user, { write: true });
  if (!survey) return;
  const body = await readBody(req) || {};
  const type = ['link', 'email', 'kiosk', 'embed'].includes(body.type) ? body.type : 'link';
  const collector = db.insert('collectors', {
    id: db.id('col'),
    surveyId: survey.id,
    type,
    name: String(body.name || `${type} collector`).slice(0, 200),
    token: db.token(10),
    status: 'open',
    password: body.password ? String(body.password) : null,
    maxResponses: body.maxResponses ? Number(body.maxResponses) : null,
    closeAt: body.closeAt || null,
    anonymous: !!body.anonymous,
    allowMultiple: body.allowMultiple !== false,
    createdAt: db.now()
  });
  db.audit(ctx.user.id, 'collector.create', collector.id, { surveyId: survey.id, type });
  sendJson(res, 201, { collector });
}));

router.add('PUT', '/api/collectors/:id', requireAuth(async (req, res, params, ctx) => {
  const collector = db.byId('collectors', params.id);
  if (!collector) return sendError(res, 404, 'collector not found');
  const survey = getSurveyOr404(res, collector.surveyId, ctx.user, { write: true });
  if (!survey) return;
  const body = await readBody(req) || {};
  const patch = {};
  for (const k of ['name', 'status', 'password', 'maxResponses', 'closeAt', 'anonymous', 'allowMultiple']) {
    if (body[k] !== undefined) patch[k] = body[k];
  }
  if (patch.status && !['open', 'closed'].includes(patch.status)) return sendError(res, 400, 'bad status');
  db.update('collectors', collector.id, patch);
  sendJson(res, 200, { collector: db.byId('collectors', collector.id) });
}));

router.add('DELETE', '/api/collectors/:id', requireAuth(async (req, res, params, ctx) => {
  const collector = db.byId('collectors', params.id);
  if (!collector) return sendError(res, 404, 'collector not found');
  const survey = getSurveyOr404(res, collector.surveyId, ctx.user, { write: true });
  if (!survey) return;
  db.remove('collectors', (c) => c.id === collector.id);
  db.audit(ctx.user.id, 'collector.delete', collector.id, {});
  sendJson(res, 200, { ok: true });
}));

// bulk email invites (simulated outbox with open/response tracking)
router.add('POST', '/api/collectors/:id/invites', requireAuth(async (req, res, params, ctx) => {
  const collector = db.byId('collectors', params.id);
  if (!collector) return sendError(res, 404, 'collector not found');
  const survey = getSurveyOr404(res, collector.surveyId, ctx.user, { write: true });
  if (!survey) return;
  const body = await readBody(req) || {};
  const emails = [...new Set((Array.isArray(body.emails) ? body.emails : String(body.emails || '').split(/[\s,;]+/))
    .map((e) => String(e).trim().toLowerCase())
    .filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)))].slice(0, 1000);
  if (!emails.length) return sendError(res, 400, 'no valid emails provided');
  const created = emails.map((email) => db.insert('invites', {
    id: db.id('inv'),
    collectorId: collector.id,
    surveyId: survey.id,
    email,
    kind: 'invite',
    subject: String(body.subject || `You're invited: ${survey.title}`).slice(0, 300),
    body: String(body.message || '').slice(0, 5000),
    inviteToken: db.token(12),
    status: 'sent',
    sentAt: db.now(),
    openedAt: null,
    respondedAt: null
  }));
  db.audit(ctx.user.id, 'invites.send', collector.id, { count: created.length });
  sendJson(res, 201, { invites: created });
}));

router.add('GET', '/api/collectors/:id/invites', requireAuth(async (req, res, params, ctx) => {
  const collector = db.byId('collectors', params.id);
  if (!collector) return sendError(res, 404, 'collector not found');
  const survey = getSurveyOr404(res, collector.surveyId, ctx.user);
  if (!survey) return;
  sendJson(res, 200, { invites: db.find('invites', (i) => i.collectorId === collector.id) });
}));

// ---------------------------------------------------------------------------
// public respondent API (no auth)
// ---------------------------------------------------------------------------
function findOpenCollector(res, token) {
  const collector = db.findOne('collectors', (c) => c.token === token);
  if (!collector) { sendError(res, 404, 'survey link not found'); return null; }
  const survey = db.byId('surveys', collector.surveyId);
  if (!survey) { sendError(res, 404, 'survey not found'); return null; }
  const closed =
    collector.status !== 'open' ||
    survey.status !== 'open' ||
    (collector.closeAt && new Date(collector.closeAt).getTime() < Date.now()) ||
    (survey.settings.closeAt && new Date(survey.settings.closeAt).getTime() < Date.now()) ||
    (collector.maxResponses && db.find('responses', (r) => r.collectorId === collector.id && r.status === 'complete').length >= collector.maxResponses) ||
    (survey.settings.responseLimit && db.find('responses', (r) => r.surveyId === survey.id && r.status === 'complete').length >= survey.settings.responseLimit);
  return { collector, survey, closed };
}

router.add('GET', '/api/public/s/:token', async (req, res, params, ctx) => {
  const found = findOpenCollector(res, params.token);
  if (!found) return;
  const { collector, survey, closed } = found;
  if (closed) return sendJson(res, 200, { closed: true, title: survey.title, message: 'This survey is closed.' });
  if (collector.password) {
    const given = ctx.url.searchParams.get('password') || req.headers['x-collector-password'] || '';
    if (given !== collector.password) return sendJson(res, 200, { passwordRequired: true, title: survey.title });
  }
  // mark invite opened
  const inviteToken = ctx.url.searchParams.get('i');
  if (inviteToken) {
    const invite = db.findOne('invites', (i) => i.inviteToken === inviteToken);
    if (invite && !invite.openedAt) db.update('invites', invite.id, { openedAt: db.now(), status: 'opened' });
  }
  sendJson(res, 200, {
    closed: false,
    collector: { id: collector.id, type: collector.type, anonymous: collector.anonymous },
    survey: {
      id: survey.id, title: survey.title, description: survey.description,
      theme: survey.theme, pages: survey.pages, logic: survey.logic,
      settings: { showQuestionNumbers: survey.settings.showQuestionNumbers, language: survey.settings.language }
    }
  });
});

function validateAnswers(survey, rawAnswers, visitedPageIds) {
  const qIdx = analytics.questionIndex(survey);
  const answers = [];
  const errors = [];
  const byQ = new Map();
  for (const a of Array.isArray(rawAnswers) ? rawAnswers : []) {
    if (a && a.questionId && qIdx.has(a.questionId)) byQ.set(a.questionId, a);
  }
  const visited = visitedPageIds && visitedPageIds.length ? new Set(visitedPageIds) : null;
  for (const page of survey.pages) {
    if (visited && !visited.has(page.id)) continue; // skipped by logic
    for (const q of page.questions) {
      if (q.type === 'statement') continue;
      const a = byQ.get(q.id);
      const empty = !a || a.value === null || a.value === undefined || a.value === '' ||
        (Array.isArray(a.value) && !a.value.length) ||
        (typeof a.value === 'object' && !Array.isArray(a.value) && a.value !== null && !Object.keys(a.value).length);
      if (empty) {
        if (q.required) errors.push({ questionId: q.id, error: 'required' });
        continue;
      }
      // type checks
      if (q.type === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(a.value))) {
        errors.push({ questionId: q.id, error: 'invalid email' }); continue;
      }
      if (['nps', 'csat', 'ces', 'rating', 'slider', 'number'].includes(q.type)) {
        const n = Number(a.value);
        if (Number.isNaN(n)) { errors.push({ questionId: q.id, error: 'must be a number' }); continue; }
        const [lo, hi] = analytics.scaleRange(qIdx.get(q.id));
        if (lo !== null && (n < lo || n > hi)) { errors.push({ questionId: q.id, error: `must be between ${lo} and ${hi}` }); continue; }
        answers.push({ questionId: q.id, value: n, comment: a.comment ? String(a.comment).slice(0, 2000) : undefined });
        continue;
      }
      answers.push({
        questionId: q.id,
        value: a.value,
        comment: a.comment ? String(a.comment).slice(0, 2000) : undefined
      });
    }
  }
  return { answers, errors };
}

router.add('POST', '/api/public/s/:token/responses', async (req, res, params, ctx) => {
  const found = findOpenCollector(res, params.token);
  if (!found) return;
  const { collector, survey, closed } = found;
  if (closed) return sendError(res, 403, 'survey is closed');
  const body = await readBody(req) || {};
  const status = body.status === 'partial' ? 'partial' : 'complete';
  const { answers, errors } = validateAnswers(survey, body.answers, body.visitedPageIds);
  if (status === 'complete' && errors.length) return sendJson(res, 422, { errors });

  const startedAt = body.startedAt || db.now();
  const submittedAt = db.now();
  const durationSec = Math.max(0, Math.round((new Date(submittedAt) - new Date(startedAt)) / 1000));
  const respondent = collector.anonymous || survey.settings.anonymous
    ? {}
    : { email: body.respondent?.email ? String(body.respondent.email).slice(0, 200) : undefined, name: body.respondent?.name ? String(body.respondent.name).slice(0, 200) : undefined };

  // resume/overwrite a partial response
  let response = body.responseId ? db.findOne('responses', (r) => r.id === body.responseId && r.collectorId === collector.id && r.status === 'partial') : null;
  const meta = {
    startedAt, submittedAt, durationSec,
    userAgent: String(req.headers['user-agent'] || '').slice(0, 300),
    ip: collector.anonymous || survey.settings.anonymous ? null : (req.socket.remoteAddress || null),
    device: /mobile/i.test(req.headers['user-agent'] || '') ? 'mobile' : 'desktop',
    channel: collector.type,
    disqualified: !!body.disqualified
  };
  if (response) {
    db.update('responses', response.id, { answers, status, meta: { ...response.meta, ...meta } });
    response = db.byId('responses', response.id);
  } else {
    response = db.insert('responses', {
      id: db.id('rsp'),
      surveyId: survey.id,
      collectorId: collector.id,
      respondent,
      answers,
      status,
      tags: [],
      sentiment: null,
      notes: [],
      meta
    });
  }
  response.sentiment = analytics.responseSentiment(survey, response);
  db.save();

  if (status === 'complete') {
    // mark invite responded
    const inviteToken = body.inviteToken;
    if (inviteToken) {
      const invite = db.findOne('invites', (i) => i.inviteToken === inviteToken);
      if (invite) db.update('invites', invite.id, { respondedAt: db.now(), status: 'responded' });
    }
    runWorkflows(survey, response);
  }
  sendJson(res, 201, {
    ok: true,
    responseId: response.id,
    status,
    thankYou: survey.theme.thankYouMessage
  });
});

// ---------------------------------------------------------------------------
// responses: inbox, line-level detail, tags, notes
// ---------------------------------------------------------------------------
function parseFilter(url) {
  const q = url.searchParams;
  return {
    collectorId: q.get('collectorId') || undefined,
    status: q.get('status') || undefined,
    sentiment: q.get('sentiment') || undefined,
    tag: q.get('tag') || undefined,
    from: q.get('from') || undefined,
    to: q.get('to') || undefined,
    questionId: q.get('questionId') || undefined,
    value: q.get('value') !== null ? q.get('value') : undefined
  };
}

router.add('GET', '/api/surveys/:id/responses', requireAuth(async (req, res, params, ctx) => {
  const survey = getSurveyOr404(res, params.id, ctx.user);
  if (!survey) return;
  const filter = parseFilter(ctx.url);
  const page = Math.max(1, Number(ctx.url.searchParams.get('page')) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(ctx.url.searchParams.get('pageSize')) || 25));
  let responses = analytics.filterResponses(db.find('responses', (r) => r.surveyId === survey.id), filter)
    .sort((a, b) => (b.meta.submittedAt || '').localeCompare(a.meta.submittedAt || ''));
  const total = responses.length;
  responses = responses.slice((page - 1) * pageSize, page * pageSize);
  const collectors = analytics.collectorsMap(survey.id);
  sendJson(res, 200, {
    total, page, pageSize,
    responses: responses.map((r) => ({
      id: r.id,
      collector: collectors.get(r.collectorId)?.name || r.collectorId,
      status: r.status,
      sentiment: r.sentiment,
      tags: r.tags || [],
      respondent: r.respondent,
      submittedAt: r.meta.submittedAt,
      durationSec: r.meta.durationSec,
      device: r.meta.device,
      channel: r.meta.channel,
      answerCount: (r.answers || []).length
    }))
  });
}));

// Line-level detail: every question with the given answer, plus metadata.
router.add('GET', '/api/responses/:id', requireAuth(async (req, res, params, ctx) => {
  const response = db.byId('responses', params.id);
  if (!response) return sendError(res, 404, 'response not found');
  const survey = getSurveyOr404(res, response.surveyId, ctx.user);
  if (!survey) return;
  const qIdx = analytics.questionIndex(survey);
  const lines = [];
  for (const page of survey.pages) {
    for (const q of page.questions) {
      if (q.type === 'statement') continue;
      const a = (response.answers || []).find((x) => x.questionId === q.id);
      lines.push({
        pageId: page.id, pageTitle: page.title,
        questionId: q.id, questionTitle: pipeText(q.title, response.answers), type: q.type,
        answered: !!a,
        value: a ? a.value : null,
        comment: a?.comment || null,
        sentiment: a && typeof a.value === 'string' ? analytics.scoreSentiment(a.value) : null
      });
    }
  }
  const collector = db.byId('collectors', response.collectorId);
  sendJson(res, 200, {
    response: {
      id: response.id, surveyId: survey.id, surveyTitle: survey.title,
      collector: collector ? { id: collector.id, name: collector.name, type: collector.type } : null,
      status: response.status, respondent: response.respondent,
      tags: response.tags || [], notes: response.notes || [], sentiment: response.sentiment,
      meta: response.meta,
      lines
    }
  });
}));

router.add('DELETE', '/api/responses/:id', requireAuth(async (req, res, params, ctx) => {
  const response = db.byId('responses', params.id);
  if (!response) return sendError(res, 404, 'response not found');
  const survey = getSurveyOr404(res, response.surveyId, ctx.user, { write: true });
  if (!survey) return;
  db.remove('responses', (r) => r.id === response.id);
  db.audit(ctx.user.id, 'response.delete', response.id, { surveyId: survey.id });
  sendJson(res, 200, { ok: true });
}));

router.add('PUT', '/api/responses/:id/tags', requireAuth(async (req, res, params, ctx) => {
  const response = db.byId('responses', params.id);
  if (!response) return sendError(res, 404, 'response not found');
  const survey = getSurveyOr404(res, response.surveyId, ctx.user, { write: true });
  if (!survey) return;
  const body = await readBody(req) || {};
  const tags = [...new Set((Array.isArray(body.tags) ? body.tags : []).map((t) => String(t).trim().slice(0, 50)).filter(Boolean))].slice(0, 20);
  db.update('responses', response.id, { tags });
  sendJson(res, 200, { tags });
}));

router.add('POST', '/api/responses/:id/notes', requireAuth(async (req, res, params, ctx) => {
  const response = db.byId('responses', params.id);
  if (!response) return sendError(res, 404, 'response not found');
  const survey = getSurveyOr404(res, response.surveyId, ctx.user);
  if (!survey) return;
  const body = await readBody(req) || {};
  const text = String(body.text || '').trim().slice(0, 2000);
  if (!text) return sendError(res, 400, 'note text required');
  const note = { id: db.id('note'), userId: ctx.user.id, userName: ctx.user.name, text, at: db.now() };
  db.update('responses', response.id, { notes: [...(response.notes || []), note] });
  sendJson(res, 201, { note });
}));

// ---------------------------------------------------------------------------
// analytics & exports
// ---------------------------------------------------------------------------
function filteredSurveyResponses(survey, ctx, { completeOnly = false } = {}) {
  const filter = parseFilter(ctx.url);
  let rs = analytics.filterResponses(db.find('responses', (r) => r.surveyId === survey.id), filter);
  if (completeOnly) rs = rs.filter((r) => r.status === 'complete');
  return rs;
}

router.add('GET', '/api/surveys/:id/analytics/summary', requireAuth(async (req, res, params, ctx) => {
  const survey = getSurveyOr404(res, params.id, ctx.user);
  if (!survey) return;
  const responses = filteredSurveyResponses(survey, ctx);
  sendJson(res, 200, { summary: analytics.surveySummary(survey, responses) });
}));

router.add('GET', '/api/surveys/:id/analytics/questions', requireAuth(async (req, res, params, ctx) => {
  const survey = getSurveyOr404(res, params.id, ctx.user);
  if (!survey) return;
  const responses = filteredSurveyResponses(survey, ctx, { completeOnly: false });
  const results = analytics.allQuestions(survey)
    .filter((q) => q.type !== 'statement')
    .map((q) => analytics.aggregateQuestion(survey, q, responses));
  sendJson(res, 200, { questions: results, responseCount: responses.length });
}));

router.add('GET', '/api/surveys/:id/analytics/trends', requireAuth(async (req, res, params, ctx) => {
  const survey = getSurveyOr404(res, params.id, ctx.user);
  if (!survey) return;
  sendJson(res, 200, { trends: analytics.trends(survey, filteredSurveyResponses(survey, ctx)) });
}));

router.add('GET', '/api/surveys/:id/analytics/crosstab', requireAuth(async (req, res, params, ctx) => {
  const survey = getSurveyOr404(res, params.id, ctx.user);
  if (!survey) return;
  const x = ctx.url.searchParams.get('x');
  const y = ctx.url.searchParams.get('y');
  if (!x || !y) return sendError(res, 400, 'x and y question ids required');
  const table = analytics.crossTab(survey, filteredSurveyResponses(survey, ctx), x, y);
  if (!table) return sendError(res, 404, 'question not found');
  sendJson(res, 200, { crosstab: table });
}));

router.add('GET', '/api/surveys/:id/export/wide.csv', requireAuth(async (req, res, params, ctx) => {
  const survey = getSurveyOr404(res, params.id, ctx.user);
  if (!survey) return;
  const csv = analytics.exportWide(survey, filteredSurveyResponses(survey, ctx), analytics.collectorsMap(survey.id));
  db.audit(ctx.user.id, 'export.wide', survey.id, {});
  sendText(res, 200, csv, 'text/csv; charset=utf-8', { 'Content-Disposition': `attachment; filename="${survey.id}-responses.csv"` });
}));

router.add('GET', '/api/surveys/:id/export/lines.csv', requireAuth(async (req, res, params, ctx) => {
  const survey = getSurveyOr404(res, params.id, ctx.user);
  if (!survey) return;
  const csv = analytics.exportLong(survey, filteredSurveyResponses(survey, ctx), analytics.collectorsMap(survey.id));
  db.audit(ctx.user.id, 'export.lines', survey.id, {});
  sendText(res, 200, csv, 'text/csv; charset=utf-8', { 'Content-Disposition': `attachment; filename="${survey.id}-lines.csv"` });
}));

router.add('GET', '/api/surveys/:id/export.json', requireAuth(async (req, res, params, ctx) => {
  const survey = getSurveyOr404(res, params.id, ctx.user);
  if (!survey) return;
  db.audit(ctx.user.id, 'export.json', survey.id, {});
  sendJson(res, 200, { survey, responses: filteredSurveyResponses(survey, ctx) });
}));

// ---------------------------------------------------------------------------
// workflows & alerts
// ---------------------------------------------------------------------------
router.add('GET', '/api/surveys/:id/workflows', requireAuth(async (req, res, params, ctx) => {
  const survey = getSurveyOr404(res, params.id, ctx.user);
  if (!survey) return;
  sendJson(res, 200, { workflows: db.find('workflows', (w) => w.surveyId === survey.id) });
}));

router.add('POST', '/api/surveys/:id/workflows', requireAuth(async (req, res, params, ctx) => {
  const survey = getSurveyOr404(res, params.id, ctx.user, { write: true });
  if (!survey) return;
  const body = await readBody(req) || {};
  if (!body.condition || typeof body.condition !== 'object') return sendError(res, 400, 'condition required');
  if (!Array.isArray(body.actions) || !body.actions.length) return sendError(res, 400, 'at least one action required');
  const workflow = db.insert('workflows', {
    id: db.id('wf'),
    surveyId: survey.id,
    name: String(body.name || 'Untitled workflow').slice(0, 200),
    condition: body.condition,
    actions: body.actions.slice(0, 10),
    enabled: body.enabled !== false,
    fireCount: 0,
    createdAt: db.now()
  });
  db.audit(ctx.user.id, 'workflow.create', workflow.id, { surveyId: survey.id });
  sendJson(res, 201, { workflow });
}));

router.add('PUT', '/api/workflows/:id', requireAuth(async (req, res, params, ctx) => {
  const workflow = db.byId('workflows', params.id);
  if (!workflow) return sendError(res, 404, 'workflow not found');
  const survey = getSurveyOr404(res, workflow.surveyId, ctx.user, { write: true });
  if (!survey) return;
  const body = await readBody(req) || {};
  const patch = {};
  for (const k of ['name', 'condition', 'actions', 'enabled']) if (body[k] !== undefined) patch[k] = body[k];
  db.update('workflows', workflow.id, patch);
  sendJson(res, 200, { workflow: db.byId('workflows', workflow.id) });
}));

router.add('DELETE', '/api/workflows/:id', requireAuth(async (req, res, params, ctx) => {
  const workflow = db.byId('workflows', params.id);
  if (!workflow) return sendError(res, 404, 'workflow not found');
  const survey = getSurveyOr404(res, workflow.surveyId, ctx.user, { write: true });
  if (!survey) return;
  db.remove('workflows', (w) => w.id === workflow.id);
  sendJson(res, 200, { ok: true });
}));

router.add('GET', '/api/alerts', requireAuth(async (req, res, params, ctx) => {
  const unreadOnly = ctx.url.searchParams.get('unread') === '1';
  let alerts = db.all('alerts');
  if (ctx.user.role !== 'admin' && ctx.user.role !== 'viewer') {
    const myIds = new Set(db.find('surveys', (s) => s.ownerId === ctx.user.id || (s.collaborators || []).includes(ctx.user.id)).map((s) => s.id));
    alerts = alerts.filter((a) => myIds.has(a.surveyId));
  }
  if (unreadOnly) alerts = alerts.filter((a) => !a.read);
  alerts = [...alerts].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 200);
  sendJson(res, 200, { alerts });
}));

router.add('POST', '/api/alerts/:id/read', requireAuth(async (req, res, params, ctx) => {
  const alert = db.byId('alerts', params.id);
  if (!alert) return sendError(res, 404, 'alert not found');
  db.update('alerts', alert.id, { read: true });
  sendJson(res, 200, { ok: true });
}));

router.add('GET', '/api/webhook-logs', requireAuth(async (req, res, params, ctx) => {
  sendJson(res, 200, { logs: [...db.all('webhookLogs')].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 200) });
}, ['admin', 'creator']));

// ---------------------------------------------------------------------------
// admin: users, audit log, outbox
// ---------------------------------------------------------------------------
router.add('GET', '/api/admin/users', requireAuth(async (req, res) => {
  sendJson(res, 200, { users: db.all('users').map(auth.publicUser) });
}, ['admin']));

router.add('PUT', '/api/admin/users/:id', requireAuth(async (req, res, params, ctx) => {
  const target = db.byId('users', params.id);
  if (!target) return sendError(res, 404, 'user not found');
  const body = await readBody(req) || {};
  const patch = {};
  if (body.role !== undefined) {
    if (!['admin', 'creator', 'viewer'].includes(body.role)) return sendError(res, 400, 'role must be admin|creator|viewer');
    patch.role = body.role;
  }
  if (body.disabled !== undefined) patch.disabled = !!body.disabled;
  if (target.id === ctx.user.id && (patch.role && patch.role !== 'admin' || patch.disabled)) {
    return sendError(res, 400, 'cannot demote or disable yourself');
  }
  db.update('users', target.id, patch);
  db.audit(ctx.user.id, 'user.update', target.id, patch);
  sendJson(res, 200, { user: auth.publicUser(db.byId('users', target.id)) });
}, ['admin']));

router.add('GET', '/api/admin/audit', requireAuth(async (req, res, params, ctx) => {
  const logs = [...db.all('auditLogs')].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 500);
  const users = new Map(db.all('users').map((u) => [u.id, u.email]));
  sendJson(res, 200, { logs: logs.map((l) => ({ ...l, userEmail: users.get(l.userId) || l.userId })) });
}, ['admin']));

router.add('GET', '/api/admin/outbox', requireAuth(async (req, res) => {
  sendJson(res, 200, { emails: [...db.all('invites')].sort((a, b) => (b.sentAt || '').localeCompare(a.sentAt || '')).slice(0, 500) });
}, ['admin', 'creator']));

// ---------------------------------------------------------------------------
// server
// ---------------------------------------------------------------------------
export function createApp() {
  db.load();
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const ctx = { url };
    try {
      const match = router.match(req.method, url.pathname);
      if (match) {
        await match.handler(req, res, match.params, ctx);
        return;
      }
      if (url.pathname.startsWith('/api/')) return sendError(res, 404, 'not found');
      // public respondent page
      if (/^\/s\/[\w-]+$/.test(url.pathname)) {
        if (serveStatic(res, PUBLIC_DIR, 'respond.html')) return;
      }
      // static assets, falling back to the SPA shell
      if (url.pathname !== '/' && serveStatic(res, PUBLIC_DIR, url.pathname.slice(1))) return;
      if (serveStatic(res, PUBLIC_DIR, 'index.html')) return;
      sendError(res, 404, 'not found');
    } catch (err) {
      const status = err.status || 500;
      if (status >= 500) console.error('unhandled error:', err);
      sendError(res, status, err.message || 'internal error');
    }
  });
}
