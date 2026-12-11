import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import * as http from 'node:http';
import { randomUUID } from 'node:crypto';
import type { CustomModel } from '../proxy';
import { applyRequestOptions, budgetRequestContext, trimContext, type GeminiBody } from '../proxy/requestOptions';
import { getDiagnostics } from '../diagnostics';
import { runCustomModelRequest, stopCustomRequests } from '../proxy/customRequest';
import { stopCleanupInterval } from '../proxy/shared';

vi.mock('electron-log', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

function model(fields: Partial<CustomModel> = {}): CustomModel {
  return {
    name: `models/${randomUUID()}`,
    displayName: 'local',
    description: '',
    provider: 'openai',
    apiKey: 'test-only-key',
    apiUrl: 'https://example.invalid/v1',
    externalModelName: 'local-model',
    contextWindow: 180_000,
    maxRetries: 0,
    ...fields,
  };
}

/**
 * A subagent routed from a built-in Gemini parent is built by Antigravity for
 * the parent's model, so it carries Gemini's output limit, not the custom one.
 */
function childRequest(maxOutputTokens: number, promptChars: number): GeminiBody {
  return {
    systemInstruction: { role: 'user', parts: [{ text: 'IDE_RULES' }] },
    contents: [{ role: 'user', parts: [{ text: 'x'.repeat(promptChars) }] }],
    generationConfig: { maxOutputTokens },
  };
}

function toolRequest(inputTokens: number): GeminiBody {
  const response = { data: '' };
  const body: GeminiBody = {
    systemInstruction: { parts: [{ text: 'IDE_RULES' }] },
    tools: [{ functionDeclarations: [{ name: 'inspect', parameters: { type: 'object', properties: {} } }] }],
    contents: [
      { role: 'user', parts: [{ text: 'Remember the first turn' }] },
      { role: 'model', parts: [{ text: 'Ready.' }] },
      { role: 'user', parts: [{ text: 'Inspect the result' }] },
      { role: 'model', parts: [{ functionCall: { id: 'call-one', name: 'inspect', args: {} } }] },
      { role: 'user', parts: [{ functionResponse: { id: 'call-one', name: 'inspect', response } }] },
    ],
    generationConfig: { maxOutputTokens: 128_000 },
  };
  // No images: the adapter measures the UTF-8 JSON length at three bytes per estimated token.
  response.data = 'x'.repeat(inputTokens * 3 - Buffer.byteLength(JSON.stringify(body)));
  return body;
}

const servers: http.Server[] = [];
afterEach(async () => {
  stopCustomRequests();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});
afterAll(stopCleanupInterval);
async function serve(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}
async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function send(config: CustomModel, body: GeminiBody) {
  const captured: Record<string, unknown>[] = [];
  const upstream = await serve(async (req, res) => {
    captured.push(await readBody(req));
    res.setHeader('Content-Type', 'application/json');
    if (config.apiFormat === 'responses') {
      res.end(JSON.stringify({
        status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'done' }] }],
      }));
      return;
    }
    res.end(JSON.stringify({ choices: [{ message: { content: 'done' }, finish_reason: 'stop' }] }));
  });
  const provider = { ...config, apiUrl: upstream };
  const proxy = await serve((_req, res) => {
    void runCustomModelRequest(res, provider, body, false, [provider], false);
  });
  const response = await fetch(proxy);
  return { status: response.status, text: await response.text(), captured };
}
const outputLimit = (payload: Record<string, unknown>) => payload.max_completion_tokens ?? payload.max_tokens;

describe('output reservation for custom models (issue #98)', () => {
  it('caps an output limit the IDE set for a native parent at the custom model’s advertised limit', async () => {
    // About 130k estimated tokens: fits 180k minus the advertised 32,768 output
    // tokens, but not 180k minus the Gemini parent's 65,536.
    const result = await send(model(), childRequest(65_536, 390_000));
    expect(result.text).not.toContain('exceed the configured contextWindow');
    expect(result.status).toBe(200);
    expect(outputLimit(result.captured[0])).toBe(32_768);
  });

  it('keeps a smaller output limit from the IDE', async () => {
    const result = await send(model(), childRequest(2_048, 10));
    expect(result.status).toBe(200);
    expect(outputLimit(result.captured[0])).toBe(2_048);
  });

  it('reports the estimate and the budget when the latest turn still does not fit', () => {
    expect(() => trimContext(childRequest(0, 30_000), 10_000, 2_000)).toThrow(
      /exceed the configured contextWindow \(about 100\d\d tokens; 8000 left after reserving 2000 of 10000 for output\)/,
    );
  });

  it('keeps the configured maxOutputTokens ahead of the IDE value', async () => {
    const result = await send(model({ maxOutputTokens: 8_000 }), childRequest(65_536, 10));
    expect(result.status).toBe(200);
    expect(outputLimit(result.captured[0])).toBe(8_000);
  });
});

describe('adaptive output reservation', () => {
  const astra = model({
    contextWindow: 272_000, maxOutputTokens: 128_000, apiFormat: 'responses', reasoningEffort: 'xhigh',
  });

  it.each([144_089, 148_294])('keeps tool history and sends a reduced Responses cap for %i input tokens', async (size) => {
    const body = toolRequest(size);
    const before = structuredClone(body);
    const result = await send(astra, body);
    expect(result.status).toBe(200);
    const limit = 272_000 - size - 4096;
    expect(result.captured).toHaveLength(1);
    expect(result.captured[0]).toMatchObject({
      max_output_tokens: limit, reasoning: { effort: 'xhigh' }, instructions: 'IDE_RULES',
      input: expect.arrayContaining([
        expect.objectContaining({ content: 'Remember the first turn' }),
        expect.objectContaining({ type: 'function_call', call_id: 'call-one' }),
        expect.objectContaining({ type: 'function_call_output', call_id: 'call-one' }),
      ]),
    });
    expect(getDiagnostics().requests[0].contextBudget).toEqual({ estimatedInputTokens: size, maxOutputTokens: limit });
    expect(body).toEqual(before);
    expect(astra.maxOutputTokens).toBe(128_000);
  });

  it('keeps the full output cap on a short request using the same model', async () => {
    const result = await send(astra, childRequest(128_000, 100));
    expect(result.status).toBe(200);
    expect(result.captured[0]).toMatchObject({ max_output_tokens: 128_000, reasoning: { effort: 'xhigh' } });
    expect(getDiagnostics().requests[0].contextBudget).toBeUndefined();
  });

  it('uses the same reduced allowance in each provider format', () => {
    const body = toolRequest(148_294);
    for (const format of ['google', 'anthropic', 'openai', 'responses'] as const) {
      const budget = budgetRequestContext(body, astra, format, 128_000);
      const effective = { ...astra, maxOutputTokens: budget.maxOutputTokens };
      const payload = applyRequestOptions({}, effective, format, true);
      if (format === 'google') expect(payload.generationConfig).toMatchObject({ maxOutputTokens: 119_610 });
      else if (format === 'responses') expect(payload.max_output_tokens).toBe(119_610);
      else expect(payload.max_tokens).toBe(119_610);
      if (format === 'openai') {
        const modern = applyRequestOptions({ max_tokens: 128_000, max_completion_tokens: 128_000 }, effective, format, true);
        expect(modern.max_completion_tokens).toBe(119_610);
        expect(modern).not.toHaveProperty('max_tokens');
      }
    }
  });

  it('drops complete old turns when even a reduced allowance cannot fit the entire history', () => {
    const recent = toolRequest(148_294);
    const old = toolRequest(170_000);
    const body = { ...recent, contents: [...old.contents!, ...recent.contents!] };
    const result = budgetRequestContext(body, astra, 'responses', 128_000);
    expect(result.body.contents).toEqual(recent.contents);
    expect(result.maxOutputTokens).toBe(119_610);
    expect(body.contents).toHaveLength(10);
  });

  it('allows a single turn close to the window and rejects genuine overflow before contacting the provider', async () => {
    const tight = await send(astra, childRequest(128_000, (272_000 - 512) * 3));
    expect(tight.status).toBe(200);
    expect(tight.captured[0].max_output_tokens).toBeGreaterThanOrEqual(16);
    expect(tight.captured[0].max_output_tokens).toBeLessThan(512);
    const over = await send(astra, childRequest(128_000, 272_000 * 3));
    expect(over.status).toBe(400);
    expect(over.text).toContain('latest turn');
    expect(over.captured).toHaveLength(0);
  });

  it('reserves the fixed Anthropic thinking budget and retains its tool exchange', () => {
    const config = model({ contextWindow: 14_000, thinkingBudget: 5000, maxOutputTokens: 8000 });
    const body = toolRequest(8900);
    const fitted = budgetRequestContext(body, config, 'anthropic', 8000);
    expect(fitted.maxOutputTokens).toBeGreaterThan(config.thinkingBudget!);
    expect(fitted.maxOutputTokens).toBeLessThan(8000);
    expect(fitted.body.contents?.slice(-3)).toEqual(body.contents?.slice(-3));
  });
});
