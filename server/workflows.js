// Zonka-style CX automation: workflow rules evaluated on every submitted
// response. Rules can raise in-app alerts, log webhook deliveries and queue
// (simulated) follow-up emails, e.g. "alert me when an NPS detractor responds".
import * as db from './db.js';
import { questionIndex } from './analytics.js';

const OPS = {
  eq: (a, b) => String(a) === String(b),
  neq: (a, b) => String(a) !== String(b),
  gt: (a, b) => Number(a) > Number(b),
  gte: (a, b) => Number(a) >= Number(b),
  lt: (a, b) => Number(a) < Number(b),
  lte: (a, b) => Number(a) <= Number(b),
  contains: (a, b) => String(a ?? '').toLowerCase().includes(String(b).toLowerCase()),
  answered: (a) => a !== null && a !== undefined && a !== '',
  not_answered: (a) => a === null || a === undefined || a === ''
};

function answerValue(response, questionId) {
  const a = (response.answers || []).find((x) => x.questionId === questionId);
  if (!a) return null;
  return Array.isArray(a.value) ? a.value.join(', ') : a.value;
}

export function conditionMatches(condition, survey, response) {
  if (!condition) return false;
  if (condition.kind === 'sentiment') {
    return response.sentiment === condition.value;
  }
  if (condition.kind === 'nps_segment') {
    // promoter / passive / detractor on the first NPS question.
    const npsQ = [...questionIndex(survey).values()].find((q) => q.type === 'nps');
    if (!npsQ) return false;
    const v = Number(answerValue(response, npsQ.id));
    if (Number.isNaN(v)) return false;
    const segment = v >= 9 ? 'promoter' : v >= 7 ? 'passive' : 'detractor';
    return segment === condition.value;
  }
  // default: kind === 'answer'
  const op = OPS[condition.op];
  if (!op) return false;
  const value = answerValue(response, condition.questionId);
  if (value === null && condition.op !== 'not_answered') return false;
  return op(value, condition.value);
}

function renderMessage(template, survey, response) {
  const fallback = `Workflow matched on "${survey.title}"`;
  const base = template || fallback;
  return base
    .replace(/\{\{survey\}\}/g, survey.title)
    .replace(/\{\{response_id\}\}/g, response.id)
    .replace(/\{\{email\}\}/g, response.respondent?.email || 'anonymous');
}

export function runWorkflows(survey, response) {
  const workflows = db.find('workflows', (w) => w.surveyId === survey.id && w.enabled !== false);
  const fired = [];
  for (const wf of workflows) {
    if (!conditionMatches(wf.condition, survey, response)) continue;
    fired.push(wf.id);
    for (const action of wf.actions || []) {
      if (action.type === 'alert') {
        db.insert('alerts', {
          id: db.id('alert'),
          workflowId: wf.id,
          workflowName: wf.name,
          surveyId: survey.id,
          responseId: response.id,
          severity: action.severity || 'warning',
          message: renderMessage(action.message, survey, response),
          read: false,
          createdAt: db.now()
        });
      } else if (action.type === 'webhook') {
        // Deliveries are recorded (not sent) so the platform works offline;
        // payload matches what a real delivery would POST.
        db.insert('webhookLogs', {
          id: db.id('wh'),
          workflowId: wf.id,
          url: action.url || '',
          status: 'queued',
          payload: {
            event: 'response.matched',
            surveyId: survey.id,
            responseId: response.id,
            workflow: wf.name,
            submittedAt: response.meta.submittedAt
          },
          createdAt: db.now()
        });
      } else if (action.type === 'email') {
        db.insert('invites', {
          id: db.id('mail'),
          collectorId: null,
          surveyId: survey.id,
          email: action.to || '',
          kind: 'workflow_notification',
          subject: renderMessage(action.subject || 'Survey alert: {{survey}}', survey, response),
          body: renderMessage(action.message, survey, response),
          status: 'queued',
          sentAt: db.now()
        });
      }
    }
    db.update('workflows', wf.id, { lastFiredAt: db.now(), fireCount: (wf.fireCount || 0) + 1 });
  }
  return fired;
}
