// @ts-nocheck

const ERR_LLM_NOT_INITIALIZED = 'ERR_LLM_NOT_INITIALIZED';
const LLM_GEMINI_ENABLE_FALLBACK = 'llm.gemini.enableFallbackMethod';
const LLM_GEMINI_TIMEOUT = 'llm.gemini.timeout';
const LLM_GEMINI_FALLBACK_ENABLED = 'llm.gemini.fallbackEnabled';
const LLM_GEMINI_FALLBACK_MODELS = 'llm.gemini.fallbackModels';
const ERROR_HIGH_DEMAND = 'high demand';
const RATE_LIMIT_ERROR = 'RATE_LIMIT_ERROR';
const API_RATE_LIMITED_MSG = 'API rate limited. Try again shortly.';

import { GoogleGenAI } from '@google/genai';
import https from 'node:https';
import * as config from '../core/config';
import { getProgrammingLanguageMeta, promptLoader } from '../main/prompt-loader';
import sessionManager from '../main/session-manager';

function createLLMService(options: any = {}) {
  let client = null;
  let model = null;
  let isInitialized = false;
  function initializeClient() {
  const apiKey = config.getApiKey('GEMINI');
  
  if (!apiKey || apiKey === 'your-api-key-here') {
    return;
  }
  
  try {
    client = new GoogleGenAI({ apiKey });
    model = config.get('llm.gemini.model');
    isInitialized = true;
  
  } catch (error) {
    isInitialized = false;
    console.error('Failed to initialize LLM client:', error);
  }
    }

  function getGenerationConfig(overrides = {}) {

  function applyGenerationDefaults(request, overrides = {}) {

  function extractTextFromCandidates(response) {
  // New @google/genai SDK exposes response.text as a convenience getter.
  if (response && typeof response.text === 'string' && response.text.trim().length > 0) {
    return {
      text: response.text.trim(),
      candidate: response.candidates?.[0] || null,
      finishReason: response.candidates?.[0]?.finishReason || null
    };
  }
  
  const candidates = Array.isArray(response?.candidates)
    ? response.candidates
    : Array.isArray(response)
      ? response
      : [];
  
  if (!candidates.length) {
    throw new Error('No candidates in Gemini response');
  }
  
  const candidateWithText = candidates.find(candidate => {
    const parts = candidate?.content?.parts;
    return Array.isArray(parts) && parts.some(part => typeof part.text === 'string' && part.text.trim().length > 0);
  });
  
  if (!candidateWithText) {
    const finishReasons = candidates.map(c => c.finishReason || 'unknown').join(', ');
    throw new Error(`No text parts in candidates. Finish reasons: ${finishReasons}`);
  }
  
  const textParts = candidateWithText.content.parts
    .filter(part => typeof part.text === 'string' && part.text.trim().length > 0)
    .map(part => part.text.trim());
  
  if (!textParts.length) {
    throw new Error(`Candidate parts missing text after filtering: ${JSON.stringify(candidateWithText)}`);
  }
  
  const text = textParts.join('\n');
  
  return {
    text,
    candidate: candidateWithText,
    finishReason: candidateWithText.finishReason || null
  };
    }

  function formatImageInstruction(activeSkill, programmingLanguage) {
  const langNote = programmingLanguage ? ` Respond in ${programmingLanguage}.` : '';
  return 'Solve  Give ONLY the function. No explanation. No approach comments. Just code + Time/Space complexity.' + langNote;
    }

  function enforceProgrammingLanguage(text, programmingLanguage) {
  try {
    if (!text || !programmingLanguage) return text;
    const languageMeta = getProgrammingLanguageMeta(programmingLanguage);
    const fenceTag = languageMeta.fenceTag || 'text';
  
    // Replace all triple-backtick fences' language token with the selected tag
    const replacedBackticks = text.replace(/```([^\n]*)\n/g, (match, info) => {
      const current = (info || '').trim();
      // If already the desired fenceTag as the first token, keep as is
      if (current.split(/\s+/)[0].toLowerCase() === fenceTag) return match;
      return '```' + fenceTag + '\n';
    });
  
    // Optionally normalize tildes fences to backticks with correct tag
    return replacedBackticks.replace(/~~~([^\n]*)\n/g, () => '```' + fenceTag + '\n');
  } catch (error) {
    return text;
  }
    }

  function getIntelligentTranscriptionPrompt(activeSkill, programmingLanguage) {
  const isCapture = activeSkill === 'capture';
  const langLine = programmingLanguage
    ? "All code in " + getProgrammingLanguageMeta(programmingLanguage).label + "."
    : "";
  const builtInRule = isCapture
    ? "USE built-in functions (split, reverse, sort, map, filter)."
    : "NO built-in functions. Write with loops. For Go use []byte not []rune.";
  return [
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
    "- Trace code with a test input — does it produce correct output?",
    "- Check edge cases: empty input, single element, duplicates.",
    "- If any check fails, fix and re-validate.",
    langLine,
    "No preamble. Just the output.",
  ].filter(Boolean).join(String.fromCharCode(10));
    }

  function formatUserMessage(text, activeSkill) {
  return `Context: ${activeSkill.toUpperCase()} analysis request\n\nText to analyze:\n${text}`;
    }

  function _extractChunkText(chunk) {
  try {
    const t = chunk && chunk.text;
    if (typeof t === 'string') {
      return t;
    }
  } catch (error) {
    // `.text` getter can throw on non-text parts; fall through to manual read.
  }
  try {
    const parts = (chunk && chunk.candidates && chunk.candidates[0] &&
      chunk.candidates[0].content && chunk.candidates[0].content.parts) || [];
    return parts.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('');
  } catch (error) {
    return '';
  }
    }

  function getUserAgent() {
  try {
    // Try to get user agent from Electron if available
    if (typeof navigator !== 'undefined' && navigator.userAgent) {
      return navigator.userAgent;
    }
    return `Node.js/${process.version} (${process.platform}; ${process.arch})`;
  } catch {
    return 'Unknown';
  }
    }

  function analyzeError(error) {
  const errorMessage = error.message.toLowerCase();
  
  // Network connectivity errors
  if (errorMessage.includes('fetch failed') ||
    errorMessage.includes('network error') ||
    errorMessage.includes('enotfound') ||
    errorMessage.includes('econnrefused') ||
    errorMessage.includes('timeout')) {
    return {
      type: 'NETWORK_ERROR',
      isNetworkError: true,
      suggestedAction: 'Check internet connection and firewall settings'
    };
  }
  
  // API key errors
  if (errorMessage.includes('unauthorized') ||
    errorMessage.includes('invalid api key') ||
    errorMessage.includes('forbidden')) {
    return {
      type: 'AUTH_ERROR',
      isNetworkError: false,
      suggestedAction: 'Verify Gemini API key configuration'
    };
  }
  
  // Rate limiting
  if (errorMessage.includes('quota') ||
    errorMessage.includes('rate limit') ||
    errorMessage.includes('too many requests')) {
    return {
      type: 'RATE_LIMIT_ERROR',
      isNetworkError: false,
      suggestedAction: 'Wait before retrying or check API quota'
    };
  }
  
  // Timeout errors
  if (errorMessage.includes('request timeout') || errorMessage.includes('etimedout')) {
    return {
      type: 'TIMEOUT_ERROR',
      isNetworkError: true,
      suggestedAction: 'Check network latency or increase timeout'
    };
  }
  
  return {
    type: 'UNKNOWN_ERROR',
    isNetworkError: false,
    suggestedAction: 'Check logs for more details'
  };
    }

  function generateFallbackResponse(text, activeSkill) {
  
  const fallbackResponses = {
    'dsa': `${API_RATE_LIMITED_MSG} or use Ctrl+Shift+S.`,
    'system-design': API_RATE_LIMITED_MSG,
    'programming': API_RATE_LIMITED_MSG,
    'default': API_RATE_LIMITED_MSG
  };
  
  const response = fallbackResponses[activeSkill] || fallbackResponses.default;
  
  return {
    response,
    metadata: {
      skill: activeSkill,
      processingTime: 0,
      requestId: requestCount,
      usedFallback: true
    }
  };
    }

  function generateIntelligentFallbackResponse(text, activeSkill) {
  
  // Simple heuristic to determine if message seems skill-related
  const skillKeywords = {
    'dsa': ['algorithm', 'data structure', 'array', 'tree', 'graph', 'sort', 'search', 'complexity', 'big o'],
    'programming': ['code', 'function', 'variable', 'class', 'method', 'bug', 'debug', 'syntax'],
    'system-design': ['scalability', 'database', 'architecture', 'microservice', 'load balancer', 'cache'],
    'behavioral': ['interview', 'experience', 'situation', 'leadership', 'conflict', 'team'],
    'sales': ['customer', 'deal', 'negotiation', 'price', 'revenue', 'prospect'],
    'presentation': ['slide', 'audience', 'public speaking', 'presentation', 'nervous'],
    'data-science': ['data', 'model', 'machine learning', 'statistics', 'analytics', 'python', 'pandas'],
    'devops': ['deployment', 'ci/cd', 'docker', 'kubernetes', 'infrastructure', 'monitoring'],
    'negotiation': ['negotiate', 'compromise', 'agreement', 'terms', 'conflict resolution']
  };
  
  const textLower = text.toLowerCase();
  const relevantKeywords = skillKeywords[activeSkill] || [];
  const hasRelevantKeywords = relevantKeywords.some(keyword => textLower.includes(keyword));
  
  // Check for question indicators
  const questionIndicators = ['how', 'what', 'why', 'when', 'where', 'can you', 'could you', 'should i', '?'];
  const seemsLikeQuestion = questionIndicators.some(indicator => textLower.includes(indicator));
  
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
      requestId: requestCount,
      usedFallback: true,
      isTranscriptionResponse: true
    }
  };
    }

  function _friendlyTestError(error, analysis) {
  const type = analysis?.type;
  const raw = (error?.message || '').toLowerCase();
  
  if (type === 'NETWORK_ERROR' || raw.includes('fetch failed') || raw.includes('enotfound')) {
    return 'Cannot reach Google servers. Check your internet connection, firewall, or VPN settings.';
  }
  if (type === 'AUTH_ERROR' || raw.includes('api key') || raw.includes('401') || raw.includes('403')) {
    return 'Invalid API key or insufficient permissions. Double-check the key at aistudio.google.com/apikey.';
  }
  if (type === RATE_LIMIT_ERROR || raw.includes('429') || raw.includes('quota')) {
    return 'Rate limit or quota exceeded. Wait a moment or check your Google Cloud billing.';
  }
  if (type === 'TIMEOUT_ERROR') {
    return 'Request timed out. The Google API may be slow or unreachable right now.';
  }
  if (type === 'MODEL_ERROR' || raw.includes('model') || raw.includes('404')) {
    return 'The configured Gemini model is unavailable. Try a different model in Settings.';
  }
  if (raw.includes('503') || raw.includes('unavailable') || raw.includes(ERROR_HIGH_DEMAND)) {
    return 'Gemini is experiencing high demand. Please wait a moment and try again.';
  }
  // Fall back to a stripped-down raw message (no SDK prefix noise)
  return (error?.message || 'Connection failed').replace(/^\[(GoogleGenerativeAI|GoogleGenAI) Error\]:\s*/i, '');
    }

  function getStats() {
  return {
    isInitialized: isInitialized,
    requestCount: requestCount,
    errorCount: errorCount,
    successRate: requestCount > 0 ? ((requestCount - errorCount) / requestCount) * 100 : 0,
    config: config.get('llm.gemini')
  };
    }

  function delay(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
    }

  function updateApiKey(newApiKey) {
  process.env.GEMINI_API_KEY = newApiKey;
  isInitialized = false;
  initializeClient();
  
    }

  function buildIntelligentTranscriptionRequestWithHistory(text, activeSkill, conversationHistory, skillContext, programmingLanguage) {
  const request = {
    contents: []
  };
  
  applyGenerationDefaults(request);
  
  // For chat/transcription messages, DO NOT include the full skill prompt; use only the intelligent filter prompt
  const intelligentPrompt = getIntelligentTranscriptionPrompt(activeSkill, programmingLanguage);
  request.systemInstruction = { parts: [{ text: intelligentPrompt }] };
  
  // Add recent conversation history (excluding system messages) with validation
  const conversationContents = conversationHistory
    .filter(event => {
      // Filter out system messages and ensure content exists and is valid
      return event.role !== 'system' &&
        event.content &&
        typeof event.content === 'string' &&
        event.content.trim().length > 0;
    })
    .slice(-8) // Keep last 8 exchanges for context
    .map(event => {
      const content = event.content.trim();
      if (!content) {
        return null;
      }
      return {
        role: event.role === 'model' ? 'model' : 'user',
        parts: [{ text: content }]
      };
    })
    .filter(content => content !== null); // Remove any null entries
  
  // Add the conversation history
  request.contents.push(...conversationContents);
  
  // Validate and add the current transcription
  const cleanText = text && typeof text === 'string' ? text.trim() : '';
  if (!cleanText) {
    throw new Error('Empty or invalid transcription text provided');
  }
  
  request.contents.push({
    role: 'user',
    parts: [{ text: cleanText }]
  });
  
  // Ensure we have at least one content item
  if (request.contents.length === 0) {
    throw new Error('No valid content to send to Gemini API');
  }
  
  
  return request;
    }

  function buildGeminiRequestWithHistory(text, activeSkill, conversationHistory, skillContext, _programmingLanguage) {
  const request = {
    contents: []
  };
  
  applyGenerationDefaults(request);
  
  // Use the skill prompt from context (which may already include programming language)
  if (skillContext.skillPrompt) {
    request.systemInstruction = {
      parts: [{ text: skillContext.skillPrompt }]
    };
  
  }
  
  // Add conversation history (excluding system messages) with validation
  const conversationContents = conversationHistory
    .filter(event => {
      return event.role !== 'system' &&
        event.content &&
        typeof event.content === 'string' &&
        event.content.trim().length > 0;
    })
    .map(event => {
      const content = event.content.trim();
      return {
        role: event.role === 'model' ? 'model' : 'user',
        parts: [{ text: content }]
      };
    });
  
  // Add the conversation history
  request.contents.push(...conversationContents);
  
  // Format and validate the current user input
  const formattedMessage = formatUserMessage(text, activeSkill);
  if (!formattedMessage || formattedMessage.trim().length === 0) {
    throw new Error('Failed to format user message or message is empty');
  }
  
  // Add the current user input
  request.contents.push({
    role: 'user',
    parts: [{ text: formattedMessage }]
  });
  
  
  return request;
    }

  function _streamRequestForModel(geminiRequest, modelName, apiKey, onDelta) {
  const timeout = config.get(LLM_GEMINI_TIMEOUT);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:streamGenerateContent?alt=sse`;
  const postData = JSON.stringify(geminiRequest);
  const agent = new https.Agent({ keepAlive: true, maxSockets: 1 });
  
  const options = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
      'Content-Length': Buffer.byteLength(postData),
      'User-Agent': getUserAgent()
    },
    timeout,
    agent
  };
  
  return new Promise((resolve, reject) => {
    const req = https.request(url, options, (res) => {
      if (res.statusCode !== 200) {
        let errBody = '';
        res.on('data', (c) => { errBody += c; });
        res.on('end', () => reject(new Error(`HTTP ${res.statusCode}: ${errBody}`)));
        return;
      }
  
      let fullText = '';
      let buffer = '';
  
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buffer += chunk;
        let idx;
        while ((idx = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (!line.startsWith('data:')) {
            continue;
          }
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') {
            continue;
          }
          try {
            const json = JSON.parse(payload);
            const piece = _extractChunkText(json);
            if (piece) {
              fullText += piece;
              if (typeof onDelta === 'function') {
                onDelta(piece);
              }
            }
          } catch (error) {
            // Partial JSON across chunk boundaries is rare with line framing;
            // skip anything that doesn't parse cleanly.
          }
        }
      });
  
      res.on('end', () => resolve(fullText.trim()));
      res.on('error', (error) => reject(new Error(`Streaming response error: ${error.message}`)));
    });
  
    req.on('error', (error) => reject(new Error(`Streaming request failed: ${error.message}`)));
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Streaming request timeout'));
    });
  
    req.write(postData);
    req.end();
  });
    }

  function buildIntelligentTranscriptionRequest(text, activeSkill, sessionMemory, programmingLanguage) {
  // Validate input text first
  const cleanText = text && typeof text === 'string' ? text.trim() : '';
  if (!cleanText) {
    throw new Error('Empty or invalid transcription text provided to buildIntelligentTranscriptionRequest');
  }
  
  // Check if we have the new conversation history format
  
  if (sessionManager && typeof sessionManager.getConversationHistory === 'function') {
    const conversationHistory = sessionManager.getConversationHistory(10);
    const skillContext = sessionManager.getSkillContext(activeSkill, programmingLanguage);
    return buildIntelligentTranscriptionRequestWithHistory(cleanText, activeSkill, conversationHistory, skillContext, programmingLanguage);
  }
  
  // Fallback to basic intelligent request
  const request = {
    contents: []
  };
  
  applyGenerationDefaults(request);
  
  // Add intelligent filtering system instruction
  const intelligentPrompt = getIntelligentTranscriptionPrompt(activeSkill, programmingLanguage);
  if (!intelligentPrompt) {
    throw new Error('Failed to generate intelligent transcription prompt');
  }
  
  request.systemInstruction = {
    parts: [{ text: intelligentPrompt }]
  };
  
  request.contents.push({
    role: 'user',
    parts: [{ text: cleanText }]
  });
  
  
  return request;
    }

  function buildGeminiRequest(text, activeSkill, sessionMemory, programmingLanguage) {
  // Check if we have the new conversation history format
  
  if (sessionManager && typeof sessionManager.getConversationHistory === 'function') {
    const conversationHistory = sessionManager.getConversationHistory(15);
    const skillContext = sessionManager.getSkillContext(activeSkill, programmingLanguage);
    return buildGeminiRequestWithHistory(text, activeSkill, conversationHistory, skillContext, programmingLanguage);
  }
  
  // Fallback to old method for compatibility - now with programming language support
  const requestComponents = promptLoader.getRequestComponents(
    activeSkill,
    text,
    sessionMemory,
    programmingLanguage
  );
  
  const request = {
    contents: []
  };
  
  applyGenerationDefaults(request);
  
  // Use the skill prompt that already has programming language injected
  if (requestComponents.shouldUseModelMemory && requestComponents.skillPrompt) {
    (request as any).systemInstruction = {
      parts: [{ text: requestComponents.skillPrompt }]
    };
  
  }
  
  request.contents.push({
    role: 'user',
    parts: [{ text: formatUserMessage(text, activeSkill) }]
  });
  
  return request;
    }

  const defaults = config.get('llm.gemini.generation') || {};
  const fallback = {
    temperature: 0.7,
    topK: 40,
    topP: 0.95,
    maxOutputTokens: 4096
  };
  
  const merged = { ...fallback, ...defaults, ...overrides };
  return Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined && value !== null)
  );
    }

  request.generationConfig = getGenerationConfig({ ...(request.generationConfig || {}), ...overrides });
  return request;
    }


  async function processImageWithSkill(imageBuffer, mimeType, activeSkill, _sessionMemory = [], programmingLanguage = null) {
  if (!isInitialized) {
    throw new Error(ERR_LLM_NOT_INITIALIZED);
  }
  
  if (!imageBuffer || !Buffer.isBuffer(imageBuffer)) {
    throw new Error('Invalid image buffer provided to processImageWithSkill');
  }
  
  const startTime = Date.now();
  requestCount++;
  
  try {
    // Build system instruction using the skill prompt (with optional language injection)
    const skillPrompt = promptLoader.getSkillPrompt(activeSkill, programmingLanguage) || '';
  
    // Build request with text + image parts
    const base64 = imageBuffer.toString('base64');
  
    const request = {
      contents: [
        {
          role: 'user',
          parts: [
            { text: formatImageInstruction(activeSkill, programmingLanguage) },
            { inlineData: { data: base64, mimeType } }
          ]
        }
      ]
    };
  
    applyGenerationDefaults(request);
  
    if (skillPrompt && skillPrompt.trim().length > 0) {
      (request as any).systemInstruction = { parts: [{ text: skillPrompt }] };
    }
  
    // Execute with retries/timeout - try alternative method first for network reliability
    let responseText;
    const preferAlternative = !!config.get(LLM_GEMINI_ENABLE_FALLBACK);
    try {
      if (preferAlternative) {
        responseText = await executeAlternativeRequest(request);
      } else {
        responseText = await executeRequest(request);
      }
    } catch (error) {
      const secondaryFn = preferAlternative ? executeRequest.bind(this) : executeAlternativeRequest.bind(this);
  
      try {
        responseText = await secondaryFn(request);
      } catch (secondaryError) {
        throw secondaryError;
      }
    }
  
    // Enforce language in code fences if provided
    const finalResponse = programmingLanguage
      ? enforceProgrammingLanguage(responseText, programmingLanguage)
      : responseText;
  
  
    return {
      response: finalResponse,
      metadata: {
        skill: activeSkill,
        programmingLanguage,
        processingTime: Date.now() - startTime,
        requestId: requestCount,
        usedFallback: false,
        isImageAnalysis: true,
        mimeType
      }
    };
  } catch (error) {
    errorCount++;
    process.stderr.write('[LLM] processImageWithSkill error: ' + (error.message || error) + '\n');
  
    if (config.get(LLM_GEMINI_FALLBACK_ENABLED)) {
      return generateFallbackResponse('[image]', activeSkill);
    }
    throw error;
  }
    }

  async function processImageWithSkillStream(imageBuffer, mimeType, activeSkill, _sessionMemory = [], programmingLanguage = null, onDelta = null) {
  process.stderr.write("[LLM] processImageWithSkillStream start, model=" + model + " mime=" + mimeType + " isInit=" + isInitialized);
  if (!isInitialized) {
    throw new Error(ERR_LLM_NOT_INITIALIZED);
  }
  
  if (!imageBuffer || !Buffer.isBuffer(imageBuffer)) {
    throw new Error('Invalid image buffer provided to processImageWithSkillStream');
  }
  
  const startTime = Date.now();
  requestCount++;
  
  try {
    const skillPrompt = promptLoader.getSkillPrompt(activeSkill, programmingLanguage) || '';
    const base64 = imageBuffer.toString('base64');
  
    const geminiRequest = {
      contents: [
        {
          role: 'user',
          parts: [
            { text: formatImageInstruction(activeSkill, programmingLanguage) },
            { inlineData: { data: base64, mimeType } }
          ]
        }
      ]
    };
    applyGenerationDefaults(geminiRequest);
    if (skillPrompt && skillPrompt.trim().length > 0) {
      geminiRequest.systemInstruction = { parts: [{ text: skillPrompt }] };
    }
  
    // Use streaming HTTPS for fast perceived response — text arrives in chunks
    const fullText = await executeStreamingRequest(geminiRequest, (delta) => {
      if (typeof onDelta === 'function' && delta) {
        onDelta(delta);
      }
    });
  
    if (!fullText || fullText.trim().length === 0) {
      throw new Error('Empty streaming response for image analysis');
    }
  
    const finalResponse = programmingLanguage
      ? enforceProgrammingLanguage(fullText, programmingLanguage)
      : fullText;
  
    return {
      response: finalResponse,
      metadata: {
        skill: activeSkill,
        programmingLanguage,
        processingTime: Date.now() - startTime,
        requestId: requestCount,
        usedFallback: false,
        isImageAnalysis: true,
        mimeType
      }
    };
  } catch (error) {
    process.stderr.write('[LLM] Image analysis failed: ' + (error.message || error) + '\n');
    errorCount++;
    if (config.get(LLM_GEMINI_FALLBACK_ENABLED)) {
      return generateFallbackResponse('[image]', activeSkill);
    }
    throw error;
  }
    }


  async function processTextWithSkill(text, activeSkill, sessionMemory = [], programmingLanguage = null) {
  if (!isInitialized) {
    throw new Error(ERR_LLM_NOT_INITIALIZED);
  }
  
  const startTime = Date.now();
  requestCount++;
  
  try {
  
    const geminiRequest = buildGeminiRequest(text, activeSkill, sessionMemory, programmingLanguage);
  
    const preferAlternative = !!config.get(LLM_GEMINI_ENABLE_FALLBACK);
    let response;
    try {
      if (preferAlternative) {
        response = await executeAlternativeRequest(geminiRequest);
      } else {
        response = await executeRequest(geminiRequest);
      }
    } catch (error) {
      const secondaryFn = preferAlternative ? executeRequest.bind(this) : executeAlternativeRequest.bind(this);
      try {
        response = await secondaryFn(geminiRequest);
      } catch (secondaryError) {
        throw secondaryError;
      }
    }
  
    // Enforce language in code fences if programmingLanguage specified
    const finalResponse = programmingLanguage
      ? enforceProgrammingLanguage(response, programmingLanguage)
      : response;
  
  
    return {
      response: finalResponse,
      metadata: {
        skill: activeSkill,
        programmingLanguage,
        processingTime: Date.now() - startTime,
        requestId: requestCount,
        usedFallback: false
      }
    };
  } catch (error) {
    errorCount++;
  
    if (config.get(LLM_GEMINI_FALLBACK_ENABLED)) {
      return generateFallbackResponse(text, activeSkill);
    }
  
    throw error;
  }
    }

  async function processTextWithSkillStream(text, activeSkill, sessionMemory = [], programmingLanguage = null, onDelta = null) {
  if (!isInitialized) {
    throw new Error(ERR_LLM_NOT_INITIALIZED);
  }
  
  const startTime = Date.now();
  requestCount++;
  
  try {
    const geminiRequest = buildGeminiRequest(text, activeSkill, sessionMemory, programmingLanguage);
  
    const fullText = await executeStreamingRequest(geminiRequest, (delta) => {
      if (typeof onDelta === 'function' && delta) {
        onDelta(delta);
      }
    });
  
    const finalResponse = programmingLanguage
      ? enforceProgrammingLanguage(fullText, programmingLanguage)
      : fullText;
  
  
    return {
      response: finalResponse,
      metadata: {
        skill: activeSkill,
        programmingLanguage,
        processingTime: Date.now() - startTime,
        requestId: requestCount,
        usedFallback: false,
        streamed: true
      }
    };
  } catch (error) {
    return processTextWithSkill(text, activeSkill, sessionMemory, programmingLanguage);
  }
    }

  async function processTranscriptionWithIntelligentResponse(text, activeSkill, sessionMemory = [], programmingLanguage = null) {
  if (!isInitialized) {
    throw new Error(ERR_LLM_NOT_INITIALIZED);
  }
  
  const startTime = Date.now();
  requestCount++;
  
  try {
  
    const geminiRequest = buildIntelligentTranscriptionRequest(text, activeSkill, sessionMemory, programmingLanguage);
  
    const preferAlternative = !!config.get(LLM_GEMINI_ENABLE_FALLBACK);
    let response;
    try {
      if (preferAlternative) {
        response = await executeAlternativeRequest(geminiRequest);
      } else {
        response = await executeRequest(geminiRequest);
      }
    } catch (error) {
      const secondaryFn = preferAlternative ? executeRequest.bind(this) : executeAlternativeRequest.bind(this);
      try {
        response = await secondaryFn(geminiRequest);
      } catch (secondaryError) {
        throw secondaryError;
      }
    }
  
    // Enforce language in code fences if programmingLanguage specified
    const finalResponse = programmingLanguage
      ? enforceProgrammingLanguage(response, programmingLanguage)
      : response;
  
  
    return {
      response: finalResponse,
      metadata: {
        skill: activeSkill,
        programmingLanguage,
        processingTime: Date.now() - startTime,
        requestId: requestCount,
        usedFallback: false,
        isTranscriptionResponse: true
      }
    };
  } catch (error) {
    errorCount++;
  
    if (config.get(LLM_GEMINI_FALLBACK_ENABLED)) {
      return generateIntelligentFallbackResponse(text, activeSkill);
    }
  
    throw error;
  }
    }








  async function executeRequest(geminiRequest) {
  const maxRetries = config.get('llm.gemini.maxRetries');
  const timeout = config.get(LLM_GEMINI_TIMEOUT);
  const primaryModel = model;
  const fallbackModels = config.get(LLM_GEMINI_FALLBACK_MODELS) || [];
  const modelsToTry = [primaryModel, ...fallbackModels];
  
  
  let lastError = null;
  
  for (const modelName of modelsToTry) {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Request timeout')), timeout)
        );
  
  
        const requestPromise = client.models.generateContent({
          model: modelName,
          contents: geminiRequest.contents,
          config: geminiRequest.generationConfig,
          systemInstruction: geminiRequest.systemInstruction
        });
        const result = await Promise.race([requestPromise, timeoutPromise]);
  
        if (!result) {
          throw new Error('Empty response from Gemini API');
        }
  
        const { text, finishReason } = extractTextFromCandidates(result);
  
        if (finishReason === 'MAX_TOKENS') {
        }
  
  
        return text;
      } catch (error) {
        const errorInfo = analyzeError(error);
        lastError = error;
  
        // Enhanced error logging for fetch failures
        if (errorInfo.type === 'NETWORK_ERROR') {
        }
  
  
        // For model-unavailable / overloaded / rate-limit errors, move to
        // the next fallback model immediately instead of burning all retries.
        const isModelUnavailable = errorInfo.type === RATE_LIMIT_ERROR ||
          error.message.includes('503') ||
          error.message.includes('UNAVAILABLE') ||
          error.message.includes(ERROR_HIGH_DEMAND);
  
        if (isModelUnavailable && modelName !== modelsToTry[modelsToTry.length - 1]) {
          break; // exit retry loop for this model and try next model
        }
  
        if (attempt === maxRetries) {
          break; // exit retry loop for this model and try next model
        }
  
        // Use exponential backoff with jitter for network errors
        const baseDelay = errorInfo.isNetworkError ? 2500 : 1500;
        const delay = baseDelay * attempt + Math.random() * 1000;
  
  
        await delay(delay);
      }
    }
  }
  
  const finalErrorInfo = analyzeError(lastError);
  const finalError = new Error(`Gemini API failed after trying ${modelsToTry.join(', ')}: ${lastError?.message}`);
  finalError.errorAnalysis = finalErrorInfo;
  finalError.originalError = lastError;
  throw finalError;
    }

  async function processTranscriptionWithIntelligentResponseStream(text, activeSkill, sessionMemory = [], programmingLanguage = null, onDelta = null) {
  if (!isInitialized) {
    throw new Error(ERR_LLM_NOT_INITIALIZED);
  }
  
  const startTime = Date.now();
  requestCount++;
  
  try {
    const geminiRequest = buildIntelligentTranscriptionRequest(text, activeSkill, sessionMemory, programmingLanguage);
  
    const fullText = await executeStreamingRequest(geminiRequest, (delta) => {
      if (typeof onDelta === 'function' && delta) {
        onDelta(delta);
      }
    });
  
    const finalResponse = programmingLanguage
      ? enforceProgrammingLanguage(fullText, programmingLanguage)
      : fullText;
  
  
    return {
      response: finalResponse,
      metadata: {
        skill: activeSkill,
        programmingLanguage,
        processingTime: Date.now() - startTime,
        requestId: requestCount,
        usedFallback: false,
        streamed: true,
        isTranscriptionResponse: true
      }
    };
  } catch (error) {
    // Non-streaming path returns the same shape; the caller renders it as a
    // single final response.
    return processTranscriptionWithIntelligentResponse(text, activeSkill, sessionMemory, programmingLanguage);
  }
    }


  async function executeStreamingRequest(geminiRequest, onDelta) {
  const maxRetries = config.get('llm.gemini.maxRetries');
  let apiKey = config.getApiKeyForRequest("GEMINI");
  const primaryModel = model;
  const fallbackModels = config.get(LLM_GEMINI_FALLBACK_MODELS) || [];
  const modelsToTry = [primaryModel, ...fallbackModels];
  
  let lastError = null;
  
  for (const modelName of modelsToTry) {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const fullText = await _streamRequestForModel(geminiRequest, modelName, apiKey, onDelta);
  
        if (!fullText) {
          throw new Error('Empty streamed response from Gemini API');
        }
  
  
        return fullText;
      } catch (error) {
        const errorInfo = analyzeError(error);
        lastError = error;
  
  
        const isModelUnavailable = errorInfo.type === RATE_LIMIT_ERROR ||
          error.message.includes('503') ||
          error.message.includes('UNAVAILABLE') ||
          error.message.includes(ERROR_HIGH_DEMAND);
  
        if (isModelUnavailable && modelName !== modelsToTry.at(-1)) {
          // Rotate API key on rate limit before trying next model
          if (error.message.includes("429") || error.message.includes("RESOURCE_EXHAUSTED")) {
            apiKey = config.rotateApiKey("GEMINI") || apiKey;
          }
          break; // try next fallback model
        }
  
        if (attempt === maxRetries) {
          break;
        }
  
        const baseDelay = errorInfo.isNetworkError ? 2500 : 1500;
        const delay = baseDelay * attempt + Math.random() * 1000;
        await delay(delay);
      }
    }
  }
  
  throw lastError || new Error('Gemini streaming request failed');
    }


  async function performPreflightCheck() {
  // Quick connectivity check
  try {
    await testNetworkConnection({
      host: 'generativelanguage.googleapis.com',
      port: 443,
      name: 'Gemini API Endpoint'
    });
  } catch (error) {
    // Don't throw here - let the actual API call fail with more detail
  }
    }



  async function checkNetworkConnectivity() {
  const connectivityTests = [
    { host: 'google.com', port: 443, name: 'Google (HTTPS)' },
    { host: 'generativelanguage.googleapis.com', port: 443, name: 'Gemini API Endpoint' }
  ];
  
  const results = await Promise.allSettled(
    connectivityTests.map(test => testNetworkConnection(test))
  );
  
  return {
    timestamp: new Date().toISOString(),
    tests: results.map((result, index) => ({
      ...connectivityTests[index],
      success: result.status === 'fulfilled' && result.value,
      error: result.status === 'rejected' ? result.reason.message : null
    }))
  };
    }

  async function testNetworkConnection({ host, port, name: _name }) {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
  
    const timeout = setTimeout(() => {
      socket.destroy();
      reject(new Error(`Connection timeout to ${host}:${port}`));
    }, 5000);
  
    socket.on('connect', () => {
      clearTimeout(timeout);
      socket.destroy();
      resolve(true);
    });
  
    socket.on('error', (error) => {
      clearTimeout(timeout);
      reject(new Error(`Connection failed to ${host}:${port}: ${error.message}`));
    });
  
    socket.connect(port, host);
  });
    }



  async function testConnection() {
  if (!isInitialized) {
    return { success: false, error: 'Service not initialized' };
  }
  
  try {
    // First check network connectivity
    const networkCheck = await checkNetworkConnectivity();
    const hasNetworkIssues = networkCheck.tests.some(test => !test.success);
  
    if (hasNetworkIssues) {
    }
  
    const generationConfig = getGenerationConfig({ temperature: 0, maxOutputTokens: 64 });
    const fallbackModels = config.get(LLM_GEMINI_FALLBACK_MODELS) || [];
    const modelsToTry = [model, ...fallbackModels];
  
    let lastError = null;
    let result = null;
    let usedModel = null;
  
    for (const modelName of modelsToTry) {
      try {
        const startTime = Date.now();
        result = await client.models.generateContent({
          model: modelName,
          contents: 'Test connection. Please respond with "OK".',
          config: generationConfig
        });
        usedModel = modelName;
        const latency = Date.now() - startTime;
        const { text } = extractTextFromCandidates(result);
  
  
        return {
          success: true,
          response: text,
          latency,
          model: usedModel,
          networkConnectivity: networkCheck
        };
      } catch (error) {
        lastError = error;
  
        const isModelUnavailable = error.message.includes('503') ||
          error.message.includes('UNAVAILABLE') ||
          error.message.includes(ERROR_HIGH_DEMAND) ||
          error.message.includes('quota') ||
          error.message.includes('rate limit');
  
        if (!isModelUnavailable && modelName === model) {
          // Primary model failed for a non-availability reason; don't hide it
          break;
        }
      }
    }
  
    throw lastError || new Error('Connection test failed on all models');
  } catch (error) {
    const errorAnalysis = analyzeError(error);
  
    // Map raw SDK errors to user-friendly messages. The wizard only
    // surfaces `error`, so any raw SDK error string would land in the
    // UI verbatim.
    const friendlyError = _friendlyTestError(error, errorAnalysis);
  
    return {
      success: false,
      error: friendlyError,
      errorType: errorAnalysis?.type || 'UNKNOWN',
      errorAnalysis,
      networkConnectivity: await checkNetworkConnectivity().catch((_error) => null)
    };
  }
    }





  async function executeAlternativeRequest(geminiRequest) {
  const apiKey = config.getApiKey('GEMINI');
  const primaryModel = config.get('llm.gemini.model');
  const fallbackModels = config.get(LLM_GEMINI_FALLBACK_MODELS) || [];
  const modelsToTry = [primaryModel, ...fallbackModels];
  
  
  let lastError = null;
  
  for (const modelName of modelsToTry) {
    try {
      return _executeAlternativeRequestForModel(geminiRequest, modelName, apiKey);
    } catch (error) {
      lastError = error;
  
      const isModelUnavailable = error.message.includes('503') ||
        error.message.includes('UNAVAILABLE') ||
        error.message.includes(ERROR_HIGH_DEMAND);
  
      if (!isModelUnavailable && modelName === primaryModel) {
        break;
      }
    }
  }
  
  throw lastError || new Error('Alternative HTTPS request failed for all models');
    }

  async function _executeAlternativeRequestForModel(geminiRequest, modelName, apiKey) {
  
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;
  
  const postData = JSON.stringify(geminiRequest);
  
  const agent = new https.Agent({ keepAlive: true, maxSockets: 1 });
  
  const options = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
      'Content-Length': Buffer.byteLength(postData),
      'User-Agent': getUserAgent()
    },
    timeout: config.get(LLM_GEMINI_TIMEOUT),
    agent
  };
  
  return new Promise((resolve, reject) => {
    const req = https.request(url, options, (res) => {
      let data = '';
  
      res.on('data', (chunk) => {
        data += chunk;
      });
  
      res.on('end', () => {
        try {
          if (res.statusCode !== 200) {
            reject(new Error(`HTTP ${res.statusCode}: ${data}`));
            return;
          }
  
          const response = JSON.parse(data);
  
  
          const { text, finishReason } = extractTextFromCandidates(response);
  
          if (finishReason === 'MAX_TOKENS') {
          }
  
  
          resolve(text.trim());
        } catch (parseError) {
          reject(new Error(`Failed to parse response: ${parseError.message}`));
        }
      });
    });
  
    req.on('error', (error) => {
      reject(new Error(`Alternative request failed: ${error.message}`));
    });
  
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Alternative request timeout'));
    });
  
    req.write(postData);
    req.end();
  });
    }

  return { initializeClient, getGenerationConfig, applyGenerationDefaults, extractTextFromCandidates, processImageWithSkill, processImageWithSkillStream, formatImageInstruction, processTextWithSkill, processTextWithSkillStream, processTranscriptionWithIntelligentResponse, enforceProgrammingLanguage, buildGeminiRequest, buildGeminiRequestWithHistory, buildIntelligentTranscriptionRequest, buildIntelligentTranscriptionRequestWithHistory, getIntelligentTranscriptionPrompt, formatUserMessage, executeRequest, processTranscriptionWithIntelligentResponseStream, _extractChunkText, executeStreamingRequest, _streamRequestForModel, performPreflightCheck, getUserAgent, analyzeError, checkNetworkConnectivity, testNetworkConnection, generateFallbackResponse, generateIntelligentFallbackResponse, testConnection, _friendlyTestError, updateApiKey, getStats, delay, executeAlternativeRequest, _executeAlternativeRequestForModel };
}

export default createLLMService;



// ── Functional API ──
// Factory function creating an LLM service instance with closure state
export function createLLMService() {
  const instance = new LLMService();
  return {
    initializeClient: () => instance.initializeClient(),
    processImageWithSkill: (...args: Parameters<LLMService['processImageWithSkill']>) => instance.processImageWithSkill(...args),
    processImageWithSkillStream: (...args: Parameters<LLMService['processImageWithSkillStream']>) => instance.processImageWithSkillStream(...args),
    processTextWithSkill: (...args: Parameters<LLMService['processTextWithSkill']>) => instance.processTextWithSkill(...args),
    processTextWithSkillStream: (...args: Parameters<LLMService['processTextWithSkillStream']>) => instance.processTextWithSkillStream(...args),
    processTranscriptionWithIntelligentResponse: (...args: Parameters<LLMService['processTranscriptionWithIntelligentResponse']>) => instance.processTranscriptionWithIntelligentResponse(...args),
    processTranscriptionWithIntelligentResponseStream: (...args: Parameters<LLMService['processTranscriptionWithIntelligentResponseStream']>) => instance.processTranscriptionWithIntelligentResponseStream(...args),
    enforceProgrammingLanguage: (...args: Parameters<LLMService['enforceProgrammingLanguage']>) => instance.enforceProgrammingLanguage(...args),
    testConnection: () => instance.testConnection(),
    checkNetworkConnectivity: () => instance.checkNetworkConnectivity(),
    updateApiKey: (...args: Parameters<LLMService['updateApiKey']>) => instance.updateApiKey(...args),
    getStats: () => instance.getStats(),
  };
}
