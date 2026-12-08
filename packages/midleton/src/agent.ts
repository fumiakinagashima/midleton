import type { AnyOp, Ctx } from './op.js';
import { runTool, toolDefinition } from './tools.js';

const API_URL = 'https://api.anthropic.com/v1/messages';
const MAX_STEPS = 5;

/** The port of `fetch` the agent uses; tests pass a fake. */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface AgentOptions {
    /** Model id, e.g. `'claude-sonnet-5-5'` */
    readonly model: string;
    /** Replaces the global `fetch`. */
    readonly fetch?: Fetch;
}

export interface AskOptions extends AgentOptions {
    /** Anthropic API key. */
    readonly apiKey: string;
}

interface ContentBlock {
    readonly type: string;
    readonly text?: string;
    readonly id?: string;
    readonly name?: string;
    readonly input?: unknown;
}

/**
 * Asks Claude a question. The model may call `tools`; each call runs the operation with `ctx`
 * and the result goes bock to model, until it answers in text.
 */
export async function runAgent(
    prompt: string,
    tools: ReadonlyMap<string, AnyOp>,
    options: AskOptions,
    ctx: Ctx<unknown>,
): Promise<string> {
    // Call a stored `fetch` as a bare function: `options.fetch(...)` would make `options` the
    // `this` value, which Workers rejects.
    const send: Fetch = options.fetch ?? fetch;
    const definitions = [...tools].map(([name, operation]) => {
        const { description, inputSchema } = toolDefinition(name, operation);
        return { name, description, input_schema: inputSchema };
    });
    const messages: unknown[] = [{ role: 'user', content: prompt }];

    for (let step = 0; step < MAX_STEPS; step++) {
        const response = await send(API_URL, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'x-api-key': options.apiKey,
                'anthropic-version': '2023-06-01',
            },
            body: JSON.stringify({
                model: options.model,
                max_tokens: 1024,
                tools: definitions,
                messages,
            }),
        });
        if (!response.ok) {
            // The status only: the key and the response body stay out of error messages.
            throw new Error(`Claude API error: ${response.status}`);
        }
        const reply = (await response.json()) as { content: readonly ContentBlock[] };

        const calls = reply.content.filter((block) => block.type === 'tool_use');
        if (calls.length === 0) {
            return reply.content.map((block) => block.text ?? '').join('');
        }

        messages.push({ role: 'assistant', content: reply.content });
        const results: unknown[] = [];
        for (const call of calls) {
            const operation = tools.get(call.name ?? '');
            const outcome =
                operation === undefined
                    ? { ok: false as const, message: 'Unknown tool' }
                    : await runTool(operation, call.input ?? {}, ctx);
            results.push({
                type: 'tool_result',
                tool_use_id: call.id,
                content: outcome.ok ? JSON.stringify(outcome.value) : outcome.message,
                is_error: !outcome.ok,
            });
        }
        messages.push({ role: 'user', content: results });
    }
    throw new Error(`The model did not finish within ${MAX_STEPS} steps`);
}
