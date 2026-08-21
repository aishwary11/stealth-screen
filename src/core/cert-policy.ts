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
export const CERT_OK_SKIP_CT = 0;
/** Defer to Chromium's own chain verification. This is the safe default. */
export const CERT_USE_CHROMIUM = -3;

/**
 * Hosts permitted to bypass verification, and only when Chromium has already
 * rejected them. Retained deliberately: the operator relies on it for a
 * network that intercepts TLS. Exact-match only - no substring or suffix
 * matching, so `evil-generativelanguage.googleapis.com.attacker.test` does
 * not qualify.
 */
export const BYPASS_HOSTS: readonly string[] = Object.freeze(['generativelanguage.googleapis.com']);

export interface CertVerifyRequest {
  hostname?: string;
  errorCode?: number;
}

export interface CertVerdict {
  code: number;
  bypassed: boolean;
  hostname: string;
}

/**
 * Decide the verification code for a single certificate check.
 */
export function decideCertificateVerdict(request: CertVerifyRequest): CertVerdict {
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
