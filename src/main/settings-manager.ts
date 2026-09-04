/**
 * Settings Manager — handles reading, writing, and persisting settings.
 * TypeScript rewrite with proper type annotations.
 */

import fs from "node:fs";
import { get as getConfig } from "../core/config";

export interface Settings {
  codingLanguage?: string;
  activeSkill?: string;
  appIcon?: string;
  selectedIcon?: string;
  windowGap?: number;
  speechProvider?: string;
  azureKey?: string;
  azureRegion?: string;
  whisperCommand?: string;
  whisperModel?: string;
  whisperLanguage?: string;
  whisperDevice?: string;
  whisperCaptureMode?: string;
  whisperResponseTarget?: string;
  whisperSegmentMs?: string;
  geminiKey?: string;
  azureConfigured?: boolean;
  speechAvailable?: boolean;
}

export interface EnvUpdates {
  [key: string]: string;
}

export interface ApplicationState {
  codingLanguage: string;
  activeSkill: string;
  appIcon: string;
  speechAvailable: boolean;
}

export interface WindowManager {
  windowGap: number;
  setWindowGap(gap: number): void;
  broadcastToAllWindows(channel: string, data: unknown): void;
}

export interface SpeechService {
  provider: string;
  isAvailable?(): boolean;
  initializeClient(): void;
}

/**
 * Format a value for a single .env line.
 */
export function formatEnvValue(raw: unknown): string {
  const v = String(raw)
    .replace(/[\r\n]+/g, " ")
    .trim();
  if (!/[\s"#]/.test(v)) return v;
  if (!v.includes("'")) return `'${v}'`;
  return `"${v.replaceAll('"', '\\"')}"`;
}

/**
 * Read current settings from runtime state and environment.
 */
export function getSettings(
  state: ApplicationState,
  windowManager: WindowManager,
  speechService: SpeechService,
): Settings {
  return {
    codingLanguage: state.codingLanguage || getConfig("app.defaultCodingLanguage"),
    activeSkill: state.activeSkill || "capture",
    appIcon: state.appIcon || "terminal",
    selectedIcon: state.appIcon || "terminal",
    windowGap: windowManager.windowGap,

    speechProvider: speechService.provider || "whisper",
    azureKey: process.env.AZURE_SPEECH_KEY || "",
    azureRegion: process.env.AZURE_SPEECH_REGION || "",
    whisperCommand: process.env.WHISPER_COMMAND || "",
    whisperModel: process.env.WHISPER_MODEL || "small",
    whisperLanguage: process.env.WHISPER_LANGUAGE || "auto",
    whisperDevice: process.env.WHISPER_DEVICE || "auto",
    whisperCaptureMode:
      process.env.WHISPER_CAPTURE_MODE ||
      (process.env.WHISPER_MANUAL_CAPTURE === "true" ? "manual" : "vad"),
    whisperResponseTarget: process.env.WHISPER_RESPONSE_TARGET || "both",
    whisperSegmentMs: process.env.WHISPER_SEGMENT_MS || "4000",
    geminiKey: process.env.GEMINI_API_KEY || "",

    azureConfigured: !!process.env.AZURE_SPEECH_KEY && !!process.env.AZURE_SPEECH_REGION,
    speechAvailable: state.speechAvailable,
  };
}

/**
 * Build a map of environment variable updates from settings changes.
 */
export function buildEnvUpdates(settings: Settings): EnvUpdates {
  const updates: EnvUpdates = {};

  if (settings.speechProvider === "azure" || settings.speechProvider === "whisper") {
    updates.SPEECH_PROVIDER = settings.speechProvider;
  }
  if (settings.azureKey !== undefined) updates.AZURE_SPEECH_KEY = settings.azureKey;
  if (settings.azureRegion !== undefined) updates.AZURE_SPEECH_REGION = settings.azureRegion;
  if (settings.whisperCommand !== undefined) updates.WHISPER_COMMAND = settings.whisperCommand;
  if (settings.whisperModel !== undefined) updates.WHISPER_MODEL = settings.whisperModel;
  if (settings.whisperLanguage !== undefined) updates.WHISPER_LANGUAGE = settings.whisperLanguage;
  if (["auto", "cpu", "cuda"].includes(settings.whisperDevice || "")) {
    updates.WHISPER_DEVICE = settings.whisperDevice!;
  }
  if (["manual", "vad"].includes(settings.whisperCaptureMode || "")) {
    updates.WHISPER_CAPTURE_MODE = settings.whisperCaptureMode!;
  }
  if (["chat", "overlay", "both"].includes(settings.whisperResponseTarget || "")) {
    updates.WHISPER_RESPONSE_TARGET = settings.whisperResponseTarget!;
  }
  if (settings.whisperSegmentMs !== undefined) {
    updates.WHISPER_SEGMENT_MS = String(settings.whisperSegmentMs);
  }
  if (settings.geminiKey !== undefined) {
    updates.GEMINI_API_KEY = settings.geminiKey;
  }

  return updates;
}

/**
 * Write key=value pairs to the .env file.
 */
export function persistEnvUpdates(envPath: string, updates: EnvUpdates): string[] {
  if (!updates || typeof updates !== "object") return [];
  const keys = Object.keys(updates);
  if (keys.length === 0) return [];

  let existing = "";
  try {
    existing = fs.readFileSync(envPath, "utf8");
  } catch (_error) {
    existing = "";
  }

  const existingLines = existing.length > 0 ? existing.split(/\r?\n/) : [];
  const updated = new Set<string>();
  const outLines: string[] = [];

  for (const line of existingLines) {
    const m = /^\s*([A-Z0-9_]+)\s*=/.exec(line);
    if (m && Object.hasOwn(updates, m[1])) {
      outLines.push(`${m[1]}=${formatEnvValue(updates[m[1]])}`);
      updated.add(m[1]);
    } else {
      outLines.push(line);
    }
  }

  for (const key of keys) {
    if (!updated.has(key)) {
      outLines.push(`${key}=${formatEnvValue(updates[key])}`);
      updated.add(key);
    }
  }

  for (const key of keys) {
    process.env[key] = String(updates[key]);
  }

  const newContent = outLines.join("\n");
  try {
    const tmpPath = envPath + ".tmp";
    fs.writeFileSync(tmpPath, newContent, "utf8");
    fs.renameSync(tmpPath, envPath);
  } catch (error) {
    console.error("Error persisting env updates:", error);
    return [];
  }

  return Array.from(updated);
}

/**
 * Apply in-memory updates from settings.
 */
export function applyInMemoryUpdates(
  settings: Settings,
  state: ApplicationState,
  windowManager: WindowManager,
  broadcast: (channel: string, data: unknown) => void,
  IPC_SKILL_UPDATED: string,
): void {
  if (settings.codingLanguage) {
    state.codingLanguage = settings.codingLanguage;
    broadcast("coding-language-changed", { language: settings.codingLanguage });
  }
  if (settings.activeSkill) {
    state.activeSkill = settings.activeSkill;
    broadcast(IPC_SKILL_UPDATED, { skill: settings.activeSkill });
  }
  if (settings.appIcon) {
    state.appIcon = settings.appIcon;
  }
  if (settings.selectedIcon) {
    state.appIcon = settings.selectedIcon;
  }
  if (settings.windowGap !== undefined) {
    const gap = Number(settings.windowGap);
    if (Number.isFinite(gap)) windowManager.setWindowGap(gap);
  }
}
