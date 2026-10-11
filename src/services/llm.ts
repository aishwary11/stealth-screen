// @ts-nocheck

import { randomInt } from "node:crypto";

const ERR_LLM_NOT_INITIALIZED = "ERR_LLM_NOT_INITIALIZED";
const LLM_GEMINI_ENABLE_FALLBACK = "llm.gemini.enableFallbackMethod";
const LLM_GEMINI_FALLBACK_ENABLED = "llm.gemini.fallbackEnabled";
const LLM_GEMINI_FALLBACK_MODELS = "llm.gemini.fallbackModels";
const LLM_IDLE_TIMEOUT_MS = "llm.gemini.idleTimeoutMs";
const LLM_FIRST_TOKEN_TIMEOUT_MS = "llm.gemini.firstTokenTimeoutMs";
const LLM_RESPONSE_TIMEOUT_MS = "llm.gemini.responseTimeoutMs";
const LLM_PROBE_TIMEOUT_MS = "llm.gemini.probeTimeoutMs";
const LLM_MODEL_COOLDOWN_MS = "llm.gemini.modelCooldownMs";
const LLM_CAPACITY_COOLDOWN_MS = "llm.gemini.capacityCooldownMs";
const LLM_KEY_STALL_PARK_MS = "llm.gemini.keyStallParkMs";
const ERROR_HIGH_DEMAND = "high demand";
const RATE_LIMIT_ERROR = "RATE_LIMIT_ERROR";
const LLM_GEMINI_MAX_RETRIES = "llm.gemini.maxRetries";

// Retry-ladder outcomes, returned by _retryDecision below.
const DECISION_SAME_MODEL = "same-model";
const DECISION_CAPACITY_WAIT = "capacity-wait";
const DECISION_NEXT_MODEL = "next-model";
const DECISION_BACKOFF = "backoff";
const DECISION_ABORT = "abort";

// Failure codes the ladder treats as "this model is not answering right now"
// rather than a per-key or per-request problem. They are carried on the error
// object so classification never depends on message wording.
const CODE_FIRST_TOKEN_TIMEOUT = "FIRST_TOKEN_TIMEOUT";
const CODE_MODEL_STALL = "MODEL_STALL";

/** Build an error with a stable failure code for ladder classification. */
function ladderError(message: string, failureCode: string) {
  const error: any = new Error(message);
  error.failureCode = failureCode;
  return error;
}

// The Gemini SDK (plus its google-auth dependency tree) is lazy-required on
// first client creation instead of imported at module load — the raw-HTTPS
// request path works without it, and parsing ~11MB of SDK on every startup
// delayed boot for no benefit when no API key is configured yet.
let GoogleGenAI = null;

function getGoogleGenAI() {
  if (!GoogleGenAI) {
    ({ GoogleGenAI } = require("@google/genai"));
  }
  return GoogleGenAI;
}

/** One SDK client bound to one key; rotation rebuilds this. */
/** Backoff primitive — the retry ladders above await this. */
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const QUOTA_WAIT_MAX_MS = 95000;
// Free-tier daily caps name the quota metric (…PerDayPerProjectPerModel), and
// no wait will clear them — the user has to change keys or wait for the reset.
const QUOTA_DAILY_PATTERN = /perday|per\s+day/i;

/**
 * Google 429 bodies state exactly when the next request will be admitted
 * ("Please retry in 51.86s", from the RPC RetryInfo). If that wait is short
 * enough to honor inside one user-triggered request, return it in ms so the
 * ladder can wait and retry instead of surrendering; else 0.
 */
function parseQuotaRetryDelayMs(message) {
  try {
    const match = /retry in ([0-9.]+)s/i.exec(String(message || ""));
    if (match) {
      const seconds = parseFloat(match[1]);
      if (Number.isFinite(seconds) && seconds > 0 && seconds <= QUOTA_WAIT_MAX_MS / 1000) {
        return Math.ceil(seconds * 1000);
      }
    }
  } catch (_error) {
    /* fall through */
  }
  return 0;
}

function buildClient(apiKey: string) {
  return new (getGoogleGenAI())({ apiKey });
}

import net from "node:net";
import https from "node:https";
import * as config from "../core/config";
import { getProgrammingLanguageMeta, promptLoader } from "../main/prompt-loader";
import sessionManager from "../main/session-manager";

class LLMService {
  private client: any = null;
  /** Key the current SDK client was built from, so rotation can rebind it. */
  private _clientApiKey: string | null = null;
  private model: string | null = null;
  private isInitialized = false;
  private requestCount = 0;
  private errorCount = 0;
  /**
   * Health memory that outlives a single request: `model -> { until, reason }`
   * for legs that just failed to answer, and the model that last answered.
   * This is what stops the next request from re-walking a dead leg.
   */
  private _modelHealth = new Map();
  private _preferredModel = null;
  /** `apiKey -> last stall timestamp`, so a hung key is not immediately reused. */
  private _keyStalls = new Map();

  constructor() {
    this.initializeClient();
  }

  initializeClient() {
    const apiKey = config.getApiKeyForRequest("GEMINI");

    if (!apiKey || apiKey === "your-api-key-here") {
      return;
    }

    try {
      this.client = buildClient(apiKey);
      this._clientApiKey = apiKey;
      this.model = config.get("llm.gemini.model");
      this.isInitialized = true;
    } catch (error) {
      this.isInitialized = false;
      console.error("Failed to initialize LLM client:", error);
    }
  }

  getGenerationConfig(overrides = {}) {
    const defaults = config.get("llm.gemini.generation") || {};
    const fallback = {
      temperature: 0.7,
      topK: 40,
      topP: 0.95,
      maxOutputTokens: 2048,
      thinkingConfig: { thinkingBudget: 0 },
    };

    const merged = { ...fallback, ...defaults, ...overrides };
    return Object.fromEntries(
      Object.entries(merged).filter(([, value]) => value !== undefined && value !== null),
    );
  }

  applyGenerationDefaults(request, overrides = {}) {
    request.generationConfig = this.getGenerationConfig({
      ...(request.generationConfig || {}),
      ...overrides,
    });
    return request;
  }

  /** Accept both the SDK shape (candidates) and the legacy bare-array shape. */
  _normalizeCandidates(response) {
    if (Array.isArray(response?.candidates)) return response.candidates;
    if (Array.isArray(response)) return response;
    return [];
  }

  extractTextFromCandidates(response) {
    // New @google/genai SDK exposes response.text as a convenience getter.
    if (response && typeof response.text === "string" && response.text.trim().length > 0) {
      return {
        text: response.text.trim(),
        candidate: response.candidates?.[0] || null,
        finishReason: response.candidates?.[0]?.finishReason || null,
      };
    }

    const candidates = this._normalizeCandidates(response);

    if (!candidates.length) {
      throw new Error("No candidates in Gemini response");
    }

    const candidateWithText = candidates.find((candidate) => {
      const parts = candidate?.content?.parts;
      return (
        Array.isArray(parts) &&
        parts.some((part) => typeof part.text === "string" && part.text.trim().length > 0)
      );
    });

    if (!candidateWithText) {
      const finishReasons = candidates.map((c) => c.finishReason || "unknown").join(", ");
      throw new Error(`No text parts in candidates. Finish reasons: ${finishReasons}`);
    }

    const textParts = candidateWithText.content.parts
      .filter((part) => typeof part.text === "string" && part.text.trim().length > 0)
      .map((part) => part.text.trim());

    if (!textParts.length) {
      throw new Error(
        `Candidate parts missing text after filtering: ${JSON.stringify(candidateWithText)}`,
      );
    }

    const text = textParts.join("\n");

    return {
      text,
      candidate: candidateWithText,
      finishReason: candidateWithText.finishReason || null,
    };
  }

  /**
   * Process an image directly with Gemini using the active skill prompt.
   * The image buffer is sent as inlineData alongside a concise instruction.
   * For image-based queries, we include the skill prompt (e.g., DSA) as systemInstruction.
   * @param {Buffer} imageBuffer - PNG/JPEG image bytes
   * @param {string} mimeType - e.g., 'image/png' or 'image/jpeg'
   * @param {string} activeSkill - current skill (e.g. 'dsa')
   * @param {Array} sessionMemory - optional (not required for image)
   * @param {string|null} programmingLanguage - optional language context for skills that need it
   * @returns {Promise<{response: string, metadata: object}>}
   */
  async processImageWithSkill(
    imageBuffer,
    mimeType,
    activeSkill,
    _sessionMemory = [],
    programmingLanguage = null,
  ) {
    if (!this.isInitialized) {
      throw new Error(ERR_LLM_NOT_INITIALIZED);
    }

    if (!imageBuffer || !Buffer.isBuffer(imageBuffer)) {
      throw new Error("Invalid image buffer provided to processImageWithSkill");
    }

    const startTime = Date.now();
    this.requestCount++;

    try {
      // Build system instruction using the skill prompt (with optional language injection)
      const skillPrompt = promptLoader.getSkillPrompt(activeSkill, programmingLanguage) || "";

      // Build request with text + image parts
      const base64 = imageBuffer.toString("base64");

      const request = {
        contents: [
          {
            role: "user",
            parts: [
              { text: this.formatImageInstruction(activeSkill, programmingLanguage) },
              { inlineData: { data: base64, mimeType } },
            ],
          },
        ],
      };

      this.applyGenerationDefaults(request);

      if (skillPrompt && skillPrompt.trim().length > 0) {
        (request as any).systemInstruction = { parts: [{ text: skillPrompt }] };
      }

      // Execute with retries/timeout - try alternative method first for network reliability
      const responseText = await this._executeWithAlternateTransport(request);

      // Enforce language in code fences if provided
      const finalResponse = programmingLanguage
        ? this.enforceProgrammingLanguage(responseText, programmingLanguage)
        : responseText;

      return {
        response: finalResponse,
        metadata: {
          skill: activeSkill,
          programmingLanguage,
          processingTime: Date.now() - startTime,
          requestId: this.requestCount,
          usedFallback: false,
          isImageAnalysis: true,
          mimeType,
        },
      };
    } catch (error) {
      this.errorCount++;
      process.stderr.write("[LLM] processImageWithSkill error: " + (error.message || error) + "\n");

      if (config.get(LLM_GEMINI_FALLBACK_ENABLED)) {
        return this.generateFallbackResponse("[image]", activeSkill, error);
      }
      throw error;
    }
  }

  async processImageWithSkillStream(
    imageBuffer,
    mimeType,
    activeSkill,
    _sessionMemory = [],
    programmingLanguage = null,
    onDelta = null,
  ) {
    process.stderr.write(
      "[LLM] processImageWithSkillStream start, model=" +
        this.model +
        " mime=" +
        mimeType +
        " isInit=" +
        this.isInitialized,
    );
    if (!this.isInitialized) {
      throw new Error(ERR_LLM_NOT_INITIALIZED);
    }

    if (!imageBuffer || !Buffer.isBuffer(imageBuffer)) {
      throw new Error("Invalid image buffer provided to processImageWithSkillStream");
    }

    const startTime = Date.now();
    this.requestCount++;

    try {
      const skillPrompt = promptLoader.getSkillPrompt(activeSkill, programmingLanguage) || "";
      const base64 = imageBuffer.toString("base64");

      const geminiRequest = {
        contents: [
          {
            role: "user",
            parts: [
              { text: this.formatImageInstruction(activeSkill, programmingLanguage) },
              { inlineData: { data: base64, mimeType } },
            ],
          },
        ],
      };
      this.applyGenerationDefaults(geminiRequest);
      if (skillPrompt && skillPrompt.trim().length > 0) {
        geminiRequest.systemInstruction = { parts: [{ text: skillPrompt }] };
      }

      // Use streaming HTTPS for fast perceived response — text arrives in chunks
      const fullText = await this.executeStreamingRequest(geminiRequest, (delta) => {
        if (typeof onDelta === "function" && delta) {
          onDelta(delta);
        }
      });

      if (!fullText || fullText.trim().length === 0) {
        throw new Error("Empty streaming response for image analysis");
      }

      const finalResponse = programmingLanguage
        ? this.enforceProgrammingLanguage(fullText, programmingLanguage)
        : fullText;

      return {
        response: finalResponse,
        metadata: {
          skill: activeSkill,
          programmingLanguage,
          processingTime: Date.now() - startTime,
          requestId: this.requestCount,
          usedFallback: false,
          isImageAnalysis: true,
          mimeType,
        },
      };
    } catch (error) {
      // OpenCluely-style envelope: before showing any static fallback,
      // give the full non-streaming pipeline one whole attempt - it
      // retries models with backoff and uses the alternate HTTP method.
      try {
        return await this.processImageWithSkill(
          imageBuffer,
          mimeType,
          activeSkill,
          sessionMemory,
          programmingLanguage,
        );
      } catch (_envelopeError) {
        // fall through to the static fallback below
      }
      process.stderr.write("[LLM] Image analysis failed: " + (error.message || error) + "\n");
      this.errorCount++;
      if (config.get(LLM_GEMINI_FALLBACK_ENABLED)) {
        return this.generateFallbackResponse("[image]", activeSkill, error);
      }
      throw error;
    }
  }

  formatImageInstruction(activeSkill: string, programmingLanguage: string | null) {
    if (!programmingLanguage) {
      return "Solve this. Give ONLY the function. No explanation. Just code + Time/Space complexity.";
    }
    const lang = programmingLanguage.toUpperCase();
    const NL = String.fromCharCode(10);
    return (
      "Language: " +
      lang +
      ". Write code exclusively in " +
      lang +
      ". Do NOT use any other language." +
      NL +
      "Solve this. Give ONLY the function. No explanation. Just code + Time/Space complexity."
    );
  }

  async processTextWithSkill(text, activeSkill, sessionMemory = [], programmingLanguage = null) {
    if (!this.isInitialized) {
      throw new Error(ERR_LLM_NOT_INITIALIZED);
    }

    const startTime = Date.now();
    this.requestCount++;

    try {
      const geminiRequest = this.buildGeminiRequest(
        text,
        activeSkill,
        sessionMemory,
        programmingLanguage,
      );

      const response = await this._executeWithAlternateTransport(geminiRequest);

      // Enforce language in code fences if programmingLanguage specified
      const finalResponse = programmingLanguage
        ? this.enforceProgrammingLanguage(response, programmingLanguage)
        : response;

      return {
        response: finalResponse,
        metadata: {
          skill: activeSkill,
          programmingLanguage,
          processingTime: Date.now() - startTime,
          requestId: this.requestCount,
          usedFallback: false,
        },
      };
    } catch (error) {
      this.errorCount++;

      if (config.get(LLM_GEMINI_FALLBACK_ENABLED)) {
        return this.generateFallbackResponse(text, activeSkill, error);
      }

      throw error;
    }
  }

  async processTextWithSkillStream(
    text,
    activeSkill,
    sessionMemory = [],
    programmingLanguage = null,
    onDelta = null,
  ) {
    if (!this.isInitialized) {
      throw new Error(ERR_LLM_NOT_INITIALIZED);
    }

    const startTime = Date.now();
    this.requestCount++;

    try {
      const geminiRequest = this.buildGeminiRequest(
        text,
        activeSkill,
        sessionMemory,
        programmingLanguage,
      );

      const fullText = await this.executeStreamingRequest(geminiRequest, (delta) => {
        if (typeof onDelta === "function" && delta) {
          onDelta(delta);
        }
      });

      const finalResponse = programmingLanguage
        ? this.enforceProgrammingLanguage(fullText, programmingLanguage)
        : fullText;

      return {
        response: finalResponse,
        metadata: {
          skill: activeSkill,
          programmingLanguage,
          processingTime: Date.now() - startTime,
          requestId: this.requestCount,
          usedFallback: false,
          streamed: true,
        },
      };
    } catch (error) {
      // Streaming failed (transport or model). The non-streaming path returns
      // the same shape, so the caller still renders one final response.
      console.error("[LLM] text stream failed, using the non-streaming path:", error);
      return this.processTextWithSkill(text, activeSkill, sessionMemory, programmingLanguage);
    }
  }

  async processTranscriptionWithIntelligentResponse(
    text,
    activeSkill,
    sessionMemory = [],
    programmingLanguage = null,
    envelopeAttempted = false,
  ) {
    if (!this.isInitialized) {
      throw new Error(ERR_LLM_NOT_INITIALIZED);
    }

    const startTime = Date.now();
    this.requestCount++;

    try {
      const geminiRequest = this.buildIntelligentTranscriptionRequest(
        text,
        activeSkill,
        sessionMemory,
        programmingLanguage,
      );

      const response = await this._executeWithAlternateTransport(geminiRequest);

      // Enforce language in code fences if programmingLanguage specified
      const finalResponse = programmingLanguage
        ? this.enforceProgrammingLanguage(response, programmingLanguage)
        : response;

      return {
        response: finalResponse,
        metadata: {
          skill: activeSkill,
          programmingLanguage,
          processingTime: Date.now() - startTime,
          requestId: this.requestCount,
          usedFallback: false,
          isTranscriptionResponse: true,
        },
      };
    } catch (error) {
      this.errorCount++;

      // OpenCluely-style envelope: before showing any static fallback,
      // give the full non-streaming pipeline one whole attempt - it
      // retries models with backoff and uses the alternate HTTP method.
      // Bounded to one extra attempt so a long outage cannot recurse.
      if (!envelopeAttempted) {
        try {
          return await this.processTranscriptionWithIntelligentResponse(
            text,
            activeSkill,
            sessionMemory,
            programmingLanguage,
            true,
          );
        } catch (_envelopeError) {
          // fall through to the static fallback below
        }
      }
      if (config.get(LLM_GEMINI_FALLBACK_ENABLED)) {
        return this.generateIntelligentFallbackResponse(text, activeSkill);
      }

      throw error;
    }
  }

  /**
   * Normalize all triple-backtick code fences to the selected programming language tag.
   * Does not alter the inner code; only ensures fence language tags are correct.
   */
  enforceProgrammingLanguage(text, programmingLanguage) {
    try {
      if (!text || !programmingLanguage) return text;
      const languageMeta = getProgrammingLanguageMeta(programmingLanguage);
      const fenceTag = languageMeta.fenceTag || "text";

      // Rewrite each opening fence's language token to the selected tag, one
      // line at a time. Matching the line without its newline keeps the regex
      // linear — the newline stays in the text and is never backtracked over.
      const replacedBackticks = text.replace(/```([^\n]*)/g, (match, info) => {
        const current = (info || "").trim();
        // If already the desired fenceTag as the first token, keep as is
        if (current.split(/\s+/)[0].toLowerCase() === fenceTag) return match;
        return "```" + fenceTag;
      });

      // Optionally normalize tildes fences to backticks with correct tag
      return replacedBackticks.replace(/~~~([^\n]*)/g, () => "```" + fenceTag);
    } catch (error) {
      console.error("[LLM] fence-language normalization skipped:", error);
      return text;
    }
  }

  buildGeminiRequest(text, activeSkill, sessionMemory, programmingLanguage) {
    // Check if we have the new conversation history format

    if (sessionManager && typeof sessionManager.getConversationHistory === "function") {
      const conversationHistory = sessionManager.getConversationHistory(10);
      const skillContext = sessionManager.getSkillContext(activeSkill, programmingLanguage);
      return this.buildGeminiRequestWithHistory(
        text,
        activeSkill,
        conversationHistory,
        skillContext,
        programmingLanguage,
      );
    }

    // Fallback to old method for compatibility - now with programming language support
    const requestComponents = promptLoader.getRequestComponents(
      activeSkill,
      text,
      sessionMemory,
      programmingLanguage,
    );

    const request = {
      contents: [],
    };

    this.applyGenerationDefaults(request);

    // Use the skill prompt that already has programming language injected
    if (requestComponents.shouldUseModelMemory && requestComponents.skillPrompt) {
      (request as any).systemInstruction = {
        parts: [{ text: requestComponents.skillPrompt }],
      };
    }

    request.contents.push({
      role: "user",
      parts: [{ text: this.formatUserMessage(text, activeSkill) }],
    });

    return request;
  }

  buildGeminiRequestWithHistory(
    text,
    activeSkill,
    conversationHistory,
    skillContext,
    _programmingLanguage,
  ) {
    const request = {
      contents: [],
    };

    this.applyGenerationDefaults(request);

    // Use the skill prompt from context (which may already include programming language)
    if (skillContext.skillPrompt) {
      request.systemInstruction = {
        parts: [{ text: skillContext.skillPrompt }],
      };
    }

    // Add conversation history (excluding system messages) with validation
    const conversationContents = conversationHistory
      .filter((event) => {
        return (
          event.role !== "system" &&
          event.content &&
          typeof event.content === "string" &&
          event.content.trim().length > 0
        );
      })
      .map((event) => {
        const content = event.content.trim().slice(0, 2000);
        return {
          role: event.role === "model" ? "model" : "user",
          parts: [{ text: content }],
        };
      });

    // Add the conversation history
    request.contents.push(...conversationContents);

    // Format and validate the current user input
    const formattedMessage = this.formatUserMessage(text, activeSkill);
    if (!formattedMessage || formattedMessage.trim().length === 0) {
      throw new Error("Failed to format user message or message is empty");
    }

    // Add the current user input
    request.contents.push({
      role: "user",
      parts: [{ text: formattedMessage }],
    });

    return request;
  }

  buildIntelligentTranscriptionRequest(text, activeSkill, sessionMemory, programmingLanguage) {
    // Validate input text first
    const cleanText = text && typeof text === "string" ? text.trim() : "";
    if (!cleanText) {
      throw new Error(
        "Empty or invalid transcription text provided to buildIntelligentTranscriptionRequest",
      );
    }

    // Check if we have the new conversation history format

    if (sessionManager && typeof sessionManager.getConversationHistory === "function") {
      const conversationHistory = sessionManager.getConversationHistory(10);
      const skillContext = sessionManager.getSkillContext(activeSkill, programmingLanguage);
      return this.buildIntelligentTranscriptionRequestWithHistory(
        cleanText,
        activeSkill,
        conversationHistory,
        skillContext,
        programmingLanguage,
      );
    }

    // Fallback to basic intelligent request
    const request = {
      contents: [],
    };

    this.applyGenerationDefaults(request);

    // Add intelligent filtering system instruction
    const intelligentPrompt = this.getIntelligentTranscriptionPrompt(
      activeSkill,
      programmingLanguage,
    );
    if (!intelligentPrompt) {
      throw new Error("Failed to generate intelligent transcription prompt");
    }

    request.systemInstruction = {
      parts: [{ text: intelligentPrompt }],
    };

    request.contents.push({
      role: "user",
      parts: [{ text: cleanText }],
    });

    return request;
  }

  buildIntelligentTranscriptionRequestWithHistory(
    text,
    activeSkill,
    conversationHistory,
    skillContext,
    programmingLanguage,
  ) {
    const request = {
      contents: [],
    };

    this.applyGenerationDefaults(request);

    // For chat/transcription messages, DO NOT include the full skill prompt; use only the intelligent filter prompt
    const intelligentPrompt = this.getIntelligentTranscriptionPrompt(
      activeSkill,
      programmingLanguage,
    );
    request.systemInstruction = { parts: [{ text: intelligentPrompt }] };

    // Add recent conversation history (excluding system messages) with validation
    const conversationContents = conversationHistory
      .filter((event) => {
        // Filter out system messages and ensure content exists and is valid
        return (
          event.role !== "system" &&
          event.content &&
          typeof event.content === "string" &&
          event.content.trim().length > 0
        );
      })
      .slice(-8) // Keep last 8 exchanges for context
      .map((event) => {
        const content = event.content.trim().slice(0, 1500);
        if (!content) {
          return null;
        }
        return {
          role: event.role === "model" ? "model" : "user",
          parts: [{ text: content }],
        };
      })
      .filter((content) => content !== null); // Remove any null entries

    // Add the conversation history
    request.contents.push(...conversationContents);

    // Validate and add the current transcription
    const cleanText = text && typeof text === "string" ? text.trim() : "";
    if (!cleanText) {
      throw new Error("Empty or invalid transcription text provided");
    }

    request.contents.push({
      role: "user",
      parts: [{ text: cleanText }],
    });

    // Ensure we have at least one content item
    if (request.contents.length === 0) {
      throw new Error("No valid content to send to Gemini API");
    }

    return request;
  }

  getIntelligentTranscriptionPrompt(activeSkill: string, programmingLanguage: string | null) {
    const isCapture = activeSkill === "capture";
    const builtInRule = isCapture
      ? "USE built-in functions (split, reverse, sort, map, filter)."
      : "NO built-in functions. Write with loops. For Go use []byte not []rune.";
    const langLine = programmingLanguage
      ? "PROGRAMMING LANGUAGE: " +
        getProgrammingLanguageMeta(programmingLanguage).label +
        ". Write ALL code in this language only."
      : "";
    return [
      langLine,
      "You are a " + activeSkill + " expert.",
      "Give ONLY the function. No package declaration, no main.",
      "Imports allowed when needed.",
      builtInRule,
      "Code must be readable: meaningful names, one statement per line, proper indentation.",
      "You MUST include 3 parts in this exact order:",
      "1) Code block in triple backticks",
      "2) Time: O(...) Space: O(...)",
      "3) Explanation: explain important steps (2-3 bullet lines)",
      "SELF-VALIDATE before returning:",
      "- Trace code with a test input. Does it produce correct output?",
      "- Check edge cases: empty input, single element, duplicates.",
      "- If any check fails, fix and re-validate.",
      "No preamble. Just the output.",
    ]
      .filter(Boolean)
      .join(String.fromCharCode(10));
  }

  formatUserMessage(text, activeSkill) {
    return `Context: ${activeSkill.toUpperCase()} analysis request\n\nText to analyze:\n${text}`;
  }

  /**
   * Shared model-fallback policy behind every Gemini call: walk the primary
   * model then the configured fallbacks, retry capacity blips on the same
   * model, rotate dead or exhausted keys, and honour Google's short
   * "retry in Xs" quota hint once per request.
   */
  async _runWithModelFallback(attemptFn, policy = {}) {
    const models = this._orderedModels();
    const state = { apiKey: config.getApiKeyForRequest("GEMINI"), quotaWaitUsed: false };
    let lastError = null;

    if (models.length > 1) {
      process.stderr.write("[LLM] ladder order: " + models.join(" > ") + String.fromCharCode(10));
    }

    for (const modelName of models) {
      const position = this._modelPosition(modelName, models, policy);
      const result = await this._runModelAttempts(attemptFn, position, state);
      if (result.ok) return result.value;
      lastError = result.error;
      if (result.abort) break;
    }

    throw this._ladderFailure(lastError, models);
  }

  /** The configured ladder, before any health reordering. */
  _configuredModels() {
    return [
      this.model || config.get("llm.gemini.model"),
      ...(config.get(LLM_GEMINI_FALLBACK_MODELS) || []),
    ].filter(Boolean);
  }

  /**
   * Ladder order for this request: the model that last answered goes first,
   * then models we have no bad news about, then cooling models (the one that
   * will recover soonest first). If every leg is cooling, the configured order
   * is kept so the ladder is never empty.
   */
  _orderedModels() {
    const configured = this._configuredModels();
    if (configured.length < 2) return configured;

    const now = Date.now();
    const healthy = [];
    const cooling = [];

    for (const model of configured) {
      const record = this._modelHealth.get(model);
      if (record && record.until > now) cooling.push({ model, until: record.until });
      else healthy.push(model);
    }

    if (cooling.length === configured.length) return configured;

    cooling.sort((a, b) => a.until - b.until);

    const preferred = this._preferredModel;
    if (preferred && healthy.includes(preferred)) {
      healthy.splice(healthy.indexOf(preferred), 1);
      healthy.unshift(preferred);
    }

    return [...healthy, ...cooling.map((entry) => entry.model)];
  }

  /** A leg answered: clear any cooldown and prefer it for the next request. */
  _markModelHealthy(modelName) {
    if (!modelName) return;
    const wasCooling = this._modelHealth.delete(modelName);
    const isNewPreference = this._preferredModel !== modelName;
    this._preferredModel = modelName;
    if (wasCooling || isNewPreference) {
      process.stderr.write(
        "[LLM] model " + modelName + " answered; preferring it next" + String.fromCharCode(10),
      );
    }
  }

  /** A leg failed to answer: skip it for a while instead of re-paying its deadline. */
  _markModelUnhealthy(modelName, reason, cooldownMs) {
    if (!modelName) return;
    const until = Date.now() + cooldownMs;
    this._modelHealth.set(modelName, { until, reason, cooldownMs });
    if (this._preferredModel === modelName) this._preferredModel = null;
    process.stderr.write(
      "[LLM] model " +
        modelName +
        " marked " +
        reason +
        "; skipping it for " +
        Math.round(cooldownMs / 1000) +
        "s" +
        String.fromCharCode(10),
    );
  }

  /** Remember that a key stopped answering, so it is not reused right away. */
  _parkKey(apiKey, error) {
    if (!apiKey) return;
    this._keyStalls.set(apiKey, Date.now());
    process.stderr.write(
      "[LLM] parking API key ..." +
        apiKey.slice(-4) +
        " after: " +
        (error?.message || error) +
        String.fromCharCode(10),
    );
  }

  /**
   * Point the request at a key that has not recently stalled. Rotation here is
   * in-memory only: a stall proves the attempt produced nothing, not that the
   * key is dead, so the persisted .env ordering is left alone.
   */
  _preferUnstalledKey(state) {
    const now = Date.now();
    const parkMs = config.get(LLM_KEY_STALL_PARK_MS);
    const isParked = (key) => {
      const at = this._keyStalls.get(key);
      return typeof at === "number" && now - at < parkMs;
    };

    if (state.apiKey && !isParked(state.apiKey)) return;

    const total = config.getApiKeyCount("GEMINI");
    for (let i = 0; i < total; i++) {
      const candidate = config.rotateApiKeyInMemory("GEMINI");
      if (!candidate) break;
      if (!isParked(candidate)) {
        if (candidate !== state.apiKey) {
          state.apiKey = candidate;
          process.stderr.write(
            "[LLM] moving to an unstalled API key" + String.fromCharCode(10),
          );
        }
        return;
      }
    }
  }

  /** Snapshot of the health memory, for diagnostics and Settings. */
  getModelHealth() {
    const now = Date.now();
    return {
      preferred: this._preferredModel,
      ladder: this._orderedModels(),
      parkedKeys: this._keyStalls.size,
      models: this._configuredModels().map((model) => {
        const record = this._modelHealth.get(model);
        const coolingMs = record && record.until > now ? record.until - now : 0;
        return {
          model,
          state: coolingMs > 0 ? "cooling" : "healthy",
          coolingMs,
          reason: coolingMs > 0 ? record.reason : null,
        };
      }),
    };
  }

  /** Retry budget and identity of one model's turn in the fallback ladder. */
  _modelPosition(modelName, models, policy) {
    const hardAttempts = Math.max(1, policy.hardAttempts || 1);
    // A 503 is momentary serving-plane capacity loss, not a quota or key
    // problem — retrying the SAME model after a short wait usually wins.
    const capacityAttempts = policy.capacityAttempts || 3;
    return {
      modelName,
      isPrimaryModel: modelName === models[0],
      isLastModel: modelName === models.at(-1),
      hardAttempts,
      capacityAttempts,
      maxAttempts: Math.max(hardAttempts, capacityAttempts),
      giveUpOnPrimaryModel: !!policy.giveUpOnPrimaryModel,
    };
  }

  /**
   * Run one model's retry budget. Returns the value on success, or the last
   * failure plus whether the whole ladder should stop.
   */
  async _runModelAttempts(attemptFn, position, state) {
    let lastError = null;
    // Never open a new leg on a key that just stalled out on us.
    this._preferUnstalledKey(state);
    for (let attempt = 1; attempt <= position.maxAttempts; attempt++) {
      try {
        const value = await attemptFn(position.modelName, state.apiKey, attempt);
        this._markModelHealthy(position.modelName);
        return { ok: true, value };
      } catch (error) {
        lastError = error;
        const decision = await this._handleFailedAttempt(error, { ...position, attempt }, state);
        if (decision === DECISION_ABORT) return { ok: false, error: lastError, abort: true };
        if (decision === DECISION_NEXT_MODEL) return { ok: false, error: lastError };
        // SAME_MODEL / CAPACITY_WAIT / BACKOFF: retry this model.
      }
    }
    return { ok: false, error: lastError };
  }

  /**
   * One failed attempt: park a dead or exhausted key, wait when the failure is
   * worth retrying, and report where the ladder goes next.
   */
  async _handleFailedAttempt(error, position, state) {
    const failure = this._classifyFailure(error);
    const decision = this._retryDecision(failure, position);
    // Key health is a per-attempt concern: a dead or exhausted key is parked
    // so the retry (or the next request) probes a live one.
    if (failure.isAuth || failure.isRateLimit) this._rotateKeyPersisted(state);
    // A stall says nothing about quota, but the key that produced it is not
    // trusted again this request either — park it and probe a fresh one,
    // whether the next step is this model again or the next model.
    if (failure.isStall) {
      this._parkKey(state.apiKey, error);
      this._preferUnstalledKey(state);
    }
    // Both a stall and a 503 mean "this model is not serving right now".
    // Remember it so the NEXT request skips the leg instead of re-paying the
    // timeout, which is where the multi-minute answers came from.
    if (failure.isStall || failure.isCapacity) {
      this._markModelUnhealthy(
        position.modelName,
        failure.isCapacity ? "overloaded (high demand)" : "unresponsive (no first token)",
        failure.isCapacity
          ? config.get(LLM_CAPACITY_COOLDOWN_MS)
          : config.get(LLM_MODEL_COOLDOWN_MS),
      );
    }
    if (decision === DECISION_CAPACITY_WAIT) {
      await this._waitBeforeCapacityRetry(state, error, position.attempt);
      this._rotateKeyInMemory(state);
    } else if (decision === DECISION_BACKOFF) {
      await delay(this._backoffMs(failure, position.attempt));
    }
    return decision;
  }

  /** Flags the retry policy needs out of one failed attempt. */
  _classifyFailure(error) {
    const info = this.analyzeError(error);
    const message = String(error?.message || "");
    return {
      info,
      isNetworkError: !!info.isNetworkError,
      isAuth: info.type === "AUTH_ERROR",
      isRateLimit:
        info.type === RATE_LIMIT_ERROR ||
        message.includes("429") ||
        message.includes("RESOURCE_EXHAUSTED"),
      isCapacity:
        message.includes("503") ||
        message.includes("UNAVAILABLE") ||
        message.includes(ERROR_HIGH_DEMAND),
      // A stall / no-first-token failure is the model not answering at all:
      // unlike a network blip, retrying the same leg is pointless.
      isStall:
        error?.failureCode === CODE_FIRST_TOKEN_TIMEOUT ||
        error?.failureCode === CODE_MODEL_STALL ||
        /no first token|stalled|exceeded total budget/i.test(message),
    };
  }

  /**
   * What happens after a failed attempt. Rotation side effects stay in the
   * loop, so this only answers where the current model goes next.
   */
  _retryDecision(failure, position) {
    if (failure.isAuth && position.attempt < position.maxAttempts) return DECISION_SAME_MODEL;
    if (failure.isCapacity && position.attempt < position.capacityAttempts) {
      return DECISION_CAPACITY_WAIT;
    }
    // Fail over at once on a stall: the deadline already told us this leg is
    // not answering, so another wait on the same model only adds latency.
    if (failure.isStall) return DECISION_NEXT_MODEL;
    if (position.isLastModel) return DECISION_NEXT_MODEL;
    if (failure.isAuth || failure.isCapacity || failure.isRateLimit) return DECISION_NEXT_MODEL;
    if (position.giveUpOnPrimaryModel && position.isPrimaryModel) return DECISION_ABORT;
    if (position.attempt >= position.hardAttempts) return DECISION_NEXT_MODEL;
    return DECISION_BACKOFF;
  }

  /**
   * Backoff before a capacity retry: Google's exact wait when the hint is
   * short enough to honour, else linear backoff that grows per attempt.
   */
  async _waitBeforeCapacityRetry(state, error, attempt) {
    const quotaMs = state.quotaWaitUsed ? 0 : parseQuotaRetryDelayMs(error.message);
    if (quotaMs > 0) {
      state.quotaWaitUsed = true;
      await delay(Math.min(quotaMs + 2000, QUOTA_WAIT_MAX_MS));
      return;
    }
    await delay(2000 * attempt);
  }

  /** Jittered backoff for hard errors that are worth one more try. */
  _backoffMs(failure, attempt) {
    const baseDelay = failure.isNetworkError ? 2500 : 1500;
    return baseDelay * attempt + randomInt(0, 1000);
  }

  /** Park an exhausted or dead key at the back (persisted) and move the client over. */
  _rotateKeyPersisted(state) {
    const fresh = config.rotateApiKey("GEMINI");
    if (fresh) state.apiKey = fresh;
    this._ensureSdkClient(state.apiKey);
  }

  /** Probe the next key without touching the persisted rotation cursor. */
  _rotateKeyInMemory(state) {
    const fresh = config.rotateApiKeyInMemory("GEMINI");
    if (fresh && fresh !== state.apiKey) state.apiKey = fresh;
    this._ensureSdkClient(state.apiKey);
  }

  /** Rebuild the SDK client only when it is bound to a different key. */
  _ensureSdkClient(apiKey) {
    if (!apiKey || apiKey === this._clientApiKey) return;
    try {
      this.client = buildClient(apiKey);
      this._clientApiKey = apiKey;
    } catch (_error) {
      /* rotation must never break an in-flight request */
    }
  }

  /** Wrap the last failure with its analysis so callers can classify it. */
  _ladderFailure(lastError, models) {
    const error = new Error(
      `Gemini API failed after trying ${models.join(", ")}: ${lastError?.message}`,
    );
    error.errorAnalysis = this.analyzeError(lastError);
    error.originalError = lastError;
    return error;
  }

  /**
   * Run a request on the configured transport, then once more on the other
   * one if it fails. Both transports share the same fallback ladder, so a
   * transport-level failure still gets one shot at the alternate path.
   */
  async _executeWithAlternateTransport(request) {
    const preferAlternative = !!config.get(LLM_GEMINI_ENABLE_FALLBACK);
    const primary = preferAlternative ? this.executeAlternativeRequest : this.executeRequest;
    const alternate = preferAlternative ? this.executeRequest : this.executeAlternativeRequest;
    try {
      return await primary.call(this, request);
    } catch (primaryError) {
      console.error("[LLM] primary transport failed, trying the alternate path:", primaryError);
      return await alternate.call(this, request);
    }
  }

  /** Non-streaming SDK call behind the shared fallback policy. */
  async executeRequest(geminiRequest) {
    return this._runWithModelFallback(
      (modelName, apiKey) => this._sdkRequestForModel(geminiRequest, modelName, apiKey),
      { hardAttempts: config.get(LLM_GEMINI_MAX_RETRIES) },
    );
  }

  /** One SDK attempt, race-guarded so a stall can never hang a whole request. */
  async _sdkRequestForModel(geminiRequest, modelName, apiKey) {
    this._ensureSdkClient(apiKey);
    const stallMs = config.get(LLM_RESPONSE_TIMEOUT_MS);
    const stallGuard = new Promise((_, reject) =>
      setTimeout(
        () =>
          reject(
            ladderError(
              "SDK request stalled: no completion for " + stallMs / 1000 + "s",
              CODE_MODEL_STALL,
            ),
          ),
        stallMs,
      ),
    );

    const result = await Promise.race([
      this.client.models.generateContent({
        model: modelName,
        contents: geminiRequest.contents,
        config: {
          ...geminiRequest.generationConfig,
          systemInstruction: geminiRequest.systemInstruction,
        },
      }),
      stallGuard,
    ]);

    if (!result) {
      throw new Error("Empty response from Gemini API");
    }

    return this.extractTextFromCandidates(result).text;
  }

  /**
   * Streaming sibling of processTranscriptionWithIntelligentResponse. Emits
   * incremental text via onDelta so the UI can render the answer as it is
   * generated (much faster perceived latency). Returns the same
   * {response, metadata} shape. Falls back to the non-streaming path on any
   * streaming failure so reliability is never worse than before.
   */
  async processTranscriptionWithIntelligentResponseStream(
    text,
    activeSkill,
    sessionMemory = [],
    programmingLanguage = null,
    onDelta = null,
  ) {
    if (!this.isInitialized) {
      throw new Error(ERR_LLM_NOT_INITIALIZED);
    }

    const startTime = Date.now();
    this.requestCount++;

    try {
      const geminiRequest = this.buildIntelligentTranscriptionRequest(
        text,
        activeSkill,
        sessionMemory,
        programmingLanguage,
      );

      const fullText = await this.executeStreamingRequest(geminiRequest, (delta) => {
        if (typeof onDelta === "function" && delta) {
          onDelta(delta);
        }
      });

      const finalResponse = programmingLanguage
        ? this.enforceProgrammingLanguage(fullText, programmingLanguage)
        : fullText;

      return {
        response: finalResponse,
        metadata: {
          skill: activeSkill,
          programmingLanguage,
          processingTime: Date.now() - startTime,
          requestId: this.requestCount,
          usedFallback: false,
          streamed: true,
          isTranscriptionResponse: true,
        },
      };
    } catch (streamError) {
      // Non-streaming path returns the same shape; the caller renders it as a
      // single final response.
      console.error(
        "[LLM] transcription stream failed, using the non-streaming path:",
        streamError,
      );
      return this.processTranscriptionWithIntelligentResponse(
        text,
        activeSkill,
        sessionMemory,
        programmingLanguage,
      );
    }
  }

  /** Safely pull the text delta out of a streamed Gemini chunk. */
  _extractChunkText(chunk) {
    try {
      const t = chunk && chunk.text;
      if (typeof t === "string") {
        return t;
      }
    } catch (_error) {
      // `.text` getter can throw on non-text parts; fall through to manual read.
    }
    try {
      const parts =
        (chunk &&
          chunk.candidates &&
          chunk.candidates[0] &&
          chunk.candidates[0].content &&
          chunk.candidates[0].content.parts) ||
        [];
      return parts.map((p) => (p && typeof p.text === "string" ? p.text : "")).join("");
    } catch (error) {
      process.stderr.write(
        "[LLM] Failed to extract text from chunk: " +
          (error.message || error) +
          String.fromCharCode(10),
      );
      return "";
    }
  }

  /**
   * Run a streaming Gemini request with the shared model-fallback policy.
   * Accumulates and returns the full text; invokes onDelta for each chunk.
   */
  async executeStreamingRequest(geminiRequest, onDelta) {
    return this._runWithModelFallback(
      async (modelName, apiKey) => {
        const fullText = await this._streamRequestForModel(
          geminiRequest,
          modelName,
          apiKey,
          onDelta,
        );
        if (!fullText) {
          throw new Error("Empty streamed response from Gemini API");
        }
        return fullText;
      },
      { hardAttempts: config.get(LLM_GEMINI_MAX_RETRIES) },
    );
  }

  _streamRequestForModel(geminiRequest, modelName, apiKey, onDelta) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:streamGenerateContent?alt=sse`;
    const postData = JSON.stringify(geminiRequest);
    const agent = new https.Agent({ keepAlive: true, maxSockets: 1 });

    const options = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
        "Content-Length": Buffer.byteLength(postData),
        "User-Agent": this.getUserAgent(),
      },
      timeout: config.get(LLM_IDLE_TIMEOUT_MS),
      agent,
    };

    // The socket `timeout` event alone cannot keep this stream honest: any
    // SSE keepalive comment or byte trickle resets it, so a zombie stream
    // could hang forever. A watchdog that only resets on REAL `data:`
    // payloads plus a hard total budget guarantees every attempt ends.
    return new Promise((resolve, reject) => {
      const idleMs = config.get(LLM_IDLE_TIMEOUT_MS);
      const firstTokenMs = config.get(LLM_FIRST_TOKEN_TIMEOUT_MS);
      const totalMs = idleMs * 3;
      const startedAt = Date.now();
      // Parser state for this stream; the watchdog reads its idle clock.
      const sse = { text: "", buffer: "", chunks: 0, lastDataAt: startedAt };
      let sawFirstToken = false;
      let settled = false;
      let watchdog = null;
      let firstTokenTimer = null;

      const settle = (fn, error) => {
        if (settled) return;
        settled = true;
        if (watchdog) clearInterval(watchdog);
        if (firstTokenTimer) clearTimeout(firstTokenTimer);
        try {
          req.destroy();
        } catch (_error) {
          /* socket already gone */
        }
        fn(error);
      };

      // Time-to-first-token: the whole point of the ladder is to move on
      // quickly, so a leg that has not begun answering is abandoned here
      // instead of after the (much longer) idle timeout.
      firstTokenTimer = setTimeout(() => {
        settle(
          reject,
          ladderError(
            "Gemini model " +
              modelName +
              " produced no first token within " +
              firstTokenMs / 1000 +
              "s",
            CODE_FIRST_TOKEN_TIMEOUT,
          ),
        );
      }, firstTokenMs);

      watchdog = setInterval(() => {
        const now = Date.now();
        if (now - startedAt > totalMs) {
          settle(
            reject,
            ladderError(
              "Streaming exceeded total budget of " + totalMs / 1000 + "s",
              CODE_MODEL_STALL,
            ),
          );
          return;
        }
        // The first-token timer owns the opening window; the idle clock only
        // applies once the model has actually started answering.
        if (!sawFirstToken) return;
        if (now - sse.lastDataAt > idleMs) {
          settle(
            reject,
            ladderError(
              "Streaming stalled: no Gemini data for " + idleMs / 1000 + "s",
              CODE_MODEL_STALL,
            ),
          );
        }
      }, 1000);

      const req = https.request(url, options, (res) => {
        if (res.statusCode !== 200) {
          let errBody = "";
          res.on("data", (c) => {
            errBody += c;
          });
          res.on("end", () => settle(reject, new Error(`HTTP ${res.statusCode}: ${errBody}`)));
          return;
        }

        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          this._consumeSseChunk(chunk, sse, (piece) => {
            if (sse.chunks === 1) {
              // First real token: the leg is alive, so switch from the
              // first-token deadline to the stream idle watchdog.
              sawFirstToken = true;
              if (firstTokenTimer) clearTimeout(firstTokenTimer);
            }
            if (typeof onDelta === "function") onDelta(piece);
          });
        });

        res.on("end", () => {
          settle(resolve, sse.text.trim());
        });
        res.on("error", (error) => {
          settle(reject, new Error(`Streaming response error: ${error.message}`));
        });
      });

      req.on("error", (error) => {
        settle(reject, new Error(`Streaming request failed: ${error.message}`));
      });
      req.on("timeout", () => {
        settle(
          reject,
          ladderError(
            sawFirstToken
              ? "Streaming stalled: no data from Gemini for " + idleMs / 1000 + "s"
              : "Gemini model " +
                  modelName +
                  " produced no first token within " +
                  firstTokenMs / 1000 +
                  "s",
            sawFirstToken ? CODE_MODEL_STALL : CODE_FIRST_TOKEN_TIMEOUT,
          ),
        );
      });

      req.write(postData);
      req.end();
    });
  }

  /**
   * Feed one raw SSE chunk through the stream parser. `onPiece` fires per
   * decoded text piece; keepalive comments never count as data, so the idle
   * clock only advances on real payloads.
   */
  _consumeSseChunk(chunk, sse, onPiece) {
    sse.buffer += chunk;
    let index;
    while ((index = sse.buffer.indexOf("\n")) !== -1) {
      const line = sse.buffer.slice(0, index).trim();
      sse.buffer = sse.buffer.slice(index + 1);
      if (!line.startsWith("data:")) continue;
      sse.lastDataAt = Date.now();
      const piece = this._decodeSsePiece(line);
      if (!piece) continue;
      sse.text += piece;
      sse.chunks += 1;
      onPiece(piece);
    }
  }

  /** Text carried by one `data:` line, or "" when it is a keepalive/[DONE]/partial. */
  _decodeSsePiece(line) {
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") return "";
    // Partial JSON across chunk boundaries is rare with line framing; such a
    // piece carries no text, so it is skipped rather than failing the stream.
    return this._extractChunkText(this._parseJsonOrNull(payload));
  }

  /** JSON.parse that answers null instead of throwing on a partial chunk. */
  _parseJsonOrNull(text) {
    try {
      return JSON.parse(text);
    } catch (_error) {
      return null;
    }
  }

  getUserAgent() {
    try {
      // Try to get user agent from Electron if available
      if (typeof navigator !== "undefined" && navigator.userAgent) {
        return navigator.userAgent;
      }
      return `Node.js/${process.version} (${process.platform}; ${process.arch})`;
    } catch (error) {
      console.error("[LLM] user-agent lookup failed:", error);
      return "Unknown";
    }
  }

  analyzeError(error) {
    const errorMessage = error.message.toLowerCase();

    // Network connectivity errors
    if (
      errorMessage.includes("fetch failed") ||
      errorMessage.includes("network error") ||
      errorMessage.includes("enotfound") ||
      errorMessage.includes("econnrefused") ||
      errorMessage.includes("timeout")
    ) {
      return {
        type: "NETWORK_ERROR",
        isNetworkError: true,
        suggestedAction: "Check internet connection and firewall settings",
      };
    }

    // API key errors
    if (
      errorMessage.includes("unauthorized") ||
      errorMessage.includes("invalid api key") ||
      errorMessage.includes("api key not valid") ||
      errorMessage.includes("api key expired") ||
      errorMessage.includes("http 401") ||
      errorMessage.includes("http 403") ||
      errorMessage.includes("forbidden")
    ) {
      return {
        type: "AUTH_ERROR",
        isNetworkError: false,
        suggestedAction: "Verify Gemini API key configuration",
      };
    }

    // Rate limiting
    if (
      errorMessage.includes("quota") ||
      errorMessage.includes("rate limit") ||
      errorMessage.includes("too many requests")
    ) {
      return {
        type: "RATE_LIMIT_ERROR",
        isNetworkError: false,
        suggestedAction: "Wait before retrying or check API quota",
      };
    }

    // Timeout errors
    if (errorMessage.includes("request timeout") || errorMessage.includes("etimedout")) {
      return {
        type: "TIMEOUT_ERROR",
        isNetworkError: true,
        suggestedAction: "Check network latency or increase timeout",
      };
    }

    return {
      type: "UNKNOWN_ERROR",
      isNetworkError: false,
      suggestedAction: "Check logs for more details",
    };
  }

  async checkNetworkConnectivity() {
    const connectivityTests = [
      { host: "google.com", port: 443, name: "Google (HTTPS)" },
      { host: "generativelanguage.googleapis.com", port: 443, name: "Gemini API Endpoint" },
    ];

    const results = await Promise.allSettled(
      connectivityTests.map((test) => this.testNetworkConnection(test)),
    );

    return {
      timestamp: new Date().toISOString(),
      tests: results.map((result, index) => ({
        ...connectivityTests[index],
        success: result.status === "fulfilled" && result.value,
        error: result.status === "rejected" ? result.reason.message : null,
      })),
    };
  }

  async testNetworkConnection({ host, port, name: _name }) {
    return new Promise((resolve, reject) => {
      const socket = new net.Socket();

      const timeout = setTimeout(() => {
        socket.destroy();
        reject(new Error(`Connection timeout to ${host}:${port}`));
      }, 5000);

      socket.on("connect", () => {
        clearTimeout(timeout);
        socket.destroy();
        resolve(true);
      });

      socket.on("error", (error) => {
        clearTimeout(timeout);
        reject(new Error(`Connection failed to ${host}:${port}: ${error.message}`));
      });

      socket.connect(port, host);
    });
  }

  /**
   * Best available reason for a quota/rate-limit fallback. A stated wait beats
   * "try again shortly": Google reports when the quota window reopens, and a
   * per-key truth is more useful than a generic shrug.
   */
  _rateLimitReason(error) {
    if (error && QUOTA_DAILY_PATTERN.test(String(error.message || ""))) {
      return "Gemini daily free-tier limit reached for this model — add a key from another project, or wait for the quota reset.";
    }
    const retrySeconds = error ? Math.ceil(parseQuotaRetryDelayMs(error.message) / 1000) : 0;
    if (retrySeconds > 0) {
      return `Gemini quota exhausted — retry in ${retrySeconds}s, or add another key in Settings.`;
    }
    return "Gemini quota exhausted for this key — add another key in Settings, or retry later.";
  }

  generateFallbackResponse(text, activeSkill, error = null) {
    // Name the real failure class instead of blaming quota for everything:
    // a 503 outage or a dead network is not "rate limited", and the old
    // catch-all made every total failure look like an exhausted key.
    const analysis = error ? this.analyzeError(error) : null;
    const reason =
      {
        NETWORK_ERROR: "Network error. Check your connection.",
        AUTH_ERROR: "Gemini API key invalid. Update it in Settings.",
        RATE_LIMIT_ERROR: this._rateLimitReason(error),
      }[analysis?.type] || "Gemini is temporarily unavailable. Try again.";

    const fallbackResponses = {
      dsa: `${reason} or use Ctrl+Shift+S.`,
      "system-design": reason,
      programming: reason,
      default: reason,
    };

    const response = fallbackResponses[activeSkill] || fallbackResponses.default;

    return {
      response,
      metadata: {
        skill: activeSkill,
        processingTime: 0,
        requestId: this.requestCount,
        usedFallback: true,
      },
    };
  }

  generateIntelligentFallbackResponse(text, activeSkill) {
    // Simple heuristic to determine if message seems skill-related
    const skillKeywords = {
      dsa: [
        "algorithm",
        "data structure",
        "array",
        "tree",
        "graph",
        "sort",
        "search",
        "complexity",
        "big o",
      ],
      programming: ["code", "function", "variable", "class", "method", "bug", "debug", "syntax"],
      "system-design": [
        "scalability",
        "database",
        "architecture",
        "microservice",
        "load balancer",
        "cache",
      ],
      behavioral: ["interview", "experience", "situation", "leadership", "conflict", "team"],
      sales: ["customer", "deal", "negotiation", "price", "revenue", "prospect"],
      presentation: ["slide", "audience", "public speaking", "presentation", "nervous"],
      "data-science": [
        "data",
        "model",
        "machine learning",
        "statistics",
        "analytics",
        "python",
        "pandas",
      ],
      devops: ["deployment", "ci/cd", "docker", "kubernetes", "infrastructure", "monitoring"],
      negotiation: ["negotiate", "compromise", "agreement", "terms", "conflict resolution"],
    };

    const textLower = text.toLowerCase();
    const relevantKeywords = skillKeywords[activeSkill] || [];
    const hasRelevantKeywords = relevantKeywords.some((keyword) => textLower.includes(keyword));

    // Check for question indicators
    const questionIndicators = [
      "how",
      "what",
      "why",
      "when",
      "where",
      "can you",
      "could you",
      "should i",
      "?",
    ];
    const seemsLikeQuestion = questionIndicators.some((indicator) => textLower.includes(indicator));

    let response;
    if (hasRelevantKeywords || seemsLikeQuestion) {
      response = `I'm having trouble processing that right now, but it sounds like a ${activeSkill} question. Could you rephrase or ask more specifically about what you need help with?`;
    } else {
      response = `Yeah, I'm listening. Ask your question relevant to ${activeSkill}.`;
    }

    return {
      response,
      metadata: {
        skill: activeSkill,
        processingTime: 0,
        requestId: this.requestCount,
        usedFallback: true,
        isTranscriptionResponse: true,
      },
    };
  }

  /**
   * One connection probe. Never throws: the caller needs the health of every
   * leg of the chain, so failures come back as data (and a dead key is parked).
   */
  async _probeModel(modelName, generationConfig) {
    const startTime = Date.now();
    try {
      // Probe over the same transport the real requests use (raw HTTPS). The
      // SDK path can fail inside the packaged app even when answers stream
      // fine, which is exactly how the test came to report "no internet".
      const text = await this._withResponseBudget(
        this._executeAlternativeRequestForModel(
          {
            contents: [{ role: "user", parts: [{ text: 'Test connection. Please respond with "OK".' }] }],
            generationConfig,
          },
          modelName,
          config.getApiKeyForRequest("GEMINI"),
        ),
        modelName,
        config.get(LLM_PROBE_TIMEOUT_MS),
      );
      this._markModelHealthy(modelName);
      return {
        result: { model: modelName, ok: true, latencyMs: Date.now() - startTime },
        text: (text || "").trim(),
      };
    } catch (error) {
      // A dead key fails AUTH on every model — park it at the back so later
      // probes (and real requests) use a live one.
      const errorClass = this.analyzeError(error).type;
      if (errorClass === "AUTH_ERROR") {
        const fresh = config.rotateApiKey("GEMINI");
        if (fresh) this.client = buildClient(fresh);
        this._clientApiKey = fresh;
      }
      // A shipped build forwards no stdout, so the raw reason is kept on
      // stderr for whoever has to diagnose "the test says offline".
      console.error(
        "[LLM] probe " +
          modelName +
          " failed: " +
          (error?.message || error) +
          " (cause: " +
          ((error as any)?.cause?.message || "-") +
          ")",
      );
      const failure = this._recordProbeFailure(modelName, error);
      return {
        result: {
          model: modelName,
          ok: false,
          latencyMs: Date.now() - startTime,
          errorClass: failure.isStall ? "NO_RESPONSE" : errorClass,
        },
        error,
      };
    }
  }

  /**
   * Feed one failed probe into the same health memory real requests use, so a
   * test that finds a healthy leg makes the next answer use it.
   */
  _recordProbeFailure(modelName, error) {
    const failure = this._classifyFailure(error);
    if (failure.isStall || failure.isCapacity) {
      this._markModelUnhealthy(
        modelName,
        failure.isCapacity ? "overloaded (high demand)" : "no response",
        failure.isCapacity
          ? config.get(LLM_CAPACITY_COOLDOWN_MS)
          : config.get(LLM_MODEL_COOLDOWN_MS),
      );
    }
    return failure;
  }

  /**
   * Race a promise against the whole-response budget. The SDK's own call is
   * not cancellable, so this rejects the await and lets the ladder move on.
   */
  _withResponseBudget(promise, modelName, budgetMs = null) {
    const timeoutMs = budgetMs || config.get(LLM_RESPONSE_TIMEOUT_MS);
    let timer = null;
    const guard = new Promise((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            ladderError(
              "Gemini model " + modelName + " did not respond within " + timeoutMs / 1000 + "s",
              CODE_FIRST_TOKEN_TIMEOUT,
            ),
          ),
        timeoutMs,
      );
    });
    // The SDK call cannot be cancelled, so a late rejection is swallowed here
    // rather than surfacing as an unhandled rejection once the race is over.
    return Promise.race([promise, guard]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  async testConnection() {
    if (!this.isInitialized) {
      return { success: false, error: "Service not initialized" };
    }

    try {
      // First check network connectivity
      const networkCheck = await this.checkNetworkConnectivity();
      const generationConfig = this.getGenerationConfig({ temperature: 0, maxOutputTokens: 64 });

      // Probe every model so Settings can show which legs of the chain
      // are healthy, not just whether one survived — but start with the leg
      // health memory says should answer, so the common case returns fast.
      const modelResults = [];
      let lastError = null;
      let firstOk = null;

      for (const modelName of this._orderedModels()) {
        const probe = await this._probeModel(modelName, generationConfig);
        modelResults.push(probe.result);
        if (!probe.result.ok) {
          lastError = probe.error;
        } else if (!firstOk) {
          firstOk = { text: probe.text, latency: probe.result.latencyMs, model: modelName };
        }
      }

      if (firstOk) {
        return {
          success: true,
          response: firstOk.text,
          latency: firstOk.latency,
          model: firstOk.model,
          modelResults,
          networkConnectivity: networkCheck,
        };
      }

      // Every leg failed. Keep the per-leg results in the report — dropping
      // them is what made the UI claim the network was down whenever a model
      // was merely unresponsive.
      return {
        success: false,
        error: this._allModelsFailedMessage(modelResults),
        errorType: "NO_MODEL_ANSWERED",
        errorAnalysis: this.analyzeError(lastError),
        rawError: lastError?.message || String(lastError),
        modelResults,
        networkConnectivity: networkCheck,
      };
    } catch (error) {
      const errorAnalysis = this.analyzeError(error);

      // Map raw SDK errors to user-friendly messages. The wizard only
      // surfaces `error`, so any raw SDK error string would land in the
      // UI verbatim.
      const friendlyError = this._friendlyTestError(error, errorAnalysis);

      console.error("[LLM] connection test failed:", error?.message || error);
      return {
        success: false,
        error: friendlyError,
        errorType: errorAnalysis?.type || "UNKNOWN",
        errorAnalysis,
        rawError: error?.message || String(error),
        networkConnectivity: await this.checkNetworkConnectivity().catch((_error) => null),
      };
    }
  }

  /**
   * Message for "reachable, but no model served us". Naming the legs keeps
   * the report honest: the network is not the problem in that case.
   */
  _allModelsFailedMessage(modelResults) {
    const legs = (modelResults || [])
      .map((leg) => leg.model + " (" + (leg.errorClass || "failed") + ")")
      .join(", ");
    return (
      "No Gemini model answered" +
      (legs ? ": " + legs : "") +
      ". The API endpoint was reachable, so this is a model/quota problem rather than your connection."
    );
  }

  /**
   * Translate raw SDK / network errors into something a user can act on.
   */
  _friendlyTestError(error, analysis) {
    const type = analysis?.type;
    const raw = (error?.message || "").toLowerCase();

    if (type === "NETWORK_ERROR" || raw.includes("fetch failed") || raw.includes("enotfound")) {
      return "Cannot reach Google servers. Check your internet connection, firewall, or VPN settings.";
    }
    if (
      type === "AUTH_ERROR" ||
      raw.includes("api key") ||
      raw.includes("401") ||
      raw.includes("403")
    ) {
      return "Invalid API key or insufficient permissions. Double-check the key at aistudio.google.com/apikey.";
    }
    if (/perday|per\s+day/.test(raw)) {
      return "Daily free-tier quota reached for this model. Wait for the reset, or add a key from another project.";
    }
    if (type === RATE_LIMIT_ERROR || raw.includes("429") || raw.includes("quota")) {
      return "Rate limit or quota exceeded. Wait a moment or check your Google Cloud billing.";
    }
    if (type === "TIMEOUT_ERROR") {
      return "Request timed out. The Google API may be slow or unreachable right now.";
    }
    if (type === "MODEL_ERROR" || raw.includes("model") || raw.includes("404")) {
      return "The configured Gemini model is unavailable. Try a different model in Settings.";
    }
    if (raw.includes("503") || raw.includes("unavailable") || raw.includes(ERROR_HIGH_DEMAND)) {
      return "Gemini is experiencing high demand. Please wait a moment and try again.";
    }
    // Fall back to a stripped-down raw message (no SDK prefix noise)
    return (error?.message || "Connection failed").replace(
      /^\[(GoogleGenerativeAI|GoogleGenAI) Error\]:\s*/i,
      "",
    );
  }

  updateApiKey(newApiKey) {
    process.env.GEMINI_API_KEY = newApiKey;
    this.isInitialized = false;
    this.initializeClient();
  }

  getStats() {
    return {
      isInitialized: this.isInitialized,
      requestCount: this.requestCount,
      errorCount: this.errorCount,
      successRate:
        this.requestCount > 0
          ? ((this.requestCount - this.errorCount) / this.requestCount) * 100
          : 0,
      health: this.getModelHealth(),
      config: config.get("llm.gemini"),
    };
  }

  /**
   * Raw HTTPS fallback for when the SDK misbehaves: one hard attempt per model
   * (a hard error on the primary model aborts instead of burning fallbacks),
   * but the same capacity tolerance and key rotation as the other paths.
   */
  async executeAlternativeRequest(geminiRequest) {
    return this._runWithModelFallback(
      (modelName, apiKey) =>
        this._executeAlternativeRequestForModel(geminiRequest, modelName, apiKey),
      { hardAttempts: 1, giveUpOnPrimaryModel: true },
    );
  }

  async _executeAlternativeRequestForModel(geminiRequest, modelName, apiKey) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;

    const postData = JSON.stringify(geminiRequest);

    const agent = new https.Agent({ keepAlive: true, maxSockets: 1 });

    const options = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
        "Content-Length": Buffer.byteLength(postData),
        "User-Agent": this.getUserAgent(),
      },
      timeout: config.get(LLM_IDLE_TIMEOUT_MS),
      agent,
    };

    // First response (headers) must arrive quickly; the socket timeout alone
    // only covers the body, so without this a silent leg burns the full idle
    // budget before the ladder may fail over.
    const firstResponseMs = config.get(LLM_FIRST_TOKEN_TIMEOUT_MS);

    return new Promise((resolve, reject) => {
      const firstResponseTimer = setTimeout(() => {
        try {
          req.destroy();
        } catch (_error) {
          /* socket already gone */
        }
        reject(
          ladderError(
            "Gemini model " +
              modelName +
              " produced no first response within " +
              firstResponseMs / 1000 +
              "s",
            CODE_FIRST_TOKEN_TIMEOUT,
          ),
        );
      }, firstResponseMs);

      const req = https.request(url, options, (res) => {
        // Headers arrived: the leg is answering, so the opening deadline is
        // done and the body falls under the idle timeout below.
        clearTimeout(firstResponseTimer);
        req.on("timeout", () => {
          req.destroy();
          reject(
            ladderError(
              "Alternative request stalled: no data for " +
                config.get(LLM_IDLE_TIMEOUT_MS) / 1000 +
                "s",
              CODE_MODEL_STALL,
            ),
          );
        });
        let data = "";

        res.on("data", (chunk) => {
          data += chunk;
        });

        res.on("end", () => {
          try {
            if (res.statusCode !== 200) {
              reject(new Error(`HTTP ${res.statusCode}: ${data}`));
              return;
            }

            const response = JSON.parse(data);

            const { text } = this.extractTextFromCandidates(response);

            resolve(text.trim());
          } catch (parseError) {
            reject(new Error(`Failed to parse response: ${parseError.message}`));
          }
        });
      });

      req.on("error", (error) => {
        reject(new Error(`Alternative request failed: ${error.message}`));
      });

      req.on("timeout", () => {
        clearTimeout(firstResponseTimer);
        req.destroy();
        reject(ladderError("Alternative request timeout", CODE_MODEL_STALL));
      });

      req.write(postData);
      req.end();
    });
  }
}

export default new LLMService();
