/* SurveyForge admin SPA — zero-dependency vanilla JS, hash-routed. */
(() => {
'use strict';

const $app = document.getElementById('app');
const SERIES = ['--series-1', '--series-2', '--series-3', '--series-4', '--series-5', '--series-6', '--series-7', '--series-8'];

const QUESTION_TYPES = [
  ['single_choice', 'Multiple choice (one answer)'],
  ['multi_choice', 'Checkboxes (many answers)'],
  ['dropdown', 'Dropdown'],
  ['yes_no', 'Yes / No'],
  ['text', 'Short text'],
  ['textarea', 'Long text'],
  ['email', 'Email'],
  ['number', 'Number'],
  ['date', 'Date'],
  ['rating', 'Star rating'],
  ['nps', 'NPS (0–10)'],
  ['csat', 'CSAT (1–5)'],
  ['ces', 'CES (1–7)'],
  ['slider', 'Slider'],
  ['matrix', 'Matrix / Likert grid'],
  ['ranking', 'Ranking'],
  ['statement', 'Statement (no answer)']
];
const TYPE_LABEL = Object.fromEntries(QUESTION_TYPES);

// ---------------------------------------------------------------------------
// utilities
// ---------------------------------------------------------------------------
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}
function toast(msg, isError = false) {
  document.querySelectorAll('.toast').forEach((t) => t.remove());
  const t = el(`<div class="toast ${isError ? 'error' : ''}">${esc(msg)}</div>`);
  document.body.appendChild(t);
  setTimeout(() => t.remove(), isError ? 5000 : 2600);
}
function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) + ' ' +
    d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}
function fmtDur(sec) {
  if (sec === null || sec === undefined) return '—';
  if (sec < 60) return sec + 's';
  return Math.floor(sec / 60) + 'm ' + (sec % 60) + 's';
}

// ---------------------------------------------------------------------------
// api client
// ---------------------------------------------------------------------------
const auth = {
  get token() { return localStorage.getItem('sf_token'); },
  set token(v) { v ? localStorage.setItem('sf_token', v) : localStorage.removeItem('sf_token'); },
  user: null
};

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(auth.token ? { Authorization: 'Bearer ' + auth.token } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    auth.token = null; auth.user = null;
    location.hash = '#/login';
    throw new Error('session expired — please sign in again');
  }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw Object.assign(new Error(data.error || 'request failed'), { status: res.status, data });
  return data;
}
const GET = (p) => api('GET', p);
const POST = (p, b) => api('POST', p, b ?? {});
const PUT = (p, b) => api('PUT', p, b);
const DEL = (p) => api('DELETE', p);

// ---------------------------------------------------------------------------
// layout & router
// ---------------------------------------------------------------------------
let unreadAlerts = 0;

function layout(contentNode, activeNav) {
  $app.innerHTML = '';
  const isAdmin = auth.user?.role === 'admin';
  const bar = el(`<div class="topbar">
    <span class="logo">Survey<span>Forge</span></span>
    <nav>
      <a href="#/dashboard" data-nav="dashboard">Surveys</a>
      <a href="#/alerts" data-nav="alerts">Alerts ${unreadAlerts ? `<span class="badge">${unreadAlerts}</span>` : ''}</a>
      <a href="#/outbox" data-nav="outbox">Outbox</a>
      ${isAdmin ? '<a href="#/admin" data-nav="admin">Admin</a>' : ''}
      <a href="#/account" data-nav="account">Account</a>
    </nav>
    <span class="muted small">${esc(auth.user?.name || '')} · ${esc(auth.user?.role || '')}</span>
    <button class="small" id="logoutBtn">Sign out</button>
  </div>`);
  bar.querySelector(`[data-nav="${activeNav}"]`)?.classList.add('active');
  bar.querySelector('#logoutBtn').onclick = async () => {
    try { await POST('/api/auth/logout'); } catch { /* ignore */ }
    auth.token = null; auth.user = null;
    location.hash = '#/login';
  };
  const main = document.createElement('main');
  main.appendChild(contentNode);
  $app.appendChild(bar);
  $app.appendChild(main);
}

async function refreshAlertsBadge() {
  try {
    const { alerts } = await GET('/api/alerts?unread=1');
    unreadAlerts = alerts.length;
  } catch { unreadAlerts = 0; }
}

const routes = [];
function route(pattern, handler) {
  const names = [];
  const regex = new RegExp('^' + pattern.replace(/:[a-zA-Z]+/g, (m) => { names.push(m.slice(1)); return '([^/]+)'; }) + '$');
  routes.push({ regex, names, handler });
}

async function render() {
  const hash = location.hash.slice(1) || '/dashboard';
  if (!auth.token && hash !== '/login' && hash !== '/register') {
    location.hash = '#/login';
    return;
  }
  if (auth.token && !auth.user) {
    try { auth.user = (await GET('/api/auth/me')).user; }
    catch { auth.token = null; location.hash = '#/login'; return; }
    refreshAlertsBadge();
  }
  for (const r of routes) {
    const m = r.regex.exec(hash);
    if (!m) continue;
    const params = {};
    r.names.forEach((n, i) => { params[n] = decodeURIComponent(m[i + 1]); });
    try {
      await r.handler(params);
    } catch (err) {
      toast(err.message, true);
    }
    return;
  }
  location.hash = '#/dashboard';
}
window.addEventListener('hashchange', render);

// ---------------------------------------------------------------------------
// auth views
// ---------------------------------------------------------------------------
function authView(mode) {
  const isLogin = mode === 'login';
  $app.innerHTML = '';
  const node = el(`<div class="auth-wrap">
    <div class="card">
      <h1 style="text-align:center">Survey<span style="color:var(--series-2)">Forge</span></h1>
      <p class="sub" style="text-align:center">${isLogin ? 'Sign in to your workspace' : 'Create your workspace account'}</p>
      ${isLogin ? '' : '<label class="field"><span>Name</span><input id="name" autocomplete="name"></label>'}
      <label class="field"><span>Email</span><input id="email" type="email" autocomplete="email"></label>
      <label class="field"><span>Password</span><input id="password" type="password" autocomplete="${isLogin ? 'current-password' : 'new-password'}"></label>
      <button class="primary" id="go" style="width:100%">${isLogin ? 'Sign in' : 'Create account'}</button>
      <p class="small mt" style="text-align:center">
        ${isLogin ? 'No account? <a href="#/register">Register</a>' : 'Have an account? <a href="#/login">Sign in</a>'}
      </p>
      <p class="small muted" style="text-align:center">The first registered user becomes the workspace admin.</p>
    </div>
  </div>`);
  const submit = async () => {
    const body = {
      email: node.querySelector('#email').value,
      password: node.querySelector('#password').value
    };
    if (!isLogin) body.name = node.querySelector('#name').value;
    try {
      const data = await POST(isLogin ? '/api/auth/login' : '/api/auth/register', body);
      auth.token = data.token;
      auth.user = data.user;
      refreshAlertsBadge();
      location.hash = '#/dashboard';
    } catch (err) { toast(err.message, true); }
  };
  node.querySelector('#go').onclick = submit;
  node.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  $app.appendChild(node);
}
route('/login', () => authView('login'));
route('/register', () => authView('register'));

// ---------------------------------------------------------------------------
// dashboard
// ---------------------------------------------------------------------------
route('/dashboard', async () => {
  const { surveys } = await GET('/api/surveys');
  const node = el(`<div>
    <div class="spread"><div><h1>Surveys</h1><p class="sub">Create, distribute and analyze surveys.</p></div>
      <button class="primary" id="newBtn">+ New survey</button></div>
    <div class="card">
      ${surveys.length ? `<div class="table-scroll"><table class="data"><thead><tr>
        <th>Title</th><th>Status</th><th class="num">Questions</th><th class="num">Responses</th><th>Last response</th><th>Updated</th><th></th>
      </tr></thead><tbody>
      ${surveys.map((s) => `<tr class="click" data-id="${s.id}">
        <td><strong>${esc(s.title)}</strong></td>
        <td><span class="pill ${s.status}">${s.status}</span></td>
        <td class="num">${s.questionCount}</td>
        <td class="num">${s.responseCount}</td>
        <td>${fmtDate(s.lastResponseAt)}</td>
        <td>${fmtDate(s.updatedAt)}</td>
        <td><a href="#/s/${s.id}/results" onclick="event.stopPropagation()">Results</a></td>
      </tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">No surveys yet. Create your first survey to get started.</div>'}
    </div>
  </div>`);
  node.querySelector('#newBtn').onclick = async () => {
    const title = prompt('Survey title:', 'Customer Feedback Survey');
    if (title === null) return;
    const { survey } = await POST('/api/surveys', { title });
    location.hash = `#/s/${survey.id}/build`;
  };
  node.querySelectorAll('tr.click').forEach((tr) => {
    tr.onclick = () => { location.hash = `#/s/${tr.dataset.id}/build`; };
  });
  layout(node, 'dashboard');
});

// ---------------------------------------------------------------------------
// survey header + tabs
// ---------------------------------------------------------------------------
function surveyHeader(survey, active) {
  const tabs = [
    ['build', 'Build'], ['logic', 'Logic'], ['theme', 'Theme'],
    ['collect', 'Collect'], ['results', 'Results'], ['workflows', 'Workflows'], ['settings', 'Settings']
  ];
  const node = el(`<div>
    <div class="spread">
      <div>
        <h1>${esc(survey.title)} <span class="pill ${survey.status}">${survey.status}</span></h1>
        <p class="sub">${esc(survey.description || '')}</p>
      </div>
      <div class="flex">
        <button id="statusBtn" class="${survey.status === 'open' ? '' : 'primary'}">
          ${survey.status === 'open' ? 'Close survey' : 'Open survey'}</button>
        <button id="dupBtn">Duplicate</button>
        <button id="delBtn" class="danger">Delete</button>
      </div>
    </div>
    <div class="tabs">${tabs.map(([k, l]) => `<a href="#/s/${survey.id}/${k}" class="${k === active ? 'active' : ''}">${l}</a>`).join('')}</div>
  </div>`);
  node.querySelector('#statusBtn').onclick = async () => {
    const next = survey.status === 'open' ? 'closed' : 'open';
    try {
      await POST(`/api/surveys/${survey.id}/status`, { status: next });
      toast(next === 'open' ? 'Survey is live' : 'Survey closed');
      render();
    } catch (err) { toast(err.message, true); }
  };
  node.querySelector('#dupBtn').onclick = async () => {
    const { survey: copy } = await POST(`/api/surveys/${survey.id}/duplicate`);
    location.hash = `#/s/${copy.id}/build`;
  };
  node.querySelector('#delBtn').onclick = async () => {
    if (!confirm(`Delete "${survey.title}" and all its responses? This cannot be undone.`)) return;
    await DEL(`/api/surveys/${survey.id}`);
    toast('Survey deleted');
    location.hash = '#/dashboard';
  };
  return node;
}

// ---------------------------------------------------------------------------
// builder
// ---------------------------------------------------------------------------
route('/s/:id/build', async ({ id }) => {
  const { survey } = await GET(`/api/surveys/${id}`);
  let selected = null; // {pageIdx, qIdx}

  const wrap = document.createElement('div');
  wrap.appendChild(surveyHeader(survey, 'build'));
  const body = el(`<div class="builder"><div id="pages"></div><div id="editor"></div></div>`);
  wrap.appendChild(body);

  async function save() {
    await PUT(`/api/surveys/${id}`, { pages: survey.pages, title: survey.title, description: survey.description });
  }

  function drawPages() {
    const $pages = body.querySelector('#pages');
    $pages.innerHTML = '';
    survey.pages.forEach((page, pi) => {
      const block = el(`<div class="page-block">
        <header>
          <span>Page ${pi + 1}:</span>
          <input value="${esc(page.title)}" data-role="ptitle" style="max-width:280px">
          <span class="right"></span>
          ${survey.pages.length > 1 ? '<button class="small danger" data-role="delpage">Delete page</button>' : ''}
        </header>
        <div data-role="qlist"></div>
        <div class="addbar">
          <select data-role="qtype" style="width:auto">${QUESTION_TYPES.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
          <button class="small primary" data-role="addq">+ Add question</button>
        </div>
      </div>`);
      block.querySelector('[data-role="ptitle"]').onchange = (e) => { page.title = e.target.value; save(); };
      const delBtn = block.querySelector('[data-role="delpage"]');
      if (delBtn) delBtn.onclick = () => {
        if (page.questions.length && !confirm('Delete this page and its questions?')) return;
        survey.pages.splice(pi, 1); selected = null; save(); drawPages(); drawEditor();
      };
      const $qlist = block.querySelector('[data-role="qlist"]');
      page.questions.forEach((q, qi) => {
        const isSel = selected && selected.pageIdx === pi && selected.qIdx === qi;
        const card = el(`<div class="qcard ${isSel ? 'selected' : ''}">
          <span class="qtype">${qi + 1}. ${esc(TYPE_LABEL[q.type] || q.type)}</span>
          <span style="flex:1">${esc(q.title)}${q.required ? ' <span class="req">*</span>' : ''}</span>
          <button class="small" data-role="up" title="Move up">↑</button>
          <button class="small" data-role="down" title="Move down">↓</button>
          <button class="small danger" data-role="del" title="Delete">✕</button>
        </div>`);
        card.onclick = () => { selected = { pageIdx: pi, qIdx: qi }; drawPages(); drawEditor(); };
        card.querySelector('[data-role="up"]').onclick = (e) => {
          e.stopPropagation();
          if (qi === 0) return;
          [page.questions[qi - 1], page.questions[qi]] = [page.questions[qi], page.questions[qi - 1]];
          selected = { pageIdx: pi, qIdx: qi - 1 }; save(); drawPages(); drawEditor();
        };
        card.querySelector('[data-role="down"]').onclick = (e) => {
          e.stopPropagation();
          if (qi >= page.questions.length - 1) return;
          [page.questions[qi + 1], page.questions[qi]] = [page.questions[qi], page.questions[qi + 1]];
          selected = { pageIdx: pi, qIdx: qi + 1 }; save(); drawPages(); drawEditor();
        };
        card.querySelector('[data-role="del"]').onclick = (e) => {
          e.stopPropagation();
          page.questions.splice(qi, 1); selected = null; save(); drawPages(); drawEditor();
        };
        $qlist.appendChild(card);
      });
      if (!page.questions.length) $qlist.innerHTML = '<div class="empty small">No questions on this page.</div>';
      block.querySelector('[data-role="addq"]').onclick = async () => {
        const type = block.querySelector('[data-role="qtype"]').value;
        const q = {
          id: 'q_' + Math.random().toString(36).slice(2, 12),
          type, title: 'Untitled question', required: false,
          options: ['single_choice', 'multi_choice', 'dropdown', 'image_choice', 'ranking'].includes(type) ? ['Option 1', 'Option 2'] : [],
          rows: type === 'matrix' ? ['Row 1', 'Row 2'] : [],
          cols: type === 'matrix' ? ['Strongly disagree', 'Disagree', 'Neutral', 'Agree', 'Strongly agree'] : [],
          scale: 5
        };
        page.questions.push(q);
        selected = { pageIdx: pi, qIdx: page.questions.length - 1 };
        await save(); drawPages(); drawEditor();
      };
      $pages.appendChild(block);
    });
    const addPage = el('<button>+ Add page</button>');
    addPage.onclick = async () => {
      survey.pages.push({ id: 'page_' + Math.random().toString(36).slice(2, 12), title: `Page ${survey.pages.length + 1}`, questions: [] });
      await save(); drawPages();
    };
    $pages.appendChild(addPage);
  }

  function drawEditor() {
    const $ed = body.querySelector('#editor');
    if (!selected) {
      $ed.innerHTML = `<div class="card"><h3>Question editor</h3>
        <p class="muted">Select a question to edit it, or add one from a page.</p>
        <p class="small muted">Tip: pipe an earlier answer into any title with <code class="inline">{{questionId}}</code>.</p></div>`;
      return;
    }
    const q = survey.pages[selected.pageIdx]?.questions[selected.qIdx];
    if (!q) { selected = null; drawEditor(); return; }
    const hasOptions = ['single_choice', 'multi_choice', 'dropdown', 'image_choice', 'ranking'].includes(q.type);
    const card = el(`<div class="card">
      <h3>Edit question <span class="muted small">(${esc(TYPE_LABEL[q.type])} · id <code class="inline">${q.id}</code>)</span></h3>
      <label class="field"><span>Question text</span><textarea data-f="title" rows="2">${esc(q.title)}</textarea></label>
      <label class="field"><span>Description / help text</span><input data-f="description" value="${esc(q.description || '')}"></label>
      <label class="inline"><input type="checkbox" data-f="required" ${q.required ? 'checked' : ''}> Required</label>
      ${q.type === 'rating' ? `<label class="field"><span>Scale (stars)</span><select data-f="scale">${[3, 5, 7, 10].map((n) => `<option ${q.scale === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>` : ''}
      ${q.type === 'slider' ? `<div class="grid2">
        <label class="field"><span>Min</span><input type="number" data-f="min" value="${q.min ?? 0}"></label>
        <label class="field"><span>Max</span><input type="number" data-f="max" value="${q.max ?? 100}"></label></div>` : ''}
      ${hasOptions ? `<div><span class="small" style="font-weight:600;color:var(--ink-2)">Options</span><div data-role="opts"></div>
        <button class="small" data-role="addopt">+ Add option</button>
        ${['single_choice', 'multi_choice'].includes(q.type) ? `<label class="inline mt"><input type="checkbox" data-f="allowOther" ${q.allowOther ? 'checked' : ''}> Allow "Other" with text</label>` : ''}
      </div>` : ''}
      ${q.type === 'matrix' ? `<div class="grid2">
        <label class="field"><span>Rows (one per line)</span><textarea data-f="rows" rows="4">${esc((q.rows || []).join('\n'))}</textarea></label>
        <label class="field"><span>Columns (one per line)</span><textarea data-f="cols" rows="4">${esc((q.cols || []).join('\n'))}</textarea></label>
      </div>` : ''}
      ${['nps', 'csat', 'ces'].includes(q.type) ? `<p class="small muted">This is a CX metric question — its score (${q.type.toUpperCase()}) appears automatically on the Results summary and can drive workflows.</p>` : ''}
      <label class="inline"><input type="checkbox" data-f="allowComment" ${q.allowComment ? 'checked' : ''}> Allow an optional comment box</label>
    </div>`);
    const bind = (selector, prop, isCheckbox = false, transform = (v) => v) => {
      const input = card.querySelector(selector);
      if (!input) return;
      input.onchange = () => { q[prop] = transform(isCheckbox ? input.checked : input.value); save(); drawPages(); };
    };
    bind('[data-f="title"]', 'title');
    bind('[data-f="description"]', 'description');
    bind('[data-f="required"]', 'required', true);
    bind('[data-f="allowOther"]', 'allowOther', true);
    bind('[data-f="allowComment"]', 'allowComment', true);
    bind('[data-f="scale"]', 'scale', false, Number);
    bind('[data-f="min"]', 'min', false, Number);
    bind('[data-f="max"]', 'max', false, Number);
    bind('[data-f="rows"]', 'rows', false, (v) => v.split('\n').map((s) => s.trim()).filter(Boolean));
    bind('[data-f="cols"]', 'cols', false, (v) => v.split('\n').map((s) => s.trim()).filter(Boolean));
    if (hasOptions) {
      const $opts = card.querySelector('[data-role="opts"]');
      const drawOpts = () => {
        $opts.innerHTML = '';
        (q.options || []).forEach((opt, i) => {
          const row = el(`<div class="opt-row"><input value="${esc(opt)}"><button class="small danger">✕</button></div>`);
          row.querySelector('input').onchange = (e) => { q.options[i] = e.target.value; save(); drawPages(); };
          row.querySelector('button').onclick = () => { q.options.splice(i, 1); save(); drawOpts(); drawPages(); };
          $opts.appendChild(row);
        });
      };
      drawOpts();
      card.querySelector('[data-role="addopt"]').onclick = () => {
        q.options.push('Option ' + (q.options.length + 1)); save(); drawOpts(); drawPages();
      };
    }
    $ed.innerHTML = '';
    $ed.appendChild(card);

    const meta = el(`<div class="card">
      <h3>Survey details</h3>
      <label class="field"><span>Title</span><input id="stitle" value="${esc(survey.title)}"></label>
      <label class="field"><span>Description</span><textarea id="sdesc" rows="2">${esc(survey.description || '')}</textarea></label>
    </div>`);
    meta.querySelector('#stitle').onchange = (e) => { survey.title = e.target.value; save(); };
    meta.querySelector('#sdesc').onchange = (e) => { survey.description = e.target.value; save(); };
    $ed.appendChild(meta);
  }

  drawPages();
  drawEditor();
  layout(wrap, 'dashboard');
});

// ---------------------------------------------------------------------------
// logic
// ---------------------------------------------------------------------------
route('/s/:id/logic', async ({ id }) => {
  const { survey } = await GET(`/api/surveys/${id}`);
  const questions = survey.pages.flatMap((p) => p.questions.map((q) => ({ ...q, pageTitle: p.title })));
  const wrap = document.createElement('div');
  wrap.appendChild(surveyHeader(survey, 'logic'));

  const card = el(`<div class="card">
    <h2>Skip logic</h2>
    <p class="sub">Rules run when a respondent finishes the page containing the trigger question. First matching rule wins.</p>
    <div id="rules"></div>
    <button class="primary" id="addRule">+ Add rule</button>
  </div>`);

  async function save() { await PUT(`/api/surveys/${id}`, { logic: survey.logic }); }

  function drawRules() {
    const $rules = card.querySelector('#rules');
    $rules.innerHTML = survey.logic.length ? '' : '<div class="empty">No logic rules. The survey flows page by page.</div>';
    survey.logic.forEach((rule, i) => {
      const row = el(`<div class="card" style="background:var(--page)">
        <div class="flex">
          <span>If</span>
          <select data-f="questionId" style="width:auto;max-width:260px">
            ${questions.map((q) => `<option value="${q.id}" ${rule.questionId === q.id ? 'selected' : ''}>${esc(q.title.slice(0, 60))}</option>`).join('')}
          </select>
          <select data-f="op" style="width:auto">
            ${[['eq', 'equals'], ['neq', 'does not equal'], ['gt', '>'], ['gte', '≥'], ['lt', '<'], ['lte', '≤'], ['contains', 'contains'], ['answered', 'is answered']]
              .map(([v, l]) => `<option value="${v}" ${rule.op === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select>
          <input data-f="value" value="${esc(rule.value ?? '')}" style="width:140px" placeholder="value">
          <span>then</span>
          <select data-f="action" style="width:auto">
            <option value="jump_to_page" ${rule.action === 'jump_to_page' ? 'selected' : ''}>jump to page</option>
            <option value="end_survey" ${rule.action === 'end_survey' ? 'selected' : ''}>end survey</option>
            <option value="disqualify" ${rule.action === 'disqualify' ? 'selected' : ''}>disqualify</option>
          </select>
          <select data-f="targetPageId" style="width:auto">
            ${survey.pages.map((p, pi) => `<option value="${p.id}" ${rule.targetPageId === p.id ? 'selected' : ''}>Page ${pi + 1}: ${esc(p.title)}</option>`).join('')}
          </select>
          <button class="small danger right" data-role="del">✕ Remove</button>
        </div>
      </div>`);
      row.querySelectorAll('[data-f]').forEach((input) => {
        input.onchange = () => { rule[input.dataset.f] = input.value; save(); };
      });
      row.querySelector('[data-role="del"]').onclick = () => { survey.logic.splice(i, 1); save(); drawRules(); };
      $rules.appendChild(row);
    });
  }
  card.querySelector('#addRule').onclick = () => {
    if (!questions.length) return toast('Add questions first', true);
    survey.logic.push({
      questionId: questions[0].id, op: 'eq', value: '',
      action: 'jump_to_page', targetPageId: survey.pages[0].id
    });
    save(); drawRules();
  };
  drawRules();
  wrap.appendChild(card);

  wrap.appendChild(el(`<div class="card"><h3>Answer piping</h3>
    <p class="small">Insert <code class="inline">{{questionId}}</code> in any later question's text to show the respondent's earlier answer.
    Question ids are shown in the Build tab's editor panel.</p></div>`));
  layout(wrap, 'dashboard');
});

// ---------------------------------------------------------------------------
// theme
// ---------------------------------------------------------------------------
route('/s/:id/theme', async ({ id }) => {
  const { survey } = await GET(`/api/surveys/${id}`);
  const t = survey.theme;
  const wrap = document.createElement('div');
  wrap.appendChild(surveyHeader(survey, 'theme'));
  const card = el(`<div class="card"><h2>Branding & theme</h2>
    <div class="grid2">
      <label class="field"><span>Primary color</span><input type="color" data-f="primaryColor" value="${esc(t.primaryColor)}" style="height:38px"></label>
      <label class="field"><span>Background color</span><input type="color" data-f="backgroundColor" value="${esc(t.backgroundColor)}" style="height:38px"></label>
      <label class="field"><span>Text color</span><input type="color" data-f="textColor" value="${esc(t.textColor)}" style="height:38px"></label>
      <label class="field"><span>Font</span><select data-f="font">
        ${['system-ui', 'Georgia, serif', 'Helvetica, Arial, sans-serif', 'Courier New, monospace'].map((f) => `<option value="${f}" ${t.font === f ? 'selected' : ''}>${f.split(',')[0]}</option>`).join('')}
      </select></label>
      <label class="field"><span>Logo URL (shown at top)</span><input data-f="logoUrl" value="${esc(t.logoUrl || '')}" placeholder="https://…/logo.png"></label>
      <label class="field"><span>Submit button label</span><input data-f="submitLabel" value="${esc(t.submitLabel)}"></label>
      <label class="field"><span>Thank-you message</span><input data-f="thankYouMessage" value="${esc(t.thankYouMessage)}"></label>
    </div>
    <label class="inline"><input type="checkbox" data-f="showProgressBar" ${t.showProgressBar ? 'checked' : ''}> Show progress bar</label>
    <label class="inline"><input type="checkbox" data-f="oneQuestionPerPage" ${t.oneQuestionPerPage ? 'checked' : ''}> Focus mode: one question at a time (Zonka-style)</label>
    <p class="small muted mt">Changes save automatically and apply to all collectors immediately.</p>
  </div>`);
  card.querySelectorAll('[data-f]').forEach((input) => {
    input.onchange = async () => {
      t[input.dataset.f] = input.type === 'checkbox' ? input.checked : input.value;
      await PUT(`/api/surveys/${id}`, { theme: t });
      toast('Theme saved');
    };
  });
  wrap.appendChild(card);
  layout(wrap, 'dashboard');
});

// ---------------------------------------------------------------------------
// settings
// ---------------------------------------------------------------------------
route('/s/:id/settings', async ({ id }) => {
  const { survey } = await GET(`/api/surveys/${id}`);
  const s = survey.settings;
  const wrap = document.createElement('div');
  wrap.appendChild(surveyHeader(survey, 'settings'));
  const card = el(`<div class="card"><h2>Survey settings</h2>
    <label class="inline"><input type="checkbox" data-f="anonymous" ${s.anonymous ? 'checked' : ''}> Anonymous responses (never store email, name or IP)</label>
    <label class="inline"><input type="checkbox" data-f="showQuestionNumbers" ${s.showQuestionNumbers ? 'checked' : ''}> Show question numbers</label>
    <div class="grid2 mt">
      <label class="field"><span>Auto-close at (empty = never)</span><input type="datetime-local" data-f="closeAt" value="${s.closeAt ? esc(s.closeAt.slice(0, 16)) : ''}"></label>
      <label class="field"><span>Response limit / quota (empty = unlimited)</span><input type="number" data-f="responseLimit" value="${s.responseLimit ?? ''}" min="1"></label>
    </div>
  </div>`);
  card.querySelectorAll('[data-f]').forEach((input) => {
    input.onchange = async () => {
      let v = input.type === 'checkbox' ? input.checked : input.value;
      if (input.dataset.f === 'closeAt') v = v ? new Date(v).toISOString() : null;
      if (input.dataset.f === 'responseLimit') v = v ? Number(v) : null;
      s[input.dataset.f] = v;
      await PUT(`/api/surveys/${id}`, { settings: s });
      toast('Settings saved');
    };
  });
  wrap.appendChild(card);
  layout(wrap, 'dashboard');
});

// ---------------------------------------------------------------------------
// collect
// ---------------------------------------------------------------------------
route('/s/:id/collect', async ({ id }) => {
  const [{ survey }, { collectors }] = await Promise.all([
    GET(`/api/surveys/${id}`), GET(`/api/surveys/${id}/collectors`)
  ]);
  const wrap = document.createElement('div');
  wrap.appendChild(surveyHeader(survey, 'collect'));
  if (survey.status !== 'open') {
    wrap.appendChild(el('<div class="card" style="border-color:var(--warning)"><strong>Survey is not open.</strong> Respondents will see a "closed" page until you open it.</div>'));
  }
  const listCard = el(`<div class="card"><div class="spread"><h2 class="mb0">Collectors</h2>
    <div class="flex">
      <select id="newType" style="width:auto">
        <option value="link">Web link</option>
        <option value="email">Email campaign</option>
        <option value="kiosk">Kiosk / tablet (Zonka-style)</option>
        <option value="embed">Website embed</option>
      </select>
      <button class="primary" id="addCol">+ New collector</button>
    </div></div>
    <div id="cols" class="mt"></div>
  </div>`);
  const origin = location.origin;

  function collectorCard(c) {
    const url = `${origin}/s/${c.token}`;
    const kioskUrl = url + '?kiosk=1';
    const embed = `<iframe src="${url}" width="100%" height="600" frameborder="0"></iframe>`;
    const node = el(`<div class="card" style="background:var(--page)">
      <div class="spread">
        <div><strong>${esc(c.name)}</strong> <span class="pill">${c.type}</span>
          <span class="pill ${c.status === 'open' ? 'open' : 'closed'}">${c.status}</span>
          ${c.anonymous ? '<span class="pill">anonymous</span>' : ''}
          ${c.password ? '<span class="pill">password</span>' : ''}
        </div>
        <div class="flex">
          <span class="small muted">${c.responseCount} responses${c.maxResponses ? ' / ' + c.maxResponses : ''}</span>
          <button class="small" data-role="toggle">${c.status === 'open' ? 'Close' : 'Reopen'}</button>
          <button class="small danger" data-role="del">Delete</button>
        </div>
      </div>
      <div class="mt small">
        Share link: <code class="inline">${esc(url)}</code> <button class="small" data-copy="${esc(url)}">Copy</button>
        ${c.type === 'kiosk' ? `<div class="mt">Kiosk mode (auto-restarts after each response): <code class="inline">${esc(kioskUrl)}</code> <button class="small" data-copy="${esc(kioskUrl)}">Copy</button></div>` : ''}
        ${c.type === 'embed' ? `<div class="mt">Embed code: <code class="inline">${esc(embed)}</code> <button class="small" data-copy="${esc(embed)}">Copy</button></div>` : ''}
      </div>
      ${c.type === 'email' ? `<div class="mt">
        <label class="field"><span>Send invites (comma or newline separated emails — simulated outbox)</span>
        <textarea data-role="emails" rows="2" placeholder="alice@example.com, bob@example.com"></textarea></label>
        <button class="small primary" data-role="sendinv">Send invites</button>
        <span class="small muted" data-role="invstat"></span>
        <div data-role="invites" class="mt"></div>
      </div>` : ''}
    </div>`);
    node.querySelectorAll('[data-copy]').forEach((b) => {
      b.onclick = () => { navigator.clipboard.writeText(b.dataset.copy).then(() => toast('Copied')); };
    });
    node.querySelector('[data-role="toggle"]').onclick = async () => {
      await PUT(`/api/collectors/${c.id}`, { status: c.status === 'open' ? 'closed' : 'open' });
      render();
    };
    node.querySelector('[data-role="del"]').onclick = async () => {
      if (!confirm('Delete this collector? Its responses are kept.')) return;
      await DEL(`/api/collectors/${c.id}`); render();
    };
    if (c.type === 'email') {
      const drawInvites = async () => {
        const { invites } = await GET(`/api/collectors/${c.id}/invites`);
        const $inv = node.querySelector('[data-role="invites"]');
        if (!invites.length) { $inv.innerHTML = ''; return; }
        $inv.innerHTML = `<div class="table-scroll"><table class="data"><thead><tr><th>Email</th><th>Status</th><th>Sent</th><th>Invite link</th></tr></thead><tbody>
          ${invites.map((i) => `<tr><td>${esc(i.email)}</td><td><span class="pill ${i.status === 'responded' ? 'open' : ''}">${i.status}</span></td>
          <td>${fmtDate(i.sentAt)}</td><td><code class="inline">${esc(origin + '/s/' + c.token + '?i=' + i.inviteToken)}</code></td></tr>`).join('')}
        </tbody></table></div>`;
      };
      node.querySelector('[data-role="sendinv"]').onclick = async () => {
        const emails = node.querySelector('[data-role="emails"]').value;
        try {
          const { invites } = await POST(`/api/collectors/${c.id}/invites`, { emails });
          node.querySelector('[data-role="invstat"]').textContent = `${invites.length} invite(s) queued`;
          drawInvites();
        } catch (err) { toast(err.message, true); }
      };
      drawInvites();
    }
    return node;
  }

  const $cols = listCard.querySelector('#cols');
  if (!collectors.length) $cols.innerHTML = '<div class="empty">No collectors yet — create one to start collecting responses.</div>';
  collectors.forEach((c) => $cols.appendChild(collectorCard(c)));

  listCard.querySelector('#addCol').onclick = async () => {
    const type = listCard.querySelector('#newType').value;
    const name = prompt('Collector name:', { link: 'Web link', email: 'Email campaign', kiosk: 'Front-desk kiosk', embed: 'Website embed' }[type]);
    if (name === null) return;
    const body = { type, name };
    if (type === 'kiosk') body.anonymous = true;
    await POST(`/api/surveys/${id}/collectors`, body);
    render();
  };
  wrap.appendChild(listCard);
  layout(wrap, 'dashboard');
});

// ---------------------------------------------------------------------------
// results (summary / questions / responses / individual / trends / crosstab / export)
// ---------------------------------------------------------------------------
function filterBar(survey, collectors, onApply) {
  const node = el(`<div class="filters card mb0" style="margin-bottom:14px">
    <label class="field"><span>Collector</span><select data-f="collectorId"><option value="">All</option>
      ${collectors.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
    <label class="field"><span>Status</span><select data-f="status"><option value="">All</option>
      <option value="complete">Complete</option><option value="partial">Partial</option></select></label>
    <label class="field"><span>Sentiment</span><select data-f="sentiment"><option value="">All</option>
      <option>positive</option><option>neutral</option><option>negative</option></select></label>
    <label class="field"><span>From</span><input type="date" data-f="from"></label>
    <label class="field"><span>To</span><input type="date" data-f="to"></label>
    <label class="field"><span>Tag</span><input data-f="tag" placeholder="tag" style="width:100px"></label>
    <button class="primary small" data-role="apply">Apply</button>
    <button class="small" data-role="clear">Clear</button>
  </div>`);
  const collect = () => {
    const out = {};
    node.querySelectorAll('[data-f]').forEach((i) => { if (i.value) out[i.dataset.f] = i.value; });
    return out;
  };
  node.querySelector('[data-role="apply"]').onclick = () => onApply(collect());
  node.querySelector('[data-role="clear"]').onclick = () => {
    node.querySelectorAll('[data-f]').forEach((i) => { i.value = ''; });
    onApply({});
  };
  return node;
}
const qs = (f) => {
  const p = new URLSearchParams(f);
  const s = p.toString();
  return s ? '?' + s : '';
};

function resultTabs(id, active) {
  const tabs = [['summary', 'Summary'], ['questions', 'By question'], ['responses', 'Responses (line level)'],
    ['trends', 'Trends'], ['crosstab', 'Cross-tab'], ['export', 'Export']];
  return el(`<div class="tabs">${tabs.map(([k, l]) =>
    `<a href="#/s/${id}/results/${k}" class="${k === active ? 'active' : ''}">${l}</a>`).join('')}</div>`);
}
route('/s/:id/results', async ({ id }) => { location.hash = `#/s/${id}/results/summary`; });

async function resultsShell(id, active, buildContent) {
  const [{ survey }, { collectors }] = await Promise.all([
    GET(`/api/surveys/${id}`), GET(`/api/surveys/${id}/collectors`)
  ]);
  const wrap = document.createElement('div');
  wrap.appendChild(surveyHeader(survey, 'results'));
  wrap.appendChild(resultTabs(id, active));
  const content = document.createElement('div');
  let filter = {};
  const bar = filterBar(survey, collectors, async (f) => {
    filter = f;
    content.innerHTML = '<div class="empty">Loading…</div>';
    await buildContent(content, survey, filter);
  });
  wrap.appendChild(bar);
  wrap.appendChild(content);
  await buildContent(content, survey, filter);
  layout(wrap, 'dashboard');
}

function hbars(counts, total, colorVar = '--series-1') {
  const entries = Object.entries(counts);
  return entries.map(([label, n]) => {
    const pct = total ? Math.round((n / total) * 100) : 0;
    return `<div class="hbar" title="${esc(label)}: ${n} (${pct}%)">
      <span class="lbl">${esc(label)}</span>
      <span class="track"><span class="fill" style="width:${pct}%;background:var(${colorVar})"></span></span>
      <span class="val">${n} · ${pct}%</span>
    </div>`;
  }).join('');
}

route('/s/:id/results/summary', ({ id }) => resultsShell(id, 'summary', async (content, survey, filter) => {
  const { summary } = await GET(`/api/surveys/${id}/analytics/summary${qs(filter)}`);
  const m = summary.metrics;
  const senTotal = summary.sentiments.positive + summary.sentiments.neutral + summary.sentiments.negative;
  content.innerHTML = `
    <div class="stats">
      <div class="stat"><div class="label">Responses</div><div class="value">${summary.total}</div>
        <div class="hint">${summary.complete} complete · ${summary.partial} partial</div></div>
      <div class="stat"><div class="label">Completion rate</div><div class="value">${summary.completionRate ?? '—'}${summary.completionRate !== null ? '%' : ''}</div></div>
      <div class="stat"><div class="label">Avg. time</div><div class="value">${fmtDur(summary.avgDurationSec)}</div></div>
      ${m.nps ? `<div class="stat"><div class="label">NPS</div><div class="value nps-num">${m.nps.score ?? '—'}</div>
        <div class="hint">${m.nps.promoters} promoters · ${m.nps.passives} passives · ${m.nps.detractors} detractors</div></div>` : ''}
      ${m.csat ? `<div class="stat"><div class="label">CSAT</div><div class="value">${m.csat.score ?? '—'}${m.csat.score !== null ? '%' : ''}</div></div>` : ''}
      ${m.ces ? `<div class="stat"><div class="label">CES</div><div class="value">${m.ces.score ?? '—'}${m.ces.score !== null ? '%' : ''}</div></div>` : ''}
    </div>
    ${m.nps ? `<div class="card"><h3>NPS breakdown — ${esc(m.nps.title)}</h3>
      <div class="seg">
        <div style="flex:${m.nps.detractors || 0};background:var(--critical)" title="Detractors: ${m.nps.detractors}"></div>
        <div style="flex:${m.nps.passives || 0};background:var(--series-4)" title="Passives: ${m.nps.passives}"></div>
        <div style="flex:${m.nps.promoters || 0};background:var(--good)" title="Promoters: ${m.nps.promoters}"></div>
      </div>
      <div class="legend">
        <span class="key"><span class="swatch" style="background:var(--critical)"></span>Detractors (0–6): ${m.nps.detractors}</span>
        <span class="key"><span class="swatch" style="background:var(--series-4)"></span>Passives (7–8): ${m.nps.passives}</span>
        <span class="key"><span class="swatch" style="background:var(--good)"></span>Promoters (9–10): ${m.nps.promoters}</span>
      </div></div>` : ''}
    ${senTotal ? `<div class="card"><h3>Text sentiment (keyword analysis of open answers)</h3>
      ${hbars({ Positive: summary.sentiments.positive, Neutral: summary.sentiments.neutral, Negative: summary.sentiments.negative }, senTotal, '--series-5')}
    </div>` : ''}
    ${!summary.total ? '<div class="empty">No responses yet. Share a collector link from the Collect tab.</div>' : ''}
  `;
}));

route('/s/:id/results/questions', ({ id }) => resultsShell(id, 'questions', async (content, survey, filter) => {
  const { questions, responseCount } = await GET(`/api/surveys/${id}/analytics/questions${qs(filter)}`);
  content.innerHTML = '';
  content.appendChild(el(`<p class="sub">${responseCount} response(s) in scope.</p>`));
  questions.forEach((qa, i) => {
    const card = document.createElement('div');
    card.className = 'card';
    let inner = `<h3>Q${i + 1}. ${esc(qa.title)} <span class="muted small">(${esc(TYPE_LABEL[qa.type] || qa.type)} · ${qa.answered} answered, ${qa.skipped} skipped)</span></h3>`;
    if (qa.counts) {
      inner += hbars(qa.counts, qa.answered);
      if (qa.otherCount) inner += `<p class="small muted">Other: ${qa.otherCount} — ${qa.otherTexts.slice(0, 5).map(esc).join(' · ')}</p>`;
    } else if (qa.distribution) {
      inner += `<p><strong>Average: ${qa.average ?? '—'}</strong> (min ${qa.min ?? '—'}, max ${qa.max ?? '—'})`;
      if (qa.npsScore !== undefined) inner += ` · <strong>NPS ${qa.npsScore ?? '—'}</strong>`;
      if (qa.csatScore !== undefined) inner += ` · <strong>CSAT ${qa.csatScore ?? '—'}%</strong>`;
      if (qa.cesScore !== undefined) inner += ` · <strong>CES ${qa.cesScore ?? '—'}%</strong>`;
      inner += '</p>';
      const keys = Object.keys(qa.distribution).map(Number).sort((a, b) => a - b);
      inner += hbars(Object.fromEntries(keys.map((k) => [String(k), qa.distribution[k]])), qa.answered);
    } else if (qa.grid) {
      const cols = Object.keys(Object.values(qa.grid)[0] || {});
      inner += `<div class="table-scroll"><table class="data"><thead><tr><th></th>${cols.map((c) => `<th class="num">${esc(c)}</th>`).join('')}</tr></thead><tbody>
        ${Object.entries(qa.grid).map(([row, cells]) => `<tr><td><strong>${esc(row)}</strong></td>${cols.map((c) => `<td class="num">${cells[c] || 0}</td>`).join('')}</tr>`).join('')}
      </tbody></table></div>`;
    } else if (qa.averageRank) {
      const sorted = Object.entries(qa.averageRank).filter(([, v]) => v !== null).sort((a, b) => a[1] - b[1]);
      inner += `<p class="small muted">Lower average rank = ranked higher.</p>` +
        sorted.map(([opt, avg], idx) => `<div class="hbar"><span class="lbl">${idx + 1}. ${esc(opt)}</span>
          <span class="track"><span class="fill" style="width:${Math.max(4, 100 - (avg - 1) * 20)}%;background:var(--series-7)"></span></span>
          <span class="val">avg ${avg}</span></div>`).join('');
    } else if (qa.latest) {
      inner += qa.latest.length
        ? `<div class="table-scroll"><table class="data"><thead><tr><th>Answer</th><th>Sentiment</th><th>When</th><th></th></tr></thead><tbody>
          ${qa.latest.map((t) => `<tr><td>${esc(t.value)}</td>
            <td>${t.sentiment ? `<span class="pill ${t.sentiment}">${t.sentiment}</span>` : ''}</td>
            <td class="small muted">${fmtDate(t.submittedAt)}</td>
            <td><a href="#/r/${t.responseId}">view response</a></td></tr>`).join('')}
        </tbody></table></div>`
        : '<p class="muted">No answers.</p>';
    }
    card.innerHTML = inner;
    content.appendChild(card);
  });
  if (!questions.length) content.innerHTML = '<div class="empty">No questions in this survey.</div>';
}));

route('/s/:id/results/responses', ({ id }) => resultsShell(id, 'responses', async (content, survey, filter) => {
  let page = 1;
  async function draw() {
    const data = await GET(`/api/surveys/${id}/responses${qs({ ...filter, page, pageSize: 25 })}`);
    content.innerHTML = '';
    const card = el(`<div class="card">
      <div class="spread"><h3 class="mb0">Response inbox — ${data.total} total</h3>
        <span class="small muted">Click a row for the full line-level record.</span></div>
      <div class="table-scroll mt"><table class="data"><thead><tr>
        <th>Submitted</th><th>Collector</th><th>Channel</th><th>Status</th><th>Sentiment</th><th>Tags</th><th>Respondent</th><th class="num">Answers</th><th class="num">Time</th>
      </tr></thead><tbody>
      ${data.responses.map((r) => `<tr class="click" data-id="${r.id}">
        <td>${fmtDate(r.submittedAt)}</td>
        <td>${esc(r.collector)}</td>
        <td><span class="pill">${esc(r.channel || '—')}</span></td>
        <td><span class="pill ${r.status === 'complete' ? 'open' : ''}">${r.status}</span></td>
        <td>${r.sentiment ? `<span class="pill ${r.sentiment}">${r.sentiment}</span>` : '<span class="muted">—</span>'}</td>
        <td>${(r.tags || []).map((t) => `<span class="pill tag">${esc(t)}</span>`).join(' ')}</td>
        <td>${esc(r.respondent?.email || 'anonymous')}</td>
        <td class="num">${r.answerCount}</td>
        <td class="num">${fmtDur(r.durationSec)}</td>
      </tr>`).join('')}
      </tbody></table></div>
      <div class="flex mt">
        <button class="small" data-role="prev" ${page <= 1 ? 'disabled' : ''}>← Prev</button>
        <span class="small muted">Page ${page} of ${Math.max(1, Math.ceil(data.total / 25))}</span>
        <button class="small" data-role="next" ${page * 25 >= data.total ? 'disabled' : ''}>Next →</button>
      </div>
    </div>`);
    if (!data.responses.length) card.querySelector('tbody').innerHTML = '<tr><td colspan="9" class="empty">No responses match the filter.</td></tr>';
    card.querySelectorAll('tr.click').forEach((tr) => { tr.onclick = () => { location.hash = `#/r/${tr.dataset.id}`; }; });
    card.querySelector('[data-role="prev"]').onclick = () => { page--; draw(); };
    card.querySelector('[data-role="next"]').onclick = () => { page++; draw(); };
    content.appendChild(card);
  }
  await draw();
}));

route('/s/:id/results/trends', ({ id }) => resultsShell(id, 'trends', async (content, survey, filter) => {
  const { trends } = await GET(`/api/surveys/${id}/analytics/trends${qs(filter)}`);
  if (!trends.length) { content.innerHTML = '<div class="empty">No responses yet.</div>'; return; }
  const maxResp = Math.max(...trends.map((t) => t.responses));
  const hasNps = trends.some((t) => t.nps !== null);
  content.innerHTML = `
    <div class="card"><h3>Responses per day</h3>
      <div class="trend">${trends.map((t) => `<div class="bar" style="height:${Math.max(2, (t.responses / maxResp) * 100)}%">
        <span class="tip">${t.date}: ${t.responses} responses (${t.complete} complete)</span></div>`).join('')}</div>
      <div class="axis-labels"><span>${trends[0].date}</span><span>${trends[trends.length - 1].date}</span></div>
    </div>
    ${hasNps ? `<div class="card"><h3>NPS by day</h3>
      <div class="trend">${trends.map((t) => t.nps === null
        ? '<div class="bar" style="height:2%;background:var(--grid)"><span class="tip">' + t.date + ': no NPS data</span></div>'
        : `<div class="bar" style="height:${Math.max(2, ((t.nps + 100) / 200) * 100)}%;background:${t.nps >= 0 ? 'var(--good)' : 'var(--critical)'}">
            <span class="tip">${t.date}: NPS ${t.nps}</span></div>`).join('')}</div>
      <div class="axis-labels"><span>${trends[0].date}</span><span>−100 → +100 scale</span><span>${trends[trends.length - 1].date}</span></div>
      <div class="legend">
        <span class="key"><span class="swatch" style="background:var(--good)"></span>NPS ≥ 0</span>
        <span class="key"><span class="swatch" style="background:var(--critical)"></span>NPS &lt; 0</span>
      </div>
    </div>` : ''}
    <div class="card"><h3>Daily detail</h3><div class="table-scroll"><table class="data">
      <thead><tr><th>Date</th><th class="num">Responses</th><th class="num">Complete</th><th class="num">NPS</th><th class="num">CSAT %</th></tr></thead>
      <tbody>${trends.map((t) => `<tr><td>${t.date}</td><td class="num">${t.responses}</td><td class="num">${t.complete}</td>
        <td class="num">${t.nps ?? '—'}</td><td class="num">${t.csat ?? '—'}</td></tr>`).join('')}</tbody>
    </table></div></div>`;
}));

route('/s/:id/results/crosstab', ({ id }) => resultsShell(id, 'crosstab', async (content, survey, filter) => {
  const questions = survey.pages.flatMap((p) => p.questions).filter((q) => !['statement', 'textarea', 'text'].includes(q.type));
  content.innerHTML = '';
  const picker = el(`<div class="card"><h3>Cross-tabulate two questions</h3>
    <div class="flex">
      <label class="field" style="flex:1"><span>Rows</span><select data-f="x">${questions.map((q) => `<option value="${q.id}">${esc(q.title.slice(0, 70))}</option>`).join('')}</select></label>
      <label class="field" style="flex:1"><span>Columns</span><select data-f="y">${questions.map((q, i) => `<option value="${q.id}" ${i === 1 ? 'selected' : ''}>${esc(q.title.slice(0, 70))}</option>`).join('')}</select></label>
      <button class="primary" data-role="go">Run</button>
    </div>
    <div data-role="out" class="mt"></div>
  </div>`);
  const run = async () => {
    const x = picker.querySelector('[data-f="x"]').value;
    const y = picker.querySelector('[data-f="y"]').value;
    if (!x || !y) return;
    const { crosstab } = await GET(`/api/surveys/${id}/analytics/crosstab${qs({ ...filter, x, y })}`);
    const $out = picker.querySelector('[data-role="out"]');
    if (!crosstab.x.keys.length) { $out.innerHTML = '<div class="empty">No overlapping answers.</div>'; return; }
    $out.innerHTML = `<div class="table-scroll"><table class="data">
      <thead><tr><th>${esc(crosstab.x.title)} ↓ / ${esc(crosstab.y.title)} →</th>
        ${crosstab.y.keys.map((k) => `<th class="num">${esc(k)}</th>`).join('')}<th class="num">Total</th></tr></thead>
      <tbody>${crosstab.x.keys.map((xk) => {
        const row = crosstab.y.keys.map((yk) => crosstab.table[xk]?.[yk] || 0);
        return `<tr><td><strong>${esc(xk)}</strong></td>${row.map((n) => `<td class="num">${n}</td>`).join('')}
          <td class="num"><strong>${row.reduce((s, n) => s + n, 0)}</strong></td></tr>`;
      }).join('')}</tbody></table></div>`;
  };
  picker.querySelector('[data-role="go"]').onclick = run;
  content.appendChild(picker);
  if (questions.length >= 2) run();
  else picker.querySelector('[data-role="out"]').innerHTML = '<div class="empty">Need at least two closed-ended questions.</div>';
}));

route('/s/:id/results/export', ({ id }) => resultsShell(id, 'export', async (content, survey, filter) => {
  const q = qs(filter);
  const withAuth = async (path, filename) => {
    const res = await fetch(path, { headers: { Authorization: 'Bearer ' + auth.token } });
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  content.innerHTML = '';
  const card = el(`<div class="card"><h3>Export responses</h3>
    <p class="sub">Exports respect the filters above.</p>
    <div class="row">
      <div class="card"><h3>Wide CSV</h3><p class="small">One row per response, one column per question — for spreadsheets and BI tools.</p>
        <button class="primary" data-role="wide">Download wide CSV</button></div>
      <div class="card"><h3>Line-level CSV</h3><p class="small">One row per individual answer line: matrix rows, each checkbox selection and each ranking position get their own line, with per-line sentiment.</p>
        <button class="primary" data-role="lines">Download line-level CSV</button></div>
      <div class="card"><h3>JSON</h3><p class="small">Full survey definition plus raw responses with metadata — for the API-minded.</p>
        <button class="primary" data-role="json">Download JSON</button></div>
    </div>
    <p class="small muted mt">Programmatic access: use your API key from the Account page with header <code class="inline">X-Api-Key</code> against the same endpoints.</p>
  </div>`);
  card.querySelector('[data-role="wide"]').onclick = () => withAuth(`/api/surveys/${id}/export/wide.csv${q}`, `${survey.title}-responses.csv`);
  card.querySelector('[data-role="lines"]').onclick = () => withAuth(`/api/surveys/${id}/export/lines.csv${q}`, `${survey.title}-lines.csv`);
  card.querySelector('[data-role="json"]').onclick = () => withAuth(`/api/surveys/${id}/export.json${q}`, `${survey.title}.json`);
  content.appendChild(card);
}));

// ---------------------------------------------------------------------------
// individual response — the line-level record
// ---------------------------------------------------------------------------
route('/r/:id', async ({ id }) => {
  const { response: r } = await GET(`/api/responses/${id}`);
  const wrap = el(`<div>
    <p><a href="#/s/${r.surveyId}/results/responses">← Back to responses</a></p>
    <div class="spread"><h1>Response <code class="inline">${r.id}</code></h1>
      <button class="danger" id="delResp">Delete response</button></div>
    <div class="grid2">
      <div class="card"><h3>Metadata</h3>
        <dl class="kv">
          <dt>Survey</dt><dd>${esc(r.surveyTitle)}</dd>
          <dt>Collector</dt><dd>${esc(r.collector?.name || '—')} (${esc(r.collector?.type || '—')})</dd>
          <dt>Status</dt><dd><span class="pill ${r.status === 'complete' ? 'open' : ''}">${r.status}</span>
            ${r.meta.disqualified ? '<span class="pill closed">disqualified</span>' : ''}</dd>
          <dt>Respondent</dt><dd>${esc(r.respondent?.email || 'anonymous')}${r.respondent?.name ? ' · ' + esc(r.respondent.name) : ''}</dd>
          <dt>Started</dt><dd>${fmtDate(r.meta.startedAt)}</dd>
          <dt>Submitted</dt><dd>${fmtDate(r.meta.submittedAt)}</dd>
          <dt>Duration</dt><dd>${fmtDur(r.meta.durationSec)}</dd>
          <dt>Device</dt><dd>${esc(r.meta.device || '—')} · ${esc(r.meta.channel || '—')} channel</dd>
          <dt>IP</dt><dd>${esc(r.meta.ip || 'not stored')}</dd>
          <dt>Sentiment</dt><dd>${r.sentiment ? `<span class="pill ${r.sentiment}">${r.sentiment}</span>` : '—'}</dd>
        </dl>
      </div>
      <div class="card"><h3>Tags & notes</h3>
        <div class="flex"><input id="tagInput" placeholder="add tag and press Enter" style="max-width:220px">
          <span id="tagList">${(r.tags || []).map((t) => `<span class="pill tag" data-tag="${esc(t)}">${esc(t)} ✕</span>`).join(' ')}</span></div>
        <div class="mt">
          <div id="notes">${(r.notes || []).map((n) => `<p class="small"><strong>${esc(n.userName)}</strong> <span class="muted">${fmtDate(n.at)}</span><br>${esc(n.text)}</p>`).join('')}</div>
          <div class="flex"><input id="noteInput" placeholder="add an internal note"><button class="small" id="noteBtn">Add note</button></div>
        </div>
      </div>
    </div>
    <div class="card"><h3>Answers — every line</h3><div id="lines"></div></div>
  </div>`);

  const $lines = wrap.querySelector('#lines');
  let currentPage = null;
  for (const line of r.lines) {
    if (line.pageTitle !== currentPage) {
      currentPage = line.pageTitle;
      $lines.appendChild(el(`<h3 class="mt muted">${esc(currentPage)}</h3>`));
    }
    let valueHtml;
    if (!line.answered) valueHtml = '<span class="no-answer">Not answered</span>';
    else if (Array.isArray(line.value)) valueHtml = line.value.map((v, i) => `<div>· ${line.type === 'ranking' ? `<strong>#${i + 1}</strong> ` : ''}${esc(v)}</div>`).join('');
    else if (line.value && typeof line.value === 'object') {
      valueHtml = `<table class="data" style="max-width:500px">${Object.entries(line.value).map(([k, v]) => `<tr><td>${esc(k)}</td><td><strong>${esc(v)}</strong></td></tr>`).join('')}</table>`;
    } else valueHtml = `<strong>${esc(line.value)}</strong>`;
    $lines.appendChild(el(`<div class="line-item">
      <div class="q">${esc(line.questionTitle)} <span class="muted small">(${esc(TYPE_LABEL[line.type] || line.type)})</span>
        ${line.sentiment ? `<span class="pill ${line.sentiment}">${line.sentiment}</span>` : ''}</div>
      <div class="a">${valueHtml}</div>
      ${line.comment ? `<div class="small muted">Comment: ${esc(line.comment)}</div>` : ''}
    </div>`));
  }

  const saveTags = async (tags) => {
    await PUT(`/api/responses/${r.id}/tags`, { tags });
    render();
  };
  wrap.querySelector('#tagInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.value.trim()) saveTags([...(r.tags || []), e.target.value.trim()]);
  });
  wrap.querySelectorAll('[data-tag]').forEach((p) => {
    p.style.cursor = 'pointer';
    p.onclick = () => saveTags((r.tags || []).filter((t) => t !== p.dataset.tag));
  });
  wrap.querySelector('#noteBtn').onclick = async () => {
    const text = wrap.querySelector('#noteInput').value.trim();
    if (!text) return;
    await POST(`/api/responses/${r.id}/notes`, { text });
    render();
  };
  wrap.querySelector('#delResp').onclick = async () => {
    if (!confirm('Delete this response permanently?')) return;
    await DEL(`/api/responses/${r.id}`);
    location.hash = `#/s/${r.surveyId}/results/responses`;
  };
  layout(wrap, 'dashboard');
});

// ---------------------------------------------------------------------------
// workflows
// ---------------------------------------------------------------------------
route('/s/:id/workflows', async ({ id }) => {
  const [{ survey }, { workflows }] = await Promise.all([
    GET(`/api/surveys/${id}`), GET(`/api/surveys/${id}/workflows`)
  ]);
  const questions = survey.pages.flatMap((p) => p.questions).filter((q) => q.type !== 'statement');
  const wrap = document.createElement('div');
  wrap.appendChild(surveyHeader(survey, 'workflows'));

  const list = el(`<div class="card"><div class="spread"><h2 class="mb0">Workflows & alerts</h2>
    <button class="primary" id="addWf">+ New workflow</button></div>
    <p class="sub">Zonka-style automation: when a response matches a condition, raise an alert, queue a webhook or send a notification email.</p>
    <div id="wfList" class="mt"></div>
  </div>`);

  function wfRow(wf) {
    const cond = wf.condition || {};
    const condText = cond.kind === 'sentiment' ? `sentiment is ${cond.value}`
      : cond.kind === 'nps_segment' ? `NPS segment is ${cond.value}`
      : `answer to "${esc(questions.find((q) => q.id === cond.questionId)?.title?.slice(0, 40) || cond.questionId)}" ${cond.op} ${esc(cond.value ?? '')}`;
    const node = el(`<div class="card" style="background:var(--page)">
      <div class="spread">
        <div><strong>${esc(wf.name)}</strong> ${wf.enabled ? '<span class="pill open">enabled</span>' : '<span class="pill">disabled</span>'}
          <div class="small muted">If ${condText} → ${(wf.actions || []).map((a) => a.type).join(', ')}
          · fired ${wf.fireCount || 0}×${wf.lastFiredAt ? ', last ' + fmtDate(wf.lastFiredAt) : ''}</div>
        </div>
        <div class="flex">
          <button class="small" data-role="toggle">${wf.enabled ? 'Disable' : 'Enable'}</button>
          <button class="small danger" data-role="del">Delete</button>
        </div>
      </div>
    </div>`);
    node.querySelector('[data-role="toggle"]').onclick = async () => {
      await PUT(`/api/workflows/${wf.id}`, { enabled: !wf.enabled }); render();
    };
    node.querySelector('[data-role="del"]').onclick = async () => {
      await DEL(`/api/workflows/${wf.id}`); render();
    };
    return node;
  }

  const $list = list.querySelector('#wfList');
  if (!workflows.length) $list.innerHTML = '<div class="empty">No workflows. Try: alert me whenever an NPS detractor responds.</div>';
  workflows.forEach((wf) => $list.appendChild(wfRow(wf)));

  const builder = el(`<div class="card" style="display:none"><h3>New workflow</h3>
    <label class="field"><span>Name</span><input data-f="name" value="Detractor alert"></label>
    <div class="flex">
      <label class="field" style="flex:1"><span>Condition type</span>
        <select data-f="kind">
          <option value="nps_segment">NPS segment</option>
          <option value="sentiment">Sentiment</option>
          <option value="answer">Answer to a question</option>
        </select></label>
      <label class="field" style="flex:1" data-show="nps_segment"><span>Segment</span>
        <select data-f="segment"><option value="detractor">Detractor (0–6)</option><option value="passive">Passive (7–8)</option><option value="promoter">Promoter (9–10)</option></select></label>
      <label class="field" style="flex:1;display:none" data-show="sentiment"><span>Sentiment</span>
        <select data-f="sent"><option>negative</option><option>neutral</option><option>positive</option></select></label>
      <span data-show="answer" style="display:none;flex:2" class="flex">
        <label class="field" style="flex:2"><span>Question</span>
          <select data-f="questionId">${questions.map((q) => `<option value="${q.id}">${esc(q.title.slice(0, 60))}</option>`).join('')}</select></label>
        <label class="field"><span>Operator</span>
          <select data-f="op"><option value="eq">=</option><option value="neq">≠</option><option value="lte">≤</option><option value="gte">≥</option><option value="contains">contains</option></select></label>
        <label class="field"><span>Value</span><input data-f="value"></label>
      </span>
    </div>
    <div class="flex">
      <label class="inline"><input type="checkbox" data-f="actAlert" checked> Raise in-app alert</label>
      <label class="inline"><input type="checkbox" data-f="actWebhook"> Queue webhook</label>
      <input data-f="webhookUrl" placeholder="https://hooks.example.com/…" style="max-width:260px;display:none">
      <label class="inline"><input type="checkbox" data-f="actEmail"> Email notification</label>
      <input data-f="emailTo" placeholder="ops@company.com" style="max-width:220px;display:none">
    </div>
    <label class="field mt"><span>Alert message (supports {{survey}}, {{response_id}}, {{email}})</span>
      <input data-f="message" value="Detractor response on {{survey}} from {{email}}"></label>
    <div class="flex"><button class="primary" data-role="create">Create workflow</button>
      <button data-role="cancel">Cancel</button></div>
  </div>`);
  const kindSel = builder.querySelector('[data-f="kind"]');
  kindSel.onchange = () => {
    builder.querySelectorAll('[data-show]').forEach((n) => {
      n.style.display = n.dataset.show === kindSel.value ? '' : 'none';
    });
  };
  builder.querySelector('[data-f="actWebhook"]').onchange = (e) => {
    builder.querySelector('[data-f="webhookUrl"]').style.display = e.target.checked ? '' : 'none';
  };
  builder.querySelector('[data-f="actEmail"]').onchange = (e) => {
    builder.querySelector('[data-f="emailTo"]').style.display = e.target.checked ? '' : 'none';
  };
  builder.querySelector('[data-role="cancel"]').onclick = () => { builder.style.display = 'none'; };
  builder.querySelector('[data-role="create"]').onclick = async () => {
    const v = (f) => builder.querySelector(`[data-f="${f}"]`).value;
    const checked = (f) => builder.querySelector(`[data-f="${f}"]`).checked;
    let condition;
    if (kindSel.value === 'nps_segment') condition = { kind: 'nps_segment', value: v('segment') };
    else if (kindSel.value === 'sentiment') condition = { kind: 'sentiment', value: v('sent') };
    else condition = { kind: 'answer', questionId: v('questionId'), op: v('op'), value: v('value') };
    const actions = [];
    if (checked('actAlert')) actions.push({ type: 'alert', message: v('message'), severity: 'warning' });
    if (checked('actWebhook')) actions.push({ type: 'webhook', url: v('webhookUrl') });
    if (checked('actEmail')) actions.push({ type: 'email', to: v('emailTo'), message: v('message') });
    if (!actions.length) return toast('Pick at least one action', true);
    try {
      await POST(`/api/surveys/${id}/workflows`, { name: v('name'), condition, actions });
      toast('Workflow created');
      render();
    } catch (err) { toast(err.message, true); }
  };
  list.querySelector('#addWf').onclick = () => {
    if (!questions.length && kindSel.value === 'answer') toast('Add questions first', true);
    builder.style.display = '';
    builder.scrollIntoView({ behavior: 'smooth' });
  };
  wrap.appendChild(list);
  wrap.appendChild(builder);
  layout(wrap, 'dashboard');
});

// ---------------------------------------------------------------------------
// alerts inbox
// ---------------------------------------------------------------------------
route('/alerts', async () => {
  const { alerts } = await GET('/api/alerts');
  const node = el(`<div><h1>Alerts</h1><p class="sub">Fired by your survey workflows — e.g. detractor responses that need follow-up.</p>
    <div class="card">${alerts.length ? `<div class="table-scroll"><table class="data"><thead><tr>
      <th></th><th>When</th><th>Workflow</th><th>Message</th><th></th></tr></thead><tbody>
      ${alerts.map((a) => `<tr style="${a.read ? 'opacity:.6' : ''}">
        <td>${a.read ? '' : '<span class="badge">new</span>'}</td>
        <td>${fmtDate(a.createdAt)}</td>
        <td>${esc(a.workflowName || '')}</td>
        <td>${esc(a.message)}</td>
        <td class="flex"><a href="#/r/${a.responseId}">View response</a>
          ${a.read ? '' : `<button class="small" data-id="${a.id}">Mark read</button>`}</td>
      </tr>`).join('')}</tbody></table></div>` : '<div class="empty">No alerts. Create a workflow on a survey to start receiving them.</div>'}
    </div></div>`);
  node.querySelectorAll('button[data-id]').forEach((b) => {
    b.onclick = async () => { await POST(`/api/alerts/${b.dataset.id}/read`); await refreshAlertsBadge(); render(); };
  });
  layout(node, 'alerts');
});

// ---------------------------------------------------------------------------
// outbox (simulated email + webhook deliveries)
// ---------------------------------------------------------------------------
route('/outbox', async () => {
  const [{ emails }, logsRes] = await Promise.all([
    GET('/api/admin/outbox').catch(() => ({ emails: [] })),
    GET('/api/webhook-logs').catch(() => ({ logs: [] }))
  ]);
  const node = el(`<div><h1>Outbox</h1>
    <p class="sub">This demo deployment simulates delivery: invites and notifications are recorded here instead of being sent. Wire up SMTP or a webhook worker for production.</p>
    <div class="card"><h3>Emails (${emails.length})</h3>
      ${emails.length ? `<div class="table-scroll"><table class="data"><thead><tr><th>To</th><th>Kind</th><th>Subject</th><th>Status</th><th>Queued</th></tr></thead><tbody>
      ${emails.slice(0, 100).map((e) => `<tr><td>${esc(e.email)}</td><td><span class="pill">${esc(e.kind || 'invite')}</span></td>
        <td>${esc(e.subject || '')}</td><td><span class="pill ${e.status === 'responded' ? 'open' : ''}">${esc(e.status)}</span></td><td>${fmtDate(e.sentAt)}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">No emails queued.</div>'}
    </div>
    <div class="card"><h3>Webhook deliveries (${logsRes.logs.length})</h3>
      ${logsRes.logs.length ? `<div class="table-scroll"><table class="data"><thead><tr><th>URL</th><th>Event</th><th>Status</th><th>When</th></tr></thead><tbody>
      ${logsRes.logs.slice(0, 100).map((l) => `<tr><td><code class="inline">${esc(l.url || '—')}</code></td>
        <td>${esc(l.payload?.event || '')}</td><td><span class="pill">${esc(l.status)}</span></td><td>${fmtDate(l.createdAt)}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">No webhook deliveries.</div>'}
    </div>
  </div>`);
  layout(node, 'outbox');
});

// ---------------------------------------------------------------------------
// account
// ---------------------------------------------------------------------------
route('/account', async () => {
  const { user } = await GET('/api/auth/me');
  const node = el(`<div><h1>Account</h1>
    <div class="card"><h3>Profile</h3>
      <dl class="kv">
        <dt>Name</dt><dd>${esc(user.name)}</dd>
        <dt>Email</dt><dd>${esc(user.email)}</dd>
        <dt>Role</dt><dd><span class="pill">${esc(user.role)}</span></dd>
        <dt>Member since</dt><dd>${fmtDate(user.createdAt)}</dd>
      </dl>
    </div>
    <div class="card"><h3>API access</h3>
      <p class="small">Use this key with the <code class="inline">X-Api-Key</code> header against any <code class="inline">/api/…</code> endpoint, e.g. exports for BI pipelines.</p>
      <p><code class="inline">${esc(user.apiKey)}</code></p>
      <button id="rotate">Rotate key</button>
    </div>
    <div class="card"><h3>Appearance</h3>
      <div class="flex">
        <button data-theme="">System theme</button>
        <button data-theme="light">Light</button>
        <button data-theme="dark">Dark</button>
      </div>
    </div>
  </div>`);
  node.querySelector('#rotate').onclick = async () => {
    if (!confirm('Rotate API key? The old key stops working immediately.')) return;
    await POST('/api/auth/apikey');
    toast('API key rotated'); render();
  };
  node.querySelectorAll('[data-theme]').forEach((b) => {
    b.onclick = () => {
      const t = b.dataset.theme;
      if (t) { document.documentElement.dataset.theme = t; localStorage.setItem('sf_theme', t); }
      else { delete document.documentElement.dataset.theme; localStorage.removeItem('sf_theme'); }
    };
  });
  layout(node, 'account');
});

// ---------------------------------------------------------------------------
// admin
// ---------------------------------------------------------------------------
route('/admin', async () => {
  if (auth.user?.role !== 'admin') { location.hash = '#/dashboard'; return; }
  const [{ users }, { logs }] = await Promise.all([GET('/api/admin/users'), GET('/api/admin/audit')]);
  const node = el(`<div><h1>Workspace admin</h1>
    <div class="card"><h3>Users (${users.length})</h3>
      <div class="table-scroll"><table class="data"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Joined</th><th></th></tr></thead><tbody>
      ${users.map((u) => `<tr>
        <td>${esc(u.name)}</td><td>${esc(u.email)}</td>
        <td><select data-role-for="${u.id}" style="width:auto">
          ${['admin', 'creator', 'viewer'].map((r) => `<option ${u.role === r ? 'selected' : ''}>${r}</option>`).join('')}
        </select></td>
        <td>${u.disabled ? '<span class="pill closed">disabled</span>' : '<span class="pill open">active</span>'}</td>
        <td>${fmtDate(u.createdAt)}</td>
        <td><button class="small" data-toggle="${u.id}" data-disabled="${u.disabled ? 1 : 0}">${u.disabled ? 'Enable' : 'Disable'}</button></td>
      </tr>`).join('')}</tbody></table></div>
      <p class="small muted">Roles: <strong>admin</strong> manages everything · <strong>creator</strong> builds own surveys · <strong>viewer</strong> read-only across the workspace.</p>
    </div>
    <div class="card"><h3>Audit log (last ${logs.length})</h3>
      <div class="table-scroll"><table class="data"><thead><tr><th>When</th><th>User</th><th>Action</th><th>Target</th></tr></thead><tbody>
      ${logs.slice(0, 100).map((l) => `<tr><td>${fmtDate(l.at)}</td><td>${esc(l.userEmail)}</td>
        <td><code class="inline">${esc(l.action)}</code></td><td class="small muted">${esc(l.target)}</td></tr>`).join('')}
      </tbody></table></div>
    </div>
  </div>`);
  node.querySelectorAll('select[data-role-for]').forEach((sel) => {
    sel.onchange = async () => {
      try { await PUT(`/api/admin/users/${sel.dataset.roleFor}`, { role: sel.value }); toast('Role updated'); }
      catch (err) { toast(err.message, true); render(); }
    };
  });
  node.querySelectorAll('button[data-toggle]').forEach((b) => {
    b.onclick = async () => {
      try {
        await PUT(`/api/admin/users/${b.dataset.toggle}`, { disabled: b.dataset.disabled !== '1' });
        render();
      } catch (err) { toast(err.message, true); }
    };
  });
  layout(node, 'admin');
});

// ---------------------------------------------------------------------------
// boot
// ---------------------------------------------------------------------------
const savedTheme = localStorage.getItem('sf_theme');
if (savedTheme) document.documentElement.dataset.theme = savedTheme;
render();
})();
