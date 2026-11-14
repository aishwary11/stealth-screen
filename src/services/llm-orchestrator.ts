/**
 * LLM Orchestration — extracted from ApplicationController.
 * TypeScript rewrite with proper type annotations.
 */

import fs from "node:fs";

const CHANNEL_TRANSCRIPTION_LLM_RESPONSE = "transcription-llm-response";
const IPC_TRANSCRIPTION_RESPONSE_START = "transcription-llm-response-start";
const IPC_TRANSCRIPTION_RESPONSE_CHUNK = "transcription-llm-response-chunk";

const SKILLS_REQUIRING_PROGRAMMING_LANGUAGE: ReadonlySet<string> = new Set([
  "dsa",
  "programming",
  "capture",
]);

export function needsLanguageContext(skill: string): boolean {
  return SKILLS_REQUIRING_PROGRAMMING_LANGUAGE.has(skill);
}

export function generateMessageId(prefix: string, seq: number): string {
  return `${prefix}-${Date.now()}-${seq}`;
}

export function nextResponseSeq(state: { _responseSeq?: number }): number {
  state._responseSeq = (state._responseSeq || 0) + 1;
  return state._responseSeq;
}

interface CaptureResult {
  imageBuffer: Buffer | null;
  mimeType?: string;
}

interface SessionHistory {
  recent: unknown[];
}

interface LLMResultMetadata {
  processingTime?: number;
  usedFallback?: boolean;
  messageId?: string;
  [key: string]: unknown;
}

interface LLMResult {
  response: string;
  metadata: LLMResultMetadata;
}

interface LLMService {
  processImageWithSkillStream(
    imageBuffer: Buffer,
    mimeType: string,
    skill: string,
    sessionMemory: unknown[],
    programmingLanguage: string | null,
    onDelta: (delta: string) => void,
  ): Promise<LLMResult>;
  processTextWithSkillStream(
    text: string,
    skill: string,
    sessionMemory: unknown[],
    programmingLanguage: string | null,
    onDelta: (delta: string) => void,
  ): Promise<LLMResult>;
  processTranscriptionWithIntelligentResponseStream(
    text: string,
    skill: string,
    sessionMemory: unknown[],
    programmingLanguage: string | null,
    onDelta: (delta: string) => void,
  ): Promise<LLMResult>;
  generateIntelligentFallbackResponse(text: string, skill: string): LLMResult;
}

interface CaptureService {
  captureAndProcess(options?: {
    anchorPoint?: { x: number; y: number };
    displayId?: number;
  }): Promise<CaptureResult>;
  listDisplays(): unknown;
}

interface SessionManager {
  getOptimizedHistory(): SessionHistory;
  addModelResponse(response: string, metadata: Record<string, unknown>): void;
  addConversationEvent(event: Record<string, unknown>): void;
  addUserInput(text: string, source: string): void;
}

interface WindowManager {
  showLLMLoading(): void;
  hideLLMResponse(): void;
  showLLMResponse(response: string, metadata: Record<string, unknown>): void;
  broadcastToAllWindows(channel: string, data: unknown): void;
  sendToWindow(type: string, channel: string, data: unknown): void;
  getWindowStats?(): {
    windows?: Record<string, { position?: [number, number]; size?: [number, number] }>;
  };
}

interface OrchestratorDeps {
  captureService?: CaptureService;
  llmService: LLMService;
  sessionManager: SessionManager;
  windowManager: WindowManager;
  broadcast: (channel: string, data: unknown) => void;
}

interface MutableState {
  activeSkill: string;
  codingLanguage: string;
  _responseSeq?: number;
}

/** Center of the overlay toolbar — tells the capture service which display the user is on. */
function overlayCenter(windowManager: WindowManager): { x: number; y: number } | undefined {
  try {
    const main = windowManager.getWindowStats?.()?.windows?.main;
    if (!main?.position || !main?.size) return undefined;
    return {
      x: main.position[0] + main.size[0] / 2,
      y: main.position[1] + main.size[1] / 2,
    };
  } catch (error) {
    console.error("[Orchestrator] could not read the overlay position:", error);
    return undefined;
  }
}

/**
 * Test-only capture source. Guarded twice: the suite must opt into test mode
 * and name an explicit fixture path, so a stray environment value cannot
 * replace a real screenshot. The stealth verifier captures through its own
 * desktopCapturer path and is intentionally unaffected.
 */
function readTestCaptureFixture(): CaptureResult | null {
  if (process.env.STEALTH_TEST_MODE !== "1") return null;
  const fixturePath = process.env.STEALTH_TEST_CAPTURE_IMAGE;
  if (!fixturePath) return null;
  const imageBuffer = fs.readFileSync(fixturePath);
  if (!imageBuffer.length) {
    throw new Error(`Test capture fixture is empty: ${fixturePath}`);
  }
  process.stderr.write(`[Orchestrator] Using test capture fixture (${imageBuffer.length} bytes)\n`);
  return { imageBuffer, mimeType: "image/png" };
}

export async function processScreenshotOCR(
  deps: OrchestratorDeps,
  state: MutableState,
): Promise<void> {
  const { captureService, llmService, sessionManager, windowManager, broadcast } = deps;
  if (!captureService) throw new Error("captureService is required");

  windowManager.showLLMLoading();
  process.stderr.write("[Orchestrator] Screenshot OCR started\n");
  // Capture the display the user is looking at: the one under the overlay.
  const anchorPoint = overlayCenter(windowManager);
  const capture =
    readTestCaptureFixture() ?? (await captureService.captureAndProcess({ anchorPoint }));
  process.stderr.write(
    "[Orchestrator] Capture done: buffer=" +
      (capture.imageBuffer?.length || 0) +
      " mime=" +
      capture.mimeType +
      "\n",
  );

  if (!capture.imageBuffer?.length) {
    windowManager.hideLLMResponse();
    broadcast("ocr-error", {
      error: "Failed to capture screenshot image",
      timestamp: new Date().toISOString(),
    });
    return;
  }

  const sessionHistory = sessionManager.getOptimizedHistory();
  const useLang = needsLanguageContext(state.activeSkill);
  const seq = nextResponseSeq(state);
  const messageId = generateMessageId("img", seq);

  windowManager.broadcastToAllWindows(IPC_TRANSCRIPTION_RESPONSE_START, {
    messageId,
    skill: state.activeSkill,
  });

  process.stderr.write(
    "[Orchestrator] Calling LLM, skill=" +
      state.activeSkill +
      " lang=" +
      state.codingLanguage +
      "\n",
  );
  const llmResult = await llmService.processImageWithSkillStream(
    capture.imageBuffer,
    capture.mimeType || "image/png",
    state.activeSkill,
    sessionHistory.recent,
    useLang ? state.codingLanguage : null,
    (delta) => {
      windowManager.sendToWindow("llmResponse", IPC_TRANSCRIPTION_RESPONSE_CHUNK, {
        messageId,
        delta,
      });
    },
  );
  process.stderr.write(
    "[Orchestrator] LLM response: " +
      (llmResult.response?.length || 0) +
      " chars, fallback=" +
      llmResult.metadata?.usedFallback +
      ", time=" +
      (llmResult.metadata?.processingTime || 0) +
      "ms\n",
  );
  process.stderr.write(
    "[Orchestrator] Response preview: " + (llmResult.response || "").substring(0, 9999) + "\n",
  );
  llmResult.metadata = { ...llmResult.metadata, messageId };

  sessionManager.addModelResponse(llmResult.response, {
    skill: state.activeSkill,
    processingTime: llmResult.metadata.processingTime,
    usedFallback: llmResult.metadata.usedFallback,
    isImageAnalysis: true,
  });

  broadcast(CHANNEL_TRANSCRIPTION_LLM_RESPONSE, {
    response: llmResult.response,
    metadata: llmResult.metadata,
    messageId: llmResult.metadata?.messageId,
    skill: state.activeSkill,
    isTranscriptionResponse: false,
  });

  windowManager.showLLMResponse(llmResult.response, {
    skill: state.activeSkill,
    processingTime: llmResult.metadata.processingTime,
    usedFallback: llmResult.metadata.usedFallback,
    isImageAnalysis: true,
  });
}

export async function processTextWithLLM(
  deps: OrchestratorDeps,
  text: string,
  sessionHistory: SessionHistory,
  state: MutableState,
): Promise<void> {
  const { llmService, sessionManager, windowManager, broadcast } = deps;

  sessionManager.addUserInput(text, "llm_input");
  const useLang = needsLanguageContext(state.activeSkill);
  const seq = nextResponseSeq(state);
  const messageId = generateMessageId("chat", seq);

  windowManager.broadcastToAllWindows(IPC_TRANSCRIPTION_RESPONSE_START, {
    messageId,
    skill: state.activeSkill,
  });
  windowManager.showLLMLoading();

  const llmResult = await llmService.processTextWithSkillStream(
    text,
    state.activeSkill,
    sessionHistory.recent,
    useLang ? state.codingLanguage : null,
    (delta) => {
      windowManager.sendToWindow("llmResponse", IPC_TRANSCRIPTION_RESPONSE_CHUNK, {
        messageId,
        delta,
      });
    },
  );
  llmResult.metadata = { ...llmResult.metadata, messageId };

  sessionManager.addModelResponse(llmResult.response, {
    skill: state.activeSkill,
    processingTime: llmResult.metadata.processingTime,
    usedFallback: llmResult.metadata.usedFallback,
  });

  broadcast(CHANNEL_TRANSCRIPTION_LLM_RESPONSE, {
    response: llmResult.response,
    metadata: llmResult.metadata,
    messageId: llmResult.metadata?.messageId,
    skill: state.activeSkill,
    isTranscriptionResponse: false,
  });

  windowManager.showLLMResponse(llmResult.response, {
    skill: state.activeSkill,
    processingTime: llmResult.metadata.processingTime,
    usedFallback: llmResult.metadata.usedFallback,
  });
}

type SendToTargets = (channel: string, data: unknown) => void;
type ShouldShowOverlay = () => boolean;

export async function processTranscriptionWithLLM(
  deps: OrchestratorDeps,
  text: string,
  sessionHistory: SessionHistory,
  state: MutableState,
  sendToVoiceTargets: SendToTargets,
  shouldShowOverlay: ShouldShowOverlay,
): Promise<void> {
  const { llmService, sessionManager, windowManager } = deps;

  if (!text || typeof text !== "string" || text.trim().length === 0) return;
  const cleanText = text.trim();
  if (cleanText.length < 2) return;

  const useLang = needsLanguageContext(state.activeSkill);
  let messageId: string | null = null;

  try {
    const seq = nextResponseSeq(state);
    messageId = generateMessageId("tr", seq);

    sendToVoiceTargets(IPC_TRANSCRIPTION_RESPONSE_START, {
      messageId,
      skill: state.activeSkill,
    });

    if (shouldShowOverlay()) windowManager.showLLMLoading();

    const llmResult = await llmService.processTranscriptionWithIntelligentResponseStream(
      cleanText,
      state.activeSkill,
      sessionHistory.recent,
      useLang ? state.codingLanguage : null,
      (delta) => {
        sendToVoiceTargets(IPC_TRANSCRIPTION_RESPONSE_CHUNK, { messageId, delta });
      },
    );
    llmResult.metadata = { ...llmResult.metadata, messageId };

    sessionManager.addModelResponse(llmResult.response, {
      skill: state.activeSkill,
      processingTime: llmResult.metadata.processingTime,
      usedFallback: llmResult.metadata.usedFallback,
      isTranscriptionResponse: true,
    });

    sendToVoiceTargets(CHANNEL_TRANSCRIPTION_LLM_RESPONSE, {
      response: llmResult.response,
      metadata: llmResult.metadata,
      messageId: llmResult.metadata?.messageId,
      skill: state.activeSkill,
      isTranscriptionResponse: true,
    });

    if (shouldShowOverlay()) {
      windowManager.showLLMResponse(llmResult.response, {
        skill: state.activeSkill,
        processingTime: llmResult.metadata.processingTime,
        usedFallback: llmResult.metadata.usedFallback,
        isTranscriptionResponse: true,
      });
    }
  } catch (error) {
    const errMsg = (error as Error).message || String(error);
    process.stderr.write("[Orchestrator] Transcription LLM failed: " + errMsg + "\n");

    const fallbackResult = llmService.generateIntelligentFallbackResponse(text, state.activeSkill);
    if (messageId) {
      fallbackResult.metadata = { ...fallbackResult.metadata, messageId };
    }

    sessionManager.addModelResponse(fallbackResult.response, {
      skill: state.activeSkill,
      processingTime: fallbackResult.metadata.processingTime,
      usedFallback: true,
      isTranscriptionResponse: true,
      fallbackReason: errMsg,
    });

    sendToVoiceTargets(CHANNEL_TRANSCRIPTION_LLM_RESPONSE, {
      response: fallbackResult.response,
      metadata: fallbackResult.metadata,
      messageId: fallbackResult.metadata?.messageId,
      skill: state.activeSkill,
      isTranscriptionResponse: true,
    });

    if (shouldShowOverlay()) {
      windowManager.showLLMResponse(fallbackResult.response, {
        skill: state.activeSkill,
        processingTime: fallbackResult.metadata.processingTime,
        usedFallback: true,
        isTranscriptionResponse: true,
      });
    }
  }
}
