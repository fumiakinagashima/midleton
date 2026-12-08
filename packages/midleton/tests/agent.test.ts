import { describe, expect, test } from 'bun:test';
import { createApp, OpError, s } from '../src/index.js';

interface Sent {
    model: string;
    tools: Array<{ name: string; description?: string; input_schema: unknown }>;
    messages: Array<{ role: string; content: unknown }>;
}

const fakeClaude = (replies: unknown[]) => {
    const sent: Sent[] = [];
    const urls: string[] = [];
    const send = async (url: string, init: RequestInit): Promise<Response> => {
        urls.push(url);
        sent.push(JSON.parse(String(init.body)) as Sent);
        const reply = replies.shift();
        return reply instanceof Response ? reply : Response.json(reply);
    };
    return { sent, urls, send };
};

const app = createApp();

const greet = app.op({
    description: 'Say hello',
    input: s.object({ name: s.string() }),
    handler: (input) => ({ message: `Hello, ${input.name}!` }),
});
const secret = app.op({ handler: () => 'hidden' });
const missing = app.op({
    handler: () => {
        throw new OpError(404, 'Not found');
    },
});

app.expose(greet, { rest: 'POST /greet', agent: 'greet' })
    .expose(secret, { rest: 'GET /secret' })
    .expose(missing, { agent: 'missing' });

const options = { apiKey: 'test-key', model: 'claude-sonnet-5-5' };

const callGreet = {
    content: [{ type: 'tool_use', id: 'toolu_1', name: 'greet', input: { name: 'Taro' } }],
};

describe('app.ask', () => {
    test('returns the text of a reply that calls no tool', async () => {
        const { sent, urls, send } = fakeClaude([
            { content: [{ type: 'text', text: 'Hi there' }] },
        ]);
        const answer = await app.ask('Hello', { ...options, fetch: send });
        expect(answer).toBe('Hi there');
        expect(sent).toHaveLength(1);
        expect(urls).toEqual(['https://api.anthropic.com/v1/messages']);
        expect(sent[0]?.model).toBe('claude-sonnet-5-5');
        expect(sent[0]?.messages).toEqual([{ role: 'user', content: 'Hello' }]);
    });

    test('offers only the operations exposed with agent', async () => {
        const { sent, send } = fakeClaude([{ content: [{ type: 'text', text: 'ok' }] }]);
        await app.ask('Hello', { ...options, fetch: send });
        expect(sent[0]?.tools).toEqual([
            { name: 'greet', description: 'Say hello', input_schema: greet.input?.toJSONSchema() },
            { name: 'missing', input_schema: { type: 'object' } },
        ]);
    });

    test('runs a tool the model calls and sends the result back', async () => {
        const { sent, send } = fakeClaude([
            callGreet,
            { content: [{ type: 'text', text: 'Said hello to Taro.' }] },
        ]);
        const answer = await app.ask('Greet Taro', { ...options, fetch: send });
        expect(answer).toBe('Said hello to Taro.');
        expect(sent).toHaveLength(2);
        expect(sent[1]?.messages[1]).toEqual({ role: 'assistant', content: callGreet.content });
        expect(sent[1]?.messages[2]).toEqual({
            role: 'user',
            content: [
                {
                    type: 'tool_result',
                    tool_use_id: 'toolu_1',
                    content: '{"message":"Hello, Taro!"}',
                    is_error: false,
                },
            ],
        });
    });

    test('reports failing tools to the model as errors', async () => {
        const { sent, send } = fakeClaude([
            {
                content: [
                    { type: 'tool_use', id: 'a', name: 'missing', input: {} },
                    { type: 'tool_use', id: 'b', name: 'nope', input: {} },
                    { type: 'tool_use', id: 'c', name: 'greet', input: {} },
                ],
            },
            { content: [{ type: 'text', text: 'done' }] },
        ]);
        await app.ask('Try everything', { ...options, fetch: send });
        const results = sent[1]?.messages[2]?.content as Array<{
            content: string;
            is_error: boolean;
        }>;
        expect(results.map((result) => result.is_error)).toEqual([true, true, true]);
        expect(results[0]?.content).toBe('Not found');
        expect(results[1]?.content).toBe('Unknown tool');
    });

    test('gives up when the model keeps calling tools', async () => {
        const { sent, send } = fakeClaude([
            callGreet,
            callGreet,
            callGreet,
            callGreet,
            callGreet,
            callGreet,
        ]);
        await expect(app.ask('Loop', { ...options, fetch: send })).rejects.toThrow(
            'within 5 steps',
        );
        expect(sent).toHaveLength(5);
    });

    test('throws on an API error without leaking the key', async () => {
        const { send } = fakeClaude([new Response('nope', { status: 401 })]);
        const error = await app.ask('Hello', { ...options, fetch: send }).catch((e: Error) => e);
        expect((error as Error).message).toBe('Claude API error: 401');
    });
});
