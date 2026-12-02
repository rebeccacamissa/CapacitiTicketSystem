'use strict';
require('./env');
// The Gemini client, with fetch mocked: no real key or network needed.
process.env.NODE_ENV = 'test';

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const ai = require('../server/services/ai');

const realFetch = global.fetch;
let calls;
function mockFetch(responses) {
  calls = [];
  global.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), key: init.headers['x-goog-api-key'] });
    const [status, json] = responses.shift();
    return { ok: status >= 200 && status < 300, status, json: async () => json };
  };
}
const reply = (obj, extra = {}) => [200, { candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] }, finishReason: 'STOP' }], modelVersion: 'gemini-test', ...extra }];
const SCHEMA = { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' } }, required: ['ok'] };
const ask = () => ai.structured({ system: 'Be helpful.', schema: SCHEMA, content: [{ type: 'text', text: 'Hi' }, ...ai.cvBlocks({ data: Buffer.from('%PDF-1.4'), ext: 'pdf' })] });

beforeEach(() => { process.env.GEMINI_API_KEY = 'test-key'; });
afterEach(() => { global.fetch = realFetch; delete process.env.GEMINI_API_KEY; });

test('without GEMINI_API_KEY the AI reports itself as not configured', async () => {
  delete process.env.GEMINI_API_KEY;
  assert.equal(ai.isEnabled(), false);
  await assert.rejects(ask, (err) => err.code === 'AI_NOT_CONFIGURED' && err.status === 503);
});

test('builds a structured Gemini request and parses the JSON answer', async () => {
  mockFetch([reply({ ok: true })]);
  const out = await ask();
  assert.deepEqual(out, { data: { ok: true }, model: 'gemini-test' });
  const { url, body, key } = calls[0];
  assert.match(url, /\/models\/gemini-[^:]+:generateContent$/);
  assert.equal(key, 'test-key');
  assert.equal(body.systemInstruction.parts[0].text, 'Be helpful.');
  assert.equal(body.contents[0].parts[0].text, 'Hi');
  assert.equal(body.contents[0].parts[1].inline_data.mime_type, 'application/pdf');
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.equal(body.generationConfig.responseJsonSchema.additionalProperties, undefined); // stripped
  assert.deepEqual(body.generationConfig.responseJsonSchema.required, ['ok']);
});

test('busy or out-of-quota main model falls back once to the lighter model', async () => {
  mockFetch([[429, { error: { message: 'quota' } }], reply({ ok: true })]);
  const out = await ask();
  assert.equal(out.data.ok, true);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].url.includes(encodeURIComponent(ai.FALLBACK_MODEL)));
  mockFetch([[404, { error: { message: 'model retired' } }], reply({ ok: true })]);
  assert.equal((await ask()).data.ok, true);
  mockFetch([[429, {}], [429, {}]]);
  await assert.rejects(ask, (err) => err.code === 'AI_BUSY');
});

test('errors map to clear app errors', async () => {
  mockFetch([[403, {}]]);
  await assert.rejects(ask, (err) => err.code === 'AI_NOT_CONFIGURED');
  mockFetch([[400, {}]]);
  await assert.rejects(ask, (err) => err.code === 'AI_REJECTED');
  mockFetch([[200, { promptFeedback: { blockReason: 'SAFETY' } }]]);
  await assert.rejects(ask, (err) => err.code === 'AI_DECLINED');
  mockFetch([[200, { candidates: [{ content: { parts: [{ text: '{"ok":' }] }, finishReason: 'MAX_TOKENS' }] }]]);
  await assert.rejects(ask, (err) => err.code === 'AI_TOO_LONG');
  mockFetch([[200, { candidates: [{ content: { parts: [{ text: 'not json' }] }, finishReason: 'STOP' }] }]]);
  await assert.rejects(ask, (err) => err.code === 'AI_BAD_OUTPUT');
});
