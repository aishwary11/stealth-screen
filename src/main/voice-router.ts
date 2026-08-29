/**
 * Voice Response Router — handles routing of LLM responses to windows.
 * TypeScript rewrite with proper type annotations.
 */

export const IPC_TRANSCRIPTION_RECEIVED = "transcription-received";

interface WindowLike {
  isDestroyed(): boolean;
  webContents: {
    send(channel: string, data: unknown): void;
  };
}

interface VoiceWindowManager {
  getWindow(type: string): WindowLike | null;
  broadcastToAllWindows(channel: string, data: unknown): void;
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

/**
 * Determine the voice response target from environment configuration.
 */
export function getVoiceResponseTarget(): "chat" | "overlay" | "both" {
  const configured = String(process.env.WHISPER_RESPONSE_TARGET || "both")
    .trim()
    .toLowerCase();
  return (["chat", "overlay", "both"] as const).includes(configured as "chat" | "overlay" | "both")
    ? (configured as "chat" | "overlay" | "both")
    : "both";
}

/**
 * Check if the voice overlay should be shown.
 */
export function shouldShowVoiceOverlay(): boolean {
  return ["overlay", "both"].includes(getVoiceResponseTarget());
}

/**
 * Send a message to the chat window.
 */
export function sendToChatWindow(
  windowManager: VoiceWindowManager,
  channel: string,
  data: unknown,
): void {
  const chatWindow = windowManager.getWindow("chat");
  if (!chatWindow || chatWindow.isDestroyed()) return;
  chatWindow.webContents.send(channel, data);
}

/**
 * Send a message to the appropriate voice response windows.
 */
export function sendToVoiceResponseWindows(
  windowManager: VoiceWindowManager,
  channel: string,
  data: unknown,
): void {
  const target = getVoiceResponseTarget();

  if (target === "chat" || target === "both") {
    sendToChatWindow(windowManager, channel, data);
  }

  if (target === "overlay" || target === "both") {
    const responseWindow = windowManager.getWindow("llmResponse");
    if (responseWindow && !responseWindow.isDestroyed()) {
      responseWindow.webContents.send(channel, data);
    }
  }
}

/**
 * Broadcast a transcription LLM response to voice targets.
 */
export function sendTranscriptionLLMResponseToVoiceTargets(
  windowManager: VoiceWindowManager,
  llmResult: LLMResult,
  activeSkill: string,
): void {
  const data = {
    response: llmResult.response,
    metadata: llmResult.metadata,
    messageId: llmResult.metadata?.messageId,
    skill: activeSkill,
    isTranscriptionResponse: true,
  };
  sendToVoiceResponseWindows(windowManager, "transcription-llm-response", data);
}

/**
 * Broadcast OCR success to all windows.
 */
export function broadcastOCRSuccess(
  windowManager: VoiceWindowManager,
  ocrResult: { text: string; metadata?: unknown },
): void {
  windowManager.broadcastToAllWindows("ocr-completed", {
    text: ocrResult.text,
    metadata: ocrResult.metadata,
  });
}

/**
 * Broadcast OCR error to all windows.
 */
export function broadcastOCRError(windowManager: VoiceWindowManager, errorMessage: string): void {
  windowManager.broadcastToAllWindows("ocr-error", {
    error: errorMessage,
    timestamp: new Date().toISOString(),
  });
}

/**
 * Broadcast LLM success to all windows.
 */
export function broadcastLLMSuccess(
  windowManager: VoiceWindowManager,
  llmResult: LLMResult,
  activeSkill: string,
): void {
  windowManager.broadcastToAllWindows("llm-response", {
    response: llmResult.response,
    metadata: llmResult.metadata,
    skill: activeSkill,
  });
}

/**
 * Broadcast LLM error to all windows.
 */
export function broadcastLLMError(windowManager: VoiceWindowManager, errorMessage: string): void {
  windowManager.broadcastToAllWindows("llm-error", {
    error: errorMessage,
    timestamp: new Date().toISOString(),
  });
}

/**
 * Broadcast a transcription LLM response to all windows.
 */
export function broadcastTranscriptionLLMResponse(
  windowManager: VoiceWindowManager,
  llmResult: LLMResult,
  activeSkill: string,
): void {
  windowManager.broadcastToAllWindows("transcription-llm-response", {
    response: llmResult.response,
    metadata: llmResult.metadata,
    messageId: llmResult.metadata?.messageId,
    skill: activeSkill,
    isTranscriptionResponse: true,
  });
}
