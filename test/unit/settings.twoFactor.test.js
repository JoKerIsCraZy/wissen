'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SECRET = 'abcd efgh ijkl mnop';
const ENV_KEYS = ['MS_2FA_ENABLED', 'MS_2FA_SECRET', 'MASTER_KEY', 'MASTER_KEY_FILE'];

// Frisches tmpdir + frisch geladene Module, damit weder Settings-Cache noch
// Master-Key zwischen den Tests leaken.
function setup(env = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wissen-2fa-'));
  fs.mkdirSync(path.join(tmpDir, 'data'));
  process.chdir(tmpDir);
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, env);
  for (const m of ['settings', 'secretCrypto', 'auth', 'runScrape', 'routes/settings']) {
    delete require.cache[require.resolve('../../src/' + m)];
  }
  const settings = require('../../src/settings');
  const runScrape = require('../../src/runScrape');
  return {
    settings,
    runScrape,
    disk: () => fs.readFileSync(path.join(tmpDir, 'data', 'settings.json'), 'utf8'),
    patch: (body, allowCredentials = true) => patchSettings(settings, body, allowCredentials)
  };
}

async function patchSettings(settings, body, allowCredentials) {
  const router = require('../../src/routes/settings')({
    state: {}, settings, logger: { log() {} }, bot: {}, runScrapeCycle() {},
    ALLOW_UI_CREDENTIALS: allowCredentials
  });
  const layer = router.stack.find((l) => l.route.path === '/api/settings' && l.route.methods.patch);
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
  await layer.route.stack.at(-1).handle({ body }, res);
  return res;
}

test('2FA ist ohne Konfiguration aus', () => {
  const { settings, runScrape } = setup();
  const s = settings.load();
  assert.equal(s.twoFactorEnabled, false);
  assert.equal(runScrape.buildScraperConfig(s).twoFactorEnabled, false);
});

test('MS_2FA_ENABLED und MS_2FA_SECRET kommen beim Scraper an', () => {
  const { settings, runScrape } = setup({ MS_2FA_ENABLED: 'true', MS_2FA_SECRET: SECRET });
  const config = runScrape.buildScraperConfig(settings.load());
  assert.equal(config.twoFactorEnabled, true);
  assert.equal(config.twoFactorSecret, SECRET);
});

test('MS_2FA_ENABLED=false schaltet trotz Secret nicht ein', () => {
  const { settings } = setup({ MS_2FA_ENABLED: 'false', MS_2FA_SECRET: SECRET });
  assert.equal(settings.load().twoFactorEnabled, false);
});

test('Secret liegt verschlüsselt auf der Platte und verlässt die API nie', async () => {
  const { settings, disk, patch } = setup();
  const res = await patch({ twoFactorEnabled: true, twoFactorSecret: SECRET });
  assert.equal(res.statusCode, 200);
  assert.equal(settings.load().twoFactorSecret, SECRET);
  assert.match(JSON.parse(disk()).twoFactorSecret, /^enc:v1:/);
  assert.ok(!disk().includes(SECRET));
  assert.equal(res.body.settings.twoFactorEnabled, true);
  assert.equal(res.body.settings.twoFactorSecretSet, true);
  assert.ok(!JSON.stringify(res.body).includes(SECRET));
});

test('PATCH lehnt ein ungültiges Secret ab und speichert nichts', async () => {
  const { settings, patch } = setup();
  const res = await patch({ twoFactorEnabled: true, twoFactorSecret: '123456', slowMo: 7 });
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /2FA-Secret/);
  assert.equal(settings.load().twoFactorEnabled, false);
  assert.equal(settings.load().slowMo, 0);
});

test('PATCH lehnt das Einschalten ohne Secret ab', async () => {
  const { patch } = setup();
  const res = await patch({ twoFactorEnabled: true });
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /2FA-Secret/);
});

test('Ausschalten behält das Secret, Einschalten geht danach ohne neue Eingabe', async () => {
  const { settings, patch } = setup();
  await patch({ twoFactorEnabled: true, twoFactorSecret: SECRET });
  assert.equal((await patch({ twoFactorEnabled: false, twoFactorSecret: '' })).statusCode, 200);
  assert.equal(settings.load().twoFactorEnabled, false);
  assert.equal(settings.load().twoFactorSecret, SECRET);
  assert.equal((await patch({ twoFactorEnabled: true })).statusCode, 200);
});

test('unvollständige 2FA-Umgebungsvariablen blockieren andere Einstellungen nicht', async () => {
  const { patch } = setup({ MS_2FA_ENABLED: 'true' });
  assert.equal((await patch({ slowMo: 5 })).statusCode, 200);
});

test('ALLOW_UI_CREDENTIALS=false: 2FA ist über die Oberfläche nicht änderbar', async () => {
  const { settings, patch } = setup({ MS_2FA_ENABLED: 'true', MS_2FA_SECRET: SECRET });
  await patch({ twoFactorEnabled: false, twoFactorSecret: 'zzzz zzzz zzzz zzzz' }, false);
  assert.equal(settings.load().twoFactorEnabled, true);
  assert.equal(settings.load().twoFactorSecret, SECRET);
});
