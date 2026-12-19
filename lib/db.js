'use strict';

// HANA Cloud connection.
// Auto-detects environment: BTP (VCAP_SERVICES present) vs local (.env).
// Same pattern as poc-cockpit / gm-summary / net-per-wfr.
const hana = require('@sap/hana-client');

let connParams;

if (process.env.VCAP_SERVICES) {
  // ---- BTP Cloud Foundry: read from bound user-provided service ----
  const xsenv = require('@sap/xsenv');
  const { hana: svc } = xsenv.getServices({
    hana: { label: 'user-provided', name: 'hana-readonly' }
  });
  connParams = {
    serverNode: `${svc.host}:${svc.port}`,
    uid: svc.user,
    pwd: svc.password,
    encrypt: true,
    sslValidateCertificate: false,
    // Safe on Linux CF containers; required on local Windows (see below).
    sslCryptoProvider: 'openssl'
  };
} else {
  // ---- Local development: read from .env ----
  require('dotenv').config();
  connParams = {
    serverNode: `${process.env.HANA_HOST}:${process.env.HANA_PORT}`,
    uid: process.env.HANA_USER,
    pwd: process.env.HANA_PASSWORD,
    encrypt: true,
    sslValidateCertificate: false,
    // Local Windows throws "MS Crypto API not available" without this.
    sslCryptoProvider: 'openssl'
  };
}

/**
 * Run a parameterized query. HANA client uses ? placeholders;
 * pass bind values as an array.
 * @param {string} sql
 * @param {Array} [params]
 * @returns {Promise<Array<Object>>}
 */
function executeQuery(sql, params = []) {
  return new Promise((resolve, reject) => {
    const conn = hana.createConnection();
    conn.connect(connParams, (connErr) => {
      if (connErr) return reject(connErr);
      conn.exec(sql, params, (execErr, rows) => {
        conn.disconnect();
        if (execErr) return reject(execErr);
        resolve(rows);
      });
    });
  });
}

module.exports = { executeQuery };
