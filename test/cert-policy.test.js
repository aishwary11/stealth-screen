'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  decideCertificateVerdict,
  CERT_OK_SKIP_CT,
  CERT_USE_CHROMIUM
} = require('../src/core/cert-policy');

test('defers to Chromium for an ordinary host that verified cleanly', () => {
  const verdict = decideCertificateVerdict({
    hostname: 'example.com',
    errorCode: 0
  });

  assert.equal(verdict.code, CERT_USE_CHROMIUM);
  assert.equal(verdict.bypassed, false);
});

test('keeps Chromium\'s rejection for an ordinary host - this is the regression', () => {
  // The old code returned -2 (hard failure) here. -2 for a host Chromium
  // would have accepted is what broke Azure Speech and every other HTTPS
  // call through the Chromium stack.
  const verdict = decideCertificateVerdict({
    hostname: 'westus.stt.speech.microsoft.com',
    errorCode: -200 // net::ERR_CERT_COMMON_NAME_INVALID
  });

  assert.equal(verdict.code, CERT_USE_CHROMIUM);
  assert.equal(verdict.bypassed, false);
});

test('does NOT bypass the allow-listed host when Chromium already accepted it', () => {
  const verdict = decideCertificateVerdict({
    hostname: 'generativelanguage.googleapis.com',
    errorCode: 0
  });

  // Returning 0 here would needlessly disable Certificate Transparency on a
  // connection that verified fine.
  assert.equal(verdict.code, CERT_USE_CHROMIUM);
  assert.equal(verdict.bypassed, false);
});

test('bypasses the allow-listed host only when Chromium rejected it', () => {
  const verdict = decideCertificateVerdict({
    hostname: 'generativelanguage.googleapis.com',
    errorCode: -202 // net::ERR_CERT_AUTHORITY_INVALID, e.g. an intercepting proxy
  });

  assert.equal(verdict.code, CERT_OK_SKIP_CT);
  assert.equal(verdict.bypassed, true);
});

test('matches the allow-listed host case-insensitively', () => {
  const verdict = decideCertificateVerdict({
    hostname: 'GenerativeLanguage.GoogleAPIs.Com',
    errorCode: -202
  });

  assert.equal(verdict.code, CERT_OK_SKIP_CT);
  assert.equal(verdict.bypassed, true);
});

test('does not bypass look-alike hostnames that merely contain the allow-listed name', () => {
  for (const hostname of [
    'generativelanguage.googleapis.com.attacker.test',
    'evil-generativelanguage.googleapis.com',
    'generativelanguage.googleapis.com.evil.co',
    'notgenerativelanguage.googleapis.com'
  ]) {
    const verdict = decideCertificateVerdict({ hostname, errorCode: -202 });
    assert.equal(verdict.code, CERT_USE_CHROMIUM, `should not bypass ${hostname}`);
    assert.equal(verdict.bypassed, false, `should not bypass ${hostname}`);
  }
});

test('handles a missing or malformed request without throwing', () => {
  for (const request of [undefined, null, {}, { hostname: null }, { errorCode: 0 }]) {
    const verdict = decideCertificateVerdict(request);
    assert.equal(verdict.bypassed, false);
    assert.ok(
      verdict.code === CERT_USE_CHROMIUM,
      'a malformed request must never produce a bypass'
    );
  }
});
