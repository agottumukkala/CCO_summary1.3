'use strict';

// Pre-computed figures handed to Claude for the CCO "AI Insight" notes. They are built
// from the same payload the page draws and use the same formulas as the tab's tiles, so
// the model never has to add rows up itself. Port of build_cco_metrics in
// ZCL_COO_DASHBOARD_DATA.abap, plus the segment backlog split, the quarter-on-quarter
// revenue mix and the ISC business-unit rows the production prompt asks for.
//
// Everything is NET (gross figures reduced by each CBU's R&A%), which is the tab's
// default view and what the original insights were written against:
//   nf = 1 - |RATarget_1| / Shipment_Target1   per CBU and quarter (data.ra.cbu)
//   net target = Shipment_Target1 + RATarget_1 (R&A is negative)
//
// Field names for the live block (smsd, shipSni, tgt, reqTurns, crdbl, cov, byCbu) follow
// cco_metrics.live in the ABAP, which the production prompt tells the model to read.

const IC_CBUS = ['AMW', 'SIP', 'SPP'];
const RM_CBUS = ['ISC'];
const SEG2CBU = { SIP: 'SIP', Wireless: 'AMW', AMS: 'AMW', SPP: 'SPP', Routers: 'ISC', Modules: 'ISC' };

const r2 = (v) => Math.round(v * 100) / 100;
const r1 = (v) => Math.round(v * 10) / 10;
const sum = (arr, fn) => arr.reduce((s, x) => s + fn(x), 0);

function buildMetrics(data) {
  const { fyq, fq, fy, priorFyq, priorPriorFyq } = data.meta;
  const raOf = (quarter, cbu) => data.ra.cbu[`${quarter}-${cbu}`] || 0;
  const nf = (cbu) => 1 - raOf(fyq, cbu);
  const label = (k) => `${k.slice(5)} FY${k.slice(2, 4)}`;

  const byCbu = data.cbus.map((r) => {
    const f = nf(r.cbu);
    return {
      cbu: r.cbu,
      smsd: r2((r.sh + r.sni + r.msdBl) * f),
      shipSni: r2((r.sh + r.sni) * f),
      tgt: r2(r.gst + r.ra),
      crdbl: r2(r.crdBl * f),
    };
  });
  const smsd = sum(byCbu, (c) => c.smsd);
  const shipSni = sum(byCbu, (c) => c.shipSni);
  const tgt = sum(byCbu, (c) => c.tgt);
  const crdbl = sum(byCbu, (c) => c.crdbl);

  const group = (cbus) => {
    const rows = data.cbus.filter((r) => cbus.includes(r.cbu));
    const msdBoq = sum(rows, (r) => r.msdBoq * nf(r.cbu));
    const crdBoq = sum(rows, (r) => r.crdBoq * nf(r.cbu));
    const gtgt = sum(rows, (r) => r.gst + r.ra);
    const gsmsd = sum(rows, (r) => (r.sh + r.sni + r.msdBl) * nf(r.cbu));
    return {
      msdBoq: r2(msdBoq),
      crdBoq: r2(crdBoq),
      tgt: r2(gtgt),
      shipMsd: r2(gsmsd),
      reqTurns: r2(gtgt - gsmsd),
      cov: gtgt > 0 ? r1((crdBoq / gtgt) * 100) : 0,
    };
  };

  // Prior-quarter revenue per CBU (shipped + SNI, net), with its share of the total and the
  // change against the quarter before it, so the model can speak to mix shifts.
  const revOf = (rows, quarter, cbu) => {
    const r = rows.find((x) => x.cbu === cbu);
    return r ? (r.sh + r.sni) * (1 - raOf(quarter, cbu)) : null;
  };
  const priorRaw = data.prior.map((r) => ({ cbu: r.cbu, rev: revOf(data.prior, priorFyq, r.cbu) }));
  const priorTotal = sum(priorRaw, (p) => p.rev);
  const earlierRows = data.prior2 || [];
  const prior = priorRaw.map((p) => {
    const e = earlierRows.length ? revOf(earlierRows, priorPriorFyq, p.cbu) : null;
    return {
      cbu: p.cbu,
      rev: r2(p.rev),
      sharePct: priorTotal > 0 ? r1((p.rev / priorTotal) * 100) : 0,
      earlierRev: e === null ? null : r2(e),
      qoqPct: e !== null && e > 0 ? r1(((p.rev - e) / e) * 100) : null,
    };
  });
  const earlierTotal = earlierRows.length ? sum(earlierRows, (r) => revOf(earlierRows, priorPriorFyq, r.cbu) || 0) : null;

  const segments = data.seg
    ? data.seg
        .filter((r) => r.fy === fy && r.fq === fq)
        .map((r) => {
          const f = 1 - (data.ra.cbu[`${r.fy}-${r.fq}-${SEG2CBU[r.seg]}`] || 0);
          return { segment: r.seg, group: r.grp, msdBoq: r2(r.msdBoq * f), crdBoq: r2(r.crdBoq * f) };
        })
    : null;

  // ISC business units (IRT, IMB, IMG, ...): live Ship+MSD, net target and CRD backlog,
  // the cco_bu rows the production prompt points at for R+M colour. Live figures, not BOQ.
  const rmBusinessUnits = data.bu
    ? data.bu
        .filter((r) => RM_CBUS.includes(r.cbu))
        .map((r) => ({
          bu: r.bu,
          smsd: r2(r.smsd * nf(r.cbu)),
          tgt: r2(r.gst + r.ra),
          crdbl: r2(r.crdbl * nf(r.cbu)),
        }))
        .sort((a, b) => b.smsd - a.smsd)
        .slice(0, 8)
    : null;

  const sections = ['live', 'priorRev'];
  if (segments) sections.push('backlogIC', 'backlogRM');

  const { dayOfQuarter, daysInQuarter, fw } = data.meta;
  return {
    period: label(fyq),
    priorPeriod: label(priorFyq),
    basis: 'net',
    timing: dayOfQuarter
      ? { fiscalWeek: fw, dayOfQuarter, daysInQuarter, pctThroughQuarter: Math.round((dayOfQuarter / daysInQuarter) * 100) }
      : null,
    sections,
    live: {
      smsd: r2(smsd),
      shipSni: r2(shipSni),
      tgt: r2(tgt),
      reqTurns: r2(tgt - smsd),
      crdbl: r2(crdbl),
      cov: tgt > 0 ? r1(((shipSni + crdbl) / tgt) * 100) : 0,
      byCbu,
    },
    priorRev: {
      total: r2(priorTotal),
      byCbu: prior,
      earlier: earlierTotal === null ? null : { period: label(priorPriorFyq), total: r2(earlierTotal) },
    },
    backlog: {
      ic: group(IC_CBUS),
      rm: group(RM_CBUS),
      segments,
      rmBusinessUnits,
    },
  };
}

module.exports = { buildMetrics };
