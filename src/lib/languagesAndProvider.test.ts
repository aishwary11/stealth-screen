// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import { defaultSettings } from '../stores/app.svelte';
import { CODING_LANGUAGES, PROVIDER_PRESETS, SPEECH_LANGUAGES } from './catalog';
import SettingsDrawer from '../windows/SettingsDrawer.svelte';

function mountDrawer(onSave = vi.fn()) {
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
      onSave,
      onSaveKey: vi.fn(),
      onDownloadWhisper: vi.fn(),
      onSaveProfile: vi.fn(),
      onClose: vi.fn(),
      onQuit: vi.fn(),
    },
  });
  flushSync();
  const clickTab = (label: string) => {
    const tab = Array.from(target.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(label)
    ) as HTMLButtonElement;
    tab.click();
    flushSync();
  };
  return {
    target,
    onSave,
    clickTab,
    done() {
      unmount(instance);
      target.remove();
    },
  };
}

describe('Languages and provider catalog', () => {
  it('offers many coding languages and speech languages without duplicates', () => {
    expect(CODING_LANGUAGES.length).toBeGreaterThanOrEqual(35);
    expect(new Set(CODING_LANGUAGES.map((l) => l.id)).size).toBe(CODING_LANGUAGES.length);
    for (const id of ['sql', 'rust', 'kotlin', 'swift', 'solidity', 'zig', 'powershell', 'pseudocode']) {
      expect(CODING_LANGUAGES.some((l) => l.id === id)).toBe(true);
    }
    expect(SPEECH_LANGUAGES.length).toBeGreaterThanOrEqual(45);
    expect(new Set(SPEECH_LANGUAGES.map((l) => l.id)).size).toBe(SPEECH_LANGUAGES.length);
    expect(SPEECH_LANGUAGES[0].id).toBe('auto');
    for (const id of ['en', 'hi', 'ta', 'es', 'fr', 'de', 'ja', 'ko', 'zh', 'ar', 'pt']) {
      expect(SPEECH_LANGUAGES.some((l) => l.id === id)).toBe(true);
    }
  });

  it('includes NVIDIA NIM in the provider presets', () => {
    const nvidia = PROVIDER_PRESETS.find((p) => p.id === 'nvidia');
    expect(nvidia).toMatchObject({
      name: 'NVIDIA NIM',
      defaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      requiresKey: true,
    });
  });

  it('includes Mistral AI in the model switcher presets and default routes', () => {
    const mistral = PROVIDER_PRESETS.find((p) => p.id === 'mistral');
    expect(mistral).toMatchObject({
      name: 'Mistral AI',
      defaultModel: 'mistral-small-latest',
      requiresKey: true,
    });
    expect(defaultSettings.routes).toContainEqual(
      expect.objectContaining({ provider: 'mistral', model: 'mistral-small-latest' })
    );
  });

  it('saves the spoken language chosen in Audio & Whisper', () => {
    const ui = mountDrawer();
    ui.clickTab('Audio & Whisper');

    const trigger = Array.from(ui.target.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'English'
    ) as HTMLButtonElement;
    expect(trigger).toBeTruthy();
    trigger.click();
    flushSync();

    const hindi = Array.from(ui.target.querySelectorAll('[role="option"]')).find(
      (b) => b.textContent?.trim() === 'Hindi'
    ) as HTMLButtonElement;
    expect(hindi).toBeTruthy();
    hindi.click();
    flushSync();

    expect(ui.onSave).toHaveBeenCalled();
    const saved = ui.onSave.mock.calls.at(-1)?.[0];
    expect(saved.whisperLanguage).toBe('hi');
    ui.done();
  });

  it('lists all coding languages in the skills tab dropdown', () => {
    const ui = mountDrawer();
    ui.clickTab('Skills & Profile');

    const trigger = Array.from(ui.target.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'C++'
    ) as HTMLButtonElement;
    expect(trigger).toBeTruthy();
    trigger.click();
    flushSync();

    const labels = Array.from(ui.target.querySelectorAll('[role="option"]')).map((b) =>
      b.textContent?.trim()
    );
    expect(labels).toContain('SQL');
    expect(labels).toContain('Rust');
    expect(labels).toContain('Solidity');
    expect(labels?.length).toBe(CODING_LANGUAGES.length);
    ui.done();
  });
});
