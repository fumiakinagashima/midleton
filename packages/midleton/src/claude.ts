import type { Message, Provider } from './provider.js';
import { readEvents } from './sse.js';

export interface ClaudeConfig {
    /** Default: `https://api.anthropic.com/v1/messages`. */
    readonly url?: string;
    /** The `anthropic-version` header. Default: `2023-06-01`. */
    readonly version?: string;
}

interface ContentBlock {
    type: string;
    text?: string;
    id?: string;
    name?: string;
    input?: string;
}

interface StreamEvent {
    readonly type: string;
    readonly index?: number;
    readonly content_block?: ContentBlock;
    readonly delta?: {
        readonly type: string;
        readonly text?: string;
        readonly partial_json?: string;
    };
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

/** Builds the content blocks of a reply from its stream, passing each piece of text on. */
async function readContent(
    response: Response,
    onText: (text: string) => void,
): Promise<ContentBlock[]> {
    const blocks: ContentBlock[] = [];
    const partialInputs: string[] = [];
    let finished = false;
    for await (const event of readEvents(response)) {
        const { type, index = 0, content_block, delta } = event as StreamEvent;
        const block = blocks[index];
        if (type === 'content_block_start' && content_block !== undefined) {
            blocks[index] = { ...content_block };
        } else if (type === 'content_block_delta' && block !== undefined && delta !== undefined) {
            if (delta.type === 'text_delta' && delta.text !== undefined) {
                block.text = (block.text ?? '') + delta.text;
                onText(delta.text);
            } else if (delta.type === 'input_json_delta') {
                partialInputs[index] = (partialInputs[index] ?? '') + (delta.partial_json ?? '');
            }
        } else if (type === 'content_block_stop' && block?.type === 'tool_use') {
            block.input = JSON.parse(partialInputs[index] || '{}');
        } else if (type === 'message_stop') {
            finished = true;
        } else if (type === 'error') {
            throw new Error('Claude API error: stream');
        }
    }
    if (!finished) {
        throw new Error('Claude API error: stream ended early');
    }
    return blocks;
}

/** The Claude Messages API over `fetch`. */
export function claude(config: ClaudeConfig = {}): Provider {
    const url = config.url ?? 'https://api.anthropic.com/v1/messages';
    const version = config.version ?? '2023-06-01';
    return async ({ apiKey, model, maxTokens, tools, messages, send, onText }) => {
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
                ...(onText !== undefined && { stream: true }),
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
        const content =
            onText === undefined
                ? ((await response.json()) as { content: ContentBlock[] }).content
                : await readContent(response, onText);
        return {
            text: content.map((block) => block.text ?? '').join(''),
            calls: content
                .filter((block) => block.type === 'tool_use')
                .map((block) => ({
                    id: block.id ?? '',
                    name: block.name ?? '',
                    input: block.input ?? {},
                })),
            raw: content,
        };
    };
}
