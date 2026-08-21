'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  describeCapabilities,
  parseWindowsBuild,
  CAPTURE_STEALTH,
  WINDOWS_EXCLUDE_FROM_CAPTURE_BUILD
} = require('../src/core/stealth-capabilities');

test('parses the build number out of a Windows release string', () => {
  assert.equal(parseWindowsBuild('10.0.26200'), 26200);
  assert.equal(parseWindowsBuild('10.0.19041'), 19041);
  assert.equal(parseWindowsBuild('6.1.7601'), 7601);
});

test('returns null for a release string it cannot parse', () => {
  for (const release of ['', 'unknown', '10.0', undefined, null, {}]) {
    assert.equal(parseWindowsBuild(release), null, `should not parse ${String(release)}`);
  }
});

test('Windows 11 gets full capture stealth', () => {
  const caps = describeCapabilities({ platform: 'win32', release: '10.0.26200' });

  assert.equal(caps.captureStealth, CAPTURE_STEALTH.FULL);
  assert.equal(caps.contentProtection, true);
  assert.equal(caps.taskbarSuppression, true);
  assert.equal(caps.dockSuppression, false);
  assert.equal(caps.reason, null);
  assert.equal(caps.windowsBuild, 26200);
});

test('the exact WDA_EXCLUDEFROMCAPTURE build floor counts as full', () => {
  const caps = describeCapabilities({
    platform: 'win32',
    release: `10.0.${WINDOWS_EXCLUDE_FROM_CAPTURE_BUILD}`
  });

  assert.equal(caps.captureStealth, CAPTURE_STEALTH.FULL);
});

test('one build below the floor is degraded, not full', () => {
  const caps = describeCapabilities({
    platform: 'win32',
    release: `10.0.${WINDOWS_EXCLUDE_FROM_CAPTURE_BUILD - 1}`
  });

  // Pre-2004 Windows 10 only supports WDA_MONITOR: the window is blacked out
  // in captures rather than removed, so a rectangle is still visible.
  assert.equal(caps.captureStealth, CAPTURE_STEALTH.DEGRADED);
  assert.equal(caps.contentProtection, true);
  assert.match(caps.reason, /black/i);
});

test('an unparseable Windows version is degraded, never full', () => {
  const caps = describeCapabilities({ platform: 'win32', release: 'not-a-version' });

  assert.equal(caps.captureStealth, CAPTURE_STEALTH.DEGRADED);
  assert.equal(caps.windowsBuild, null);
  assert.ok(caps.reason, 'an unconfirmable guarantee must carry a reason');
});

test('macOS gets full capture stealth and dock suppression', () => {
  const caps = describeCapabilities({ platform: 'darwin', release: '24.5.0' });

  assert.equal(caps.captureStealth, CAPTURE_STEALTH.FULL);
  assert.equal(caps.contentProtection, true);
  assert.equal(caps.dockSuppression, true);
  assert.equal(caps.reason, null);
});

test('Linux reports no capture stealth and says why', () => {
  const caps = describeCapabilities({ platform: 'linux', release: '6.8.0' });

  assert.equal(caps.captureStealth, CAPTURE_STEALTH.NONE);
  assert.equal(caps.contentProtection, false);
  assert.equal(caps.dockSuppression, false);
  // Taskbar suppression still works; it just is not a capture defence.
  assert.equal(caps.taskbarSuppression, true);
  assert.match(caps.reason, /Linux/);
});

test('an unrecognised platform reports none rather than assuming protection', () => {
  const caps = describeCapabilities({ platform: 'freebsd', release: '14.0' });

  assert.equal(caps.captureStealth, CAPTURE_STEALTH.NONE);
  assert.equal(caps.contentProtection, false);
  assert.ok(caps.reason);
});

test('describeCapabilities with no argument does not throw and claims nothing', () => {
  const caps = describeCapabilities();

  assert.equal(caps.captureStealth, CAPTURE_STEALTH.NONE);
  assert.equal(caps.contentProtection, false);
});
