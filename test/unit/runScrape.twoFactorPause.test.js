'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'wissen-2fa-pause-')));
const { create } = require('../../src/runScrape');

const rejected = () => new Error('Login fehlgeschlagen', {
  cause: Object.assign(new Error('abgelehnt'), { code: 'TWO_FACTOR_REJECTED' })
});

function setup(makeError) {
  const calls = { logins: 0, scheduled: 0 };
  const current = { msEmail: 'a@b.ch', msPassword: 'x', twoFactorEnabled: true, twoFactorSecret: 'alt', dataSource: 'scrape' };
  const state = {};
  const noop = () => {};
  const { runScrapeCycle } = create({
    state,
    db: {},
    scraper: { runScrape: async () => { calls.logins += 1; throw makeError(); } },
    bot: { notify: noop },
    settings: { load: () => ({ ...current }) },
    logger: { log: noop },
    sse: { setPhase: noop, broadcastStatus: noop, broadcastDone: noop },
    scheduler: { clearTimer: noop, scheduleNext: () => { calls.scheduled += 1; }, scheduleWeeklyDetailRefresh: noop }
  });
  return { calls, current, state, run: runScrapeCycle };
}

test('abgelehnter 2FA-Code: automatische Läufe pausieren, der Zeitplan läuft weiter', async () => {
  const { calls, state, run } = setup(rejected);
  await run('scheduled');
  assert.match(state.lastError, /2FA/);
  const skipped = await run('scheduled');
  assert.equal(skipped.triggered, false);
  assert.equal(calls.logins, 1);
  assert.equal(calls.scheduled, 2, 'auch der übersprungene Lauf plant den nächsten');
  assert.match(state.lastError, /2FA/, 'Grund bleibt sichtbar');
  assert.equal(state.running, false);
});

test('abgelehnter 2FA-Code: von Hand geht es weiter', async () => {
  const { calls, run } = setup(rejected);
  await run('scheduled');
  await run('manual');
  await run('telegram');
  assert.equal(calls.logins, 3);
});

test('abgelehnter 2FA-Code: neues Secret oder Ausschalten hebt die Pause auf', async () => {
  for (const change of [{ twoFactorSecret: 'neu' }, { twoFactorEnabled: false }]) {
    const { calls, current, run } = setup(rejected);
    await run('scheduled');
    Object.assign(current, change);
    await run('scheduled');
    assert.equal(calls.logins, 2);
  }
});

test('andere Login-Fehler pausieren nichts', async () => {
  const { calls, run } = setup(() => new Error('Timeout'));
  await run('scheduled');
  await run('scheduled');
  assert.equal(calls.logins, 2);
});
