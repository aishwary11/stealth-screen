'use strict';

/**
 * What capture stealth the host OS can actually provide.
 *
 * Pure: takes `process.platform` and `os.release()` as data so the matrix is
 * testable on one machine. `src/core/stealth.js` is the only caller that
 * supplies real values.
 *
 * The honesty rule for this module: never report a stronger guarantee than
 * the OS provides. An unknown platform or an unparseable version reports the
 * weaker outcome, because the operator's decision to share their screen
 * depends on this answer.
 */

/**
 * Windows 10 2004 (build 19041) is where SetWindowDisplayAffinity gained
 * WDA_EXCLUDEFROMCAPTURE, which removes the window from captured frames.
 * Before it, the only option is WDA_MONITOR, which blacks the window out.
 */
const WINDOWS_EXCLUDE_FROM_CAPTURE_BUILD = 19041;

const CAPTURE_STEALTH = Object.freeze({
  /** Window is absent from captured frames. */
  FULL: 'full',
  /** Window is present in captured frames but unreadable, or unconfirmable. */
  DEGRADED: 'degraded',
  /** Window is fully visible to anything that captures the screen. */
  NONE: 'none'
});

const LINUX_REASON =
  'Electron does not implement window content protection on Linux, and no ' +
  'package supplies it. Every OpenCluely window is visible to screen shares, ' +
  'recordings and screenshots. Use the panic-hide shortcut before you share.';

/**
 * Extract the build number from a Windows `os.release()` string such as
 * "10.0.26200".
 *
 * @param {unknown} release
 * @returns {number | null} the build, or null if it could not be read.
 */
function parseWindowsBuild(release) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(String(release ?? ''));
  if (!match) {
    return null;
  }
  const build = Number(match[3]);
  return Number.isInteger(build) ? build : null;
}

/**
 * @param {{platform?: string, release?: string}} [host]
 * @returns {{
 *   contentProtection: boolean,
 *   taskbarSuppression: boolean,
 *   dockSuppression: boolean,
 *   captureStealth: 'full' | 'degraded' | 'none',
 *   windowsBuild: number | null,
 *   reason: string | null
 * }}
 */
function describeCapabilities(host = {}) {
  const platform = String(host?.platform ?? '');
  const release = host?.release;

  if (platform === 'win32') {
    const windowsBuild = parseWindowsBuild(release);

    if (windowsBuild === null) {
      return {
        contentProtection: true,
        taskbarSuppression: true,
        dockSuppression: false,
        captureStealth: CAPTURE_STEALTH.DEGRADED,
        windowsBuild: null,
        reason:
          `Could not read the Windows build number from "${String(release)}", so ` +
          'capture protection cannot be confirmed. Run the stealth check before ' +
          'you share your screen.'
      };
    }

    const excluded = windowsBuild >= WINDOWS_EXCLUDE_FROM_CAPTURE_BUILD;

    return {
      contentProtection: true,
      taskbarSuppression: true,
      dockSuppression: false,
      captureStealth: excluded ? CAPTURE_STEALTH.FULL : CAPTURE_STEALTH.DEGRADED,
      windowsBuild,
      reason: excluded
        ? null
        : `Windows build ${windowsBuild} predates ${WINDOWS_EXCLUDE_FROM_CAPTURE_BUILD} ` +
          '(Windows 10 2004), so windows can only be blacked out in captures ' +
          'rather than removed from them. A black rectangle will be visible to ' +
          'anyone receiving your screen.'
    };
  }

  if (platform === 'darwin') {
    return {
      contentProtection: true,
      taskbarSuppression: true,
      dockSuppression: true,
      captureStealth: CAPTURE_STEALTH.FULL,
      windowsBuild: null,
      reason: null
    };
  }

  if (platform === 'linux') {
    return {
      contentProtection: false,
      taskbarSuppression: true,
      dockSuppression: false,
      captureStealth: CAPTURE_STEALTH.NONE,
      windowsBuild: null,
      reason: LINUX_REASON
    };
  }

  return {
    contentProtection: false,
    taskbarSuppression: false,
    dockSuppression: false,
    captureStealth: CAPTURE_STEALTH.NONE,
    windowsBuild: null,
    reason:
      `Unrecognised platform "${platform || 'unknown'}". Capture protection is ` +
      'not available and must be assumed absent.'
  };
}

module.exports = {
  describeCapabilities,
  parseWindowsBuild,
  CAPTURE_STEALTH,
  WINDOWS_EXCLUDE_FROM_CAPTURE_BUILD
};
