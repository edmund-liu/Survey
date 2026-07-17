// Reporting engine: question aggregates, CX metrics (NPS/CSAT/CES), trends,
// cross-tabs, keyword-based sentiment, and line-level (per-answer) exports.
import * as db from './db.js';

const POSITIVE_WORDS = ['good', 'great', 'excellent', 'amazing', 'love', 'awesome', 'fantastic', 'helpful', 'easy', 'fast', 'perfect', 'happy', 'wonderful', 'best', 'nice', 'smooth', 'friendly', 'reliable'];
const NEGATIVE_WORDS = ['bad', 'terrible', 'awful', 'hate', 'slow', 'poor', 'broken', 'difficult', 'hard', 'confusing', 'worst', 'angry', 'frustrated', 'disappointed', 'bug', 'crash', 'expensive', 'rude', 'useless', 'unhappy'];

export function scoreSentiment(text) {
  if (!text || typeof text !== 'string') return null;
  const words = text.toLowerCase().split(/[^a-z']+/);
  let score = 0;
  for (const w of words) {
    if (POSITIVE_WORDS.includes(w)) score += 1;
    if (NEGATIVE_WORDS.includes(w)) score -= 1;
  }
  if (score > 0) return 'positive';
  if (score < 0) return 'negative';
  return 'neutral';
}

export function responseSentiment(survey, response) {
  const textTypes = new Set(['text', 'textarea', 'email']);
  const qById = questionIndex(survey);
  let combined = '';
  for (const a of response.answers || []) {
    const q = qById.get(a.questionId);
    if (q && textTypes.has(q.type) && typeof a.value === 'string') combined += ' ' + a.value;
    if (typeof a.comment === 'string') combined += ' ' + a.comment;
  }
  return combined.trim() ? scoreSentiment(combined) : null;
}

export function questionIndex(survey) {
  const map = new Map();
  for (const page of survey.pages || []) {
    for (const q of page.questions || []) map.set(q.id, q);
  }
  return map;
}

export function allQuestions(survey) {
  const out = [];
  for (const page of survey.pages || []) for (const q of page.questions || []) out.push(q);
  return out;
}

function answerFor(response, questionId) {
  return (response.answers || []).find((a) => a.questionId === questionId) || null;
}

// --- filters ---------------------------------------------------------------
// filter = { collectorId?, status?, sentiment?, tag?, from?, to?, questionId?, value? }
export function filterResponses(responses, filter = {}) {
  return responses.filter((r) => {
    if (filter.collectorId && r.collectorId !== filter.collectorId) return false;
    if (filter.status && r.status !== filter.status) return false;
    if (filter.sentiment && r.sentiment !== filter.sentiment) return false;
    if (filter.tag && !(r.tags || []).includes(filter.tag)) return false;
    if (filter.from && r.meta.submittedAt < filter.from) return false;
    if (filter.to && r.meta.submittedAt > filter.to + 'T23:59:59Z') return false;
    if (filter.questionId && filter.value !== undefined) {
      const a = answerFor(r, filter.questionId);
      if (!a) return false;
      const values = Array.isArray(a.value) ? a.value.map(String) : [String(a.value)];
      if (!values.includes(String(filter.value))) return false;
    }
    return true;
  });
}

// --- per question aggregation ----------------------------------------------
const CHOICE_TYPES = new Set(['single_choice', 'multi_choice', 'dropdown', 'yes_no', 'image_choice']);
const SCALE_TYPES = new Set(['rating', 'nps', 'csat', 'ces', 'slider', 'number']);

export function scaleRange(q) {
  switch (q.type) {
    case 'nps': return [0, 10];
    case 'csat': return [1, 5];
    case 'ces': return [1, 7];
    case 'rating': return [1, q.scale || 5];
    case 'slider': return [q.min ?? 0, q.max ?? 100];
    default: return [null, null];
  }
}

export function aggregateQuestion(survey, q, responses) {
  const answered = [];
  for (const r of responses) {
    const a = answerFor(r, q.id);
    if (a && a.value !== null && a.value !== undefined && a.value !== '') answered.push({ r, a });
  }
  const base = {
    questionId: q.id, type: q.type, title: q.title,
    answered: answered.length, skipped: responses.length - answered.length
  };

  if (CHOICE_TYPES.has(q.type)) {
    const counts = {};
    const options = q.type === 'yes_no' ? ['Yes', 'No'] : (q.options || []).slice();
    for (const opt of options) counts[opt] = 0;
    let otherCount = 0;
    const otherTexts = [];
    for (const { a } of answered) {
      const values = Array.isArray(a.value) ? a.value : [a.value];
      for (const v of values) {
        if (counts[v] !== undefined) counts[v] += 1;
        else { otherCount += 1; otherTexts.push(String(v)); }
      }
    }
    return { ...base, counts, otherCount, otherTexts: otherTexts.slice(0, 50) };
  }

  if (SCALE_TYPES.has(q.type)) {
    const values = answered.map(({ a }) => Number(a.value)).filter((n) => !Number.isNaN(n));
    const dist = {};
    for (const v of values) dist[v] = (dist[v] || 0) + 1;
    const sum = values.reduce((s, v) => s + v, 0);
    const result = {
      ...base, distribution: dist,
      average: values.length ? +(sum / values.length).toFixed(2) : null,
      min: values.length ? Math.min(...values) : null,
      max: values.length ? Math.max(...values) : null
    };
    if (q.type === 'nps') Object.assign(result, npsBreakdown(values));
    if (q.type === 'csat') {
      const satisfied = values.filter((v) => v >= 4).length;
      result.csatScore = values.length ? +((satisfied / values.length) * 100).toFixed(1) : null;
    }
    if (q.type === 'ces') {
      const easy = values.filter((v) => v >= 5).length;
      result.cesScore = values.length ? +((easy / values.length) * 100).toFixed(1) : null;
    }
    return result;
  }

  if (q.type === 'matrix') {
    const grid = {};
    for (const row of q.rows || []) {
      grid[row] = {};
      for (const col of q.cols || []) grid[row][col] = 0;
    }
    for (const { a } of answered) {
      if (a.value && typeof a.value === 'object') {
        for (const [row, col] of Object.entries(a.value)) {
          if (grid[row] && grid[row][col] !== undefined) grid[row][col] += 1;
        }
      }
    }
    return { ...base, grid };
  }

  if (q.type === 'ranking') {
    // Average rank position per option (1 = ranked first).
    const sums = {}; const counts = {};
    for (const opt of q.options || []) { sums[opt] = 0; counts[opt] = 0; }
    for (const { a } of answered) {
      if (Array.isArray(a.value)) {
        a.value.forEach((opt, idx) => {
          if (sums[opt] !== undefined) { sums[opt] += idx + 1; counts[opt] += 1; }
        });
      }
    }
    const averageRank = {};
    for (const opt of q.options || []) {
      averageRank[opt] = counts[opt] ? +(sums[opt] / counts[opt]).toFixed(2) : null;
    }
    return { ...base, averageRank };
  }

  // text / textarea / email / date / file etc: sample the latest answers.
  const texts = answered
    .sort((x, y) => (y.r.meta.submittedAt || '').localeCompare(x.r.meta.submittedAt || ''))
    .slice(0, 100)
    .map(({ r, a }) => ({
      responseId: r.id, value: a.value,
      sentiment: typeof a.value === 'string' ? scoreSentiment(a.value) : null,
      submittedAt: r.meta.submittedAt
    }));
  return { ...base, latest: texts };
}

export function npsBreakdown(values) {
  const promoters = values.filter((v) => v >= 9).length;
  const passives = values.filter((v) => v >= 7 && v <= 8).length;
  const detractors = values.filter((v) => v <= 6).length;
  const total = values.length;
  return {
    promoters, passives, detractors,
    npsScore: total ? Math.round(((promoters - detractors) / total) * 100) : null
  };
}

// --- survey level summary ----------------------------------------------------
export function surveySummary(survey, responses) {
  const complete = responses.filter((r) => r.status === 'complete');
  const partial = responses.filter((r) => r.status === 'partial');
  const durations = complete.map((r) => r.meta.durationSec).filter((d) => typeof d === 'number');
  const sentiments = { positive: 0, neutral: 0, negative: 0 };
  for (const r of responses) if (r.sentiment) sentiments[r.sentiment] += 1;

  const metrics = {};
  for (const q of allQuestions(survey)) {
    if (!['nps', 'csat', 'ces'].includes(q.type)) continue;
    const agg = aggregateQuestion(survey, q, complete);
    if (q.type === 'nps') metrics.nps = { questionId: q.id, title: q.title, score: agg.npsScore, promoters: agg.promoters, passives: agg.passives, detractors: agg.detractors };
    if (q.type === 'csat' && metrics.csat === undefined) metrics.csat = { questionId: q.id, title: q.title, score: agg.csatScore };
    if (q.type === 'ces' && metrics.ces === undefined) metrics.ces = { questionId: q.id, title: q.title, score: agg.cesScore };
  }

  return {
    total: responses.length,
    complete: complete.length,
    partial: partial.length,
    completionRate: responses.length ? +((complete.length / responses.length) * 100).toFixed(1) : null,
    avgDurationSec: durations.length ? Math.round(durations.reduce((s, d) => s + d, 0) / durations.length) : null,
    sentiments,
    metrics
  };
}

// --- trends ------------------------------------------------------------------
export function trends(survey, responses) {
  const byDay = {};
  for (const r of responses) {
    const day = (r.meta.submittedAt || '').slice(0, 10);
    if (!day) continue;
    byDay[day] ||= { date: day, responses: 0, complete: 0, npsValues: [], csatValues: [] };
    byDay[day].responses += 1;
    if (r.status === 'complete') byDay[day].complete += 1;
    for (const q of allQuestions(survey)) {
      if (q.type !== 'nps' && q.type !== 'csat') continue;
      const a = answerFor(r, q.id);
      if (!a || a.value === '' || a.value === null || a.value === undefined) continue;
      const n = Number(a.value);
      if (Number.isNaN(n)) continue;
      if (q.type === 'nps') byDay[day].npsValues.push(n);
      else byDay[day].csatValues.push(n);
    }
  }
  return Object.values(byDay).sort((a, b) => a.date.localeCompare(b.date)).map((d) => ({
    date: d.date,
    responses: d.responses,
    complete: d.complete,
    nps: d.npsValues.length ? npsBreakdown(d.npsValues).npsScore : null,
    csat: d.csatValues.length ? +((d.csatValues.filter((v) => v >= 4).length / d.csatValues.length) * 100).toFixed(1) : null
  }));
}

// --- cross tab ----------------------------------------------------------------
export function crossTab(survey, responses, xId, yId) {
  const qIdx = questionIndex(survey);
  const qx = qIdx.get(xId); const qy = qIdx.get(yId);
  if (!qx || !qy) return null;
  const table = {};
  const xKeys = new Set(); const yKeys = new Set();
  for (const r of responses) {
    const ax = answerFor(r, xId); const ay = answerFor(r, yId);
    if (!ax || !ay) continue;
    const xs = Array.isArray(ax.value) ? ax.value : [ax.value];
    const ys = Array.isArray(ay.value) ? ay.value : [ay.value];
    for (const xv of xs) for (const yv of ys) {
      const xk = String(xv); const yk = String(yv);
      xKeys.add(xk); yKeys.add(yk);
      table[xk] ||= {};
      table[xk][yk] = (table[xk][yk] || 0) + 1;
    }
  }
  return {
    x: { questionId: xId, title: qx.title, keys: [...xKeys].sort() },
    y: { questionId: yId, title: qy.title, keys: [...yKeys].sort() },
    table
  };
}

// --- exports -------------------------------------------------------------------
function csvEscape(v) {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function toCsv(rows) {
  return rows.map((row) => row.map(csvEscape).join(',')).join('\r\n') + '\r\n';
}

function displayValue(value) {
  if (Array.isArray(value)) return value.join('; ');
  if (value && typeof value === 'object') return Object.entries(value).map(([k, v]) => `${k}: ${v}`).join('; ');
  return value;
}

// Wide format: one row per response, one column per question.
export function exportWide(survey, responses, collectorsById) {
  const questions = allQuestions(survey);
  const header = ['response_id', 'collector', 'status', 'started_at', 'submitted_at', 'duration_sec', 'sentiment', 'tags', 'respondent_email',
    ...questions.map((q) => q.title || q.id)];
  const rows = [header];
  for (const r of responses) {
    const row = [
      r.id,
      collectorsById.get(r.collectorId)?.name || r.collectorId,
      r.status,
      r.meta.startedAt || '',
      r.meta.submittedAt || '',
      r.meta.durationSec ?? '',
      r.sentiment || '',
      (r.tags || []).join('; '),
      r.respondent?.email || ''
    ];
    for (const q of questions) {
      const a = answerFor(r, q.id);
      row.push(a ? displayValue(a.value) : '');
    }
    rows.push(row);
  }
  return toCsv(rows);
}

// Long format ("line level"): one row per individual answer line.
// A matrix answer expands into one line per matrix row; a multi-choice
// answer expands into one line per selected option.
export function exportLong(survey, responses, collectorsById) {
  const qIdx = questionIndex(survey);
  const header = ['response_id', 'collector', 'status', 'submitted_at', 'respondent_email',
    'question_id', 'question_title', 'question_type', 'line', 'value', 'sentiment'];
  const rows = [header];
  for (const r of responses) {
    const common = [
      r.id,
      collectorsById.get(r.collectorId)?.name || r.collectorId,
      r.status,
      r.meta.submittedAt || '',
      r.respondent?.email || ''
    ];
    for (const a of r.answers || []) {
      const q = qIdx.get(a.questionId);
      if (!q) continue;
      const qCols = [q.id, q.title || '', q.type];
      const push = (line, value) => rows.push([
        ...common, ...qCols, line, value,
        typeof value === 'string' ? (scoreSentiment(value) || '') : ''
      ]);
      if (Array.isArray(a.value)) {
        if (q.type === 'ranking') a.value.forEach((opt, i) => push(`rank ${i + 1}`, opt));
        else a.value.forEach((v) => push('selection', v));
      } else if (a.value && typeof a.value === 'object') {
        for (const [rowKey, colVal] of Object.entries(a.value)) push(rowKey, colVal);
      } else {
        push('answer', a.value ?? '');
      }
      if (a.comment) push('comment', a.comment);
    }
  }
  return toCsv(rows);
}

export function collectorsMap(surveyId) {
  const map = new Map();
  for (const c of db.find('collectors', (c) => c.surveyId === surveyId)) map.set(c.id, c);
  return map;
}
