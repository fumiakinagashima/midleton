import type { ToolDefinition } from './tools.js';

/** The port of `fetch` the agent uses; tests pass a fake. */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** A tool the model asked to run. */
export interface ToolCall {
    readonly id: string;
    readonly name: string;
    readonly input: unknown;
}

/** What running one tool call gave, to be sent back to the model. */
export interface ToolOutput {
    readonly id: string;
    readonly content: string;
    readonly isError: boolean;
}

/**
 * One reply of the model. `raw` is the provider's own form of it: the provider sends it back
 * unchanged on the next call, and the agent loop never reads it.
 */
export interface Reply {
    readonly text: string;
    readonly calls: readonly ToolCall[];
    readonly raw: unknown;
}

export type Message =
    | { readonly role: 'user'; readonly text: string }
    | { readonly role: 'assistant'; readonly reply: Reply }
    | { readonly role: 'tool'; readonly results: ToolOutput[] };

export interface ProviderRequest {
    readonly apiKey: string;
    readonly model: string;
    readonly maxTokens: number;
    readonly tools: readonly ToolDefinition[];
    readonly messages: readonly Message[];
    readonly send: Fetch;
    /**
     * When set, the provider streams if it can and calls this with each piece of text as the
     * model writes it. It still returns the whole `Reply`. A provider without streaming may
     * ignore it.
     */
    readonly onText?: (text: string) => void;
}

/** Calls one LLM service once. Throws when the service answers with an error. */
export type Provider = (request: ProviderRequest) => Promise<Reply>;
