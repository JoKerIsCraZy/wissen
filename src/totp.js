'use strict';

/**
 * totp.js — Einmalcodes einer Authenticator-App (TOTP, RFC 6238).
 *
 * Akzeptiert das 2FA-Secret so, wie Microsoft es bei der Einrichtung anzeigt:
 * als Base32-Schlüssel ("abcd efgh ijkl mnop") oder als otpauth://totp/-URL
 * aus dem QR-Code.
 */

const crypto = require('node:crypto');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
// 80 Bit — so lang sind die Schlüssel von Microsoft. Fängt zugleich den
// häufigsten Irrtum ab: den 6-stelligen Code statt des Schlüssels einzutragen.
const MIN_SECRET_CHARS = 16;
const ALGORITHMS = Object.freeze(['sha1', 'sha256', 'sha512']);
const DEFAULT_DIGITS = 6;
const DEFAULT_PERIOD_SECONDS = 30;

/** Fester, für die Oberfläche bestimmter Text — enthält nie die Eingabe. */
class InvalidTotpSecretError extends Error {}

function invalid(reason) {
  return new InvalidTotpSecretError('2FA-Secret ' + reason);
}

function decodeBase32(text) {
  const chars = text.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
  if (!chars) throw invalid('fehlt.');
  if (/[^A-Z2-7]/.test(chars) || chars.length < MIN_SECRET_CHARS) {
    throw invalid('ist ungültig. Gebraucht wird der Schlüssel aus der Einrichtung, nicht der 6-stellige Code.');
  }
  const bits = Array.from(chars, (c) => BASE32_ALPHABET.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
}

function parseOtpauthUrl(text) {
  if (/^phonefactor:/i.test(text)) {
    throw invalid('ist ungültig. Dieser QR-Code gilt nur für die Microsoft-App. Bei der Einrichtung „andere Authenticator-App" wählen.');
  }
  let url;
  try {
    url = new URL(text);
  } catch (_) {
    throw invalid('ist ungültig. Die URL ist nicht lesbar.');
  }
  if (url.protocol !== 'otpauth:' || url.hostname.toLowerCase() !== 'totp') {
    throw invalid('ist ungültig. Die URL muss mit otpauth://totp/ beginnen.');
  }
  const params = url.searchParams;
  const algorithm = (params.get('algorithm') || 'SHA1').toLowerCase();
  const digits = Number(params.get('digits') || DEFAULT_DIGITS);
  const period = Number(params.get('period') || DEFAULT_PERIOD_SECONDS);
  const isSupported = ALGORITHMS.includes(algorithm)
    && Number.isInteger(digits) && digits >= 6 && digits <= 8
    && Number.isInteger(period) && period >= 10 && period <= 120;
  if (!isSupported) throw invalid('ist ungültig. Die URL enthält nicht unterstützte Angaben.');
  return { key: decodeBase32(params.get('secret') || ''), algorithm, digits, period };
}

/**
 * @param {string} input  Base32-Schlüssel oder otpauth://totp/-URL
 * @returns {{key: Buffer, algorithm: string, digits: number, period: number}}
 * @throws {InvalidTotpSecretError}
 */
function parseTotpSecret(input) {
  const text = String(input ?? '').trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return parseOtpauthUrl(text);
  return {
    key: decodeBase32(text),
    algorithm: ALGORITHMS[0],
    digits: DEFAULT_DIGITS,
    period: DEFAULT_PERIOD_SECONDS
  };
}

/** Code für den Zeitpunkt `now` (Millisekunden). */
function generateTotp(totp, now = Date.now()) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / totp.period)));
  const hmac = crypto.createHmac(totp.algorithm, totp.key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const truncated = hmac.readUInt32BE(offset) & 0x7fffffff;
  return String(truncated % 10 ** totp.digits).padStart(totp.digits, '0');
}

module.exports = { parseTotpSecret, generateTotp, InvalidTotpSecretError };
