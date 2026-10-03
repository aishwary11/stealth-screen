/**
 * Voice Response Router — routes voice-pipeline messages to their target
 * windows (chat, LLM overlay, or both) according to WHISPER_RESPONSE_TARGET.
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
}

/** Where a voice answer should be shown. */
export type VoiceResponseTarget = "chat" | "overlay" | "both";

/**
 * Determine the voice response target from environment configuration.
 */
export function getVoiceResponseTarget(): VoiceResponseTarget {
  const configured = String(process.env.WHISPER_RESPONSE_TARGET || "both")
    .trim()
    .toLowerCase();
  return (["chat", "overlay", "both"] as const).includes(configured as VoiceResponseTarget)
    ? (configured as VoiceResponseTarget)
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
function sendToChatWindow(windowManager: VoiceWindowManager, channel: string, data: unknown): void {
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
