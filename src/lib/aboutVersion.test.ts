// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import { version as packageVersion } from '../../package.json';
import { defaultSettings } from '../stores/app.svelte';
import SettingsDrawer from '../windows/SettingsDrawer.svelte';

function mountAboutTab() {
  const target = document.createElement('div');
  document.body.appendChild(target);

  const instance = mount(SettingsDrawer, {
    target,
    props: {
      settings: structuredClone(defaultSettings),
      stealth: { captureExcluded: true, nonActivating: true, layeredStripped: true, summary: 'ok' },
      apiKeysConfigured: {},
      whisperModels: [],
      downloadProgress: null,
      profile: { resumeSummary: '', targetRole: '', jobDescription: '' },
      onSave: vi.fn(),
      onSaveKey: vi.fn(),
      onDownloadWhisper: vi.fn(),
      onSaveProfile: vi.fn(),
      onClose: vi.fn(),
      onQuit: vi.fn(),
    },
  });
  flushSync();

  const aboutTab = Array.from(target.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === 'About'
  ) as HTMLButtonElement;
  aboutTab.click();
  flushSync();

  return {
    target,
    done() {
      unmount(instance);
      target.remove();
    },
  };
}

describe('About tab version in SettingsDrawer', () => {
  it('uses the package.json version', () => {
    const ui = mountAboutTab();

    expect(ui.target.textContent).toContain(`v${packageVersion}`);
    expect(ui.target.textContent).not.toContain('v2.0.3');

    ui.done();
  });
});
