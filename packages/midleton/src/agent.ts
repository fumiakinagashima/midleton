import { claude } from './claude.js';
import type { AnyOp, Ctx } from './op.js';
import type { Fetch, Message, Provider, ToolOutput } from './provider.js';
import { runTool, toolDefinition } from './tools.js';

const MAX_STEPS = 5;
const MAX_TOKENS = 1024;

export interface AgentOptions {
    /** Model id, e.g. `'claude-sonnet-5-5'` */
    readonly model: string;
    /** Replaces the global `fetch`. */
    readonly fetch?: Fetch;
    /** The LLM service to call. Default: `claude()`. */
    readonly provider?: Provider;
    /** Most tokens the model may write per call. Default: 1024. */
    readonly maxTokens?: number;
    /** Most model calls per prompt. Default: 5. */
    readonly maxSteps?: number;
}

export interface AskOptions extends AgentOptions {
    /** Anthropic API key. */
    readonly apiKey: string;
    /** Called with each piece of text as the model writes it (if the provider can stream). */
    readonly onText?: (text: string) => void;
}

/**
 * Asks the model a question. The model may call `tools`; each call runs the operation with `ctx`
 * and the result goes back to the model, until it answers in text.
 */
export async function runAgent(
    prompt: string,
    tools: ReadonlyMap<string, AnyOp>,
    options: AskOptions,
    ctx: Ctx<unknown>,
    messages: Message[] = [],
): Promise<string> {
    // Call a stored `fetch` as a bare function: `options.fetch(...)` would make `options` the
    // `this` value, which Workers rejects.
    const send: Fetch = options.fetch ?? fetch;
    const provider = options.provider ?? claude();
    const maxSteps = options.maxSteps ?? MAX_STEPS;
    const definitions = [...tools].map(([name, operation]) => toolDefinition(name, operation));
    messages.push({ role: 'user', text: prompt });

    for (let step = 0; step < maxSteps; step++) {
        const reply = await provider({
            apiKey: options.apiKey,
            model: options.model,
            maxTokens: options.maxTokens ?? MAX_TOKENS,
            tools: definitions,
            messages,
            send,
            onText: options.onText,
        });
        messages.push({ role: 'assistant', reply });
        if (reply.calls.length === 0) {
            return reply.text;
        }
        const results: ToolOutput[] = [];
        for (const call of reply.calls) {
            const operation = tools.get(call.name);
            const outcome =
                operation === undefined
                    ? { ok: false as const, message: 'Unknown tool' }
                    : await runTool(operation, call.input, ctx);
            results.push({
                id: call.id,
                content: outcome.ok ? JSON.stringify(outcome.value) : outcome.message,
                isError: !outcome.ok,
            });
        }
        messages.push({ role: 'tool', results });
    }
    throw new Error(`The model did not finish within ${maxSteps} steps`);
}
