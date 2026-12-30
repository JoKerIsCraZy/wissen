'use strict';

/**
 * msTwoFactor.js — beantwortet die 2FA-Abfrage von Microsoft mit einem Code.
 *
 * Läuft nur bei eingeschalteter 2FA, zwischen Passwort und „Angemeldet
 * bleiben?". Welche Seite Microsoft zeigt, hängt von Konto und Schule ab:
 * direkt das Code-Feld, die Bestätigung per App oder eine Auswahlliste. Darum
 * schaut die Schleife immer wieder nach, welche Seite gerade offen ist, statt
 * eine feste Reihenfolge anzunehmen.
 */

const { generateTotp } = require('./totp');

const CODE_INPUT = ['#idTxtBx_SAOTCC_OTC', 'input[name="otc"]:not(.moveOffScreen)'];
const CODE_SUBMIT = ['#idSubmit_SAOTCC_Continue', '#idSIButton9'];
const CODE_ERROR = ['#idSpan_SAOTCC_Error_OTC'];
const REMEMBER_DEVICE = ['#idChkBx_SAOTCC_TD'];
const PUSH_PAGE = ['#idDiv_SAOTCAS_Title', '#idRichContext_DisplaySign'];
const OTHER_METHOD = ['#signInAnotherWay'];
const METHOD_LIST = ['#idDiv_SAOTCS_Proofs'];
const METHOD_APP_CODE = ['[data-value="PhoneAppOTP"]'];
const SETUP_REQUIRED = ['#idSubmit_ProofUp_Redirect'];
// „Konto weiter schützen": Microsoft wirbt nach dem Code für eine weitere
// Anmeldemethode. Der Text kann einen Zusatz haben, z.B. "(3 times left)".
const POSTPONE_SETUP = [
  '#btnAskLater',
  'text=/^\\s*(nicht jetzt|(vorerst |jetzt )?überspringen|später erinnern|skip for now|not now|ask later)\\b/i'
];
const STAY_SIGNED_IN = ['#KmsiCheckboxField', 'input[name="DontShowAgain"]'];

const MICROSOFT_HOSTS = Object.freeze(['login.microsoftonline.com', 'login.microsoft.com', 'login.live.com']);

const POLL_MS = 500;
const ACTION_TIMEOUT_MS = 5_000;
// So lange darf sich auf der Seite nichts tun, bevor die Schleife aufgibt.
const STEP_TIMEOUT_MS = 25_000;
// Nach dem Absenden steht kurz noch die alte Seite samt alter Fehlermeldung.
const VERDICT_SETTLE_MS = 3_000;
// Ein Code, der gleich abläuft, würde beim Prüfen schon nicht mehr gelten.
const MIN_CODE_LIFETIME_MS = 5_000;
// Mehr Fehlversuche riskieren eine Kontosperre bei Microsoft.
const MAX_CODE_ATTEMPTS = 2;
const MAX_METHOD_CLICKS = 6;
// Nach einem Klick bleibt die alte Seite noch stehen, bis die neue geladen ist.
const CLICK_RETRY_MS = 8_000;

const NO_CODE_METHOD = 'Microsoft bietet für dieses Konto keinen Code aus einer Authenticator-App an. '
  + 'Unter https://mysignins.microsoft.com/security-info eine Authenticator-App als Methode hinzufügen.';
const SETUP_FIRST = 'Microsoft verlangt zuerst die Einrichtung einer Anmeldemethode. '
  + 'Einmal im Browser anmelden und abschliessen: https://mysignins.microsoft.com/security-info';
const CODE_REJECTED = '2FA-Code wurde von Microsoft abgelehnt. 2FA-Secret und Uhrzeit des Servers prüfen.';
const CODE_UNANSWERED = 'Microsoft hat auf den 2FA-Code nicht reagiert.';

async function firstVisible(page, selectors) {
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    // Beim Seitenwechsel wirft isVisible — dann ist das Element eben weg.
    if (await locator.isVisible().catch(() => false)) return locator;
  }
  return null;
}

function currentHost(page) {
  try {
    const url = new URL(page.url());
    return url.protocol === 'https:' ? url.hostname : '';
  } catch (_) {
    return ''; // about:blank o.ä.
  }
}

async function detectView(page) {
  // Das Login-Popup schliesst sich nach erfolgreicher Anmeldung selbst.
  if (page.isClosed()) return 'signedIn';
  const host = currentHost(page);
  if (/(^|\.)tocco\.ch$/.test(host)) return 'signedIn';
  // Ein Code gehört nur auf eine Seite von Microsoft, auch wenn eine fremde
  // Seite ein gleichnamiges Feld hat.
  if (!MICROSOFT_HOSTS.includes(host)) return 'unknown';
  const views = [
    ['staySignedIn', STAY_SIGNED_IN],
    ['postpone', POSTPONE_SETUP],
    ['setup', SETUP_REQUIRED],
    ['rejected', CODE_ERROR],
    ['code', CODE_INPUT],
    ['methods', METHOD_LIST],
    ['methods', METHOD_APP_CODE],
    ['push', PUSH_PAGE]
  ];
  for (const [view, selectors] of views) {
    if (await firstVisible(page, selectors)) return view;
  }
  return 'unknown';
}

async function pause(page, ms) {
  await page.waitForTimeout(ms).catch((e) => {
    if (!page.isClosed()) throw e;
  });
}

// Klick auf ein Element, das beim Seitenwechsel verschwinden darf: scheitert
// er, entscheidet der nächste Schleifendurchlauf anhand der neuen Seite.
async function clickIfPresent(page, selectors) {
  const target = await firstVisible(page, selectors);
  if (!target) return false;
  return target.click({ timeout: ACTION_TIMEOUT_MS }).then(() => true, () => false);
}

// Fehler von Playwright werden hier bewusst nicht weitergereicht: ihr Text
// enthält den eingetippten Code und würde sonst im Log landen.
async function enterCode(page, code) {
  const input = await firstVisible(page, CODE_INPUT);
  if (!input) return false;
  try {
    await input.fill(code, { timeout: ACTION_TIMEOUT_MS });
    // Microsoft baut die Seite nach dem Laden um und kann das Feld dabei leeren.
    if (await input.inputValue({ timeout: ACTION_TIMEOUT_MS }) !== code) return false;
  } catch (_) {
    return false;
  }
  const remember = await firstVisible(page, REMEMBER_DEVICE);
  // Optional: ohne Häkchen fragt Microsoft einfach öfter nach dem Code.
  if (remember) await remember.check({ timeout: ACTION_TIMEOUT_MS }).catch(() => {});
  return true;
}

function codeWindow(totp, now) {
  return Math.floor(now / 1000 / totp.period);
}

// Jeder Code gilt bei Microsoft nur einmal, deshalb zählt das zuletzt
// benutzte Zeitfenster als verbraucht.
function msUntilUsableCode(totp, now, lastWindow) {
  const windowMs = totp.period * 1000;
  const remaining = windowMs - (now % windowMs);
  const isUsable = codeWindow(totp, now) !== lastWindow && remaining >= MIN_CODE_LIFETIME_MS;
  return isUsable ? 0 : remaining;
}

function assertNotStuck(view) {
  if (view === 'setup') throw new Error(SETUP_FIRST);
  if (view === 'push' || view === 'methods') throw new Error(NO_CODE_METHOD);
  if (view === 'code' || view === 'rejected') throw new Error(CODE_UNANSWERED);
}

const VIEW_CLICKS = Object.freeze({
  push: { target: OTHER_METHOD, message: '🔐 2FA: wechsle von App-Bestätigung zu Code' },
  methods: { target: METHOD_APP_CODE, message: '🔐 2FA: wähle Code aus der App' },
  postpone: {
    target: POSTPONE_SETUP,
    message: 'ℹ️  Microsoft schlägt eine weitere Anmeldemethode vor — übersprungen. '
      + 'Manche Schulen erlauben das nur dreimal, danach einmal im Browser abschliessen.'
  }
});

/**
 * Überspringt den Hinweis „Konto weiter schützen", falls er erst nach
 * „Angemeldet bleiben?" kommt. Kehrt zurück, sobald die Anmeldung durch ist.
 *
 * @param {import('playwright').Page} page
 * @param {(message: string, level: string) => void} onLog
 * @param {{now?: () => number}} [options]
 */
async function postponeSetupPrompt(page, onLog, { now = Date.now } = {}) {
  const deadline = now() + STEP_TIMEOUT_MS;
  let clickedAt = null;
  let view = 'unknown';
  while (now() < deadline) {
    view = await detectView(page);
    if (view === 'signedIn') return;
    const mayClick = clickedAt === null || now() - clickedAt >= CLICK_RETRY_MS;
    if (view === 'postpone' && mayClick && await clickIfPresent(page, POSTPONE_SETUP)) {
      clickedAt = now();
      onLog(VIEW_CLICKS.postpone.message, 'info');
    }
    await pause(page, POLL_MS);
  }
  if (view === 'setup') throw new Error(SETUP_FIRST);
}

/**
 * @param {import('playwright').Page} page  Seite oder Popup mit dem Microsoft-Login
 * @param {ReturnType<import('./totp').parseTotpSecret>} totp
 * @param {(message: string, level: string) => void} onLog
 * @param {{now?: () => number}} [options]
 * @returns {Promise<boolean>} true, wenn ein Code eingegeben wurde
 */
async function completeTwoFactor(page, totp, onLog, { now = Date.now } = {}) {
  let deadline = now() + STEP_TIMEOUT_MS;
  let attempts = 0;
  let methodClicks = 0;
  let submittedAt = null; // null = es wird auf keine Antwort gewartet
  let lastWindow = null;
  let lastClick = { view: null, at: 0 };
  let view = 'unknown';

  while (now() < deadline) {
    view = await detectView(page);
    if (view === 'signedIn' || view === 'staySignedIn') return attempts > 0;

    const isAwaitingVerdict = submittedAt !== null
      && (view === 'code' || (view === 'rejected' && now() - submittedAt < VERDICT_SETTLE_MS));

    const isSwitchingPage = view === lastClick.view && now() - lastClick.at < CLICK_RETRY_MS;

    if (isAwaitingVerdict || isSwitchingPage || view === 'unknown' || view === 'setup') {
      await pause(page, POLL_MS);
    } else if (view === 'rejected' && submittedAt !== null) {
      if (attempts >= MAX_CODE_ATTEMPTS) {
        throw Object.assign(new Error(CODE_REJECTED), { code: 'TWO_FACTOR_REJECTED' });
      }
      onLog('⚠️  2FA-Code abgelehnt, versuche es mit dem nächsten Code...', 'warn');
      submittedAt = null;
      deadline = now() + STEP_TIMEOUT_MS;
      // Das Feld kann auch einen SMS-Code erwartet haben → Methode neu wählen.
      if (await clickIfPresent(page, OTHER_METHOD)) lastClick = { view, at: now() };
    } else if (view === 'code' || view === 'rejected') {
      const waitMs = msUntilUsableCode(totp, now(), lastWindow);
      if (waitMs > 0) {
        await pause(page, waitMs);
        deadline = now() + STEP_TIMEOUT_MS;
        continue; // Seite neu prüfen, sie kann inzwischen weiter sein
      }
      const codeAt = now();
      const isSubmitted = await enterCode(page, generateTotp(totp, codeAt)) && await clickIfPresent(page, CODE_SUBMIT);
      if (!isSubmitted) {
        await pause(page, POLL_MS);
        continue;
      }
      onLog('🔐 2FA-Code eingegeben', 'info');
      attempts += 1;
      lastWindow = codeWindow(totp, codeAt);
      submittedAt = now();
      deadline = submittedAt + STEP_TIMEOUT_MS;
    } else {
      const { target, message } = VIEW_CLICKS[view];
      if (methodClicks < MAX_METHOD_CLICKS && await clickIfPresent(page, target)) {
        methodClicks += 1;
        lastClick = { view, at: now() };
        onLog(message, 'info');
        deadline = now() + STEP_TIMEOUT_MS;
      }
      await pause(page, POLL_MS);
    }
  }

  assertNotStuck(view);
  return attempts > 0;
}

module.exports = { completeTwoFactor, postponeSetupPrompt };
