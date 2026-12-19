# CCO Summary

The CCO tab of the COO dashboard, split out as its own Node.js app: live Ship+MSD
vs target, prior-quarter revenue, IC and R+M backlog, CRD backlog by fiscal quarter,
book-to-bill, bookings crawl, pipeline performance and distributor DOI.
Node.js + Express + SAP HANA Cloud, deployed to BTP Cloud Foundry as a plain
Express app (same shape as gm-summary and poc-cockpit: no approuter, no XSUAA).

Data comes from `ZHC_EXPORT1::CV_SWI_BBB_TABLE_COMBINED` (all CBU, backlog, bookings,
POS and R&A figures) and `ECCPRD.ZZ_PPERF` (pipeline performance, snapshot data).
The SQL is in `lib/queries.js`, with a note on which `ZCL_COO_DASHBOARD_DATA.abap`
block each query comes from.

## Run locally

```
copy .env.example .env      # fill in HANA_HOST / HANA_PORT / HANA_USER / HANA_PASSWORD
npm install
npm start                   # http://localhost:3800
```

## Deploy to BTP Cloud Foundry

The `hana-readonly` user-provided service must exist in the target space
(same one gm-summary, poc-cockpit and net-per-wfr bind).

```
cf login
npm install                 # creates / refreshes package-lock.json before the push
cf push
```

The DB user needs SELECT on `ECCPRD.ZZ_PPERF` for the Pipeline performance block. If it
doesn't have it, that block shows "Not available" and the rest of the page still works.

## Endpoints

A page load runs about 13 HANA queries, so `/api/summary` results are cached per
quarter for 60 seconds. Set `CCO_CACHE_SECONDS` (for example `0` to turn it off) in
`manifest.yaml` or `.env` to change that.

- `GET /api/summary` current fiscal quarter
- `GET /api/summary?fyq=2027-Q2` a specific quarter
- `GET /api/insights?fyq=2027-Q2` the stored AI insights for that quarter (no HANA or Claude call)
- `POST /api/insights/refresh?fyq=2027-Q2` regenerate them (15-30s; omit fyq for the current quarter)
- `GET /api/health`

The payload is gross $M plus the R&A% maps (`ra.cbu`, `ra.bu`). The Gross / Net toggle
is applied in the browser, as in the original tab.

## Behaviour notes

- Pipeline performance reads `FQ_OFFSET` (0 = quarter of the last upload), so it does not
  follow the quarter selector or the Gross/Net toggle. Bookings crawl, book-to-bill and DOI
  are gross only.
- The BU filter on the live card now includes shipped + SNI (the original query left them
  out, which understated Ship+SNI+CRD and Coverage when a BU was selected).
- The per-section "AI Insight" notes (`ccoInsights` in the original) work like poc-cockpit's:
  `POST /api/insights/refresh` builds the live figures, asks Claude to write one note each for
  the live card, prior-quarter revenue and the IC and R+M backlog blocks, and stores them in
  `data/cco-insights.json`, keyed by quarter. `GET /api/summary` adds the stored notes for the
  requested quarter. The notes are written on a net basis, whatever the header toggle says.
  See "AI insights" below for setup.
- Chart.js and Titillium Web are self-hosted (`/vendor`, `/fonts`), so the page makes no
  external calls.

## AI insights

The Claude API key is read from `ECCPRD.ZCA_CONFIG` (`MANDT = '100'`, config key `CLAUDE_API_KEY2`)
each time insights are refreshed, by `getApiKey()` in `lib/insights.js` (same as poc-cockpit); it is
not in `.env`. The HANA user needs SELECT on that table. `ANTHROPIC_INSIGHTS_MODEL` (default
`claude-sonnet-5-5`) can still be set as an environment variable. The app also needs outbound HTTPS
to `api.anthropic.com`.

Click "Refresh AI insights" on the page to generate them. On BTP the container filesystem is
ephemeral and `data/` is in `.cfignore`, so the stored insights are lost on every push or
restart and have to be refreshed again. The refresh route has no auth of its own (same as
poc-cockpit) and each call spends API tokens.

## Layout

```
server.js            Express entry; serves /public, /fonts and /vendor (Chart.js)
routes/api.js        /api/summary, /api/health
lib/db.js            HANA connection (VCAP_SERVICES on BTP, .env locally)
lib/queries.js       SQL
lib/ccoBuilder.js    runs the queries, shapes rows, isolates optional sections
lib/ccoMetrics.js    net figures handed to Claude for the insights
lib/insights.js      the Claude call (prompt, JSON parsing, validation)
lib/insightsStore.js data/cco-insights.json read/write
public/              index.html, styles.css, app.js
```
