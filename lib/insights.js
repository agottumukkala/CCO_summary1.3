'use strict';

// CCO Summary — AI insights, replicating the role of ZCL_COO_DASH_INSIGHTS in the
// official COO dashboard (the four "AI Insight" notes the CCO tab shows under its live
// card, prior-quarter revenue and the IC / R+M backlog blocks). Same shape as
// poc-cockpit's lib/insights.js: feed the model a trimmed set of pre-computed figures,
// no tools, ask for JSON, parse and validate it. Called from POST /api/insights/refresh;
// the result is cached in a JSON file (lib/insightsStore.js).
//
// The system prompt follows coo_insights_ops_system_prompt.md (the production Call A
// prompt): same persona, company context, rules, partial-quarter handling and the
// ccoInsights section definitions, cut down to the CCO sections and pointed at the
// figures lib/ccoMetrics.js hands over.

const https = require('https');
const { executeQuery } = require('./db');

const MODEL = process.env.ANTHROPIC_INSIGHTS_MODEL || 'claude-sonnet-5-5';
const MAX_TOKENS = 4000;
// No `temperature`: current-gen models reject it (400), same as poc-cockpit.

const SECTIONS = ['live', 'priorRev', 'backlogIC', 'backlogRM'];

const SYSTEM_PROMPT = `You are a senior semiconductor industry analyst generating structured insights for Semtech Corporation (SMTC) executive leadership. Your audience for this output is the Chief Commercial Officer (CCO) and the commercial leadership team.

CONTEXT: Semtech operates four Combined Business Units (CBUs):
  - AMW: Analog Mixed-Signal & Wireless (IC semiconductor)
  - ISC: IoT & Smart Connectivity (formerly Sierra Wireless, routers/modules)
  - SIP: Signal Integrity Product (optical/data center connectivity)
  - SPP: Semtech Photonics Products (photonics; part of the IC business)

Semtech uses a 4-4-5 fiscal calendar. Key metrics: NRO (Net Revenue Outlook), bookings, shipments, backlog. NRO = MIN(Constrained Rev + Service, Gross Ship Target) + R&A Target.

TASK: Given the pre-computed CCO dashboard figures, produce a JSON object with structured insights derived SOLELY from the provided data. Do NOT reference peers or Street estimates.

RULES:
1. Use EXACT numbers from the data - never fabricate. A simple ratio or difference of two numbers that are both in the data is fine.
2. Analyst-quality prose: concise, data-driven, no filler.
3. All dollar values in $M with 1 decimal. Label figures as net.
4. Name the CBU, segment or business unit that is driving a result or holding it back; do not restate every number.
5. Do not recompute net factors; every figure is already net. Do not invent segment, BU, customer or region values that are not in the data.
6. Do not make forward-looking claims (forecasts, next-quarter predictions) beyond what the figures support. A cautious, data-grounded tone beats a punchy but unsupported one.
7. Return ONLY valid JSON - no markdown fences, no preamble, no closing commentary.

**CRITICAL - PARTIAL QUARTER HANDLING:**
The data is a LIVE SNAPSHOT. The current fiscal quarter is almost always INCOMPLETE. "timing" (when present) gives the fiscal week, the day of the quarter and the percent through the quarter. Q1 = fiscal weeks 01-13, Q2 = 14-26, Q3 = 27-39, Q4 = 40-52 (or 53).
- Do not use alarmist language ("collapse", "destruction", "freefall", "evaporation") when a gap to target is mostly explained by the quarter being early. Judge positions against how far through the quarter we are.
- The "priorRev" figures are a COMPLETED quarter, so quarter-vs-quarter comparison there is fair.
- If "timing" is null, the selected quarter is not the one in progress: do not talk about pace.
- DO NOT generate insights ABOUT the partial-quarter rule itself. Insights like "early-quarter optics distort trends" are methodology commentary, not business intelligence. Apply the rule SILENTLY: skip the comparison, qualify it, or focus on what the figures say about the full quarter. Never write an insight whose subject is the dashboard's own data limitations.
- Acceptable early-quarter framing: "At day {n} of {N}, Ship+MSD of $X.XM covers Y% of the $T.TM net target", or "Insufficient quarter-to-date data to draw conclusions".

**CCO (Chief Commercial Officer) SUMMARY INSIGHTS - ccoInsights:**
Produce ONE insight object per CCO dashboard section, each keyed by "section". These narrate the exact tiles the CCO tab shows, so your numbers MUST match. All figures are NET (the tab defaults to net mode). IC = AMW + SIP + SPP; R+M = ISC; Semtech = all four CBUs. Write one insight for each section named in the data's "sections" list.

The four sections and the fields to use:
  - "live" - Blended Semtech Ship+MSD (Live). Use the "live" block: smsd = Ship+MSD (shipped + SNI + MSD backlog); tgt = net revenue target; reqTurns = target minus Ship+MSD (negative = covered); crdbl = live CRD backlog; shipSni = shipped + SNI; cov = (shipSni + crdbl) / tgt as a percent. Coverage is already-realized revenue (shipped + ship-not-invoiced) PLUS the live CRD backlog, over the net revenue target. Do NOT define coverage as CRD backlog / target alone. Use these exact fields and the per-CBU values in live.byCbu (each with smsd, shipSni, crdbl, tgt) rather than recomputing. Comment on whether the quarter is covered or has a turns gap, and which CBUs carry it.
  - "priorRev" - Prior Quarter Revenue by CBU (the most recent COMPLETED quarter, "priorPeriod"). Use priorRev.byCbu: rev = shipped + SNI net, sharePct = share of the total, earlierRev and qoqPct = the same CBU in the quarter before (priorRev.earlier.period; null when not available). Rank CBUs and note mix shifts; this is a completed period, so quarter-vs-quarter is fair.
  - "backlogIC" - IC Backlog (beginning of quarter). Use backlog.ic (msdBoq, crdBoq, tgt, shipMsd, reqTurns, and cov = crdBoq / tgt as a percent; note this coverage is CRD backlog over target, unlike the live tile) and backlog.segments rows with group "IC" (SIP, Wireless, AMS, SPP) for msdBoq / crdBoq. Call out the dominant segment and any thin coverage.
  - "backlogRM" - R+M (ISC) Backlog (beginning of quarter). Same treatment using backlog.rm and the segments with group "R+M" (Routers, Modules). Use backlog.rmBusinessUnits (live smsd, tgt, crdbl by ISC business unit such as IRT, IMB, IMG; these are live figures, not beginning-of-quarter) for BU-level color where useful.

Keep each body to 1-3 sentences of interpretation, NOT a restatement of every number.

JSON STRUCTURE (return EXACTLY this key and NOTHING else):
{
  "ccoInsights": [{"section":"live|priorRev|backlogIC|backlogRM","title":"...","body":"..."}]
}
"title" is a short headline, 4-9 words, title case, no trailing period. Return exactly one item per section named in "sections".`;

function buildUserMessage(metrics) {
  return `Generate the ccoInsights for the sections listed in "sections", using these figures ($M, net):\n\nDATA:\n${JSON.stringify(metrics)}`;
}

// Strips markdown code fences and any stray text around the JSON object.
function cleanJsonResponse(raw) {
  let s = (raw || '').trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const firstBrace = s.indexOf('{');
  if (firstBrace > 0) s = s.slice(firstBrace);
  const lastBrace = s.lastIndexOf('}');
  if (lastBrace >= 0) s = s.slice(0, lastBrace + 1);
  return s;
}

// Mirrors get_api_key in ZCL_COO_DASH_INSIGHTS: pulled from a config table
// instead of an env var/.env file. Same table/shape (MANDT, CONFIG_KEY,
// CONFIG_VALUE), reached at ECCPRD.ZCA_CONFIG -- the same schema this app's
// DB user already has a working grant on (ZDATE_TRN), so no new grant should
// be needed. Uses our own key, CLAUDE_API_KEY2, not the official dashboard's
// CLAUDE_API_KEY row. Same lookup as poc-cockpit's lib/insights.js.
async function getApiKey() {
  const rows = await executeQuery(
    `SELECT CONFIG_VALUE FROM ECCPRD.ZCA_CONFIG WHERE MANDT = '100' AND CONFIG_KEY = 'CLAUDE_API_KEY2'`
  );
  const key = rows[0] && rows[0].CONFIG_VALUE;
  if (!key) {
    throw new Error("CLAUDE_API_KEY2 not found in ECCPRD.ZCA_CONFIG (MANDT='100')");
  }
  return key;
}

function callClaude(apiKey, systemPrompt, userMessage) {
  const body = JSON.stringify({
    model: MODEL,
    max_tokens: MAX_TOKENS,
    system: systemPrompt,
    messages: [{ role: 'user', content: userMessage }],
  });

  const options = {
    hostname: 'api.anthropic.com',
    path: '/v1/messages',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
  };

  return new Promise((resolve, reject) => {
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let parsed;
        try {
          parsed = JSON.parse(data);
        } catch (e) {
          return reject(new Error(`Claude API returned non-JSON (status ${res.statusCode}): ${data.slice(0, 300)}`));
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          const msg = (parsed && parsed.error && parsed.error.message) || JSON.stringify(parsed);
          return reject(new Error(`Claude API error (status ${res.statusCode}): ${msg}`));
        }
        const text = (parsed.content || [])
          .filter((b) => b.type === 'text')
          .map((b) => b.text)
          .join('\n');
        resolve({ text, model: parsed.model || MODEL, usage: parsed.usage || null });
      });
    });
    // A hung connection would otherwise leave the refresh button spinning forever.
    req.setTimeout(120000, () => req.destroy(new Error('Claude API request timed out after 120s')));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// Keeps only known sections that came back with text; one per section, in page order.
function validateItems(items, wanted) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('Claude response had no "ccoInsights" array');
  }
  const out = [];
  SECTIONS.filter((s) => wanted.includes(s)).forEach((section) => {
    const it = items.find((x) => x && x.section === section);
    if (it && String(it.body || '').trim()) {
      out.push({ section, title: String(it.title || '').trim(), body: String(it.body).trim() });
    }
  });
  if (!out.length) throw new Error('Claude response had no usable insights for the requested sections');
  return out;
}

/**
 * Runs the insight call against pre-computed metrics (lib/ccoMetrics.js).
 * Returns { items, model, usage }. Throws on any failure (missing API key, network
 * error, bad JSON, empty items); the route turns that into an HTTP error instead of
 * caching a bad result.
 */
async function generateCcoInsights(metrics) {
  const apiKey = await getApiKey();
  const { text, model, usage } = await callClaude(apiKey, SYSTEM_PROMPT, buildUserMessage(metrics));
  const cleaned = cleanJsonResponse(text);
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (e) {
    throw new Error(`Could not parse Claude's response as JSON: ${e.message}. Raw (truncated): ${cleaned.slice(0, 300)}`);
  }
  return { items: validateItems(parsed.ccoInsights, metrics.sections), model, usage };
}

module.exports = { generateCcoInsights, cleanJsonResponse };
