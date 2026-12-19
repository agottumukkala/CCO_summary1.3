'use strict';

// Tiny JSON-file store for the AI insights, filling the role ZCOO_INSIGHTS (a HANA table
// keyed by date) plays in the official dashboard. Same idea as poc-cockpit's
// insightsStore.js, except the file is keyed by fiscal quarter: this page has a quarter
// selector, and insights written for one quarter must never show under another.
//
//   { "byQuarter": { "2027-Q1": { generatedAt, model, usage, fyq, items: [...] }, ... } }
//
// On BTP the container filesystem is ephemeral and data/ is in .cfignore, so the file
// starts empty after every push or restart. Swap this module for a HANA table if the
// insights need to survive that.

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'data', 'cco-insights.json');
const KEEP = 8; // quarters retained

function readAll() {
  try {
    const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return parsed && parsed.byQuarter && typeof parsed.byQuarter === 'object' ? parsed : { byQuarter: {} };
  } catch (e) {
    return { byQuarter: {} }; // no file yet, or corrupt: treat as empty
  }
}

function read(fyq) {
  const entry = readAll().byQuarter[fyq];
  return entry && Array.isArray(entry.items) && entry.items.length ? entry : null;
}

function write(fyq, payload) {
  const all = readAll();
  all.byQuarter[fyq] = payload;
  const keys = Object.keys(all.byQuarter).sort((a, b) =>
    String(all.byQuarter[b].generatedAt).localeCompare(String(all.byQuarter[a].generatedAt))
  );
  keys.slice(KEEP).forEach((k) => delete all.byQuarter[k]);

  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  // Write-then-rename so a crash mid-write can't leave a half-written file.
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2), 'utf8');
  fs.renameSync(tmp, FILE);
}

module.exports = { read, write };
