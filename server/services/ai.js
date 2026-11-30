'use strict';
/**
 * Shared Google Gemini client for the optional AI features: CV tailoring and mock
 * interviews. Enabled only when GEMINI_API_KEY is set (a free key from Google AI Studio
 * works). Without a key every AI feature reports itself as unavailable and the app falls
 * back to its non-AI paths (question bank, self-review checklist, offline CV template).
 *
 * Calls the Gemini REST API directly (no SDK) and asks for structured JSON
 * (responseMimeType application/json + responseJsonSchema). If the main model is busy,
 * over its free-tier quota or no longer offered, the call is retried once on
 * GEMINI_FALLBACK_MODEL. The defaults are Google's rolling "-latest" aliases, so a
 * retired model version doesn't switch AI off.
 */
const { AppError } = require('../utils/AppError');

const API = 'https://generativelanguage.googleapis.com/v1beta/models';
const MODEL = process.env.GEMINI_MODEL || 'gemini-flash-latest';
const FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || 'gemini-flash-lite-latest';
const TIMEOUT_MS = 120_000;

const isEnabled = () => !!process.env.GEMINI_API_KEY;

function notConfigured() {
  return new AppError(503, 'AI_NOT_CONFIGURED', 'AI features are not switched on for this server. An administrator needs to add a GEMINI_API_KEY.');
}

/** Gemini's schema support is a subset of JSON Schema: drop keywords it may reject. */
function toGeminiSchema(schema) {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'additionalProperties' || k === '$schema') continue;
    out[k] = typeof v === 'object' ? toGeminiSchema(v) : v;
  }
  return out;
}

/** Our content blocks ({type:'text'} / {type:'document'}) to Gemini parts. */
function toParts(content) {
  return content.map((b) => {
    if (b.type === 'text') return { text: b.text };
    if (b.type === 'document') return { inline_data: { mime_type: b.source.media_type, data: b.source.data } };
    throw new Error(`Unsupported content block: ${b.type}`);
  });
}

async function call(model, body) {
  let res;
  try {
    res = await fetch(`${API}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new AppError(502, 'AI_UNAVAILABLE', 'The AI service is unavailable right now. Please try again later.');
  }
  const json = await res.json().catch(() => ({}));
  if (res.ok) return json;
  // Google's own message, for the server log only (never shown to users).
  console.error(`[ai] Gemini ${model} returned ${res.status}: ${String(json.error?.message || '').slice(0, 300)}`);
  if (res.status === 404) throw new AppError(502, 'AI_MODEL_UNAVAILABLE', 'The AI model configured on this server is not available. An administrator needs to update GEMINI_MODEL.');
  if (res.status === 429) throw new AppError(429, 'AI_BUSY', 'The AI service is busy or its free quota is used up. Please try again in a minute.');
  if (res.status === 401 || res.status === 403) throw new AppError(503, 'AI_NOT_CONFIGURED', 'The AI service key on this server is not valid.');
  if (res.status === 400) throw new AppError(422, 'AI_REJECTED', 'The AI service could not process this input. Try a smaller document or paste the text.');
  throw new AppError(502, 'AI_UNAVAILABLE', 'The AI service is unavailable right now. Please try again later.');
}

/**
 * One structured call. Returns { data, model } with data parsed from JSON.
 * @param {{ system: string, content: object[], schema: object, effort?: string, maxTokens?: number }} opts
 */
async function structured({ system, content, schema, maxTokens = 16000 }) {
  if (!isEnabled()) throw notConfigured();
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: toParts(content) }],
    generationConfig: { responseMimeType: 'application/json', responseJsonSchema: toGeminiSchema(schema), maxOutputTokens: maxTokens, temperature: 0.4 },
  };
  let model = MODEL;
  let response;
  try {
    response = await call(model, body);
  } catch (err) {
    // Busy or out of quota on the main model: one retry on the lighter fallback model.
    if (!['AI_BUSY', 'AI_UNAVAILABLE', 'AI_MODEL_UNAVAILABLE'].includes(err.code) || !FALLBACK_MODEL || FALLBACK_MODEL === MODEL) throw err;
    model = FALLBACK_MODEL;
    response = await call(model, body);
  }

  if (response.promptFeedback?.blockReason) throw new AppError(422, 'AI_DECLINED', 'The AI service declined this request. Please check the details and try again.');
  const cand = response.candidates?.[0];
  const finish = cand?.finishReason;
  if (['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII'].includes(finish)) throw new AppError(422, 'AI_DECLINED', 'The AI service declined this request. Please check the details and try again.');
  if (finish === 'MAX_TOKENS') throw new AppError(422, 'AI_TOO_LONG', 'The input is too long to process in one go. Try a shorter version.');
  const text = (cand?.content?.parts || []).filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('');
  try {
    return { data: JSON.parse(text), model: response.modelVersion || model };
  } catch {
    throw new AppError(502, 'AI_BAD_OUTPUT', 'The AI response could not be read. Please try again.');
  }
}

/** Content block(s) for a CV: PDFs go to Gemini as inline documents, text as text. */
function cvBlocks({ data, ext, text }) {
  if (text) return [{ type: 'text', text: `<cv>\n${text}\n</cv>` }];
  if (ext === 'pdf') return [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: data.toString('base64') }, title: 'Candidate CV' }];
  if (ext === 'txt') return [{ type: 'text', text: `<cv>\n${data.toString('utf8')}\n</cv>` }];
  throw new AppError(400, 'VALIDATION_ERROR', 'AI features work with PDF or text CVs. Upload a PDF version, or paste your CV text instead.');
}

module.exports = { isEnabled, structured, cvBlocks, MODEL, FALLBACK_MODEL, toGeminiSchema, toParts };
