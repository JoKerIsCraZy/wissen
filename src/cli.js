#!/usr/bin/env node
/**
 * Tocco WISS CLI mit automatischem MS-SSO-Login.
 *
 * Setup (einmalig):
 *   cd wissen
 *   npm install
 *   npx playwright install chromium
 *   cp .env.example .env        # Windows: copy .env.example .env
 *   (MS_EMAIL + MS_PASSWORD in .env eintragen)
 *
 * Start:
 *   npm start                   # oder: node cli.js
 *
 * Was es tut:
 *   1. Liest .env
 *   2. Delegiert Login + Scraping an scraper.js (reusable Modul)
 *   3. Rendert hübsch im Terminal
 *   4. Speichert Daten in SQLite (data/wissen.db)
 *
 * Hinweis: CLI ist Overview-only — keine Detail-Scrapes, daher pruefungen-Tabelle unverändert.
 */

const fs = require('node:fs');
const path = require('node:path');
const db = require('./db');
const scraper = require('./scraper');
const secretCrypto = require('./secretCrypto');
const { parseEnvFile } = require('./shared/envLoader');

// ---------- Rendering ----------
function pad(s, n) {
  s = String(s == null ? '' : s);
  return s.length >= n ? s.slice(0, n - 1) + '…' : s + ' '.repeat(n - s.length);
}

function renderNoten(entries) {
  console.log('\n📚 NOTEN  (' + entries.length + ')');
  console.log('─'.repeat(100));
  if (!entries.length) { console.log('  (keine gefunden)'); return; }
  console.log('  ' + pad('Fach', 60) + ' ' + pad('Typ', 12) + ' ' + 'Note');
  console.log('  ' + '─'.repeat(60) + ' ' + '─'.repeat(12) + ' ' + '─'.repeat(6));
  entries.forEach(e => {
    // Fach-Name aus Prefix rausziehen falls möglich
    const cleanFach = (e.fach || '').replace(/^[A-Z]{2}-[A-Z]{2}-[A-Z0-9-]+\s/, '');
    console.log('  ' + pad(cleanFach || e.fach, 60) + ' ' + pad(e.typ, 12) + ' ' + e.note);
  });
}

function renderStundenplan(entries) {
  console.log('\n📅 STUNDENPLAN  (' + entries.length + ')');
  console.log('─'.repeat(100));
  if (!entries.length) { console.log('  (keine gefunden)'); return; }
  console.log('  ' + pad('Datum', 10) + ' ' + pad('Zeit', 15) + ' ' + pad('Raum', 22) + ' ' + pad('Dozent', 22) + ' ' + 'Veranstaltung');
  console.log('  ' + '─'.repeat(10) + ' ' + '─'.repeat(15) + ' ' + '─'.repeat(22) + ' ' + '─'.repeat(22) + ' ' + '─'.repeat(30));
  entries.forEach(e => {
    console.log('  ' + pad(e.datum, 10) + ' ' + pad(e.zeit, 15) + ' ' + pad(e.raum, 22) + ' ' + pad(e.dozent, 22) + ' ' + (e.veranstaltung || ''));
  });
}

// ---------- Log-Callback ----------
// Mappt scraper-Log-Events auf stdout. 'progress' überschreibt die aktuelle Zeile
// (wie zuvor bei "Daten werden übertragen..."), andere Level schreiben normale Zeilen.
let progressActive = false;
function onLog(message, level) {
  if (level === 'progress') {
    process.stdout.write('\r' + message + '     ');
    progressActive = true;
    return;
  }
  if (progressActive) {
    process.stdout.write('\r' + ' '.repeat(80) + '\r');
    progressActive = false;
  }
  if (level === 'error') {
    console.error(message);
  } else {
    console.log(message);
  }
}

// ---------- Main ----------
async function main() {
  const env = { ...parseEnvFile(path.join(process.cwd(), '.env')), ...process.env };
  const baseUrl = env.TOCCO_BASE || 'https://wiss.tocco.ch';
  const userPk = env.USER_PK || '';
  const headless = env.HEADLESS !== 'false';
  const slowMo = parseInt(env.SLOW_MO || '0', 10);
  // Datenquelle: 'rest' (nice2 REST v2) | 'scrape' (DOM, Default). env-only.
  const dataSource = env.DATA_SOURCE === 'rest' ? 'rest' : 'scrape';

  const dataDir = path.join(process.cwd(), 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  const config = {
    msEmail: env.MS_EMAIL,
    msPassword: env.MS_PASSWORD,
    twoFactorEnabled: env.MS_2FA_ENABLED === 'true',
    twoFactorSecret: env.MS_2FA_SECRET,
    userPk,
    notenUrl: env.NOTEN_URL || 'https://wiss.tocco.ch/extranet/Meine-Bildung/Noten-f%C3%BCr-Studierende',
    stundenplanUrl: env.STUNDENPLAN_URL || 'https://wiss.tocco.ch/extranet/Meine-Bildung/Stundenplan-f%C3%BCr-Studierende',
    absenzenUrl: env.ABSENZEN_URL || 'https://wiss.tocco.ch/extranet/Meine-Bildung/Absenzen-f%C3%BCr-Studierenden',
    baseUrl,
    headless,
    slowMo,
    dataSource,
    storageFile: path.join(dataDir, 'storage.json'),
    cwd: dataDir,
    // storage.json at-rest verschlüsseln (replaybare SSO-Session-Cookies).
    storageCrypto: { encrypt: secretCrypto.encrypt, decrypt: secretCrypto.decrypt }
  };

  console.log('🎓 Tocco WISS CLI');

  // REST-Pfad (DATA_SOURCE=rest): loginBridge + producer liefern formgleiche
  // Daten; der Browser gehört dann der Bridge (im finally via restBridge.close).
  // Default-Scrape-Pfad bleibt unverändert.
  let restBridge = null;
  const result = config.dataSource === 'rest'
    ? await (async () => {
        const { loginAndOpen } = require('./rest/loginBridge');
        const restProducer = require('./rest/producer');
        restBridge = await loginAndOpen(config, onLog);
        return restProducer.run(restBridge.page, { log: onLog });
      })()
    : await scraper.runScrape(config, onLog);
  try {
    const { noten, stundenplan, detailIdMap } = result;

    renderNoten(noten);
    renderStundenplan(stundenplan);

    // SQLite
    const database = db.open(path.join(dataDir, 'wissen.db'));
    try {
      const nStats = db.saveNoten(database, noten);
      if (detailIdMap && Object.keys(detailIdMap).length) {
        db.updateDetailIds(database, detailIdMap);
      }
      const sStats = db.saveStundenplan(database, stundenplan, { source: config.dataSource });
      const pruned = db.pruneVergangen(database);
      console.log('\n🗄️  DB → data/wissen.db');
      console.log('    Noten:        ' + nStats.inserted + ' neu, ' + nStats.updated + ' aktualisiert, ' + nStats.changed + ' Note geändert');
      console.log('    Stundenplan:  ' + sStats.inserted + ' neu, ' + sStats.updated + ' aktualisiert' + (pruned ? ', ' + pruned + ' vergangen entfernt' : ''));
    } finally {
      database.close();
    }
  } finally {
    // runScrape lässt den Browser jetzt offen, damit der Server-Pfad einzelne
    // Module nachscrapen kann. Die CLI nutzt das nicht — also schließen wir hier.
    // REST-Pfad: result.closeBrowser ist no-op → Browser via restBridge.close().
    if (restBridge && typeof restBridge.close === 'function') {
      await restBridge.close();
    } else if (typeof result.closeBrowser === 'function') {
      await result.closeBrowser();
    }
  }
}

main().catch(e => {
  console.error('❌ Fehler: ' + (e && e.message ? e.message : e));
  if (e && e.stack && process.env.DEBUG) console.error(e.stack);
  process.exit(1);
});
