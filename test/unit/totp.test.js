'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseTotpSecret, generateTotp } = require('../../src/totp');

// RFC 6238, Appendix B: Schlüssel ist ASCII "1234567890…", je Algorithmus auf
// die Hash-Länge aufgefüllt. Hier als Base32, weil die App Base32 entgegennimmt.
const RFC_SHA1 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const RFC_SHA256 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA';
const RFC_SHA512 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA';
const RFC_VECTORS = [
  [59, '94287082', '46119246', '90693936'],
  [1111111109, '07081804', '68084774', '25091201'],
  [1111111111, '14050471', '67062674', '99943326'],
  [1234567890, '89005924', '91819424', '93441116'],
  [2000000000, '69279037', '90698825', '38618901'],
  [20000000000, '65353130', '77737706', '47863826']
];

test('generateTotp: RFC-6238-Prüfwerte für SHA1, SHA256 und SHA512', () => {
  const url = (secret, algorithm) => `otpauth://totp/rfc?secret=${secret}&algorithm=${algorithm}&digits=8`;
  for (const [seconds, sha1, sha256, sha512] of RFC_VECTORS) {
    const at = seconds * 1000;
    assert.equal(generateTotp(parseTotpSecret(url(RFC_SHA1, 'SHA1')), at), sha1);
    assert.equal(generateTotp(parseTotpSecret(url(RFC_SHA256, 'SHA256')), at), sha256);
    assert.equal(generateTotp(parseTotpSecret(url(RFC_SHA512, 'SHA512')), at), sha512);
  }
});

test('parseTotpSecret: nackter Schlüssel → 6 Stellen, 30 Sekunden, SHA1', () => {
  const totp = parseTotpSecret(RFC_SHA1);
  assert.equal(totp.digits, 6);
  assert.equal(totp.period, 30);
  assert.equal(totp.algorithm, 'sha1');
  assert.equal(generateTotp(totp, 59_000), '287082');
});

test('parseTotpSecret: Schreibweise von Microsoft (klein, in Vierergruppen) ist egal', () => {
  const spaced = ' gezd gnbv gy3t qojq-gezd gnbv gy3t qojq ';
  assert.deepEqual(parseTotpSecret(spaced), parseTotpSecret(RFC_SHA1));
});

test('parseTotpSecret: 16 Zeichen, wie Microsoft sie ausgibt, reichen', () => {
  assert.equal(parseTotpSecret('abcd efgh ijkl mnop').key.length, 10);
});

test('parseTotpSecret: otpauth-URL mit Konto-Label und Issuer', () => {
  const url = `otpauth://totp/WISS:max.muster%40wiss-edu.ch?secret=${RFC_SHA1}&issuer=Microsoft`;
  assert.deepEqual(parseTotpSecret(url), parseTotpSecret(RFC_SHA1));
});

test('parseTotpSecret: lehnt unbrauchbare Eingaben ab', () => {
  const invalid = {
    leer: '',
    undefiniert: undefined,
    'Einmalcode statt Schlüssel': '234567',
    'keine Base32-Zeichen': 'abcd-efgh-ijkl-mno1',
    'hotp statt totp': `otpauth://hotp/x?secret=${RFC_SHA1}&counter=1`,
    'URL ohne secret': 'otpauth://totp/x?issuer=Microsoft',
    'QR-Code der Microsoft-App': 'phonefactor://activate_account?code=123456789&url=https%3A%2F%2Fmobileappcommunicator.auth.microsoft.com',
    'Google-Export': 'otpauth-migration://offline?data=CjEKCkhlbGxvId',
    'normale URL': 'https://mysignins.microsoft.com/security-info',
    'unbekannter Algorithmus': `otpauth://totp/x?secret=${RFC_SHA1}&algorithm=MD5`,
    'unsinnige Stellenzahl': `otpauth://totp/x?secret=${RFC_SHA1}&digits=40`,
    'unsinnige Periode': `otpauth://totp/x?secret=${RFC_SHA1}&period=0`
  };
  for (const [name, value] of Object.entries(invalid)) {
    assert.throws(() => parseTotpSecret(value), /2FA-Secret/, name);
  }
});

test('parseTotpSecret: Fehlermeldung enthält das Secret nicht', () => {
  for (const value of ['geheimgeheimgeheim189', 'https://example.com/geheimgeheim']) {
    assert.throws(() => parseTotpSecret(value), (e) => !/geheim/i.test(e.message));
  }
});
