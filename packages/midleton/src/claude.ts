import type { Message, Provider } from './provider.js';

export interface ClaudeConfig {
    /** Default: `https://api.anthropic.com/v1/messages`. */
    readonly url?: string;
    /** The `anthropic-version` header. Default: `2023-06-01`. */
    readonly version?: string;
}

interface ContentBlock {
    readonly type: string;
    readonly text?: string;
    readonly id?: string;
    readonly name?: string;
    readonly input?: string;
}

function toClaudeMessage(message: Message): { role: string; content: unknown } {
    switch (message.role) {
        case 'user':
            return { role: 'user', content: message.text };
        case 'assistant':
            return { role: 'assistant', content: message.reply.raw };
        case 'tool':
            return {
                role: 'user',
                content: message.results.map((result) => ({
                    type: 'tool_result',
                    tool_use_id: result.id,
                    content: result.content,
                    is_error: result.isError,
                })),
            };
    }
}

/** The Claude Messages API over `fetch`. */
export function claude(config: ClaudeConfig = {}): Provider {
    const url = config.url ?? 'https://api.anthropic.com/v1/messages';
    const version = config.version ?? '2023-06-01';
    return async ({ apiKey, model, maxTokens, tools, messages, send }) => {
        const response = await send(url, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'x-api-key': apiKey,
                'anthropic-version': version,
            },
            body: JSON.stringify({
                model,
                max_tokens: maxTokens,
                tools: tools.map((tool) => ({
                    name: tool.name,
                    description: tool.description,
                    input_schema: tool.inputSchema,
                })),
                messages: messages.map(toClaudeMessage),
            }),
        });
        if (!response.ok) {
            // The status only: the key and the response body out of error messages.
            throw new Error(`Claude API error: ${response.status}`);
        }
        const body = (await response.json()) as { content: readonly ContentBlock[] };
        return {
            text: body.content.map((block) => block.text ?? '').join(''),
            calls: body.content
                .filter((block) => block.type === 'tool_use')
                .map((block) => ({
                    id: block.id ?? '',
                    name: block.name ?? '',
                    input: block.input ?? {},
                })),
            raw: body.content,
        };
    };
}
