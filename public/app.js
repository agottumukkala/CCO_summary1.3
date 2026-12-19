(function () {
  'use strict';

  // Layout and measures follow renderCCO() in the COO dashboard's index.html.
  // Numbers come from /api/summary (see lib/ccoBuilder.js). Amounts arrive gross in $M;
  // the Net toggle multiplies flow measures by (1 - R&A%) here, as the original does.

  const CBUS = ['AMW', 'SIP', 'SPP', 'ISC']; // Semtech = AMW + SIP + SPP + ISC
  const SEG2CBU = { SIP: 'SIP', Wireless: 'AMW', AMS: 'AMW', SPP: 'SPP', Routers: 'ISC', Modules: 'ISC' };
  const GROUPS = {
    IC: { cbus: ['AMW', 'SIP', 'SPP'], segs: ['SIP', 'Wireless', 'AMS', 'SPP'], colors: ['#00AFAA', '#00677A', '#003640', '#49131D'] },
    'R+M': { cbus: ['ISC'], segs: ['Routers', 'Modules'], colors: ['#00AFAA', '#00677A'] },
  };
  const CRD_CBU_COL = { SIP: '#00AFAA', AMW: '#00677A', SPP: '#5FB286', ISC: '#003640' };
  const CRD_PAL = ['#00AFAA', '#00677A', '#003640', '#5FB286', '#F7781E', '#f5b301',
    '#a78bfa', '#3b82f6', '#ec4899', '#22c55e', '#0e7490', '#49131D', '#94a3b8'];
  const PP_STAGES = ['Closed Won', '6-Committing/Closing', '5-Final Negotiation', '4-Recommending',
    '3-Confirming/Validation', '2-Guided Discovery', '1-Listen and Learn (Qualify)'];
  const PP_COLORS = {
    'Closed Won': '#003640', '6-Committing/Closing': '#00505c', '5-Final Negotiation': '#00677A',
    '4-Recommending': '#0891a0', '3-Confirming/Validation': '#33c1bd', '2-Guided Discovery': '#7ad6d2',
    '1-Listen and Learn (Qualify)': '#b6e8e6',
  };
  const PP_DARK_TEXT = ['3-Confirming/Validation', '2-Guided Discovery', '1-Listen and Learn (Qualify)'];

  const state = {
    data: null,
    net: true,
    backlog: 'IC',
    live: { cbu: 'All', bu: [], open: false },
    crd: { view: 'cbu', bu: [], open: false },
    crawl: { cbu: 'All', region: 'All', bu: [], buOpen: false },
    pp: { cbu: 'All', region: 'All', bu: [], buOpen: false, wtd: true, con: true, unc: true, offMin: 0, offMax: 7 },
  };
  const chartsBy = {}; // Chart.js instances, per section
  let openSection = null; // section whose dropdown is currently open
  let pendingFocus = null; // selector to focus after the next section redraw (keyboard navigation)

  // ---- Helpers ------------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const sum = (arr, fn) => arr.reduce((s, x) => s + fn(x), 0);
  const fmM = (v) => (v < 0 ? '-' : '') + '$' + Math.abs(v).toFixed(1) + 'M';
  const fyShort = (fy) => String(fy).slice(2);
  const fqLabel = (k) => {
    const m = /^(\d{4})-(Q\d)$/.exec(k);
    return m ? `${m[2]} FY${fyShort(m[1])}` : k;
  };
  const fqTick = (k) => {
    const m = /^(\d{4})-(Q\d)$/.exec(k);
    return m ? `${m[2]}'${fyShort(m[1])}` : k;
  };

  // Tiny DOM builder. Text goes in as text nodes, so nothing from HANA is parsed as HTML.
  function h(tag, props, ...kids) {
    const n = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach((k) => {
        const v = props[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'class') n.className = v;
        else if (k === 'style') n.style.cssText = v;
        else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2).toLowerCase(), v);
        else n.setAttribute(k, v === true ? '' : v);
      });
    }
    const add = (c) => {
      if (c === null || c === undefined || c === false) return;
      if (Array.isArray(c)) c.forEach(add);
      else n.appendChild(c.nodeType ? c : document.createTextNode(String(c)));
    };
    kids.forEach(add);
    return n;
  }

  const pill = (c) => h('span', { class: 'cbu-pill cbu-' + c }, c);
  const ctlLabel = (t) => h('span', { class: 'ctl-label' }, t);
  const sep = () => h('span', { class: 'ctl-sep' });
  const chipBtn = (label, on, fn, extra) =>
    h('button', {
      type: 'button', class: 'chip-btn' + (extra ? ' ' + extra : ''), 'aria-pressed': String(on),
      'data-fk': 'chip:' + label, onClick: fn,
    }, label);

  // Option row of a multi-select menu. tabindex -1 so script and the arrow keys can focus it
  // without adding every row to the Tab order. data-fk lets renderSection put focus back on
  // the same row after the section is redrawn.
  function menuRow(menuKey, text, on, fn, onEscape) {
    const row = h('div', {
      class: 'menu-row' + (on ? ' on' : ''), role: 'menuitemcheckbox', 'aria-checked': String(on),
      tabindex: '-1', 'data-fk': menuKey + ':' + text, onClick: fn,
    }, h('span', { class: 'menu-box' }, on ? '✓' : ''), h('span', null, text));
    row.addEventListener('keydown', (e) => {
      const rows = Array.from(row.parentNode.querySelectorAll('.menu-row'));
      const i = rows.indexOf(row);
      if (e.key === 'ArrowDown') { e.preventDefault(); rows[Math.min(i + 1, rows.length - 1)].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); rows[Math.max(i - 1, 0)].focus(); }
      else if (e.key === 'Home') { e.preventDefault(); rows[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); rows[rows.length - 1].focus(); }
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); }
      else if (e.key === 'Escape') { e.preventDefault(); onEscape(); }
    });
    return row;
  }
  // Multi-select dropdown (the BU filters). Down arrow opens it and moves into the list, arrows /
  // Home / End move between options, Enter or Space ticks one, Escape closes and returns focus
  // to the button. cb.key must be unique within a section.
  function multiMenu(allLabel, opts, sel, open, cb) {
    const n = sel.length;
    const lbl = n === 0 ? allLabel : n <= 2 ? sel.join(', ') : n + ' selected';
    const closeToButton = () => {
      pendingFocus = '[data-fk="' + cb.key + '"]';
      cb.toggleOpen();
    };
    const btn = h('button', {
      type: 'button', class: 'menu-btn', 'data-fk': cb.key, 'aria-haspopup': 'menu',
      'aria-expanded': String(open), onClick: cb.toggleOpen,
      onKeyDown: (e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (open) {
            const first = wrap.querySelector('.menu-row');
            if (first) first.focus();
          } else {
            pendingFocus = '.menu-panel .menu-row';
            cb.toggleOpen();
          }
        } else if (e.key === 'Escape' && open) {
          e.preventDefault();
          cb.toggleOpen();
        }
      },
    }, lbl + ' ' + (open ? '▴' : '▾'));
    const wrap = h('span', { class: 'menu' }, btn);
    if (open) {
      wrap.appendChild(h('div', { class: 'menu-panel', role: 'menu', 'aria-label': 'Business units' },
        menuRow(cb.key, allLabel, n === 0, cb.clear, closeToButton),
        opts.map((o) => menuRow(cb.key, o, sel.includes(o), () => cb.toggle(o), closeToButton))));
    }
    return wrap;
  }
  // Single-choice dropdowns are native <select>s: the browser supplies the keyboard handling,
  // screen-reader semantics and the mobile picker. Only the BU multi-selects need the custom menu.
  function regionSelect(key, current, opts, set) {
    return h('select', { class: 'sel', name: key, autocomplete: 'off', 'data-fk': key, 'aria-label': 'Region', onChange: (e) => set(e.target.value) },
      ['All', ...opts].map((o) => {
        const opt = h('option', { value: o }, o);
        if (o === current) opt.selected = true;
        return opt;
      }));
  }
  function checkbox(label, on, color, fn) {
    return h('button', {
      type: 'button', class: 'check', style: 'color:' + color, 'aria-pressed': String(on),
      'data-fk': 'chk:' + label, onClick: fn,
    },
      h('span', { class: 'check-box', style: on ? 'background:' + color : '' }, on ? '✓' : ''), h('span', null, label));
  }

  function closeMenus() {
    state.live.open = false;
    state.crd.open = false;
    state.crawl.buOpen = false;
    state.pp.buOpen = false;
    openSection = null;
  }
  const anyMenuOpen = () =>
    state.live.open || state.crd.open || state.crawl.buOpen || state.pp.buOpen;
  function toggleMenu(obj, key, section) {
    const prev = openSection;
    const was = obj[key];
    closeMenus();
    obj[key] = !was;
    openSection = was ? null : section;
    renderSection(section);
    if (prev && prev !== section) renderSection(prev);
  }
  // Redraw one section after a state change inside it.
  function rerender(section) {
    if (!anyMenuOpen()) openSection = null;
    renderSection(section);
  }
  function toggleIn(arr, v) {
    const i = arr.indexOf(v);
    if (i >= 0) arr.splice(i, 1);
    else arr.push(v);
  }

  function panel(title, sub, accent) {
    const head = h('header', { class: 'panel-head' }, h('h3', null, title, sub ? h('small', null, sub) : null));
    return h('section', { class: 'panel' + (accent ? ' panel-accent' : '') }, head);
  }
  function unavailable(title, key) {
    const why = state.data.errors && state.data.errors[key];
    const p = panel(title);
    p.appendChild(h('p', { class: 'panel-empty' }, 'Not available' + (why ? ` (${why})` : '.')));
    return p;
  }
  function stat(label, value, sub, cls) {
    return h('div', { class: 'stat' },
      h('div', { class: 'stat-label' }, label),
      h('div', { class: cls || 'stat-mid' }, value),
      sub || null);
  }

  // ---- Net / Gross math ---------------------------------------------------
  const raCbu = (fyq, c) => state.data.ra.cbu[fyq + '-' + c] || 0;
  const nfCbu = (c) => (state.net ? 1 - raCbu(state.data.meta.fyq, c) : 1);
  // BU-level R&A with CBU fallback, as nfBU in the original (|| so a 0% BU falls back).
  const nfBu = (fyq, c, bu) =>
    state.net ? 1 - (state.data.ra.bu[fyq + '-' + bu] || state.data.ra.cbu[fyq + '-' + c] || 0) : 1;
  const nfSeg = (r) => (state.net ? 1 - (state.data.ra.cbu[r.fy + '-' + r.fq + '-' + SEG2CBU[r.seg]] || 0) : 1);

  // Roll up the current quarter's CBU rows: beginning-of-quarter backlog, target, live Ship+MSD.
  function roll(cbus) {
    const o = { msd: 0, crd: 0, tgt: 0, smsd: 0, shipSni: 0, crdLive: 0 };
    state.data.cbus.filter((r) => cbus.includes(r.cbu)).forEach((r) => {
      const nf = nfCbu(r.cbu);
      o.msd += r.msdBoq * nf;
      o.crd += r.crdBoq * nf;
      o.tgt += state.net ? r.gst + r.ra : r.gst;
      o.smsd += (r.sh + r.sni + r.msdBl) * nf;
      o.shipSni += (r.sh + r.sni) * nf;
      o.crdLive += r.crdBl * nf;
    });
    return o;
  }

  // ---- Chart.js: data labels (port of the COO dashboard's dlPlugin, trimmed) ----
  const dlPlugin = {
    id: 'dl',
    afterDatasetsDraw(chart) {
      const o = chart.config.options || {};
      if (o.skipDl) return;
      const min = o.dlMin === undefined ? 0.1 : o.dlMin;
      const ctx = chart.ctx;
      const area = chart.chartArea;
      const placed = [];
      const fits = (x, y, w, hh) =>
        placed.every((p) => Math.abs(x - p.x) >= (w + p.w) / 2 + 1 || Math.abs(y - p.y) >= (hh + p.h) / 2);
      const mark = (x, y, w, hh) => placed.push({ x, y, w, h: hh });
      const fmt = (v, ds) => {
        if (ds && ds.dlFormat === 'ratio') return v.toFixed(2);
        const a = Math.abs(v);
        return (v < 0 ? '-' : '') + '$' + (a >= 100 ? a.toFixed(0) : a.toFixed(1)) + 'M';
      };
      const font = (w, s) => `${w} ${s}px "Titillium Web", Arial, sans-serif`;
      const stacked = !!(o.scales && o.scales.y && o.scales.y.stacked);
      const isLineChart = chart.config.type === 'line';
      const dss = chart.data.datasets;

      // Stack totals first, so they get placement priority.
      if (stacked && chart.config.type === 'bar') {
        const n = (chart.data.labels || []).length;
        for (let i = 0; i < n; i += 1) {
          let total = 0, top = Infinity, cx = 0, cnt = 0;
          dss.forEach((ds, di) => {
            if (ds._skipDl || ds.type === 'line') return;
            const m = chart.getDatasetMeta(di);
            if (m.hidden) return;
            const v = ds.data[i];
            if (v === null || v === undefined) return;
            total += v;
            const e = m.data[i];
            if (e) {
              top = Math.min(top, e.y, e.base);
              cx += e.x;
              cnt += 1;
            }
          });
          if (!cnt || Math.abs(total) < 0.05) continue;
          cx /= cnt;
          ctx.save();
          ctx.font = font(700, 10);
          ctx.textAlign = 'center';
          ctx.textBaseline = 'bottom';
          const t = fmt(total);
          const w = ctx.measureText(t).width;
          const y = Math.max(top - 4, area.top + 10);
          if (fits(cx, y, w, 10)) {
            ctx.fillStyle = '#003640';
            ctx.fillText(t, cx, y);
            mark(cx, y, w, 10);
          }
          ctx.restore();
        }
      }

      dss.forEach((ds, di) => {
        if (ds._skipDl) return;
        const m = chart.getDatasetMeta(di);
        if (m.hidden || !m.data) return;
        const isLine = ds.type === 'line' || isLineChart;
        m.data.forEach((e, i) => {
          const v = ds.data[i];
          if (v === null || v === undefined || !Number.isFinite(v)) return;
          ctx.save();
          ctx.font = font(600, 9);
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'center';
          const lbl = fmt(v, ds);
          const w = ctx.measureText(lbl).width;
          if (isLine) {
            const y = e.y - 8;
            if (Math.abs(v) >= min && y > area.top && fits(e.x, y, w, 8)) {
              ctx.fillStyle = ds.borderColor || '#444';
              ctx.fillText(lbl, e.x, y);
              mark(e.x, y, w, 8);
            }
          } else if (stacked) {
            const cy = (e.y + e.base) / 2;
            if (Math.abs(v) >= Math.max(min, 2) && Math.abs(e.y - e.base) > 10 && fits(e.x, cy, w, 8)) {
              ctx.fillStyle = ds.dlColor || 'rgba(255,255,255,0.92)';
              ctx.fillText(lbl, e.x, cy);
              mark(e.x, cy, w, 8);
            }
          } else if (Math.abs(v) >= min) {
            const y = v >= 0 ? e.y - 6 : e.y + 9;
            if (fits(e.x, y, w, 8)) {
              ctx.fillStyle = '#555';
              ctx.fillText(lbl, e.x, y);
              mark(e.x, y, w, 8);
            }
          }
          ctx.restore();
        });
      });
    },
  };

  const moneyTicks = { callback: (v) => '$' + v + 'M', font: { size: 10 } };
  const legendBottom = { position: 'bottom', labels: { boxWidth: 10, padding: 6, font: { size: 10 } } };

  // ---- AI insights --------------------------------------------------------
  // Notes written by POST /api/insights/refresh and cached server-side per quarter. They
  // are written on a net basis (the tab's default), whatever the header toggle says.
  function insightsStatusText() {
    const ins = state.data && state.data.ccoInsights;
    if (!ins || !ins.generatedAt) return 'No AI insights for this quarter yet. Tap Refresh to generate them.';
    return 'AI insights generated ' + new Date(ins.generatedAt).toLocaleString() + ' · net basis';
  }

  function addAi(node, section) {
    const ins = state.data.ccoInsights;
    const item = ins && (ins.items || []).find((x) => x.section === section);
    if (!item || !item.body) return;
    node.appendChild(h('div', { class: 'ai-card' },
      h('div', { class: 'ai-card-head' }, '⚡ AI Insight' + (item.title ? ' — ' + item.title : '')),
      h('div', { class: 'ai-card-body' }, item.body)));
  }

  async function refreshInsights() {
    const btn = $('refreshInsightsBtn');
    const status = $('insightsStatus');
    if (!btn || btn.disabled || !state.data) return;
    const fyq = state.data.meta.fyq;
    btn.disabled = true;
    status.textContent = 'Generating… (usually 15–30s)';
    try {
      const res = await fetch('/api/insights/refresh?fyq=' + encodeURIComponent(fyq), { method: 'POST', cache: 'no-store' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.detail || body.error || 'HTTP ' + res.status);
      // If the quarter was changed while this ran, the insights are cached server-side
      // and will show up when that quarter is next opened.
      if (state.data && state.data.meta.fyq === fyq) {
        state.data.ccoInsights = body;
        ['live', 'prior', 'backlog'].forEach(renderSection);
        const s = $('insightsStatus');
        if (s) s.textContent = insightsStatusText();
      }
    } catch (err) {
      const s = $('insightsStatus');
      if (s) s.textContent = 'Refresh failed: ' + err.message;
    } finally {
      const b = $('refreshInsightsBtn');
      if (b) b.disabled = false;
    }
  }

  function addChart(box, post, cfg) {
    const cv = h('canvas');
    box.appendChild(cv);
    post.push(() => new Chart(cv, cfg));
  }

  // ---- Section: live Ship+MSD --------------------------------------------
  function buildLive() {
    const d = state.data;
    const sl = state.live;
    const sel = sl.cbu === 'All' ? CBUS : [sl.cbu];
    const opts = d.bu ? [...new Set(d.bu.filter((r) => sel.includes(r.cbu)).map((r) => r.bu).filter(Boolean))].sort() : [];

    let x;
    if (!sl.bu.length || !d.bu) {
      x = roll(sel);
    } else {
      // BU rows carry Product + Service + JE at CBU x BU grain, so they tie to the CBU totals.
      const rows = d.bu.filter((r) => sel.includes(r.cbu) && sl.bu.includes(r.bu));
      x = {
        smsd: sum(rows, (r) => r.smsd * nfCbu(r.cbu)),
        tgt: sum(rows, (r) => (state.net ? r.gst + r.ra : r.gst)),
        shipSni: sum(rows, (r) => (r.gship + r.sni) * nfCbu(r.cbu)),
        crdLive: sum(rows, (r) => r.crdbl * nfCbu(r.cbu)),
      };
    }
    const rq = x.tgt - x.smsd;
    const cov = x.tgt > 0 ? ((x.shipSni + x.crdLive) / x.tgt) * 100 : 0;
    const tone = rq <= 0 ? 'good' : 'warn';
    const scope = (sl.cbu === 'All' ? 'All CBUs' : sl.cbu) + (sl.bu.length ? ' · ' + sl.bu.join(', ') : '');
    const tgtLbl = (state.net ? 'Net' : 'Gross') + ' Rev Target';

    const ctl = h('div', { class: 'ctl-row' }, ctlLabel('CBU'),
      ['All', ...CBUS].map((c) => chipBtn(c, sl.cbu === c, () => {
        sl.cbu = c;
        sl.bu = [];
        sl.open = false;
        rerender('live');
      })));
    if (opts.length) {
      ctl.appendChild(sep());
      ctl.appendChild(ctlLabel('BU'));
      ctl.appendChild(multiMenu('All BUs', opts, sl.bu, sl.open, {
        key: 'live-bu',
        toggleOpen: () => toggleMenu(sl, 'open', 'live'),
        clear: () => { sl.bu = []; rerender('live'); },
        toggle: (b) => { toggleIn(sl.bu, b); rerender('live'); },
      }));
    }

    const p = panel('Semtech, Ship+MSD (Live)', '· ' + scope, true);
    const body = h('div', { class: 'panel-body' }, ctl,
      h('div', { class: 'stat-row' },
        stat('Ship + SNI + MSD', fmM(x.smsd), h('div', { class: 'stat-sub' }, 'Shipped + SNI + MSD backlog'), 'stat-big'),
        stat(tgtLbl, fmM(x.tgt)),
        stat('Req turns to target', fmM(Math.abs(rq)), h('div', { class: 'stat-tag ' + tone }, rq <= 0 ? 'Covered' : 'Gap'), 'stat-mid ' + tone)),
      h('div', { class: 'live-foot' },
        h('div', null, h('span', { class: 'stat-label' }, 'CRD backlog'), h('b', null, fmM(x.crdLive))),
        h('div', null, h('span', { class: 'stat-label' }, 'Ship+SNI+CRD'), h('b', null, fmM(x.shipSni + x.crdLive))),
        h('div', null, h('span', { class: 'stat-label' }, 'Coverage'), h('b', { class: cov >= 100 ? 'good' : 'warn' }, cov.toFixed(0) + '%'))));
    p.appendChild(body);
    addAi(body, 'live');
    return p;
  }

  // ---- Section: prior-quarter revenue -------------------------------------
  function buildPrior() {
    const d = state.data;
    const pf = d.meta.priorFyq;
    const rows = ['AMW', 'SIP', 'ISC', 'SPP']
      .map((c) => {
        const r = d.prior.find((x) => x.cbu === c);
        const nf = state.net ? 1 - raCbu(pf, c) : 1;
        return { c, v: r ? (r.sh + r.sni) * nf : 0 };
      })
      .filter((x) => x.v > 0);
    const tot = sum(rows, (x) => x.v);
    const strip = h('div', { class: 'cbu-strip' },
      h('div', { class: 'stat-big' }, fmM(tot), h('span', { class: 'stat-sub' }, ' total')),
      rows.map((x) => h('div', { class: 'stat', style: 'border-left:1px solid var(--gray-mid);padding-left:14px' },
        h('div', null, pill(x.c)), h('div', { class: 'stat-mid', style: 'margin-top:3px' }, fmM(x.v)))));
    const p = panel(`Prior quarter revenue by CBU, ${fqLabel(pf)} (${state.net ? 'Net' : 'Gross'})`);
    const priorBody = h('div', { class: 'panel-body' }, strip,
      h('p', { class: 'panel-note' }, `Gross ship + SNI${state.net ? ', net of R&A' : ''}. CORP and SIG are not included.`));
    p.appendChild(priorBody);
    addAi(priorBody, 'priorRev');
    return p;
  }

  // ---- Section: IC / R+M backlog ------------------------------------------
  function buildBacklog(post) {
    const d = state.data;
    const key = state.backlog;
    const g = GROUPS[key];

    const toggle = h('div', { class: 'group-toggle' }, ctlLabel('Backlog detail'),
      ['IC', 'R+M'].map((k) => chipBtn(k, key === k, () => { state.backlog = k; rerender('backlog'); }, 'chip-btn-lg')));
    const wrap = h('div', null, toggle);
    if (!d.seg) {
      wrap.appendChild(unavailable('Backlog', 'seg'));
      return wrap;
    }

    const { fy, fq, fyq } = d.meta;
    const qShort = `${fq}'${fyShort(fy)}`;
    const tot = roll(g.cbus);
    // Gross mode: Rev Target is Product only (excludes Service / Journal Entries); Net mode unchanged.
    const hasProduct = d.productGst && Object.keys(d.productGst).length > 0;
    const productTgt = hasProduct ? sum(g.cbus, (c) => d.productGst[c] || 0) : null;
    const bTgt = !state.net && productTgt !== null ? productTgt : tot.tgt;
    const tgtLbl = (state.net ? 'Net' : 'Gross') + ' Rev Target' + (!state.net && productTgt !== null ? ' (Product)' : '');
    const rq = bTgt - tot.smsd;
    const cov = bTgt > 0 ? (tot.crd / bTgt) * 100 : 0;

    const cur = d.seg.filter((r) => r.fy === fy && r.fq === fq);
    const segVal = (n, f) => sum(cur.filter((r) => r.seg === n), (r) => r[f] * nfSeg(r));
    const totMSD = sum(g.segs, (n) => segVal(n, 'msdBoq'));
    const totCRD = sum(g.segs, (n) => segVal(n, 'crdBoq'));

    const cards = h('div', { class: 'kpi-grid' },
      g.segs.map((n) => h('div', { class: 'kpi' },
        h('div', { class: 'stat-label' }, `${n} backlog BOQ (MSD)`), h('div', { class: 'stat-big' }, fmM(segVal(n, 'msdBoq'))),
        h('div', { class: 'stat-sub' }, 'Beginning of quarter'))),
      h('div', { class: 'kpi kpi-dark' },
        h('div', { class: 'stat-label' }, `Total ${key} BOQ (MSD)`), h('div', { class: 'stat-big' }, fmM(totMSD)),
        h('div', { class: 'stat-sub' }, 'Beginning of quarter')));

    const tone = rq <= 0 ? 'good' : 'warn';
    const covRows = [
      ...g.segs.map((n) => h('tr', null, h('td', null, `${qShort} BL (${n})`), h('td', null, fmM(segVal(n, 'crdBoq'))))),
      h('tr', { class: 'cov-strong' }, h('td', null, `Total ${qShort} CRD BL`), h('td', null, fmM(totCRD))),
      h('tr', null, h('td', null, `${tgtLbl} ${fq}`), h('td', null, fmM(bTgt))),
      h('tr', { class: 'cov-strong ' + (rq <= 0 ? 'cov-good' : 'cov-gap') }, h('td', null, 'Req Turns to Target'), h('td', { class: tone }, fmM(rq))),
    ];

    const chartBox = h('div', { class: 'chart-box' });
    const keys = [...new Set(d.seg.map((r) => r.fy + '-' + r.fq))].filter((k) => k <= fyq).sort().slice(-5);
    addChart(chartBox, post, {
      type: 'bar',
      data: {
        labels: keys.map(fqTick),
        datasets: g.segs.map((n, i) => ({
          label: n, backgroundColor: g.colors[i], borderRadius: 2, barPercentage: 0.7,
          data: keys.map((k) => +sum(d.seg.filter((r) => r.fy + '-' + r.fq === k && r.seg === n), (r) => r.msdBoq * nfSeg(r)).toFixed(1)),
        })),
      },
      options: {
        responsive: true, maintainAspectRatio: false, dlMin: 5,
        plugins: { legend: legendBottom },
        scales: {
          x: { stacked: true, grid: { display: false }, ticks: { font: { size: 10 } } },
          y: { stacked: true, grid: { color: 'rgba(0,55,64,.06)' }, ticks: moneyTicks },
        },
      },
    });

    const p = panel(`${key} backlog, beginning of quarter (MSD)`);
    p.classList.add('panel-flat');
    const blBody = h('div', { class: 'panel-body' }, cards,
      h('div', { class: 'backlog-grid' },
        h('div', null, h('div', { class: 'chart-title' }, `${key} backlog by quarter (beginning of quarter)`), chartBox),
        h('div', null, h('div', { class: 'cov-head' }, '(CRDs) Backlog coverage'),
          h('table', { class: 'cov-table' }, h('tbody', null, covRows)))),
      h('div', { class: 'takeaway' },
        h('b', null, 'Key takeaway: '),
        `${key} BOQ MSD ${fmM(totMSD)}; ${qShort} CRD BL ${fmM(totCRD)} = ${cov.toFixed(0)}% of ${fmM(bTgt)} ` +
        `${state.net ? 'net' : 'gross product'} target. Req turns to target ${rq <= 0 ? fmM(Math.abs(rq)) + ' covered' : fmM(rq) + ' gap'}.`));
    p.appendChild(blBody);
    addAi(blBody, key === 'IC' ? 'backlogIC' : 'backlogRM');
    wrap.appendChild(p);
    return wrap;
  }

  // ---- Section: CRD backlog by fiscal quarter -----------------------------
  function buildCrd(post) {
    const d = state.data;
    if (!d.crdFq) return unavailable('CRD backlog by fiscal quarter', 'crdFq');
    const sel = state.crd;
    const all = d.crdFq;
    const quarters = [...new Set(all.map((r) => r.fqk))].sort().slice(0, 6);
    if (!quarters.length) return null;

    const rows = all.filter((r) => !sel.bu.length || sel.bu.includes(r.bu));
    const field = sel.view === 'cbu' ? 'cbu' : 'sg';
    const val = (r) => r.crd * nfBu(r.fy + '-' + r.fq, r.cbu, r.bu);
    let keys;
    if (sel.view === 'cbu') {
      keys = ['SIP', 'AMW', 'SPP', 'ISC'].filter((k) => rows.some((r) => r.cbu === k));
    } else {
      const t = {};
      rows.forEach((r) => { t[r.sg] = (t[r.sg] || 0) + r.crd; });
      keys = Object.keys(t).sort((a, b) => t[b] - t[a]);
    }
    const color = (k, i) => (sel.view === 'cbu' ? CRD_CBU_COL[k] || '#94a3b8' : CRD_PAL[i % CRD_PAL.length]);
    const buOpts = [...new Set(all.map((r) => r.bu).filter(Boolean))].sort();

    const ctl = h('div', { class: 'ctl-row' },
      chipBtn('By CBU', sel.view === 'cbu', () => { sel.view = 'cbu'; rerender('crd'); }),
      chipBtn('By Segment', sel.view === 'seg', () => { sel.view = 'seg'; rerender('crd'); }),
      sep(), ctlLabel('BU'),
      multiMenu('All BUs', buOpts, sel.bu, sel.open, {
        key: 'crd-bu',
        toggleOpen: () => toggleMenu(sel, 'open', 'crd'),
        clear: () => { sel.bu = []; rerender('crd'); },
        toggle: (b) => { toggleIn(sel.bu, b); rerender('crd'); },
      }));

    const chartBox = h('div', { class: 'chart-box' });
    addChart(chartBox, post, {
      type: 'bar',
      data: {
        labels: quarters.map(fqTick),
        datasets: keys.map((k, i) => ({
          label: k, backgroundColor: color(k, i), borderRadius: 2, barPercentage: 0.7,
          data: quarters.map((q) => +sum(rows.filter((r) => r.fqk === q && r[field] === k), val).toFixed(1)),
        })),
      },
      options: {
        responsive: true, maintainAspectRatio: false, dlMin: 8,
        plugins: { legend: legendBottom },
        scales: {
          x: { stacked: true, grid: { display: false }, ticks: { font: { size: 10 } } },
          y: { stacked: true, grid: { color: 'rgba(0,55,64,.06)' }, ticks: moneyTicks },
        },
      },
    });

    const totals = h('div', { class: 'crd-totals', style: `grid-template-columns:repeat(${quarters.length},1fr)` },
      quarters.map((q) => h('div', null,
        h('div', { class: 'q' }, fqTick(q)),
        h('div', { class: 'v' }, fmM(sum(rows.filter((r) => r.fqk === q), val))))));

    const p = panel('CRD backlog by fiscal quarter', `· ${state.net ? 'Net' : 'Gross'} · by CRD request quarter`);
    p.appendChild(h('div', { class: 'panel-body' }, ctl, chartBox, totals));
    return p;
  }

  // ---- Section: bookings, shipments, book-to-bill -------------------------
  function buildB2b(post) {
    const d = state.data;
    if (!d.b2b) return unavailable('Bookings, shipments and book-to-bill', 'b2b');
    const rows = d.b2b;
    const last = rows[rows.length - 1] || { bk: 0, gs: 0, fy: d.meta.fy, fq: d.meta.fq };
    const ratio = last.gs > 0 ? last.bk / last.gs : 0;

    const chartBox = h('div', { class: 'chart-box chart-box-sm' });
    addChart(chartBox, post, {
      type: 'bar',
      data: {
        labels: rows.map((x) => `${x.fq}'${fyShort(x.fy)}`),
        datasets: [
          { label: 'Bookings', data: rows.map((x) => +x.bk.toFixed(1)), backgroundColor: '#00AFAA', order: 2 },
          { label: 'Gross Ship', data: rows.map((x) => +x.gs.toFixed(1)), backgroundColor: '#94a3b8', order: 2 },
          {
            type: 'line', label: 'B:B', yAxisID: 'y1', order: 1, tension: 0.3, pointRadius: 3, borderWidth: 2,
            borderColor: '#F7781E', backgroundColor: '#F7781E', dlFormat: 'ratio',
            data: rows.map((x) => (x.gs > 0 ? +(x.bk / x.gs).toFixed(2) : null)),
          },
        ],
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: legendBottom },
        scales: {
          x: { grid: { display: false }, ticks: { font: { size: 10 } } },
          y: { grid: { color: 'rgba(0,55,64,.06)' }, ticks: moneyTicks },
          y1: { position: 'right', grid: { display: false }, ticks: { callback: (v) => Number(v).toFixed(2), font: { size: 10 } } },
        },
      },
    });

    const p = panel('Bookings, shipments and book-to-bill, by quarter (Gross, all businesses)');
    p.appendChild(h('div', { class: 'panel-body' },
      h('div', { class: 'kpi-grid' },
        h('div', { class: 'kpi' }, h('div', { class: 'stat-label' }, 'Latest qtr bookings'), h('div', { class: 'stat-big' }, fmM(last.bk)),
          h('div', { class: 'stat-sub' }, `${last.fq} FY${fyShort(last.fy)}`)),
        h('div', { class: 'kpi kpi-dark' }, h('div', { class: 'stat-label' }, 'Book-to-bill'), h('div', { class: 'stat-big' }, ratio.toFixed(2) + 'x'),
          h('div', { class: 'stat-sub' }, 'bookings ÷ gross ship')),
        h('div', { class: 'kpi' }, h('div', { class: 'stat-label' }, 'Latest qtr gross ship'), h('div', { class: 'stat-big' }, fmM(last.gs)),
          h('div', { class: 'stat-sub' }, `${last.fq} FY${fyShort(last.fy)}`))),
      chartBox));
    return p;
  }

  // ---- Section: bookings crawl --------------------------------------------
  function buildCrawl(post) {
    const d = state.data;
    if (!d.crawl) return unavailable('Bookings crawl', 'crawl');
    const sel = state.crawl;
    const rows = d.crawl;
    const cbuOk = (r) => sel.cbu === 'All' || r.cbu === sel.cbu;
    const rgnOk = (r) => sel.region === 'All' || r.region === sel.region;
    const buOk = (r) => !sel.bu.length || sel.bu.includes(r.bu);

    const rgnTot = {};
    rows.forEach((r) => { if (r.region) rgnTot[r.region] = (rgnTot[r.region] || 0) + r.bk; });
    const regions = Object.keys(rgnTot).sort((a, b) => rgnTot[b] - rgnTot[a]);
    const buOpts = [...new Set(rows.filter((r) => cbuOk(r) && rgnOk(r)).map((r) => r.bu))].filter(Boolean).sort();

    const ctl = h('div', { class: 'ctl-row' }, ctlLabel('CBU'),
      ['All', ...CBUS].map((c) => chipBtn(c, sel.cbu === c, () => {
        sel.cbu = c; sel.bu = []; sel.buOpen = false; rerender('crawl');
      })),
      sep(), ctlLabel('Region'),
      regionSelect('crawl-region', sel.region, regions, (r) => { sel.region = r; rerender('crawl'); }));
    if (buOpts.length) {
      ctl.appendChild(sep());
      ctl.appendChild(ctlLabel('BU'));
      ctl.appendChild(multiMenu('All BUs', buOpts, sel.bu, sel.buOpen, {
        key: 'crawl-bu',
        toggleOpen: () => toggleMenu(sel, 'buOpen', 'crawl'),
        clear: () => { sel.bu = []; rerender('crawl'); },
        toggle: (b) => { toggleIn(sel.bu, b); rerender('crawl'); },
      }));
    }

    const { fy, fq, priorFyq } = d.meta;
    const pq = priorFyq.split('-');
    const series = [
      { lbl: `${fq}'${fyShort(Number(fy) - 1)}`, fy: String(Number(fy) - 1), fq, col: '#94a3b8' },
      { lbl: `${pq[1]}'${fyShort(pq[0])}`, fy: pq[0], fq: pq[1], col: '#00AFAA' },
      { lbl: `${fq}'${fyShort(fy)}`, fy, fq, col: '#F7781E' },
    ];
    let maxN = 0;
    const datasets = series.map((q) => {
      const byFw = {};
      rows.filter((r) => r.fy === q.fy && r.fq === q.fq && cbuOk(r) && rgnOk(r) && buOk(r))
        .forEach((r) => { byFw[r.fw] = (byFw[r.fw] || 0) + r.bk; });
      const fws = Object.keys(byFw).map(Number).sort((a, b) => a - b);
      let c = 0;
      const data = fws.map((fw) => { c += byFw[fw]; return +c.toFixed(1); });
      maxN = Math.max(maxN, data.length);
      return { label: q.lbl, data, borderColor: q.col, backgroundColor: q.col, tension: 0.25, pointRadius: 2, borderWidth: 2 };
    });

    const chartBox = h('div', { class: 'chart-box chart-box-tall' });
    addChart(chartBox, post, {
      type: 'line',
      data: { labels: Array.from({ length: maxN }, (_, i) => 'FW' + (i + 1)), datasets },
      options: {
        responsive: true, maintainAspectRatio: false, dlMin: 5,
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 }, padding: 6 } } },
        scales: {
          x: { grid: { display: false }, ticks: { font: { size: 10 }, maxRotation: 0, autoSkip: true } },
          y: { grid: { color: 'rgba(0,55,64,.06)' }, ticks: moneyTicks },
        },
      },
    });

    const scope = (sel.cbu === 'All' ? 'All CBUs' : sel.cbu) + ' · ' + (sel.region === 'All' ? 'All regions' : sel.region) +
      (sel.bu.length ? ' · ' + sel.bu.join(', ') : '');
    const p = panel('Bookings crawl, cumulative by fiscal week (Gross)', '· ' + scope);
    p.appendChild(h('div', { class: 'panel-body' },
      h('p', { class: 'panel-note', style: 'margin:0 0 8px;font-style:normal' }, 'Selected quarter vs prior quarter vs prior-year same quarter.'),
      ctl, chartBox));
    return p;
  }

  // ---- Section: pipeline performance --------------------------------------
  function buildPipeline(post) {
    const d = state.data;
    if (!d.ppBars || !d.ppTgt) return unavailable('Pipeline performance', 'pipeline');
    const pp = state.pp;
    const B = d.ppBars;
    const T = d.ppTgt;

    const fqMap = {};
    B.concat(T).forEach((r) => { if (r.fq !== null) fqMap[r.offset] = r.fq; });
    const offAll = Object.keys(fqMap).map(Number).sort((a, b) => a - b);

    const cbuOk = (r) => pp.cbu === 'All' || r.cbu === pp.cbu;
    const rgnOk = (r) => pp.region === 'All' || r.region === pp.region;
    const buOk = (r) => !pp.bu.length || pp.bu.includes(r.bu);
    const inWin = (r) => r.offset >= pp.offMin && r.offset <= pp.offMax;

    const rgnTot = {};
    B.forEach((r) => { if (r.region) rgnTot[r.region] = (rgnTot[r.region] || 0) + r.wtd; });
    const regions = Object.keys(rgnTot).sort((a, b) => rgnTot[b] - rgnTot[a]);
    const buOpts = [...new Set(B.filter((r) => cbuOk(r) && rgnOk(r)).map((r) => r.bu))].filter((b) => b && b !== 'NAN').sort();

    const Bf = B.filter((r) => inWin(r) && cbuOk(r) && rgnOk(r) && buOk(r));
    const Tf = T.filter((r) => inWin(r) && cbuOk(r) && rgnOk(r) && buOk(r));
    const val = (r) => (pp.wtd ? r.wtd : r.unw);
    // Numerator follows Weighted/Unweighted; denominator follows the Constrained toggle.
    const num = sum(Bf, val);
    const den = pp.con ? sum(Tf, (r) => r.tcon) : sum(Tf, (r) => r.tunc);
    const cov = den > 0 ? (num / den) * 100 : null;
    const covTone = cov === null ? '' : cov >= 100 ? 'good' : cov >= 70 ? 'warn' : 'bad';

    const winSel = (which) => h('select', {
      class: 'sel',
      name: 'pp-win-' + which,
      autocomplete: 'off',
      'data-fk': 'pp-win-' + which,
      'aria-label': which === 'min' ? 'Window start' : 'Window end',
      onChange: (e) => {
        const v = Number(e.target.value);
        if (which === 'min') pp.offMin = Math.min(v, pp.offMax);
        else pp.offMax = Math.max(v, pp.offMin);
        rerender('pipeline');
      },
    }, offAll.map((o) => {
      const opt = h('option', { value: String(o) }, fqMap[o]);
      if (o === (which === 'min' ? pp.offMin : pp.offMax)) opt.selected = true;
      return opt;
    }));

    const ctlA = h('div', { class: 'ctl-row', style: 'gap:14px' },
      h('span', { style: 'display:inline-flex;gap:4px' },
        chipBtn('Weighted', pp.wtd, () => { pp.wtd = true; rerender('pipeline'); }),
        chipBtn('Unweighted', !pp.wtd, () => { pp.wtd = false; rerender('pipeline'); })),
      sep(),
      checkbox('Constrained', pp.con, '#1e40af', () => { pp.con = !pp.con; rerender('pipeline'); }),
      checkbox('Unconstrained', pp.unc, '#5EC5C0', () => { pp.unc = !pp.unc; rerender('pipeline'); }));
    const ctlB = h('div', { class: 'ctl-row' }, ctlLabel('CBU'),
      ['All', ...CBUS].map((c) => chipBtn(c, pp.cbu === c, () => {
        pp.cbu = c; pp.bu = []; pp.buOpen = false; rerender('pipeline');
      })),
      sep(), ctlLabel('Region'),
      regionSelect('pp-region', pp.region, regions, (r) => { pp.region = r; rerender('pipeline'); }));
    if (buOpts.length) {
      ctlB.appendChild(sep());
      ctlB.appendChild(ctlLabel('BU'));
      ctlB.appendChild(multiMenu('All BUs', buOpts, pp.bu, pp.buOpen, {
        key: 'pp-bu',
        toggleOpen: () => toggleMenu(pp, 'buOpen', 'pipeline'),
        clear: () => { pp.bu = []; rerender('pipeline'); },
        toggle: (b) => { toggleIn(pp.bu, b); rerender('pipeline'); },
      }));
    }
    ctlB.appendChild(sep());
    ctlB.appendChild(ctlLabel('Window'));
    ctlB.appendChild(winSel('min'));
    ctlB.appendChild(h('span', { style: 'color:var(--gray)' }, '→'));
    ctlB.appendChild(winSel('max'));

    // Chart
    const offs = [...new Set(Bf.concat(Tf).map((r) => r.offset))].sort((a, b) => a - b);
    const barDs = PP_STAGES.map((st) => ({
      label: st, stack: 'pipe', backgroundColor: PP_COLORS[st] || '#94a3b8', borderWidth: 0,
      dlColor: PP_DARK_TEXT.includes(st) ? '#003640' : undefined,
      data: offs.map((o) => +sum(Bf.filter((r) => r.offset === o && r.stage === st), val).toFixed(1)),
    }));
    const lineDs = [];
    const lineFor = (label, field, color) => ({
      type: 'line', label, borderColor: color, backgroundColor: color, borderWidth: 2.5, pointRadius: 3,
      tension: 0.2, spanGaps: false, _skipDl: true,
      data: offs.map((o) => {
        const v = sum(Tf.filter((r) => r.offset === o), (r) => r[field]);
        return v > 0 ? +v.toFixed(1) : null;
      }),
    });
    if (pp.con) lineDs.push(lineFor('Target (Constrained)', 'tcon', '#1e40af'));
    if (pp.unc) lineDs.push(lineFor('Target (Unconstrained)', 'tunc', '#5EC5C0'));

    const chartBox = h('div', { class: 'chart-box chart-box-xl' });
    addChart(chartBox, post, {
      type: 'bar',
      data: { labels: offs.map((o) => fqMap[o] || 'off' + o), datasets: barDs.concat(lineDs) },
      options: {
        responsive: true, maintainAspectRatio: false, dlMin: 2, layout: { padding: { top: 16 } },
        plugins: {
          legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 9 }, padding: 5 } },
          tooltip: { callbacks: { label: (c) => c.dataset.label + ': $' + (c.parsed.y === null ? '-' : c.parsed.y + 'M') } },
        },
        scales: {
          x: { stacked: true, grid: { display: false }, ticks: { font: { size: 10 } } },
          y: { stacked: true, grid: { color: 'rgba(0,55,64,.06)' }, ticks: moneyTicks },
        },
      },
    });

    const scope = (pp.cbu === 'All' ? 'All CBUs' : pp.cbu) + ' · ' + (pp.region === 'All' ? 'All regions' : pp.region) +
      (pp.bu.length ? ' · ' + pp.bu.join(', ') : '');
    const p = panel('Pipeline performance', '· ' + scope);
    p.appendChild(h('div', { class: 'panel-body' },
      h('div', { class: 'pp-head' },
        h('p', { class: 'panel-note', style: 'margin:0;font-style:normal;max-width:70ch' },
          'Weighted / unweighted pipeline by stage vs constrained and unconstrained targets. Snapshot-relative quarters ' +
          '(offset 0 = the quarter of the last upload), so this block does not follow the quarter selector or the Gross/Net toggle.'),
        h('div', { class: 'cov-big' },
          h('div', { class: 'stat-label' }, 'Coverage, ' + (pp.wtd ? 'weighted' : 'unweighted')),
          h('div', { class: 'stat-big ' + covTone }, cov === null ? '–' : cov.toFixed(0) + '%'))),
      ctlA, ctlB, chartBox));
    return p;
  }

  // ---- Section: distributor DOI -------------------------------------------
  function buildDoi(post) {
    const d = state.data;
    if (!d.doi) return unavailable('Distributor inventory, days of inventory (DOI)', 'doi');
    const dr = d.doi.map((r) => ({
      fym: r.fym, seg: r.seg,
      doi: r.pos > 0.05 && r.inv > 0.05 ? (r.inv * (r.weeks || 4) * 7) / r.pos : null,
    }));
    const months = [...new Set(dr.map((r) => r.fym))].sort().slice(-12);
    const sc = { SIP: '#00AFAA', Wireless: '#00677A', AMS: '#003640', Routers: '#5EC5C0', Modules: '#0891b2' };
    const datasets = ['SIP', 'Wireless', 'AMS', 'Routers', 'Modules'].map((s) => ({
      label: s, borderColor: sc[s], backgroundColor: sc[s], tension: 0.3, pointRadius: 1.5, borderWidth: 2,
      data: months.map((mo) => {
        const x = dr.find((r) => r.fym === mo && r.seg === s);
        return x && x.doi !== null ? Math.round(x.doi) : null;
      }),
    }));
    datasets.push({ label: 'IC target (90d)', data: months.map(() => 90), borderColor: '#ef4444', borderDash: [6, 4], pointRadius: 0, borderWidth: 1.5 });
    datasets.push({ label: 'ISC target (60d)', data: months.map(() => 60), borderColor: '#F7781E', borderDash: [6, 4], pointRadius: 0, borderWidth: 1.5 });

    const chartBox = h('div', { class: 'chart-box' });
    addChart(chartBox, post, {
      type: 'line',
      data: { labels: months, datasets },
      options: {
        responsive: true, maintainAspectRatio: false, skipDl: true,
        plugins: {
          legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 9 } } },
          tooltip: { callbacks: { label: (c) => c.dataset.label + ': ' + (c.parsed.y === null ? '-' : c.parsed.y + 'd') } },
        },
        scales: {
          x: { grid: { display: false }, ticks: { font: { size: 9 } } },
          y: { grid: { color: 'rgba(0,55,64,.06)' }, ticks: { callback: (v) => v + 'd', font: { size: 9 } } },
        },
      },
    });
    const p = panel('Distributor inventory, days of inventory (DOI) by business');
    p.appendChild(h('div', { class: 'panel-body' },
      h('p', { class: 'panel-note', style: 'margin:0 0 6px;font-style:normal' },
        'Month-end disti inventory ÷ average daily POS. IC target 90 days, ISC target 60 days (dashed).'),
      chartBox));
    return p;
  }

  // ---- Header -------------------------------------------------------------
  function renderHeader() {
    const meta = state.data.meta;
    const select = $('fyqSelect');
    select.textContent = '';
    meta.quarters.forEach((q, i) => {
      const opt = h('option', { value: q }, fqLabel(q) + (i === 0 ? ' (current)' : ''));
      select.appendChild(opt);
    });
    if (!meta.quarters.includes(meta.fyq)) select.appendChild(h('option', { value: meta.fyq }, fqLabel(meta.fyq)));
    select.value = meta.fyq;
    select.disabled = false;

    const badge = $('chipBadge');
    badge.hidden = false;
    badge.textContent = `FY${fyShort(meta.fy)} ${meta.fq}` + (meta.isCurrent && meta.fw ? ` Wk${Number(meta.fw)}` : '');
    const asOf = $('chipAsOf');
    asOf.hidden = false;
    asOf.textContent = 'Updated ' + new Date(meta.generatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    $('grossBtn').setAttribute('aria-pressed', String(!state.net));
    $('netBtn').setAttribute('aria-pressed', String(state.net));
  }

  // ---- Orchestration ------------------------------------------------------
  function showState(name) {
    $('stateLoading').hidden = name !== 'loading';
    $('stateError').hidden = name !== 'error';
    $('stateEmpty').hidden = name !== 'empty';
    $('content').hidden = name !== 'content';
    $('footer').hidden = name !== 'content';
  }

  function renderAll() {
    const d = state.data;
    const scrollY = window.scrollY;
    Object.keys(chartsBy).forEach((k) => chartsBy[k].forEach((c) => c.destroy()));
    renderHeader();

    const { fq, fy, fw } = d.meta;
    const root = $('content');
    root.textContent = '';
    root.appendChild(h('div', { class: 'page-title' },
      h('div', { class: 'page-title-row' },
        h('div', null,
          h('h2', null, `Commercial Summary, ${fq} FY${fyShort(fy)}${fw ? ' · FW' + Number(fw) : ''}`),
          h('p', null, `${state.net ? 'Net' : 'Gross'} mode · Semtech = AMW + SIP + SPP + ISC · ` +
            'Summary: live Ship+MSD (incl. SNI) vs target · Backlog detail: beginning of quarter')),
        h('div', { class: 'ai-ctl' },
          h('button', { type: 'button', id: 'refreshInsightsBtn', class: 'chip-btn', onClick: refreshInsights }, 'Refresh AI insights'),
          h('span', { id: 'insightsStatus', class: 'ai-status' }, insightsStatusText())))));
    SECTIONS.forEach(([name]) => {
      root.appendChild(h('div', { 'data-section': name }));
      renderSection(name);
    });
    window.scrollTo(0, scrollY);
  }

  const SECTIONS = [
    ['live', buildLive],
    ['prior', buildPrior],
    ['backlog', buildBacklog],
    ['crd', buildCrd],
    ['b2b', buildB2b],
    ['crawl', buildCrawl],
    ['pipeline', buildPipeline],
    ['doi', buildDoi],
  ];

  // Rebuild one section in place: only its charts are destroyed and recreated, and an open
  // dropdown keeps its scroll position instead of snapping back to the first option.
  function renderSection(name) {
    const entry = SECTIONS.find((s) => s[0] === name);
    const host = document.querySelector('[data-section="' + name + '"]');
    if (!entry || !host) {
      renderAll();
      return;
    }
    (chartsBy[name] || []).forEach((c) => c.destroy());
    chartsBy[name] = [];
    const menu = host.querySelector('.menu-panel');
    const menuScroll = menu ? menu.scrollTop : 0;
    const active = document.activeElement;
    const focusKey = active && host.contains(active) ? active.getAttribute('data-fk') : null;
    const post = [];
    const node = entry[1](post);
    host.textContent = '';
    if (node) host.appendChild(node);
    const newMenu = host.querySelector('.menu-panel');
    if (newMenu) newMenu.scrollTop = menuScroll;
    // Keep keyboard focus where it was (or move it where a key press asked for), since the
    // element that had it was just replaced.
    const wanted = pendingFocus;
    pendingFocus = null;
    const target = wanted
      ? host.querySelector(wanted)
      : focusKey && host.querySelector('[data-fk="' + focusKey.replace(/"/g, '\\"') + '"]');
    if (target) target.focus({ preventScroll: true });
    chartsBy[name] = post.map((fn) => fn());
  }

  async function load(fyq) {
    showState('loading');
    try {
      const res = await fetch('/api/summary' + (fyq ? '?fyq=' + encodeURIComponent(fyq) : ''), {
        headers: { Accept: 'application/json' },
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.detail || body.error || 'HTTP ' + res.status);

      state.data = body;
      // Selections that no longer apply to this quarter go back to "All".
      state.live.bu = [];
      state.crd.bu = [];
      state.crawl.bu = [];
      closeMenus();
      if (!body.cbus.length) {
        renderHeader();
        showState('empty');
        return;
      }
      renderAll();
      showState('content');
    } catch (err) {
      $('errorBody').textContent = err.message;
      showState('error');
    }
  }

  function setMode(net) {
    state.net = net;
    if (state.data && state.data.cbus.length) renderAll();
  }

  Chart.register(dlPlugin);
  Chart.defaults.font.family = '"Titillium Web", Arial, sans-serif';

  document.addEventListener('DOMContentLoaded', () => {
    $('footerCopyright').textContent = `Copyright © ${new Date().getFullYear()} Semtech Corporation. All rights reserved.`;
    $('fyqSelect').addEventListener('change', (e) => load(e.target.value));
    $('retryBtn').addEventListener('click', () => load($('fyqSelect').disabled ? undefined : $('fyqSelect').value));
    $('grossBtn').addEventListener('click', () => setMode(false));
    $('netBtn').addEventListener('click', () => setMode(true));
    // Click outside an open dropdown closes it.
    document.addEventListener('click', (e) => {
      if (state.data && anyMenuOpen() && !e.target.closest('.menu')) {
        const s = openSection;
        closeMenus();
        if (s) renderSection(s);
      }
    });
    load();
  });
})();
