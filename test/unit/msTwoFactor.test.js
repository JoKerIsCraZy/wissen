'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { completeTwoFactor, postponeSetupPrompt } = require('../../src/msTwoFactor');
const { parseTotpSecret, generateTotp } = require('../../src/totp');

const totp = parseTotpSecret('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
const START = 1_800_000_000_000; // Beginn eines 30-s-Fensters
const silent = () => {};

// Nachbau der Microsoft-Seiten als Zustandsautomat mit virtueller Uhr: pro
// Seite ist bekannt, welche Elemente sichtbar sind und wohin ein Klick führt.
const VISIBLE = {
  password: [],
  code: ['#idTxtBx_SAOTCC_OTC', '#idSubmit_SAOTCC_Continue'],
  push: ['#idDiv_SAOTCAS_Title', '#signInAnotherWay'],
  pushOnly: ['#idDiv_SAOTCAS_Title'],
  methods: ['#idDiv_SAOTCS_Proofs', '[data-value="PhoneAppOTP"]'],
  smsOnly: ['#idDiv_SAOTCS_Proofs'],
  proofUp: ['#idSubmit_ProofUp_Redirect'],
  prompt: ['#idSubmit_ProofUp_Redirect', '#btnAskLater'],
  kmsi: ['#KmsiCheckboxField'],
  tocco: [],
  closed: []
};

function fakeMicrosoft(start, { accept = () => true, startAt = START, extra = {}, delayMs = 0, host = 'login.microsoftonline.com', afterCode = 'kmsi', afterPrompt = 'kmsi' } = {}) {
  const world = { state: start, now: startAt, typed: '', codes: [], error: false, clicks: [], pending: null };
  // Die alte Seite bleibt bis zum Ende der Verzögerung sichtbar und klickbar.
  const goTo = (state) => { world.pending = world.pending ?? { state, at: world.now + delayMs }; settle(); };
  const settle = () => {
    if (!world.pending || world.now < world.pending.at) return;
    world.state = world.pending.state;
    world.pending = null;
    world.error = false;
  };
  const click = {
    '#btnAskLater': () => goTo(afterPrompt),
    '#signInAnotherWay': () => goTo('methods'),
    '[data-value="PhoneAppOTP"]': () => goTo('code'),
    '#idSubmit_SAOTCC_Continue': () => {
      world.codes.push({ code: world.typed, at: world.now });
      if (accept(world.typed, world)) goTo(afterCode);
      else world.error = true;
    }
  };
  const visible = (selector) => {
    const shown = [...VISIBLE[world.state], ...((extra[world.state]) || [])];
    if (world.error && world.state === 'code') shown.push('#idSpan_SAOTCC_Error_OTC');
    return shown.find((s) => selector.split(', ').includes(s));
  };
  const page = {
    url: () => (world.state === 'tocco' ? 'https://wiss.tocco.ch/extranet' : `https://${host}/x/login`),
    isClosed: () => world.state === 'closed',
    waitForTimeout: async (ms) => { world.now += ms; settle(); },
    locator: (selector) => ({
      first() { return this; },
      isVisible: async () => Boolean(visible(selector)),
      isChecked: async () => false,
      check: async () => { world.clicks.push('check ' + visible(selector)); },
      fill: async (value) => { world.typed = value; },
      inputValue: async () => world.typed,
      click: async () => {
        const hit = visible(selector);
        world.clicks.push(hit);
        if (click[hit]) click[hit]();
      }
    })
  };
  return { page, world, run: (onLog = silent) => completeTwoFactor(page, totp, onLog, { now: () => world.now }) };
}

test('Code-Seite: tippt den aktuellen Code und meldet Erfolg', async () => {
  const ms = fakeMicrosoft('code');
  assert.equal(await ms.run(), true);
  assert.equal(ms.world.codes.length, 1);
  assert.equal(ms.world.codes[0].code, generateTotp(totp, START));
});

test('App-Bestätigung als Standard: wechselt über „andere Methode" zum Code', async () => {
  const ms = fakeMicrosoft('push');
  assert.equal(await ms.run(), true);
  assert.deepEqual(ms.world.clicks.slice(0, 2), ['#signInAnotherWay', '[data-value="PhoneAppOTP"]']);
});

test('Auswahlliste: wählt den Code aus der App', async () => {
  const ms = fakeMicrosoft('methods');
  assert.equal(await ms.run(), true);
  assert.equal(ms.world.codes.length, 1);
});

test('läuft das Fenster gleich ab, wird auf den nächsten Code gewartet', async () => {
  const ms = fakeMicrosoft('code', { startAt: START + 28_000 });
  await ms.run();
  assert.ok(ms.world.codes[0].at >= START + 30_000);
  assert.equal(ms.world.codes[0].code, generateTotp(totp, START + 30_000));
});

test('abgelehnter Code: zweiter Versuch mit einem neuen Code', async () => {
  const first = generateTotp(totp, START);
  const ms = fakeMicrosoft('code', { accept: (code) => code !== first });
  assert.equal(await ms.run(), true);
  assert.deepEqual(ms.world.codes.map((c) => c.code), [first, generateTotp(totp, START + 30_000)]);
});

test('zweimal abgelehnt: bricht ab, statt das Konto zu sperren', async () => {
  const ms = fakeMicrosoft('code', { accept: () => false });
  await assert.rejects(ms.run(), /2FA-Code.*abgelehnt/);
  assert.equal(ms.world.codes.length, 2);
});

test('SMS-Code als Standard: wechselt nach der Ablehnung zum Code aus der App', async () => {
  let viaApp = false;
  const ms = fakeMicrosoft('code', {
    accept: () => viaApp,
    extra: { code: ['#signInAnotherWay'] }
  });
  const locator = ms.page.locator;
  ms.page.locator = (selector) => {
    const loc = locator(selector);
    if (!selector.includes('PhoneAppOTP')) return loc;
    return { ...loc, first() { return this; }, click: async () => { viaApp = true; await loc.click(); } };
  };
  assert.equal(await ms.run(), true);
  assert.equal(ms.world.codes.length, 2);
});

test('keine 2FA-Abfrage: läuft ohne Code weiter', async () => {
  for (const state of ['kmsi', 'tocco']) {
    const ms = fakeMicrosoft(state);
    assert.equal(await ms.run(), false);
    assert.equal(ms.world.now, START, 'kein unnötiges Warten');
  }
  const stuck = fakeMicrosoft('password');
  assert.equal(await stuck.run(), false);
});

test('Konto ohne Code-Methode: verständlicher Fehler', async () => {
  for (const state of ['pushOnly', 'smsOnly']) {
    await assert.rejects(fakeMicrosoft(state).run(), /Authenticator-App/);
  }
});

test('2FA noch nicht eingerichtet: verweist auf die Einrichtung', async () => {
  await assert.rejects(fakeMicrosoft('proofUp').run(), /security-info/);
});

test('hakt „nicht erneut fragen" an, falls angeboten', async () => {
  const ms = fakeMicrosoft('code', { extra: { code: ['#idChkBx_SAOTCC_TD'] } });
  await ms.run();
  assert.ok(ms.world.clicks.includes('check #idChkBx_SAOTCC_TD'));
});

test('weder Code noch Secret landen im Log', async () => {
  const lines = [];
  const ms = fakeMicrosoft('push');
  await ms.run((message) => lines.push(message));
  assert.ok(lines.length > 0);
  assert.ok(!lines.join('\n').includes(ms.world.codes[0].code));
  assert.ok(!/GEZDGNBV/i.test(lines.join('\n')));
});

test('langsamer Seitenwechsel: findet trotzdem bis zum Code', async () => {
  for (const delayMs of [600, 1600, 3000, 8000]) {
    const ms = fakeMicrosoft('push', { delayMs });
    assert.equal(await ms.run(), true, `Verzögerung ${delayMs} ms`);
    assert.equal(ms.world.codes.length, 1, `Verzögerung ${delayMs} ms`);
  }
});

test('fremde Seite mit gleichnamigem Feld bekommt keinen Code', async () => {
  for (const host of ['login.example.com', 'login.microsoftonline.com.example.com']) {
    const ms = fakeMicrosoft('code', { host });
    assert.equal(await ms.run(), false);
    assert.equal(ms.world.typed, '');
  }
});

test('Popup schliesst sich nach dem Code: gilt als fertig', async () => {
  const ms = fakeMicrosoft('code', { afterCode: 'closed' });
  assert.equal(await ms.run(), true);
});

test('Playwright-Fehler beim Eintippen verrät den Code nicht', async () => {
  const ms = fakeMicrosoft('code');
  const locator = ms.page.locator;
  ms.page.locator = (selector) => ({
    ...locator(selector),
    first() { return this; },
    fill: async (value) => { throw new Error(`locator.fill: Timeout - fill("${value}")`); }
  });
  await assert.rejects(ms.run(), (e) => !/\d{6}/.test(e.message));
});

test('Hinweis „Konto weiter schützen" nach dem Code: wird übersprungen', async () => {
  for (const delayMs of [0, 3000]) {
    const ms = fakeMicrosoft('code', { afterCode: 'prompt', delayMs });
    assert.equal(await ms.run(), true);
    assert.equal(ms.world.state, 'kmsi');
  }
});

test('Hinweis erst nach „Angemeldet bleiben?": wird ebenfalls übersprungen', async () => {
  const ms = fakeMicrosoft('prompt', { afterPrompt: 'tocco' });
  await postponeSetupPrompt(ms.page, silent, { now: () => ms.world.now });
  assert.equal(ms.world.state, 'tocco');
});

test('ohne Hinweis kostet die Prüfung keine Zeit', async () => {
  for (const state of ['tocco', 'closed']) {
    const ms = fakeMicrosoft(state);
    await postponeSetupPrompt(ms.page, silent, { now: () => ms.world.now });
    assert.equal(ms.world.now, START);
  }
});

test('Hinweis nicht mehr überspringbar: verweist auf die Einrichtung', async () => {
  const ms = fakeMicrosoft('proofUp');
  await assert.rejects(postponeSetupPrompt(ms.page, silent, { now: () => ms.world.now }), /security-info/);
});
