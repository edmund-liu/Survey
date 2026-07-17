// Seeds a demo workspace: admin user, a CX survey with every major question
// type, collectors, workflows and ~120 realistic responses over 14 days.
// Run: npm run seed   (safe to re-run; it skips if the demo user exists)
import * as db from './db.js';
import * as auth from './auth.js';
import { responseSentiment } from './analytics.js';
import { runWorkflows } from './workflows.js';

db.load();

const DEMO_EMAIL = 'demo@surveyforge.local';
if (db.findOne('users', (u) => u.email === DEMO_EMAIL)) {
  console.log('Demo data already present — nothing to do.');
  console.log(`Sign in with ${DEMO_EMAIL} / demo1234`);
  process.exit(0);
}

const user = db.insert('users', {
  id: db.id('user'), email: DEMO_EMAIL, name: 'Demo Admin',
  passwordHash: auth.hashPassword('demo1234'),
  role: db.all('users').length === 0 ? 'admin' : 'creator',
  apiKey: 'sk_' + db.token(24), disabled: false, createdAt: db.now()
});

const q = {
  nps: { id: 'q_nps', type: 'nps', title: 'How likely are you to recommend Acme to a friend or colleague?', required: true, options: [], rows: [], cols: [], scale: 5 },
  csat: { id: 'q_csat', type: 'csat', title: 'Overall, how satisfied are you with your latest purchase?', required: true, options: [], rows: [], cols: [], scale: 5 },
  ces: { id: 'q_ces', type: 'ces', title: 'How easy was it to get your issue resolved?', required: false, options: [], rows: [], cols: [], scale: 7 },
  plan: { id: 'q_plan', type: 'single_choice', title: 'Which plan are you on?', required: true, options: ['Free', 'Pro', 'Business', 'Enterprise'], rows: [], cols: [], scale: 5 },
  features: { id: 'q_feat', type: 'multi_choice', title: 'Which features do you use regularly?', required: false, options: ['Dashboards', 'Exports', 'Automations', 'Integrations', 'Mobile app'], rows: [], cols: [], scale: 5, allowOther: true },
  matrix: {
    id: 'q_matrix', type: 'matrix', title: 'How much do you agree with the following?', required: false, options: [],
    rows: ['The product is reliable', 'Support responds quickly', 'Pricing is fair'],
    cols: ['Strongly disagree', 'Disagree', 'Neutral', 'Agree', 'Strongly agree'], scale: 5
  },
  rating: { id: 'q_rate', type: 'rating', title: 'Rate the onboarding experience', required: false, options: [], rows: [], cols: [], scale: 5 },
  rank: { id: 'q_rank', type: 'ranking', title: 'Rank what we should build next', required: false, options: ['Dark mode', 'Offline sync', 'SSO', 'Public API'], rows: [], cols: [], scale: 5 },
  open: { id: 'q_open', type: 'textarea', title: 'What is the one thing we could do better?', required: false, options: [], rows: [], cols: [], scale: 5 },
  email: { id: 'q_email', type: 'email', title: 'Leave your email if we may follow up ({{q_plan}} plan)', required: false, options: [], rows: [], cols: [], scale: 5 }
};

const survey = db.insert('surveys', {
  id: db.id('svy'), ownerId: user.id, collaborators: [],
  title: 'Acme Customer Experience Survey',
  description: 'Quarterly CX pulse across NPS, CSAT and CES with feature feedback.',
  status: 'open',
  theme: {
    primaryColor: '#2a78d6', backgroundColor: '#f7f7f8', textColor: '#1f2430',
    font: 'system-ui', logoUrl: '', buttonLabel: 'Next', submitLabel: 'Submit',
    thankYouMessage: 'Thanks for helping us improve!', showProgressBar: true, oneQuestionPerPage: false
  },
  pages: [
    { id: 'page_1', title: 'Your experience', description: '', questions: [q.nps, q.csat, q.ces] },
    { id: 'page_2', title: 'About your usage', description: '', questions: [q.plan, q.features, q.matrix, q.rating] },
    { id: 'page_3', title: 'The future', description: '', questions: [q.rank, q.open, q.email] }
  ],
  logic: [
    { id: 'rule_1', questionId: 'q_nps', op: 'gte', value: 9, action: 'jump_to_page', targetPageId: 'page_3' }
  ],
  settings: { anonymous: false, allowMultiple: true, showQuestionNumbers: true, closeAt: null, responseLimit: null, language: 'en' },
  createdAt: db.now(), updatedAt: db.now()
});

const linkCollector = db.insert('collectors', {
  id: db.id('col'), surveyId: survey.id, type: 'link', name: 'Web link',
  token: db.token(10), status: 'open', password: null, maxResponses: null,
  closeAt: null, anonymous: false, allowMultiple: true, createdAt: db.now()
});
const kioskCollector = db.insert('collectors', {
  id: db.id('col'), surveyId: survey.id, type: 'kiosk', name: 'Store kiosk',
  token: db.token(10), status: 'open', password: null, maxResponses: null,
  closeAt: null, anonymous: true, allowMultiple: true, createdAt: db.now()
});

db.insert('workflows', {
  id: db.id('wf'), surveyId: survey.id, name: 'Detractor alert',
  condition: { kind: 'nps_segment', value: 'detractor' },
  actions: [
    { type: 'alert', severity: 'critical', message: 'NPS detractor on {{survey}} from {{email}} — follow up within 24h' },
    { type: 'webhook', url: 'https://hooks.example.com/cx-alerts' }
  ],
  enabled: true, fireCount: 0, createdAt: db.now()
});
db.insert('workflows', {
  id: db.id('wf'), surveyId: survey.id, name: 'Negative sentiment triage',
  condition: { kind: 'sentiment', value: 'negative' },
  actions: [{ type: 'alert', severity: 'warning', message: 'Negative open-text feedback on {{survey}}' }],
  enabled: true, fireCount: 0, createdAt: db.now()
});

// --- generate responses ------------------------------------------------------
const rand = (() => { let s = 42; return () => (s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31; })();
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const goodComments = [
  'Great product, the dashboards are excellent and support was helpful.',
  'Love how easy exports are. Fast and reliable.',
  'The team is friendly and the app is smooth. Keep it up!',
  'Perfect for our workflow, integrations saved us hours.'
];
const badComments = [
  'The mobile app is slow and keeps crashing. Very frustrating.',
  'Support was rude and the billing page is confusing.',
  'Too expensive for what it does, and exports are broken half the time.',
  'Setup was difficult and the docs are poor.'
];
const mehComments = ['It does the job.', 'Nothing specific, works okay.', 'Add more templates please.'];

const DAYS = 14;
const total = 120;
for (let i = 0; i < total; i++) {
  const daysAgo = Math.floor(rand() * DAYS);
  const submitted = new Date(Date.now() - daysAgo * 86400000 - Math.floor(rand() * 60000));
  const started = new Date(submitted.getTime() - (60 + Math.floor(rand() * 240)) * 1000);
  const nps = Math.min(10, Math.max(0, Math.round(rand() * 13) - 1)); // skew slightly positive
  const csat = Math.max(1, Math.min(5, Math.round(nps / 2.2) + (rand() > 0.5 ? 1 : 0)));
  const isKiosk = rand() < 0.3;
  const collector = isKiosk ? kioskCollector : linkCollector;
  const partial = rand() < 0.08;
  const promoterSkip = nps >= 9; // matches the seeded skip-logic rule

  const answers = [
    { questionId: 'q_nps', value: nps },
    { questionId: 'q_csat', value: csat }
  ];
  if (rand() < 0.7) answers.push({ questionId: 'q_ces', value: Math.max(1, Math.min(7, csat + 2)) });
  if (!promoterSkip && !partial) {
    answers.push({ questionId: 'q_plan', value: pick(['Free', 'Free', 'Pro', 'Pro', 'Pro', 'Business', 'Enterprise']) });
    const feats = ['Dashboards', 'Exports', 'Automations', 'Integrations', 'Mobile app'].filter(() => rand() < 0.4);
    if (feats.length) answers.push({ questionId: 'q_feat', value: feats });
    answers.push({
      questionId: 'q_matrix',
      value: {
        'The product is reliable': pick(['Neutral', 'Agree', 'Agree', 'Strongly agree']),
        'Support responds quickly': pick(['Disagree', 'Neutral', 'Agree', 'Strongly agree']),
        'Pricing is fair': pick(['Strongly disagree', 'Disagree', 'Neutral', 'Agree'])
      }
    });
    answers.push({ questionId: 'q_rate', value: Math.max(1, Math.min(5, csat + (rand() > 0.7 ? -1 : 0))) });
  }
  if (!partial) {
    const options = ['Dark mode', 'Offline sync', 'SSO', 'Public API'].sort(() => rand() - 0.5);
    answers.push({ questionId: 'q_rank', value: options });
    if (rand() < 0.75) {
      answers.push({ questionId: 'q_open', value: nps <= 5 ? pick(badComments) : nps >= 9 ? pick(goodComments) : pick(mehComments) });
    }
    if (!isKiosk && rand() < 0.5) answers.push({ questionId: 'q_email', value: `customer${i}@example.com` });
  }

  const response = db.insert('responses', {
    id: db.id('rsp'), surveyId: survey.id, collectorId: collector.id,
    respondent: isKiosk ? {} : (rand() < 0.5 ? { email: `customer${i}@example.com` } : {}),
    answers,
    status: partial ? 'partial' : 'complete',
    tags: nps <= 3 ? ['churn-risk'] : [],
    sentiment: null, notes: [],
    meta: {
      startedAt: started.toISOString(), submittedAt: submitted.toISOString(),
      durationSec: Math.round((submitted - started) / 1000),
      userAgent: 'seed', ip: isKiosk ? null : '203.0.113.' + (i % 254 + 1),
      device: rand() < 0.4 ? 'mobile' : 'desktop',
      channel: collector.type, disqualified: false
    }
  });
  response.sentiment = responseSentiment(survey, response);
  if (!partial) runWorkflows(survey, response);
}

db.flushSync();
console.log('Seeded demo workspace.');
console.log(`  Sign in:   ${DEMO_EMAIL} / demo1234`);
console.log(`  Survey:    ${survey.title} (${total} responses)`);
console.log(`  Take it:   /s/${linkCollector.token}`);
