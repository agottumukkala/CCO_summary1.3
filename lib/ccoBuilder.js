'use strict';

const { executeQuery } = require('./db');
const queries = require('./queries');

const FYQ_RE = /^\d{4}-Q[1-4]$/;

// hana-client can hand DECIMAL back as a string; anything non-numeric becomes 0.
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

// '2027-Q3' -> ['2027-Q3', '2027-Q2', '2027-Q1', '2026-Q4', '2026-Q3']
function recentQuarters(fyq, count = 5) {
  let [year, quarter] = fyq.split('-Q').map(Number);
  const out = [];
  for (let i = 0; i < count; i += 1) {
    out.push(`${year}-Q${quarter}`);
    quarter -= 1;
    if (quarter === 0) {
      quarter = 4;
      year -= 1;
    }
  }
  return out;
}

// Optional sections must never take the page down with them.
const settle = (promise, label) =>
  promise.then(
    (value) => ({ value, error: null }),
    (err) => {
      console.error(`${label} failed:`, err.message);
      return { value: null, error: err.message };
    }
  );

async function getMeta() {
  const rows = await executeQuery(queries.metaSql());
  if (!rows || !rows.length) return null;
  const r = rows[0];
  return {
    fyq: String(r.FYYY_FQ),
    fw: r.FW === null || r.FW === undefined ? null : String(r.FW),
    dayOfQuarter: num(r.DAY_OF_QUARTER),
    daysInQuarter: num(r.DAYS_IN_QUARTER),
  };
}

// { '2027-Q1-AMW': 0.0812, ... } -- the same keys the COO dashboard's CBU_RA_PCT / RA_PCT use.
const raMap = (rows) => {
  const m = {};
  rows.forEach((r) => {
    m[`${r.FYQ}-${r.NAME}`] = num(r.RA_PCT);
  });
  return m;
};

/**
 * @param {string} [requestedFyq] e.g. '2027-Q3'. Defaults to the current fiscal quarter.
 */
async function buildCcoSummary(requestedFyq) {
  if (requestedFyq !== undefined && !FYQ_RE.test(requestedFyq)) {
    throw new RangeError(`Invalid fiscal quarter "${requestedFyq}" -- use the form 2027-Q3`);
  }

  // Calendar lookup only fails if ZDATE_TRN has no row for today or the DB user
  // lacks the ECCPRD grant; a requested quarter can still be served without it.
  const meta = await getMeta().catch((err) => {
    if (!requestedFyq) throw err;
    console.warn('metaSql failed, continuing without fiscal calendar:', err.message);
    return null;
  });

  const currentFyq = meta ? meta.fyq : null;
  const fyq = requestedFyq || currentFyq;
  if (!fyq) throw new Error('Could not resolve the current fiscal quarter from ECCPRD.ZDATE_TRN');

  const [fyStr, fq] = fyq.split('-');
  const fy = Number(fyStr);
  const years = [fy - 1, fy, fy + 1];
  const priorFyq = recentQuarters(fyq, 2)[1];
  const prior2Fyq = recentQuarters(fyq, 3)[2];
  const priorYearFyq = `${fy - 1}-${fq}`;

  // Required: CBU figures and the R&A maps (without them Net would silently equal Gross).
  const corePromise = Promise.all([
    executeQuery(queries.cbuQuarterSql(), [fyq, priorFyq, prior2Fyq]),
    executeQuery(queries.raCbuSql(), years),
    executeQuery(queries.raBuSql(), years),
  ]);

  const [core, productGst, seg, bu, crdFq, crawl, doi, b2b, ppBars, ppTgt] = await Promise.all([
    corePromise,
    settle(executeQuery(queries.productTargetSql(), [fyq]), 'product target'),
    settle(executeQuery(queries.segmentSql(), years), 'segment backlog'),
    settle(executeQuery(queries.buSql(), [fyq]), 'cbu x bu live'),
    settle(executeQuery(queries.crdFqSql(), [fyq]), 'crd by fiscal quarter'),
    settle(executeQuery(queries.crawlSql(), [fyq, priorFyq, priorYearFyq]), 'bookings crawl'),
    settle(executeQuery(queries.doiSql(), years), 'doi'),
    settle(executeQuery(queries.bookToBillSql(), years), 'book-to-bill'),
    settle(executeQuery(queries.ppBarsSql()), 'pipeline bars'),
    settle(executeQuery(queries.ppTargetSql()), 'pipeline targets'),
  ]);

  const [cbuRows, raCbuRows, raBuRows] = core;
  const shapeCbu = (r) => ({
    cbu: String(r.CBU),
    gst: num(r.GST),
    ra: num(r.RA),
    sh: num(r.SH),
    sni: num(r.SNI),
    msdBl: num(r.MSD_BL),
    crdBl: num(r.CRD_BL),
    msdBoq: num(r.MSD_BOQ),
    crdBoq: num(r.CRD_BOQ),
  });

  const isCurrent = currentFyq !== null && fyq === currentFyq;
  const errors = {};
  const keep = (key, result, shape) => {
    if (result.error) {
      errors[key] = result.error;
      return null;
    }
    return shape(result.value);
  };

  const b2bRows = keep('b2b', b2b, (rows) =>
    rows
      .map((r) => ({ fy: String(r.FY), fq: String(r.FQ), bk: num(r.BK), gs: num(r.GS) }))
      .filter((r) => r.gs > 0)
      .sort((a, b) => (a.fy + a.fq).localeCompare(b.fy + b.fq))
      .slice(-8)
  );

  return {
    meta: {
      fyq,
      fy: fyStr,
      fq,
      priorFyq,
      priorPriorFyq: prior2Fyq,
      isCurrent,
      fw: isCurrent ? meta.fw : null,
      dayOfQuarter: isCurrent ? meta.dayOfQuarter : null,
      daysInQuarter: isCurrent ? meta.daysInQuarter : null,
      quarters: recentQuarters(currentFyq || fyq),
      generatedAt: new Date().toISOString(),
      units: '$M',
    },
    ra: { cbu: raMap(raCbuRows), bu: raMap(raBuRows) },
    cbus: cbuRows.filter((r) => String(r.FYQ) === fyq).map(shapeCbu),
    prior: cbuRows
      .filter((r) => String(r.FYQ) === priorFyq)
      .map((r) => ({ cbu: String(r.CBU), sh: num(r.SH), sni: num(r.SNI) })),
    prior2: cbuRows
      .filter((r) => String(r.FYQ) === prior2Fyq)
      .map((r) => ({ cbu: String(r.CBU), sh: num(r.SH), sni: num(r.SNI) })),
    productGst: keep('productGst', productGst, (rows) => {
      const m = {};
      rows.forEach((r) => {
        m[String(r.CBU)] = num(r.GST);
      });
      return m;
    }),
    seg: keep('seg', seg, (rows) =>
      rows.map((r) => ({
        fy: String(r.FY), fq: String(r.FQ), seg: String(r.SEG), grp: String(r.GRP),
        msdBoq: num(r.MSD_BOQ), crdBoq: num(r.CRD_BOQ),
      }))
    ),
    bu: keep('bu', bu, (rows) =>
      rows.map((r) => ({
        cbu: String(r.CBU), bu: String(r.BU), smsd: num(r.SMSD), gship: num(r.GSHIP),
        sni: num(r.SNI), gst: num(r.GST), ra: num(r.RA), crdbl: num(r.CRDBL),
      }))
    ),
    crdFq: keep('crdFq', crdFq, (rows) =>
      rows.map((r) => ({
        fqk: String(r.FQK), fy: String(r.FY), fq: String(r.FQ), cbu: String(r.CBU),
        sg: String(r.SG), bu: String(r.BU), crd: num(r.CRD),
      }))
    ),
    crawl: keep('crawl', crawl, (rows) =>
      rows.map((r) => ({
        fy: String(r.FY), fq: String(r.FQ), fw: num(r.FW), cbu: String(r.CBU),
        bu: String(r.BU), region: String(r.REGION), bk: num(r.BK),
      }))
    ),
    doi: keep('doi', doi, (rows) =>
      rows.map((r) => ({
        fym: String(r.FYM), seg: String(r.SEG), pos: num(r.POS),
        inv: num(r.INV), weeks: num(r.WEEKS),
      }))
    ),
    b2b: b2bRows,
    ppBars: keep('pipeline', ppBars, (rows) =>
      rows.map((r) => ({
        offset: num(r.FQ_OFFSET), fq: r.FQ === null ? null : String(r.FQ), cbu: String(r.CBU),
        bu: r.BU === null ? '' : String(r.BU), region: r.REGION === null ? '' : String(r.REGION),
        stage: String(r.STAGE), wtd: num(r.WTD), unw: num(r.UNW),
      }))
    ),
    ppTgt: keep('pipeline', ppTgt, (rows) =>
      rows.map((r) => ({
        offset: num(r.FQ_OFFSET), fq: r.FQ === null ? null : String(r.FQ), cbu: String(r.CBU),
        bu: r.BU === null ? '' : String(r.BU), region: r.REGION === null ? '' : String(r.REGION),
        tcon: num(r.TCON), tunc: num(r.TUNC),
      }))
    ),
    errors,
  };
}

module.exports = { buildCcoSummary, recentQuarters };
