'use strict';

/**
 * Certificate verification policy for Electron's session.setCertificateVerifyProc.
 *
 * Electron's callback takes an integer whose meaning is easy to get wrong:
 *   0  - success, and additionally disables Certificate Transparency checks
 *  -2  - FAILURE
 *  -3  - use Chromium's own verification result
 *
 * The previous implementation returned -2 for every host except one, which
 * meant it was actively rejecting the certificate of every other host the
 * Chromium network stack touched (including the Azure Speech endpoints).
 * The comment claimed it was "default verification"; it was not.
 */

/** Success, and skip Certificate Transparency enforcement. */
const CERT_OK_SKIP_CT = 0;
/** Defer to Chromium's own chain verification. This is the safe default. */
const CERT_USE_CHROMIUM = -3;

/**
 * Hosts permitted to bypass verification, and only when Chromium has already
 * rejected them. Retained deliberately: the operator relies on it for a
 * network that intercepts TLS. Exact-match only - no substring or suffix
 * matching, so `evil-generativelanguage.googleapis.com.attacker.test` does
 * not qualify.
 */
const BYPASS_HOSTS = Object.freeze(['generativelanguage.googleapis.com']);

/**
 * Decide the verification code for a single certificate check.
 *
 * @param {{hostname?: string, errorCode?: number}} request
 *   The request object Electron passes to the verify proc. `errorCode` is 0
 *   when Chromium's own verification succeeded.
 * @returns {{code: number, bypassed: boolean, hostname: string}}
 *   `code` is what to hand to Electron's callback. `bypassed` is true only
 *   when validation was actually overridden, so callers can log it.
 */
function decideCertificateVerdict(request) {
  const hostname = String(request?.hostname ?? '').toLowerCase();
  const chromiumAccepted = request?.errorCode === 0;

  // Chromium is happy: never override a good result. Returning -3 here also
  // means Certificate Transparency stays enforced, which callback(0) would
  // have silently disabled.
  if (chromiumAccepted) {
    return { code: CERT_USE_CHROMIUM, bypassed: false, hostname };
  }

  // Chromium rejected it. Only the explicitly allow-listed host gets through.
  if (BYPASS_HOSTS.includes(hostname)) {
    return { code: CERT_OK_SKIP_CT, bypassed: true, hostname };
  }

  // Everything else keeps Chromium's rejection.
  return { code: CERT_USE_CHROMIUM, bypassed: false, hostname };
}

module.exports = {
  decideCertificateVerdict,
  BYPASS_HOSTS,
  CERT_OK_SKIP_CT,
  CERT_USE_CHROMIUM
};
