// @ts-nocheck

const ERR_LLM_NOT_INITIALIZED = "ERR_LLM_NOT_INITIALIZED";
const LLM_GEMINI_ENABLE_FALLBACK = "llm.gemini.enableFallbackMethod";
const LLM_GEMINI_FALLBACK_ENABLED = "llm.gemini.fallbackEnabled";
const LLM_GEMINI_FALLBACK_MODELS = "llm.gemini.fallbackModels";
const LLM_IDLE_TIMEOUT_MS = "llm.gemini.idleTimeoutMs";
const ERROR_HIGH_DEMAND = "high demand";
const RATE_LIMIT_ERROR = "RATE_LIMIT_ERROR";
const API_RATE_LIMITED_MSG = "API rate limited. Try again shortly.";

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
  private model: string | null = null;
  private isInitialized = false;
  private requestCount = 0;
  private errorCount = 0;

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

  extractTextFromCandidates(response) {
    // New @google/genai SDK exposes response.text as a convenience getter.
    if (response && typeof response.text === "string" && response.text.trim().length > 0) {
      return {
        text: response.text.trim(),
        candidate: response.candidates?.[0] || null,
        finishReason: response.candidates?.[0]?.finishReason || null,
      };
    }

    const candidates = Array.isArray(response?.candidates)
      ? response.candidates
      : Array.isArray(response)
        ? response
        : [];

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
      let responseText;
      const preferAlternative = !!config.get(LLM_GEMINI_ENABLE_FALLBACK);
      try {
        if (preferAlternative) {
          responseText = await this.executeAlternativeRequest(request);
        } else {
          responseText = await this.executeRequest(request);
        }
      } catch (_error) {
        const secondaryFn = preferAlternative
          ? this.executeRequest.bind(this)
          : this.executeAlternativeRequest.bind(this);

        try {
          responseText = await secondaryFn(request);
        } catch (secondaryError) {
          throw secondaryError;
        }
      }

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

      const preferAlternative = !!config.get(LLM_GEMINI_ENABLE_FALLBACK);
      let response;
      try {
        if (preferAlternative) {
          response = await this.executeAlternativeRequest(geminiRequest);
        } else {
          response = await this.executeRequest(geminiRequest);
        }
      } catch (_error) {
        const secondaryFn = preferAlternative
          ? this.executeRequest.bind(this)
          : this.executeAlternativeRequest.bind(this);
        try {
          response = await secondaryFn(geminiRequest);
        } catch (secondaryError) {
          throw secondaryError;
        }
      }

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
    } catch (_error) {
      return this.processTextWithSkill(text, activeSkill, sessionMemory, programmingLanguage);
    }
  }

  async processTranscriptionWithIntelligentResponse(
    text,
    activeSkill,
    sessionMemory = [],
    programmingLanguage = null,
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

      const preferAlternative = !!config.get(LLM_GEMINI_ENABLE_FALLBACK);
      let response;
      try {
        if (preferAlternative) {
          response = await this.executeAlternativeRequest(geminiRequest);
        } else {
          response = await this.executeRequest(geminiRequest);
        }
      } catch (_error) {
        const secondaryFn = preferAlternative
          ? this.executeRequest.bind(this)
          : this.executeAlternativeRequest.bind(this);
        try {
          response = await secondaryFn(geminiRequest);
        } catch (secondaryError) {
          throw secondaryError;
        }
      }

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
      try {
        return await this.processTranscriptionWithIntelligentResponse(
          text,
          activeSkill,
          sessionMemory,
          programmingLanguage,
        );
      } catch (_envelopeError) {
        // fall through to the static fallback below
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

      // Replace all triple-backtick fences' language token with the selected tag
      const replacedBackticks = text.replace(/```([^\n]*)\n/g, (match, info) => {
        const current = (info || "").trim();
        // If already the desired fenceTag as the first token, keep as is
        if (current.split(/\s+/)[0].toLowerCase() === fenceTag) return match;
        return "```" + fenceTag + "\n";
      });

      // Optionally normalize tildes fences to backticks with correct tag
      return replacedBackticks.replace(/~~~([^\n]*)\n/g, () => "```" + fenceTag + "\n");
    } catch (_error) {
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

  /* eslint-disable sonarjs/cognitive-complexity */
  async executeRequest(geminiRequest) {
    const maxRetries = config.get("llm.gemini.maxRetries");
    // A 503 is momentary serving-plane capacity loss, not a quota or key
    // problem — retrying the SAME model after a short wait usually wins.
    const unavailableRetries = 3;
    let apiKey = config.getApiKeyForRequest("GEMINI");
    const primaryModel = this.model;
    const fallbackModels = config.get(LLM_GEMINI_FALLBACK_MODELS) || [];
    const modelsToTry = [primaryModel, ...fallbackModels];

    let lastError = null;

    for (const modelName of modelsToTry) {
      for (let attempt = 1; attempt <= Math.max(maxRetries, unavailableRetries); attempt++) {
        try {
          const stallMs = config.get(LLM_IDLE_TIMEOUT_MS) * 3;
          const stallGuard = new Promise((_, reject) =>
            setTimeout(
              () =>
                reject(new Error("SDK request stalled: no completion for " + stallMs / 1000 + "s")),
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

          const { text, finishReason } = this.extractTextFromCandidates(result);

          if (finishReason === "MAX_TOKENS") {
          }

          return text;
        } catch (error) {
          const errorInfo = this.analyzeError(error);
          lastError = error;

          // Enhanced error logging for fetch failures
          if (errorInfo.type === "NETWORK_ERROR") {
          }

          // For model-unavailable / overloaded / rate-limit errors, move to
          // the next fallback model immediately instead of burning all retries.
          const isModelUnavailable =
            errorInfo.type === RATE_LIMIT_ERROR ||
            error.message.includes("503") ||
            error.message.includes("UNAVAILABLE") ||
            error.message.includes(ERROR_HIGH_DEMAND);

          // A dead key fails AUTH on every model — park it at the back and
          // retry this attempt on the fresh key immediately.
          if (errorInfo.type === "AUTH_ERROR") {
            const fresh = config.rotateApiKey("GEMINI");
            if (fresh) {
              this.client = buildClient(fresh);
              apiKey = fresh;
            }
            if (attempt < Math.max(maxRetries, unavailableRetries)) {
              continue;
            }
          }

          // Rate limit means THIS key is exhausted (for now): rotate to the
          // next one and rebuild the SDK client so every later attempt in
          // this request — and every future request — uses the fresh key.
          const isUnavailable =
            error.message.includes("503") ||
            error.message.includes("UNAVAILABLE") ||
            error.message.includes(ERROR_HIGH_DEMAND);

          // Same-model retry with backoff while capacity blips last.
          if (isUnavailable && attempt < unavailableRetries) {
            await delay(2000 * attempt);
            continue;
          }

          if (
            errorInfo.type === RATE_LIMIT_ERROR ||
            error.message.includes("429") ||
            error.message.includes("RESOURCE_EXHAUSTED")
          ) {
            apiKey = config.rotateApiKey("GEMINI") || apiKey;
            this.client = buildClient(apiKey);
          }

          if (isModelUnavailable && modelName !== modelsToTry[modelsToTry.length - 1]) {
            break; // exit retry loop for this model and try next model
          }

          if (attempt === maxRetries) {
            break; // exit retry loop for this model and try next model
          }

          // Use exponential backoff with jitter for network errors
          const baseDelay = errorInfo.isNetworkError ? 2500 : 1500;
          const retryMs = baseDelay * attempt + Math.random() * 1000;

          await delay(retryMs);
        }
      }
    }

    const finalErrorInfo = this.analyzeError(lastError);
    const finalError = new Error(
      `Gemini API failed after trying ${modelsToTry.join(", ")}: ${lastError?.message}`,
    );
    finalError.errorAnalysis = finalErrorInfo;
    finalError.originalError = lastError;
    throw finalError;
  }
  /* eslint-enable sonarjs/cognitive-complexity */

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
    } catch (_error) {
      // Non-streaming path returns the same shape; the caller renders it as a
      // single final response.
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
   * Run a streaming Gemini request with the same model-fallback + retry policy
   * as executeRequest. Accumulates and returns the full text; invokes onDelta
   * for each chunk.
   */
  /* eslint-disable sonarjs/cognitive-complexity */
  async executeStreamingRequest(geminiRequest, onDelta) {
    const maxRetries = config.get("llm.gemini.maxRetries");
    // Same rationale as executeRequest: 503s are momentary capacity
    // loss on the serving plane; a short same-model wait usually wins.
    const unavailableRetries = 3;
    let apiKey = config.getApiKeyForRequest("GEMINI");
    const primaryModel = this.model;
    const fallbackModels = config.get(LLM_GEMINI_FALLBACK_MODELS) || [];
    const modelsToTry = [primaryModel, ...fallbackModels];

    let lastError = null;

    for (const modelName of modelsToTry) {
      for (let attempt = 1; attempt <= Math.max(maxRetries, unavailableRetries); attempt++) {
        try {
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
        } catch (error) {
          const errorInfo = this.analyzeError(error);
          lastError = error;

          const isModelUnavailable =
            errorInfo.type === RATE_LIMIT_ERROR ||
            error.message.includes("503") ||
            error.message.includes("UNAVAILABLE") ||
            error.message.includes(ERROR_HIGH_DEMAND);
          // Same-model retry with backoff while the capacity blip lasts.
          if (isModelUnavailable && attempt < unavailableRetries) {
            await delay(2000 * attempt);
            continue;
          }

          // A dead key fails AUTH on every model — park it at the back and
          // retry this attempt on the fresh key immediately.
          if (errorInfo.type === "AUTH_ERROR") {
            const fresh = config.rotateApiKey("GEMINI");
            if (fresh) {
              this.client = buildClient(fresh);
              apiKey = fresh;
            }
            if (attempt < Math.max(maxRetries, unavailableRetries)) {
              continue;
            }
          }

          if (isModelUnavailable && modelName !== modelsToTry.at(-1)) {
            // Rotate API key on rate limit before trying next model
            if (error.message.includes("429") || error.message.includes("RESOURCE_EXHAUSTED")) {
              apiKey = config.rotateApiKey("GEMINI") || apiKey;
            }
            break; // try next fallback model
          }

          // The last model rate-limited too: persist the rotation so the
          // next request starts on the fresh key instead of the exhausted one.
          if (
            isModelUnavailable &&
            modelName === modelsToTry.at(-1) &&
            (error.message.includes("429") || error.message.includes("RESOURCE_EXHAUSTED"))
          ) {
            config.rotateApiKey("GEMINI");
          }

          if (attempt === maxRetries) {
            break;
          }

          const baseDelay = errorInfo.isNetworkError ? 2500 : 1500;
          const retryMs = baseDelay * attempt + Math.random() * 1000;
          await delay(retryMs);
        }
      }
    }

    throw lastError || new Error("Gemini streaming request failed");
  }
  /* eslint-enable sonarjs/cognitive-complexity */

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

    return new Promise((resolve, reject) => {
      const req = https.request(url, options, (res) => {
        if (res.statusCode !== 200) {
          let errBody = "";
          res.on("data", (c) => {
            errBody += c;
          });
          res.on("end", () => reject(new Error(`HTTP ${res.statusCode}: ${errBody}`)));
          return;
        }

        let fullText = "";
        let buffer = "";

        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          buffer += chunk;
          let idx;
          while ((idx = buffer.indexOf("\n")) !== -1) {
            const line = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 1);
            if (!line.startsWith("data:")) {
              continue;
            }
            const payload = line.slice(5).trim();
            if (!payload || payload === "[DONE]") {
              continue;
            }
            try {
              const json = JSON.parse(payload);
              const piece = this._extractChunkText(json);
              if (piece) {
                fullText += piece;
                if (typeof onDelta === "function") {
                  onDelta(piece);
                }
              }
            } catch (_error) {
              // Partial JSON across chunk boundaries is rare with line framing;
              // skip anything that doesn't parse cleanly.
            }
          }
        });

        res.on("end", () => {
          resolve(fullText.trim());
        });
        res.on("error", (error) => {
          reject(new Error(`Streaming response error: ${error.message}`));
        });
      });

      req.on("error", (error) => {
        reject(new Error(`Streaming request failed: ${error.message}`));
      });
      req.on("timeout", () => {
        req.destroy();
        reject(
          new Error(
            "Streaming stalled: no data from Gemini for " +
              config.get(LLM_IDLE_TIMEOUT_MS) / 1000 +
              "s",
          ),
        );
      });

      req.write(postData);
      req.end();
    });
  }

  getUserAgent() {
    try {
      // Try to get user agent from Electron if available
      if (typeof navigator !== "undefined" && navigator.userAgent) {
        return navigator.userAgent;
      }
      return `Node.js/${process.version} (${process.platform}; ${process.arch})`;
    } catch (_error) {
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

  generateFallbackResponse(text, activeSkill, error = null) {
    // Name the real failure class instead of blaming quota for everything:
    // a 503 outage or a dead network is not "rate limited", and the old
    // catch-all made every total failure look like an exhausted key.
    const analysis = error ? this.analyzeError(error) : null;
    const reason =
      {
        NETWORK_ERROR: "Network error. Check your connection.",
        AUTH_ERROR: "Gemini API key invalid. Update it in Settings.",
        RATE_LIMIT_ERROR: API_RATE_LIMITED_MSG,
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

  async testConnection() {
    if (!this.isInitialized) {
      return { success: false, error: "Service not initialized" };
    }

    try {
      // First check network connectivity
      const networkCheck = await this.checkNetworkConnectivity();
      const hasNetworkIssues = networkCheck.tests.some((test) => !test.success);

      if (hasNetworkIssues) {
      }

      const generationConfig = this.getGenerationConfig({ temperature: 0, maxOutputTokens: 64 });
      const fallbackModels = config.get(LLM_GEMINI_FALLBACK_MODELS) || [];
      const modelsToTry = [this.model, ...fallbackModels];

      // Probe every model so Settings can show which legs of the chain
      // are healthy, not just whether one survived.
      const modelResults = [];
      let lastError = null;
      let firstOk = null;

      for (const modelName of modelsToTry) {
        const startTime = Date.now();
        try {
          const result = await this.client.models.generateContent({
            model: modelName,
            contents: 'Test connection. Please respond with "OK".',
            config: generationConfig,
          });
          const { text } = this.extractTextFromCandidates(result);
          modelResults.push({ model: modelName, ok: true, latencyMs: Date.now() - startTime });
          if (!firstOk) firstOk = { text, latency: Date.now() - startTime, model: modelName };
        } catch (error) {
          lastError = error;
          modelResults.push({
            model: modelName,
            ok: false,
            latencyMs: Date.now() - startTime,
            errorClass: this.analyzeError(error).type,
          });
          // A dead key fails AUTH on every model — park it at the back so
          // later probes (and real requests) use a live one.
          if (this.analyzeError(error).type === "AUTH_ERROR") {
            const fresh = config.rotateApiKey("GEMINI");
            if (fresh) this.client = buildClient(fresh);
          }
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

      throw lastError || new Error("Connection test failed on all models");
    } catch (error) {
      const errorAnalysis = this.analyzeError(error);

      // Map raw SDK errors to user-friendly messages. The wizard only
      // surfaces `error`, so any raw SDK error string would land in the
      // UI verbatim.
      const friendlyError = this._friendlyTestError(error, errorAnalysis);

      return {
        success: false,
        error: friendlyError,
        errorType: errorAnalysis?.type || "UNKNOWN",
        errorAnalysis,
        networkConnectivity: await this.checkNetworkConnectivity().catch((_error) => null),
      };
    }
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
      config: config.get("llm.gemini"),
    };
  }

  async executeAlternativeRequest(geminiRequest) {
    let apiKey = config.getApiKeyForRequest("GEMINI");
    const primaryModel = config.get("llm.gemini.model");
    const fallbackModels = config.get(LLM_GEMINI_FALLBACK_MODELS) || [];
    const modelsToTry = [primaryModel, ...fallbackModels];
    let lastError = null;

    for (const modelName of modelsToTry) {
      try {
        return this._executeAlternativeRequestForModel(geminiRequest, modelName, apiKey);
      } catch (error) {
        lastError = error;

        const isModelUnavailable =
          error.message.includes("429") ||
          error.message.includes("RESOURCE_EXHAUSTED") ||
          error.message.includes("503") ||
          error.message.includes("UNAVAILABLE") ||
          error.message.includes(ERROR_HIGH_DEMAND);

        // A dead key fails AUTH on every model — park it at the back so
        // later models probe on a live one.
        if (this.analyzeError(error).type === "AUTH_ERROR") {
          apiKey = config.rotateApiKey("GEMINI") || apiKey;
        }

        if (error.message.includes("429") || error.message.includes("RESOURCE_EXHAUSTED")) {
          apiKey = config.rotateApiKey("GEMINI") || apiKey;
        }

        if (!isModelUnavailable && modelName === primaryModel) {
          break;
        }
      }
    }

    throw lastError || new Error("Alternative HTTPS request failed for all models");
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

    return new Promise((resolve, reject) => {
      const req = https.request(url, options, (res) => {
        req.on("timeout", () => {
          req.destroy();
          reject(
            new Error(
              "Alternative request stalled: no data for " +
                config.get(LLM_IDLE_TIMEOUT_MS) / 1000 +
                "s",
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

            const { text, finishReason } = this.extractTextFromCandidates(response);

            if (finishReason === "MAX_TOKENS") {
            }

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
        req.destroy();
        reject(new Error("Alternative request timeout"));
      });

      req.write(postData);
      req.end();
    });
  }
}

export default new LLMService();
