/* SurveyForge respondent experience: paged survey with skip logic, piping,
   themes, kiosk mode (?kiosk=1) and partial-response autosave. */
(() => {
'use strict';

const $shell = document.getElementById('shell');
const token = location.pathname.split('/').pop();
const params = new URLSearchParams(location.search);
const KIOSK = params.get('kiosk') === '1';
const inviteToken = params.get('i') || null;

let survey = null;
let collector = null;
let pageIdx = 0;
let visitedPageIds = [];
let answers = {};        // questionId -> value
let comments = {};       // questionId -> comment text
let startedAt = new Date().toISOString();
let responseId = null;   // for partial saves
let disqualified = false;
let password = params.get('password') || '';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}
function pipe(text) {
  return String(text || '').replace(/\{\{([\w-]+)\}\}/g, (_, qid) => {
    const v = answers[qid];
    if (v === undefined || v === null || v === '') return '…';
    return Array.isArray(v) ? v.join(', ') : String(v);
  });
}

async function load() {
  const url = `/api/public/s/${token}` + (password ? `?password=${encodeURIComponent(password)}` : '') + (inviteToken ? `${password ? '&' : '?'}i=${encodeURIComponent(inviteToken)}` : '');
  const res = await fetch(url);
  const data = await res.json();
  if (!res.ok) { $shell.innerHTML = `<div class="done"><div class="big">🔍</div><h1>${esc(data.error || 'Survey not found')}</h1></div>`; return; }
  if (data.closed) { $shell.innerHTML = `<div class="done"><div class="big">🔒</div><h1>${esc(data.title)}</h1><p>${esc(data.message || 'This survey is closed.')}</p></div>`; return; }
  if (data.passwordRequired) { askPassword(data.title); return; }
  survey = data.survey;
  collector = data.collector;
  document.title = survey.title;
  applyTheme();
  drawPage();
}

function askPassword(title) {
  $shell.innerHTML = '';
  const node = el(`<div class="q" style="margin-top:60px">
    <h3>${esc(title)}</h3>
    <p class="qdesc">This survey is password protected.</p>
    <input type="text" id="pw" placeholder="Enter password" autocomplete="off">
    <div class="navbtns"><span></span><button class="nav primary" id="go">Continue</button></div>
    <div class="error" id="err" style="display:none">Incorrect password.</div>
  </div>`);
  node.querySelector('#go').onclick = async () => {
    password = node.querySelector('#pw').value;
    const res = await fetch(`/api/public/s/${token}?password=${encodeURIComponent(password)}`);
    const data = await res.json();
    if (data.passwordRequired) { node.querySelector('#err').style.display = ''; return; }
    survey = data.survey; collector = data.collector;
    applyTheme(); drawPage();
  };
  $shell.appendChild(node);
}

function applyTheme() {
  const t = survey.theme || {};
  const root = document.body;
  root.style.setProperty('--sv-primary', t.primaryColor || '#00bf6f');
  root.style.setProperty('--sv-bg', t.backgroundColor || '#f7f7f8');
  root.style.setProperty('--sv-text', t.textColor || '#1f2430');
  root.style.setProperty('--sv-font', t.font || 'system-ui');
}

// ---------------------------------------------------------------------------
// question widgets
// ---------------------------------------------------------------------------
function widget(q) {
  const val = answers[q.id];
  const set = (v) => { answers[q.id] = v; };

  if (q.type === 'statement') return el(`<div>${esc(q.description || '')}</div>`);

  if (['single_choice', 'yes_no', 'image_choice'].includes(q.type)) {
    const options = q.type === 'yes_no' ? ['Yes', 'No'] : (q.options || []);
    const wrap = el('<div></div>');
    const draw = () => {
      wrap.innerHTML = '';
      for (const opt of options) {
        const c = el(`<label class="choice ${val === opt || answers[q.id] === opt ? 'on' : ''}"><input type="radio" name="${q.id}" ${answers[q.id] === opt ? 'checked' : ''}> ${esc(opt)}</label>`);
        c.querySelector('input').onchange = () => { set(opt); draw(); };
        wrap.appendChild(c);
      }
      if (q.allowOther) {
        const isOther = answers[q.id] !== undefined && !options.includes(answers[q.id]);
        const c = el(`<label class="choice ${isOther ? 'on' : ''}"><input type="radio" name="${q.id}" ${isOther ? 'checked' : ''}> Other:
          <input type="text" style="flex:1" value="${isOther ? esc(answers[q.id]) : ''}" placeholder="please specify"></label>`);
        const txt = c.querySelector('input[type=text]');
        c.querySelector('input[type=radio]').onchange = () => { set(txt.value || ''); draw(); };
        txt.oninput = () => { set(txt.value); c.querySelector('input[type=radio]').checked = true; };
        txt.onclick = (e) => e.stopPropagation();
        wrap.appendChild(c);
      }
    };
    draw();
    return wrap;
  }

  if (q.type === 'multi_choice') {
    const wrap = el('<div></div>');
    const current = () => Array.isArray(answers[q.id]) ? answers[q.id] : [];
    for (const opt of q.options || []) {
      const c = el(`<label class="choice ${current().includes(opt) ? 'on' : ''}"><input type="checkbox" ${current().includes(opt) ? 'checked' : ''}> ${esc(opt)}</label>`);
      c.querySelector('input').onchange = (e) => {
        const list = current().filter((v) => v !== opt);
        if (e.target.checked) list.push(opt);
        set(list);
        c.classList.toggle('on', e.target.checked);
      };
      wrap.appendChild(c);
    }
    if (q.allowOther) {
      const c = el(`<label class="choice"><input type="checkbox"> Other: <input type="text" style="flex:1" placeholder="please specify"></label>`);
      const cb = c.querySelector('input[type=checkbox]');
      const txt = c.querySelector('input[type=text]');
      const sync = () => {
        let list = current().filter((v) => (q.options || []).includes(v));
        if (cb.checked && txt.value.trim()) list.push(txt.value.trim());
        set(list);
      };
      cb.onchange = sync; txt.oninput = () => { cb.checked = !!txt.value.trim(); sync(); };
      txt.onclick = (e) => e.stopPropagation();
      wrap.appendChild(c);
    }
    return wrap;
  }

  if (q.type === 'dropdown') {
    const wrap = el(`<select><option value="">Select…</option>
      ${(q.options || []).map((o) => `<option ${answers[q.id] === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`);
    wrap.onchange = () => set(wrap.value || undefined);
    return wrap;
  }

  if (q.type === 'text' || q.type === 'email') {
    const wrap = el(`<input type="${q.type === 'email' ? 'email' : 'text'}" value="${esc(answers[q.id] || '')}" placeholder="Your answer">`);
    wrap.oninput = () => set(wrap.value);
    return wrap;
  }
  if (q.type === 'textarea') {
    const wrap = el(`<textarea rows="4" placeholder="Your answer">${esc(answers[q.id] || '')}</textarea>`);
    wrap.oninput = () => set(wrap.value);
    return wrap;
  }
  if (q.type === 'number') {
    const wrap = el(`<input type="number" value="${esc(answers[q.id] ?? '')}" placeholder="0">`);
    wrap.oninput = () => set(wrap.value === '' ? undefined : Number(wrap.value));
    return wrap;
  }
  if (q.type === 'date') {
    const wrap = el(`<input type="date" value="${esc(answers[q.id] || '')}">`);
    wrap.onchange = () => set(wrap.value);
    return wrap;
  }

  if (q.type === 'rating') {
    const n = q.scale || 5;
    const wrap = el('<div class="stars" role="radiogroup" aria-label="rating"></div>');
    const draw = () => {
      wrap.innerHTML = '';
      for (let i = 1; i <= n; i++) {
        const s = el(`<span class="${answers[q.id] >= i ? 'on' : ''}" role="radio" aria-checked="${answers[q.id] === i}" tabindex="0">★</span>`);
        s.onclick = () => { set(i); draw(); };
        s.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { set(i); draw(); } };
        wrap.appendChild(s);
      }
    };
    draw();
    return wrap;
  }

  if (['nps', 'csat', 'ces'].includes(q.type)) {
    const [lo, hi] = q.type === 'nps' ? [0, 10] : q.type === 'csat' ? [1, 5] : [1, 7];
    const labels = q.type === 'nps' ? ['Not at all likely', 'Extremely likely']
      : q.type === 'csat' ? ['Very dissatisfied', 'Very satisfied']
      : ['Very difficult', 'Very easy'];
    const wrap = el('<div></div>');
    const scale = el('<div class="scale"></div>');
    const draw = () => {
      scale.innerHTML = '';
      for (let i = lo; i <= hi; i++) {
        const b = el(`<button type="button" class="${answers[q.id] === i ? 'on' : ''}">${i}</button>`);
        b.onclick = () => { set(i); draw(); };
        scale.appendChild(b);
      }
    };
    draw();
    wrap.appendChild(scale);
    wrap.appendChild(el(`<div class="scale-labels"><span>${labels[0]}</span><span>${labels[1]}</span></div>`));
    return wrap;
  }

  if (q.type === 'slider') {
    const lo = q.min ?? 0; const hi = q.max ?? 100;
    const start = answers[q.id] ?? Math.round((lo + hi) / 2);
    const wrap = el(`<div><div class="slider-val">${start}</div>
      <input type="range" min="${lo}" max="${hi}" value="${start}">
      <div class="scale-labels"><span>${lo}</span><span>${hi}</span></div></div>`);
    const range = wrap.querySelector('input');
    range.oninput = () => { set(Number(range.value)); wrap.querySelector('.slider-val').textContent = range.value; };
    if (answers[q.id] === undefined) set(start);
    return wrap;
  }

  if (q.type === 'matrix') {
    const current = () => (answers[q.id] && typeof answers[q.id] === 'object') ? answers[q.id] : {};
    const wrap = el(`<div class="matrix-scroll"><table class="matrix">
      <thead><tr><th></th>${(q.cols || []).map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
      <tbody>${(q.rows || []).map((r) => `<tr><td>${esc(r)}</td>
        ${(q.cols || []).map((c) => `<td><input type="radio" name="${q.id}::${esc(r)}" data-row="${esc(r)}" data-col="${esc(c)}" ${current()[r] === c ? 'checked' : ''}></td>`).join('')}
      </tr>`).join('')}</tbody>
    </table></div>`);
    wrap.querySelectorAll('input[type=radio]').forEach((input) => {
      input.onchange = () => {
        const next = { ...current(), [input.dataset.row]: input.dataset.col };
        set(next);
      };
    });
    return wrap;
  }

  if (q.type === 'ranking') {
    if (!Array.isArray(answers[q.id])) set((q.options || []).slice());
    const wrap = el('<div></div>');
    const draw = () => {
      const list = answers[q.id];
      wrap.innerHTML = '';
      list.forEach((opt, i) => {
        const item = el(`<div class="rank-item"><span class="n">${i + 1}</span><span style="flex:1">${esc(opt)}</span>
          <button type="button" title="Move up">▲</button><button type="button" title="Move down">▼</button></div>`);
        const [up, down] = item.querySelectorAll('button');
        up.onclick = () => { if (i > 0) { [list[i - 1], list[i]] = [list[i], list[i - 1]]; draw(); } };
        down.onclick = () => { if (i < list.length - 1) { [list[i + 1], list[i]] = [list[i], list[i + 1]]; draw(); } };
        wrap.appendChild(item);
      });
    };
    draw();
    return wrap;
  }

  return el('<div></div>');
}

// ---------------------------------------------------------------------------
// skip logic
// ---------------------------------------------------------------------------
function evalRule(rule) {
  const v = answers[rule.questionId];
  const val = Array.isArray(v) ? v.join(', ') : v;
  switch (rule.op) {
    case 'eq': return String(val) === String(rule.value);
    case 'neq': return val !== undefined && String(val) !== String(rule.value);
    case 'gt': return Number(val) > Number(rule.value);
    case 'gte': return Number(val) >= Number(rule.value);
    case 'lt': return Number(val) < Number(rule.value);
    case 'lte': return Number(val) <= Number(rule.value);
    case 'contains': return String(val ?? '').toLowerCase().includes(String(rule.value).toLowerCase());
    case 'answered': return val !== undefined && val !== null && val !== '';
    default: return false;
  }
}

// returns: {type:'page', index} | {type:'end'} | {type:'disqualify'}
function nextDestination() {
  const page = survey.pages[pageIdx];
  const pageQids = new Set(page.questions.map((q) => q.id));
  for (const rule of survey.logic || []) {
    if (!pageQids.has(rule.questionId)) continue;
    if (!evalRule(rule)) continue;
    if (rule.action === 'end_survey') return { type: 'end' };
    if (rule.action === 'disqualify') return { type: 'disqualify' };
    const idx = survey.pages.findIndex((p) => p.id === rule.targetPageId);
    if (idx > pageIdx) return { type: 'page', index: idx };
  }
  if (pageIdx + 1 < survey.pages.length) return { type: 'page', index: pageIdx + 1 };
  return { type: 'end' };
}

function validatePage(page) {
  const errors = {};
  for (const q of page.questions) {
    if (q.type === 'statement') continue;
    const v = answers[q.id];
    const empty = v === undefined || v === null || v === '' ||
      (Array.isArray(v) && !v.length) ||
      (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
    if (q.required && empty) { errors[q.id] = 'This question is required.'; continue; }
    if (!empty && q.type === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(v))) {
      errors[q.id] = 'Please enter a valid email address.';
    }
    if (!empty && q.type === 'matrix' && q.required && Object.keys(v).length < (q.rows || []).length) {
      errors[q.id] = 'Please answer every row.';
    }
  }
  return errors;
}

// ---------------------------------------------------------------------------
// page rendering
// ---------------------------------------------------------------------------
function drawPage(errors = {}) {
  const page = survey.pages[pageIdx];
  if (!visitedPageIds.includes(page.id)) visitedPageIds.push(page.id);
  const theme = survey.theme || {};
  $shell.innerHTML = '';

  if (theme.logoUrl) $shell.appendChild(el(`<img class="logo" src="${esc(theme.logoUrl)}" alt="logo">`));
  if (pageIdx === 0) {
    $shell.appendChild(el(`<h1>${esc(survey.title)}</h1>`));
    if (survey.description) $shell.appendChild(el(`<p class="desc">${esc(survey.description)}</p>`));
  } else {
    $shell.appendChild(el(`<h1 style="font-size:20px">${esc(page.title)}</h1>`));
  }
  if (theme.showProgressBar) {
    const pct = Math.round(((pageIdx) / survey.pages.length) * 100);
    $shell.appendChild(el(`<div class="progress"><div style="width:${Math.max(4, pct)}%"></div></div>`));
  }

  let qNumber = 0;
  for (const p of survey.pages.slice(0, pageIdx)) qNumber += p.questions.filter((q) => q.type !== 'statement').length;

  for (const q of page.questions) {
    const isStatement = q.type === 'statement';
    if (!isStatement) qNumber += 1;
    const card = el(`<div class="q" data-q="${q.id}">
      <h3>${survey.settings?.showQuestionNumbers && !isStatement ? qNumber + '. ' : ''}${esc(pipe(q.title))}${q.required ? ' <span class="req">*</span>' : ''}</h3>
      ${q.description ? `<p class="qdesc">${esc(pipe(q.description))}</p>` : ''}
    </div>`);
    card.appendChild(widget(q));
    if (q.allowComment && !isStatement) {
      const c = el(`<div class="comment"><textarea placeholder="Add a comment (optional)">${esc(comments[q.id] || '')}</textarea></div>`);
      c.querySelector('textarea').oninput = (e) => { comments[q.id] = e.target.value; };
      card.appendChild(c);
    }
    if (errors[q.id]) card.appendChild(el(`<div class="error">${esc(errors[q.id])}</div>`));
    $shell.appendChild(card);
  }

  const isLast = nextDestinationPreviewIsEnd();
  const nav = el(`<div class="navbtns">
    ${pageIdx > 0 ? '<button class="nav" id="back">Back</button>' : '<span></span>'}
    <button class="nav primary" id="next">${isLast ? esc(theme.submitLabel || 'Submit') : esc(theme.buttonLabel || 'Next')}</button>
  </div>`);
  const backBtn = nav.querySelector('#back');
  if (backBtn) backBtn.onclick = () => {
    // return to the previous *visited* page
    const idx = visitedPageIds.indexOf(page.id);
    if (idx > 0) {
      visitedPageIds = visitedPageIds.slice(0, idx);
      pageIdx = survey.pages.findIndex((p) => p.id === visitedPageIds[visitedPageIds.length - 1]);
      visitedPageIds.pop();
      drawPage();
    }
  };
  nav.querySelector('#next').onclick = onNext;
  $shell.appendChild(nav);
  $shell.appendChild(el('<div class="footer-brand">Powered by SurveyForge</div>'));
  window.scrollTo(0, 0);
}

function nextDestinationPreviewIsEnd() {
  // without answers we can't know logic jumps; treat "last page" as submit
  return pageIdx === survey.pages.length - 1;
}

async function onNext() {
  const page = survey.pages[pageIdx];
  const errors = validatePage(page);
  if (Object.keys(errors).length) {
    drawPage(errors);
    const firstErr = $shell.querySelector('.error');
    if (firstErr) firstErr.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  const dest = nextDestination();
  if (dest.type === 'page') {
    pageIdx = dest.index;
    savePartial();
    drawPage();
    return;
  }
  if (dest.type === 'disqualify') disqualified = true;
  await submit();
}

function buildAnswers() {
  return Object.entries(answers).map(([questionId, value]) => ({
    questionId, value,
    comment: comments[questionId] || undefined
  }));
}

async function savePartial() {
  try {
    const res = await fetch(`/api/public/s/${token}/responses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: 'partial', answers: buildAnswers(), startedAt, responseId,
        visitedPageIds, inviteToken
      })
    });
    const data = await res.json();
    if (data.responseId) responseId = data.responseId;
  } catch { /* partial save is best-effort */ }
}

async function submit() {
  const res = await fetch(`/api/public/s/${token}/responses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      status: 'complete', answers: buildAnswers(), startedAt, responseId,
      visitedPageIds, inviteToken, disqualified
    })
  });
  const data = await res.json();
  if (!res.ok) {
    if (data.errors) {
      const errs = {};
      for (const e of data.errors) errs[e.questionId] = e.error === 'required' ? 'This question is required.' : e.error;
      // jump back to first page containing an error
      const errIds = new Set(Object.keys(errs));
      const idx = survey.pages.findIndex((p) => p.questions.some((q) => errIds.has(q.id)));
      if (idx >= 0) pageIdx = idx;
      drawPage(errs);
    }
    return;
  }
  const msg = disqualified
    ? 'Thanks — based on your answers, this survey isn\'t a match for you.'
    : (data.thankYou || 'Thank you! Your response has been recorded.');
  $shell.innerHTML = `<div class="done"><div class="big">${disqualified ? '👋' : '🎉'}</div>
    <h1>${esc(msg)}</h1>
    ${KIOSK ? '<p style="opacity:.6">Restarting for the next person…</p>' : ''}</div>`;
  if (KIOSK) setTimeout(() => location.reload(), 3500);
}

load();
})();
