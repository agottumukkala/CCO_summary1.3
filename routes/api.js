'use strict';

const express = require('express');
const router = express.Router();
const { buildCcoSummary } = require('../lib/ccoBuilder');
const { buildMetrics } = require('../lib/ccoMetrics');
const insights = require('../lib/insights');
const insightsStore = require('../lib/insightsStore');

// A page load runs ~14 HANA queries, each on its own connection, so reuse a result
// for a short time. Per quarter; CCO_CACHE_SECONDS=0 turns it off. Failed builds are
// not kept. The cap stops arbitrary ?fyq= values from growing memory.
const CACHE_MS = Number(process.env.CCO_CACHE_SECONDS === undefined ? 60 : process.env.CCO_CACHE_SECONDS) * 1000;
const cache = new Map();

function summaryFor(fyq) {
  const key = fyq || 'current';
  const hit = cache.get(key);
  if (CACHE_MS > 0 && hit && Date.now() - hit.at < CACHE_MS) return hit.promise;
  const promise = buildCcoSummary(fyq);
  if (CACHE_MS > 0) {
    if (cache.size >= 20) cache.clear();
    cache.set(key, { at: Date.now(), promise });
    promise.catch(() => cache.delete(key));
  }
  return promise;
}

const badFyq = (fyq) => fyq !== undefined && typeof fyq !== 'string';

// GET /api/summary?fyq=2027-Q3
// Everything the CCO Summary page draws, for one fiscal quarter. Omit fyq for the
// current quarter (resolved from ECCPRD.ZDATE_TRN). All amounts are gross $M; the
// browser applies the Net factor using the R&A% maps in the payload.
// See lib/queries.js for where each block comes from in ZCL_COO_DASHBOARD_DATA.abap.
//
// `ccoInsights` is overlaid from the insights cache (lib/insightsStore.js) when one
// exists for this quarter; POST /api/insights/refresh is what writes it. It is added to
// a copy, so the 60-second summary cache above is never mutated.
router.get('/summary', async (req, res) => {
  const { fyq } = req.query;
  if (badFyq(fyq)) {
    return res.status(400).json({ error: 'bad request', detail: 'fyq must be a single value like 2027-Q3' });
  }

  try {
    const data = await summaryFor(fyq);
    const cached = insightsStore.read(data.meta.fyq);
    res.set('Cache-Control', 'no-store');
    res.json(cached ? { ...data, ccoInsights: cached } : data);
  } catch (err) {
    if (err instanceof RangeError) {
      return res.status(400).json({ error: 'bad request', detail: err.message });
    }
    console.error('GET /api/summary failed:', err.message);
    res.status(500).json({ error: 'summary query failed', detail: err.message });
  }
});

// GET /api/insights?fyq=2027-Q3 -- whatever is cached for that quarter, without touching
// HANA or Claude. Omit fyq to get every cached quarter's metadata (no bodies needed here).
router.get('/insights', (req, res) => {
  const { fyq } = req.query;
  if (badFyq(fyq)) {
    return res.status(400).json({ error: 'bad request', detail: 'fyq must be a single value like 2027-Q3' });
  }
  if (!fyq) return res.json({ note: 'pass ?fyq=2027-Q3' });
  res.json(insightsStore.read(fyq) || { items: null, generatedAt: null, model: null, fyq });
});

// POST /api/insights/refresh?fyq=2027-Q3 -- rebuilds the live summary for that quarter
// (the current quarter if fyq is omitted), computes the net figures the tab's tiles
// show, calls Claude to write the four insights, and caches them. Takes ~15-30s.
// Like poc-cockpit's route this has no auth of its own, and each call spends API tokens.
const inFlight = new Set();

router.post('/insights/refresh', async (req, res) => {
  const { fyq } = req.query;
  if (badFyq(fyq)) {
    return res.status(400).json({ error: 'bad request', detail: 'fyq must be a single value like 2027-Q3' });
  }
  const lock = fyq || 'current';
  if (inFlight.has(lock)) {
    return res.status(409).json({ error: 'already running', detail: 'An insights refresh for this quarter is already in progress.' });
  }
  inFlight.add(lock);

  try {
    // Fresh build, not the 60s cache: the narrative should describe what is on screen now.
    const data = await buildCcoSummary(fyq);
    const metrics = buildMetrics(data);
    const { items, model, usage } = await insights.generateCcoInsights(metrics);
    const payload = {
      generatedAt: new Date().toISOString(),
      model,
      usage,
      fyq: data.meta.fyq,
      basis: 'net',
      items,
    };
    insightsStore.write(data.meta.fyq, payload);
    res.json(payload);
  } catch (err) {
    if (err instanceof RangeError) {
      return res.status(400).json({ error: 'bad request', detail: err.message });
    }
    console.error('POST /api/insights/refresh failed:', err.message);
    res.status(500).json({ error: 'insights refresh failed', detail: err.message });
  } finally {
    inFlight.delete(lock);
  }
});

router.get('/health', (req, res) => {
  res.json({ status: 'ok', ts: new Date().toISOString() });
});

module.exports = router;
