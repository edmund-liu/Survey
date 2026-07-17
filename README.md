# SurveyForge

A fully working, self-hosted enterprise survey platform: the core of
**SurveyMonkey Enterprise** (builder, logic, collectors, teams, analytics,
exports, audit) improved with **Zonka Feedback**-style CX capability
(NPS/CSAT/CES metrics, kiosk mode, workflows & alerts, response inbox with
tagging and sentiment) — and reporting that drills all the way down to
**line level**: every response, every answer, every matrix row and checkbox
selection as its own record.

Zero runtime dependencies — it runs anywhere Node 18+ runs.

## Quick start

```bash
npm start                 # http://localhost:3000  (PORT=… to change)
npm run seed              # optional: demo workspace with 120 responses
                          #   sign in: demo@surveyforge.local / demo1234
npm test                  # 31 end-to-end API tests
```

The first user to register becomes the workspace **admin**. Data persists to
`data/db.json` (override with `SURVEY_DATA_DIR`).

## Feature map

### Survey builder (SurveyMonkey-class)
- **17 question types**: multiple choice, checkboxes, dropdown, yes/no,
  short/long text, email, number, date, star rating, **NPS (0–10)**,
  **CSAT (1–5)**, **CES (1–7)**, slider, matrix/Likert grid, ranking,
  statement.
- Multi-page surveys, required flags, "Other" options, optional per-question
  comment boxes, question numbering, reorder/move.
- **Skip logic / branching**: `if answer <op> value → jump to page / end
  survey / disqualify`. Validation only applies to pages the respondent
  actually visited.
- **Answer piping**: `{{questionId}}` in any later question shows the earlier
  answer.
- **Themes & white-labeling**: colors, font, logo, button labels, thank-you
  message, progress bar.
- Duplicate surveys (ids regenerated, logic remapped), draft/open/closed
  lifecycle, auto-close date, response quotas.

### Distribution (multi-channel, Zonka-style)
- **Collectors** per survey: web link, email campaign, **kiosk/tablet**
  (auto-restarting, anonymous — for front-desk feedback), website embed.
- Per-collector controls: open/close, password protection, response limit,
  anonymous mode.
- **Email invites** with per-recipient tracking links (sent → opened →
  responded). Deliveries are recorded in a simulated Outbox so the platform
  works with no SMTP setup; wire a mailer where invites are created for
  production.
- Partial-response autosave and resume; duration, device, channel and IP
  metadata (never stored for anonymous collectors).

### Reporting — down to line level
- **Summary dashboard**: response/completion/time stats, automatic **NPS,
  CSAT and CES scores** with promoter/passive/detractor breakdown, and
  keyword-based **sentiment analysis** of open text.
- **By-question analytics**: choice distributions, scale averages and
  histograms, matrix grids, ranking averages, latest text answers with
  per-answer sentiment.
- **Response inbox**: filter by collector, status, date range, sentiment,
  tag, or *answer to any question*; paginate; click into any row.
- **Individual line-level view**: every question (answered or skipped) with
  value, comment, per-line sentiment, plus full metadata, tags and internal
  team notes.
- **Trends**: responses/day, NPS/day, CSAT/day.
- **Cross-tabs**: any closed question × any other.
- **Exports** (respect active filters):
  - *Wide CSV* — one row per response, one column per question.
  - **Line-level CSV** — one row per individual answer line: each matrix row,
    each checkbox selection and each ranking position is its own record with
    its own sentiment column.
  - *JSON* — full definition + raw responses, for pipelines.

### CX automation (the Zonka upgrade)
- **Workflows**: conditions on NPS segment (promoter/passive/detractor),
  sentiment, or any answer; actions raise **in-app alerts**, queue
  **webhooks** (payload logged), or queue notification emails. Message
  templates support `{{survey}}`, `{{response_id}}`, `{{email}}`.
- **Alerts inbox** with unread badge — e.g. "follow up with every detractor
  within 24h".
- Response **tagging** (e.g. `churn-risk`) and internal notes for
  close-the-loop follow-up.

### Enterprise controls
- Roles: **admin** (everything), **creator** (own surveys), **viewer**
  (read-only workspace-wide); user disable; collaborator lists per survey.
- **Audit log** of every significant action (create/update/delete, exports,
  role changes, logins).
- **API keys** per user (`X-Api-Key` header) for programmatic access to every
  endpoint — including CSV exports for BI pipelines. Rotate anytime.
- Session tokens (scrypt-hashed passwords, 7-day expiry), self-demotion
  guard, anonymous-mode privacy (no email/IP stored).

## Architecture

```
server/
  index.js       entry point
  app.js         HTTP server, router, all REST endpoints
  db.js          JSON-file datastore (atomic writes, debounced flush)
  auth.js        scrypt passwords, bearer sessions, API keys
  analytics.js   aggregation, NPS/CSAT/CES, trends, cross-tab, sentiment,
                 wide + line-level CSV exports
  workflows.js   workflow condition evaluation and action dispatch
  seed.js        demo workspace generator
public/
  index.html/app.js/styles.css   admin SPA (hash-routed, no framework)
  respond.html/respond.js        respondent experience (logic, piping,
                                 themes, kiosk mode, partial autosave)
tests/
  api.test.js    31 end-to-end tests over a real server instance
```

REST API lives under `/api/…`; public respondent endpoints under
`/api/public/s/:collectorToken`; the survey-taking page at `/s/:collectorToken`
(add `?kiosk=1` for kiosk mode).

## Production notes

The JSON datastore is deliberate for portability; swap `server/db.js` for a
real database behind the same collection helpers when you outgrow it. Email
and webhook delivery are queued-and-logged (see Outbox) — connect SMTP and an
HTTP worker at the two `db.insert('invites'|'webhookLogs', …)` call sites.
Run behind TLS in production.
