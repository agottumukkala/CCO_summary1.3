'use strict';

// CCO Summary — live HANA Cloud queries.
//
// Lifted from ZCL_COO_DASHBOARD_DATA.abap (the official COO dashboard backend):
//   - build_cco            -> cco_seg, cco_crawl, cco_doi, cco_crd_fq, cco_bu, pp_bars, pp_tgt
//   - build_cco_metrics    -> the per-CBU current/prior quarter figures (cbuQuarterSql)
//   - build_financial      -> the CBU_RA_PCT / RA_PCT maps the Net toggle uses
//
// Differences from the ABAP, all deliberate:
//   - Quarter filters use FYYY_FQ = ? (e.g. '2027-Q3'), the column gm-summary and
//     poc-cockpit use, bound instead of concatenated. 3-year filters bind FYYYY.
//   - cco_bu also returns GSHIP and SNI. The ABAP query omitted them, so the
//     original tab's "Ship+SNI+CRD" and Coverage were understated whenever a BU
//     was selected on the live card.
//   - The tab's CBU-level figures come from build_financial's cbu_summary query;
//     cbuQuarterSql reads only the columns this tab uses, from the same view, with
//     the same CBU and Product/Service/Journal Entries filters.

const SCHEMA = '60703ECBF9DA4E09A515F3E4817DBB3C';
const COMBINED = `"${SCHEMA}"."ZHC_EXPORT1::CV_SWI_BBB_TABLE_COMBINED"`;

// gc_cbu_filter / gc_psv_filter in the ABAP.
const CBU_FILTER = `CBUTXT IN ('AMW', 'ISC', 'SIP', 'SPP')`;
const PSV_FILTER = `PRODUCTORSERVICEDESCRIPTION IN ('Product', 'Service', 'Journal Entries')`;

// Same fiscal-calendar lookup gm-summary and poc-cockpit run.
function metaSql() {
  return `
SELECT
  t.GJAHR AS FY,
  t.FQ,
  t.FW,
  t.FYYY_FQ,
  ( SELECT COUNT(*) FROM ECCPRD.ZDATE_TRN
    WHERE FYYY_FQ = t.FYYY_FQ AND MANDT = '100' AND DATE_SQL <= t.DATE_SQL ) AS DAY_OF_QUARTER,
  ( SELECT COUNT(*) FROM ECCPRD.ZDATE_TRN
    WHERE FYYY_FQ = t.FYYY_FQ AND MANDT = '100' ) AS DAYS_IN_QUARTER
FROM ECCPRD.ZDATE_TRN t
WHERE t.DATE_SQL = TO_VARCHAR(CURRENT_DATE, 'YYYYMMDD') AND t.MANDT = '100'`;
}

// ---------------------------------------------------------------------------
// CBU rows for the selected quarter and the two before it. Bind: [fyq, priorFyq, priorPriorFyq]
// (the quarter before the prior one only feeds the AI insight's prior-revenue mix shift)
//   GST      Shipment_Target1                (gross ship target)
//   RA       RATarget_1                      (R&A target, negative)
//   SH       NETVALUE                        (gross shipped)
//   SNI      NETVALUE_2                      (shipped not invoiced)
//   MSD_BL   MSD_BLKG_AMT                    (live MSD backlog)
//   CRD_BL   CRD_BKLG_AMT                    (live CRD backlog)
//   MSD_BOQ  _BIC_ZSD_MSDBA                  (MSD backlog, beginning of quarter)
//   CRD_BOQ  _BIC_ZSD_CRDBA                  (CRD backlog, beginning of quarter)
// Ship+MSD = SH + SNI + MSD_BL, built in the browser.
// ---------------------------------------------------------------------------
function cbuQuarterSql() {
  return `
SELECT FYYY_FQ AS FYQ, CBUTXT AS CBU,
  ROUND(SUM(COALESCE("Shipment_Target1", 0)) / 1000000, 2) AS GST,
  ROUND(SUM(COALESCE("RATarget_1", 0)) / 1000000, 2) AS RA,
  ROUND(SUM(COALESCE(NETVALUE, 0)) / 1000000, 2) AS SH,
  ROUND(SUM(COALESCE(NETVALUE_2, 0)) / 1000000, 2) AS SNI,
  ROUND(SUM(COALESCE(MSD_BLKG_AMT, 0)) / 1000000, 2) AS MSD_BL,
  ROUND(SUM(COALESCE(CRD_BKLG_AMT, 0)) / 1000000, 2) AS CRD_BL,
  ROUND(SUM(COALESCE(_BIC_ZSD_MSDBA, 0)) / 1000000, 2) AS MSD_BOQ,
  ROUND(SUM(COALESCE(_BIC_ZSD_CRDBA, 0)) / 1000000, 2) AS CRD_BOQ
FROM ${COMBINED}
WHERE FYYY_FQ IN (?, ?, ?)
  AND ${CBU_FILTER}
  AND ${PSV_FILTER}
GROUP BY FYYY_FQ, CBUTXT
ORDER BY FYYY_FQ, CBUTXT`;
}

// Product-only gross ship target per CBU. The tab's backlog sections show the gross
// Rev Target excluding Service / Journal Entries (the ABAP's D.detail is Product only).
// Bind: [fyq]
function productTargetSql() {
  return `
SELECT CBUTXT AS CBU, ROUND(SUM(COALESCE("Shipment_Target1", 0)) / 1000000, 2) AS GST
FROM ${COMBINED}
WHERE FYYY_FQ = ?
  AND ${CBU_FILTER}
  AND PRODUCTORSERVICEDESCRIPTION = 'Product'
GROUP BY CBUTXT`;
}

// ---------------------------------------------------------------------------
// R&A% maps (CBU_RA_PCT and RA_PCT in the ABAP): |R&A target| / gross ship target.
// The Net toggle multiplies flow measures by (1 - R&A%). Neither query applies the
// Product/Service filter, same as the ABAP. Bind: [fy-1, fy, fy+1]
// ---------------------------------------------------------------------------
function raCbuSql() {
  return `
SELECT FYYY_FQ AS FYQ, CBUTXT AS NAME,
  ROUND(ABS(SUM(COALESCE("RATarget_1", 0))) / NULLIF(SUM(COALESCE("Shipment_Target1", 0)), 0), 4) AS RA_PCT
FROM ${COMBINED}
WHERE FYYYY IN (?, ?, ?)
  AND ${CBU_FILTER}
  AND FQ IS NOT NULL AND FQ <> ''
GROUP BY FYYY_FQ, CBUTXT
HAVING SUM(COALESCE("Shipment_Target1", 0)) > 0`;
}

function raBuSql() {
  return `
SELECT FYYY_FQ AS FYQ, BUTXT AS NAME,
  ROUND(ABS(SUM(COALESCE("RATarget_1", 0))) / NULLIF(SUM(COALESCE("Shipment_Target1", 0)), 0), 4) AS RA_PCT
FROM ${COMBINED}
WHERE FYYYY IN (?, ?, ?)
  AND ${CBU_FILTER}
  AND BUTXT IS NOT NULL
  AND FQ IS NOT NULL AND FQ <> ''
GROUP BY FYYY_FQ, BUTXT
HAVING SUM(COALESCE("Shipment_Target1", 0)) > 0`;
}

// ---------------------------------------------------------------------------
// Segment-grain backlog (cco_seg). Segment = first product-hierarchy level
// (PROFIT_CTR); Wireless = PROFIT_CTR 'WIRELESS'. SPP is its own segment inside IC.
// Bind: [fy-1, fy, fy+1]
// ---------------------------------------------------------------------------
const SEG_CASE = `CASE WHEN CBUTXT = 'SIP' THEN 'SIP'
       WHEN CBUTXT = 'AMW' AND PROFIT_CTR = 'WIRELESS' THEN 'Wireless'
       WHEN CBUTXT = 'AMW' THEN 'AMS'
       WHEN CBUTXT = 'SPP' THEN 'SPP'
       WHEN CBUTXT = 'ISC' AND BUTXT = 'IRT' THEN 'Routers'
       WHEN CBUTXT = 'ISC' THEN 'Modules' END`;

function segmentSql() {
  return `
SELECT FYYYY AS FY, FQ, ${SEG_CASE} AS SEG,
  CASE WHEN CBUTXT IN ('SIP', 'AMW', 'SPP') THEN 'IC' ELSE 'R+M' END AS GRP,
  ROUND(SUM(COALESCE(_BIC_ZSD_MSDBA, 0)) / 1000000, 2) AS MSD_BOQ,
  ROUND(SUM(COALESCE(_BIC_ZSD_CRDBA, 0)) / 1000000, 2) AS CRD_BOQ
FROM ${COMBINED}
WHERE FYYYY IN (?, ?, ?)
  AND ${CBU_FILTER}
  AND ${PSV_FILTER}
  AND FQ IS NOT NULL AND FQ <> ''
GROUP BY FYYYY, FQ, ${SEG_CASE},
  CASE WHEN CBUTXT IN ('SIP', 'AMW', 'SPP') THEN 'IC' ELSE 'R+M' END
ORDER BY FYYYY, FQ`;
}

// CBU x BU live Ship+MSD (cco_bu). Powers the BU filter on the live card.
// Bind: [fyq]
function buSql() {
  return `
SELECT CBUTXT AS CBU, BUTXT AS BU,
  ROUND((SUM(COALESCE(NETVALUE, 0)) + SUM(COALESCE(NETVALUE_2, 0)) + SUM(COALESCE(MSD_BLKG_AMT, 0))) / 1000000, 2) AS SMSD,
  ROUND(SUM(COALESCE(NETVALUE, 0)) / 1000000, 2) AS GSHIP,
  ROUND(SUM(COALESCE(NETVALUE_2, 0)) / 1000000, 2) AS SNI,
  ROUND(SUM(COALESCE("Shipment_Target1", 0)) / 1000000, 2) AS GST,
  ROUND(SUM(COALESCE("RATarget_1", 0)) / 1000000, 2) AS RA,
  ROUND(SUM(COALESCE(CRD_BKLG_AMT, 0)) / 1000000, 2) AS CRDBL
FROM ${COMBINED}
WHERE FYYY_FQ = ?
  AND ${CBU_FILTER}
  AND BUTXT IS NOT NULL AND BUTXT <> ''
  AND ${PSV_FILTER}
GROUP BY CBUTXT, BUTXT
HAVING ABS(SUM(COALESCE(NETVALUE, 0)) + SUM(COALESCE(NETVALUE_2, 0)) + SUM(COALESCE(MSD_BLKG_AMT, 0))) > 1000
    OR ABS(SUM(COALESCE("Shipment_Target1", 0))) > 1000
    OR ABS(SUM(COALESCE(CRD_BKLG_AMT, 0))) > 1000
ORDER BY CBUTXT, BUTXT`;
}

// CRD backlog by CRD fiscal quarter, forward from the selected quarter (cco_crd_fq).
// Bind: [fyq]
function crdFqSql() {
  const sg = `CASE WHEN PROFIT_CTR IS NULL OR PROFIT_CTR = '' THEN 'Unassigned' ELSE PROFIT_CTR END`;
  return `
SELECT FYYY_FQ AS FQK, FYYYY AS FY, FQ, CBUTXT AS CBU, ${sg} AS SG, BUTXT AS BU,
  ROUND(SUM(COALESCE(CRD_BKLG_AMT, 0)) / 1000000, 2) AS CRD
FROM ${COMBINED}
WHERE ${CBU_FILTER}
  AND ${PSV_FILTER}
  AND BUTXT IS NOT NULL AND BUTXT <> ''
  AND FYYY_FQ >= ?
GROUP BY FYYY_FQ, FYYYY, FQ, CBUTXT, ${sg}, BUTXT
HAVING ABS(SUM(COALESCE(CRD_BKLG_AMT, 0))) > 1000
ORDER BY FYYY_FQ, CBUTXT`;
}

// Weekly bookings for the bookings crawl (cco_crawl): selected quarter, prior quarter,
// prior-year same quarter. Gross. Bind: [fyq, priorFyq, priorYearFyq]
function crawlSql() {
  return `
SELECT FYYYY AS FY, FQ, TO_INT(FW) AS FW, CBUTXT AS CBU, BUTXT AS BU,
  COALESCE(SDRTTXT, 'Unknown') AS REGION,
  ROUND(SUM(COALESCE(BOOKING_AMT, 0)) / 1000000, 3) AS BK
FROM ${COMBINED}
WHERE FYYY_FQ IN (?, ?, ?)
  AND ${CBU_FILTER}
  AND FW IS NOT NULL AND FW <> '' AND BOOKING_AMT IS NOT NULL
  AND ${PSV_FILTER}
GROUP BY FYYYY, FQ, TO_INT(FW), CBUTXT, BUTXT, COALESCE(SDRTTXT, 'Unknown')
HAVING ABS(SUM(COALESCE(BOOKING_AMT, 0))) > 1000
ORDER BY FYYYY, FQ, TO_INT(FW)`;
}

// Monthly POS (flow) and end-of-month disti inventory (balance) by segment (cco_doi).
// Bind: [fy-1, fy, fy+1]
function doiSql() {
  const seg = `CASE WHEN CBUTXT = 'SIP' THEN 'SIP'
        WHEN CBUTXT = 'AMW' AND PROFIT_CTR = 'WIRELESS' THEN 'Wireless'
        WHEN CBUTXT = 'AMW' THEN 'AMS'
        WHEN CBUTXT = 'ISC' AND BUTXT = 'IRT' THEN 'Routers'
        WHEN CBUTXT = 'ISC' THEN 'Modules' END`;
  return `
WITH wk AS (
  SELECT FYYYY AS FY, FYYY_FM AS FYM, TO_INT(FW) AS FWN, ${seg} AS SEG,
    SUM(COALESCE(_BIC_ZPOS_KF16_1, 0)) AS POS_WK,
    SUM(COALESCE(_BIC_ZPOS_KF16_2, 0)) AS INV_WK
  FROM ${COMBINED}
  WHERE FYYYY IN (?, ?, ?) AND CBUTXT IN ('AMW', 'ISC', 'SIP')
    AND FW IS NOT NULL AND FW <> ''
  GROUP BY FYYYY, FYYY_FM, TO_INT(FW), ${seg}
),
ranked AS (
  SELECT FY, FYM, SEG, POS_WK, INV_WK,
    ROW_NUMBER() OVER (PARTITION BY SEG, FYM ORDER BY FWN DESC) AS RN,
    COUNT(*) OVER (PARTITION BY SEG, FYM) AS WKS
  FROM wk WHERE SEG IS NOT NULL
)
SELECT FYM, SEG,
  ROUND(SUM(POS_WK) / 1000000, 3) AS POS,
  ROUND(MAX(CASE WHEN RN = 1 THEN INV_WK END) / 1000000, 3) AS INV,
  MAX(WKS) AS WEEKS
FROM ranked
GROUP BY FY, FYM, SEG
HAVING SUM(POS_WK) <> 0
ORDER BY FYM, SEG`;
}

// Bookings and gross shipments by quarter, all four CBUs (the tab's book-to-bill block
// read these from cbu_summary). Bind: [fy-1, fy, fy+1]
function bookToBillSql() {
  return `
SELECT FYYYY AS FY, FQ,
  ROUND(SUM(COALESCE(BOOKING_AMT, 0)) / 1000000, 2) AS BK,
  ROUND(SUM(COALESCE(NETVALUE, 0)) / 1000000, 2) AS GS
FROM ${COMBINED}
WHERE FYYYY IN (?, ?, ?)
  AND ${CBU_FILTER}
  AND ${PSV_FILTER}
  AND FQ IS NOT NULL AND FQ <> ''
GROUP BY FYYYY, FQ
ORDER BY FYYYY, FQ`;
}

// ---------------------------------------------------------------------------
// Pipeline Performance (pp_bars / pp_tgt). From ECCPRD.ZZ_PPERF, which has no MANDT.
// Opportunity rows carry AMOUNT_*, target rows carry TARGET_*; FQ_OFFSET is relative
// to the quarter of the last upload (0 = that quarter), so these are snapshot data and
// do not follow the quarter selector. Window 0..7 as in the original.
// ---------------------------------------------------------------------------
function ppBarsSql() {
  return `
SELECT FQ_OFFSET, MIN(FQ) AS FQ, MIN(FY) AS FY, CBU, BU, REGION,
  COALESCE(NULLIF(STAGE, ''), '(No Value)') AS STAGE,
  ROUND(SUM(AMOUNT_WEIGHTED) / 1000000, 3) AS WTD,
  ROUND(SUM(AMOUNT_UNWEIGHTED) / 1000000, 3) AS UNW
FROM "ECCPRD"."ZZ_PPERF"
WHERE FQ_OFFSET BETWEEN 0 AND 7 AND AMOUNT_UNWEIGHTED <> 0
GROUP BY FQ_OFFSET, CBU, BU, REGION, COALESCE(NULLIF(STAGE, ''), '(No Value)')
ORDER BY FQ_OFFSET`;
}

function ppTargetSql() {
  return `
SELECT FQ_OFFSET, MIN(FQ) AS FQ, CBU, BU, REGION,
  ROUND(SUM(TARGET_CONSTRAINED) / 1000000, 3) AS TCON,
  ROUND(SUM(TARGET_UNCONSTRAINED) / 1000000, 3) AS TUNC
FROM "ECCPRD"."ZZ_PPERF"
WHERE FQ_OFFSET BETWEEN 0 AND 7
  AND (TARGET_CONSTRAINED <> 0 OR TARGET_UNCONSTRAINED <> 0)
GROUP BY FQ_OFFSET, CBU, BU, REGION
ORDER BY FQ_OFFSET`;
}

module.exports = {
  metaSql, cbuQuarterSql, productTargetSql, raCbuSql, raBuSql, segmentSql, buSql,
  crdFqSql, crawlSql, doiSql, bookToBillSql, ppBarsSql, ppTargetSql,
};
