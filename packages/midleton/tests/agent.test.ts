import { describe, expect, test } from 'bun:test';
import {
    type App,
    bearer,
    claude,
    createApp,
    type Message,
    OpError,
    type Provider,
    type Reply,
    s,
} from '../src/index.js';
import { fakeNamespace } from './fake-durable.js';

interface Sent {
    model: string;
    tools: Array<{ name: string; description?: string; input_schema: unknown }>;
    messages: Array<{ role: string; content: unknown }>;
    max_tokens: number;
    stream?: boolean;
}

const fakeClaude = (replies: unknown[]) => {
    const sent: Sent[] = [];
    const urls: string[] = [];
    const keys: Array<string | undefined> = [];
    const send = async (url: string, init: RequestInit): Promise<Response> => {
        urls.push(url);
        keys.push((init.headers as Record<string, string> | undefined)?.['x-api-key']);
        sent.push(JSON.parse(String(init.body)) as Sent);
        const reply = replies.shift();
        return reply instanceof Response ? reply : Response.json(reply);
    };
    return { sent, urls, keys, send };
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

describe('POST /agents/:name', () => {
    const makeAgentApp = (send: ReturnType<typeof fakeClaude>['send']): App => {
        const target = createApp();
        const hello = target.op({
            description: 'Say hello',
            input: s.object({ name: s.string() }),
            handler: (input) => ({ message: `Hello, ${input.name}!` }),
        });
        return target
            .expose(hello, { agent: 'greet' })
            .agent('assistant', { model: 'claude-sonnet-5-5', fetch: send });
    };

    const post = (
        target: App,
        body: string,
        env: Record<string, unknown> = { ANTHROPIC_API_KEY: 'test-key' },
    ) =>
        target.fetch(
            new Request('http://localhost/agents/assistant', { method: 'POST', body }),
            env,
        );

    test('answers a prompt, calling the exposed tool on the way', async () => {
        const { sent, urls, keys, send } = fakeClaude([
            callGreet,
            { content: [{ type: 'text', text: 'Said hello to Taro.' }] },
        ]);
        const response = await post(makeAgentApp(send), JSON.stringify({ prompt: 'Greet Taro' }));
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            answer: 'Said hello to Taro.',
            conversationId: expect.any(String),
        });
        expect(sent).toHaveLength(2);
        expect(urls[0]).toBe('https://api.anthropic.com/v1/messages');
        expect(keys[0]).toBe('test-key');
    });

    test('answers 500 without calling Claude when the API key is not set', async () => {
        const { sent, send } = fakeClaude([]);
        const response = await post(makeAgentApp(send), JSON.stringify({ prompt: 'Hi' }), {});
        expect(response.status).toBe(500);
        expect(sent).toHaveLength(0);
    });

    test('rejects a body without a prompt before calling Claude', async () => {
        const { sent, send } = fakeClaude([]);
        const target = makeAgentApp(send);
        expect((await post(target, '{}')).status).toBe(400);
        expect((await post(target, '{"prompt": ""}')).status).toBe(400);
        expect((await post(target, 'not json')).status).toBe(400);
        expect(sent).toHaveLength(0);
    });
});

describe('auth on the agent endpoint', () => {
    interface Caller {
        name: string;
    }

    const makeAuthApp = (send: ReturnType<typeof fakeClaude>['send']) => {
        const state = { ran: false };
        const target = createApp().authenticate(
            bearer<unknown, Caller>((token) =>
                token === 'taro' || token === 'admin' ? { name: token } : undefined,
            ),
        );
        const whoami = target.op({
            description: 'Return the caller',
            handler: (_input, ctx) => ({ caller: ctx.caller }),
        });
        const adminOnly = target.op({
            description: 'Admin only',
            authorize: (ctx) => ctx.caller.name === 'admin',
            handler: () => {
                state.ran = true;
                return 'done';
            },
        });
        const app = target
            .expose(whoami, { agent: 'whoami' })
            .expose(adminOnly, { agent: 'admin_only' })
            .agent('assistant', { model: 'claude-sonnet-5-5', fetch: send });
        return { app, state };
    };

    const call = (name: string) => ({
        content: [{ type: 'tool_use', id: 'toolu_1', name, input: {} }],
    });
    const done = { content: [{ type: 'text', text: 'done' }] };

    const post = (app: Pick<App, 'fetch'>, token?: string) =>
        app.fetch(
            new Request('http://localhost/agents/assistant', {
                method: 'POST',
                body: JSON.stringify({ prompt: 'Go' }),
                headers: token === undefined ? {} : { Authorization: `Bearer ${token}` },
            }),
            { ANTHROPIC_API_KEY: 'test-key' },
        );

    const toolResult = (sent: Array<{ messages: Array<{ content: unknown }> }>) => {
        const results = sent[1]?.messages[2]?.content as
            | Array<{ content: string; is_error: boolean }>
            | undefined;
        return results?.[0];
    };

    test('gives the tool the caller that authenticate() found', async () => {
        const { sent, send } = fakeClaude([call('whoami'), done]);
        const { app } = makeAuthApp(send);
        expect((await post(app, 'taro')).status).toBe(200);
        expect(toolResult(sent)?.content).toBe('{"caller":{"name":"taro"}}');
    });

    test('answers 401 without calling Claude when the token is missing or wrong', async () => {
        const { sent, send } = fakeClaude([]);
        const { app } = makeAuthApp(send);
        expect((await post(app)).status).toBe(401);
        expect((await post(app, 'stranger')).status).toBe(401);
        expect(sent).toHaveLength(0);
    });

    test('lets a tool run when authorize() allows the caller', async () => {
        const { sent, send } = fakeClaude([call('admin_only'), done]);
        const { app, state } = makeAuthApp(send);
        await post(app, 'admin');
        expect(state.ran).toBe(true);
        expect(toolResult(sent)?.is_error).toBe(false);
    });

    test('refuses a tool when authorize() rejects the caller', async () => {
        const { sent, send } = fakeClaude([call('admin_only'), done]);
        const { app, state } = makeAuthApp(send);
        await post(app, 'taro');
        expect(state.ran).toBe(false);
        expect(toolResult(sent)?.is_error).toBe(true);
        expect(toolResult(sent)?.content).toBe('Forbidden');
    });
});

describe('provider options', () => {
    test('runs the loop with any provider, not only Claude', async () => {
        const seen: Message[][] = [];
        const replies: Reply[] = [
            { text: '', calls: [{ id: 'c1', name: 'greet', input: { name: 'Taro' } }], raw: null },
            { text: 'Done', calls: [], raw: null },
        ];
        const provider: Provider = async (request) => {
            seen.push([...request.messages]);
            return replies.shift() as Reply;
        };
        const answer = await app.ask('Greet Taro', { ...options, provider });
        expect(answer).toBe('Done');
        expect(seen[1]?.[2]).toEqual({
            role: 'tool',
            results: [{ id: 'c1', content: '{"message":"Hello, Taro!"}', isError: false }],
        });
    });

    test('takes maxTokens and maxSteps', async () => {
        const { sent, send } = fakeClaude([callGreet, callGreet, callGreet]);
        await expect(
            app.ask('Loop', { ...options, fetch: send, maxTokens: 256, maxSteps: 2 }),
        ).rejects.toThrow('within 2 steps');
        expect(sent.map((body) => body.max_tokens)).toEqual([256, 256]);
    });

    test('claude() takes the URL and the API version', async () => {
        const seen: Array<{ url: string; version: string | undefined }> = [];
        const send = async (url: string, init: RequestInit): Promise<Response> => {
            const headers = init.headers as Record<string, string>;
            seen.push({ url, version: headers['anthropic-version'] });
            return Response.json({ content: [{ type: 'text', text: 'ok' }] });
        };
        await app.ask('Hi', {
            ...options,
            fetch: send,
            provider: claude({ url: 'http://localhost/v1/messages', version: '2099-01-01' }),
        });
        expect(seen).toEqual([{ url: 'http://localhost/v1/messages', version: '2099-01-01' }]);
    });
});

describe('conversation history on the agent endpoint', () => {
    interface Answer {
        answer?: string;
        conversationId?: string;
    }

    const text = (value: string) => ({ content: [{ type: 'text', text: value }] });

    const makeApp = (send: ReturnType<typeof fakeClaude>['send']) =>
        createApp().agent('assistant', { model: 'claude-sonnet-5-5', fetch: send });

    const ask = async (target: Pick<App, 'fetch'>, body: object) => {
        const response = await target.fetch(
            new Request('http://localhost/agents/assistant', {
                method: 'POST',
                body: JSON.stringify(body),
            }),
            { ANTHROPIC_API_KEY: 'test-key' },
        );
        return { status: response.status, body: (await response.json()) as Answer };
    };

    test('the same conversationId continues the conversation', async () => {
        const { sent, send } = fakeClaude([text('Nice to meet you, Taro.'), text('Taro.')]);
        const target = makeApp(send);
        const first = await ask(target, { prompt: 'My name is Taro' });
        expect(first.body.conversationId).toEqual(expect.any(String));
        const second = await ask(target, {
            prompt: 'What is my name?',
            conversationId: first.body.conversationId,
        });
        expect(second.body.answer).toBe('Taro.');
        expect(second.body.conversationId).toBe(first.body.conversationId);
        expect(sent[1]?.messages).toEqual([
            { role: 'user', content: 'My name is Taro' },
            { role: 'assistant', content: text('Nice to meet you, Taro.').content },
            { role: 'user', content: 'What is my name?' },
        ]);
    });

    test('another conversationId starts a fresh conversation and is returned as given', async () => {
        const { sent, send } = fakeClaude([text('one'), text('two')]);
        const target = makeApp(send);
        await ask(target, { prompt: 'First' });
        const other = await ask(target, { prompt: 'Second', conversationId: 'other' });
        expect(other.body.conversationId).toBe('other');
        expect(sent[1]?.messages).toEqual([{ role: 'user', content: 'Second' }]);
    });

    test('without a conversationId every request starts fresh with a new id', async () => {
        const { sent, send } = fakeClaude([text('one'), text('two')]);
        const target = makeApp(send);
        const first = await ask(target, { prompt: 'First' });
        const second = await ask(target, { prompt: 'Second' });
        expect(second.body.conversationId).not.toBe(first.body.conversationId);
        expect(sent[1]?.messages).toEqual([{ role: 'user', content: 'Second' }]);
    });

    test('a failed request leaves the history as it was', async () => {
        const { sent, send } = fakeClaude([
            text('one'),
            new Response('overloaded', { status: 500 }),
            text('three'),
        ]);
        const target = makeApp(send);
        const first = await ask(target, { prompt: 'First' });
        const failed = await ask(target, {
            prompt: 'Second',
            conversationId: first.body.conversationId,
        });
        expect(failed.status).toBe(500);
        const third = await ask(target, {
            prompt: 'Third',
            conversationId: first.body.conversationId,
        });
        expect(third.status).toBe(200);
        expect(sent[2]?.messages).toEqual([
            { role: 'user', content: 'First' },
            { role: 'assistant', content: text('one').content },
            { role: 'user', content: 'Third' },
        ]);
    });

    test('rejects a conversationId that is empty or not a string before calling Claude', async () => {
        const { sent, send } = fakeClaude([]);
        const target = makeApp(send);
        expect((await ask(target, { prompt: 'Hi', conversationId: '' })).status).toBe(400);
        expect((await ask(target, { prompt: 'Hi', conversationId: 7 })).status).toBe(400);
        expect(sent).toHaveLength(0);
    });
});

describe('streaming on the agent endpoint', () => {
    const sse = (...events: Array<Record<string, unknown> & { type: string }>) =>
        new Response(
            events
                .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
                .join(''),
            { headers: { 'content-type': 'text/event-stream' } },
        );
    const start = (index: number, block: object) => ({
        type: 'content_block_start',
        index,
        content_block: block,
    });
    const delta = (index: number, change: object) => ({
        type: 'content_block_delta',
        index,
        delta: change,
    });
    const stop = (index: number) => ({ type: 'content_block_stop', index });
    const textBlock = (...pieces: string[]) => [
        start(0, { type: 'text', text: '' }),
        ...pieces.map((text) => delta(0, { type: 'text_delta', text })),
        stop(0),
    ];
    const textStream = (...pieces: string[]) =>
        sse(
            { type: 'message_start', message: {} },
            ...textBlock(...pieces),
            { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
            { type: 'message_stop' },
        );
    const toolStream = (preface: string) =>
        sse(
            { type: 'message_start', message: {} },
            ...textBlock(preface),
            start(1, { type: 'tool_use', id: 'toolu_1', name: 'greet', input: {} }),
            delta(1, { type: 'input_json_delta', partial_json: '{"na' }),
            delta(1, { type: 'input_json_delta', partial_json: 'me":"Taro"}' }),
            stop(1),
            { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
            { type: 'message_stop' },
        );

    const makeApp = (send: ReturnType<typeof fakeClaude>['send']) => {
        const target = createApp();
        const hello = target.op({
            description: 'Say hello',
            input: s.object({ name: s.string() }),
            handler: (input) => ({ message: `Hello, ${input.name}!` }),
        });
        return target
            .expose(hello, { agent: 'greet' })
            .agent('assistant', { model: 'claude-sonnet-5-5', fetch: send });
    };

    const post = (target: Pick<App, 'fetch'>, body: object, stream = true) =>
        target.fetch(
            new Request('http://localhost/agents/assistant', {
                method: 'POST',
                headers: stream ? { accept: 'text/event-stream' } : {},
                body: JSON.stringify(body),
            }),
            { ANTHROPIC_API_KEY: 'test-key' },
        );

    const parseEvents = async (response: Response) =>
        (await response.text())
            .split('\n\n')
            .filter((block) => block !== '')
            .map((block) => {
                const [event, data] = block.split('\n');
                return {
                    event: event?.slice(7),
                    data: JSON.parse(data?.slice(6) ?? 'null') as unknown,
                };
            });

    test('streams the text as it is written, then the conversationId', async () => {
        const { sent, send } = fakeClaude([
            textStream('Hel', 'lo'),
            { content: [{ type: 'text', text: 'Again' }] },
        ]);
        const target = makeApp(send);
        const response = await post(target, { prompt: 'Hi' });
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toBe('text/event-stream');
        const events = await parseEvents(response);
        expect(sent[0]?.stream).toBe(true);
        expect(events).toHaveLength(3);
        expect(events.slice(0, 2)).toEqual([
            { event: 'text', data: { text: 'Hel' } },
            { event: 'text', data: { text: 'lo' } },
        ]);
        expect(events[2]?.event).toBe('done');
        const done = events[2]?.data as { conversationId: string } | undefined;
        const conversationId = done?.conversationId;

        // The streamed reply is in the history: a plain JSON request continues it.
        const next = await post(target, { prompt: 'More', conversationId }, false);
        expect(next.status).toBe(200);
        expect(sent[1]?.stream).toBeUndefined();
        expect(sent[1]?.messages).toEqual([
            { role: 'user', content: 'Hi' },
            { role: 'assistant', content: [{ type: 'text', text: 'Hello' }] },
            { role: 'user', content: 'More' },
        ]);
    });

    test('runs a tool whose input arrives in pieces, and streams the next step', async () => {
        const { sent, send } = fakeClaude([toolStream('Let me greet.'), textStream('Done')]);
        const response = await post(makeApp(send), { prompt: 'Greet Taro' });
        const events = await parseEvents(response);
        expect(events.map((event) => event.event)).toEqual(['text', 'text', 'done']);
        expect(events.slice(0, 2).map((event) => event.data)).toEqual([
            { text: 'Let me greet.' },
            { text: 'Done' },
        ]);
        expect(sent[1]?.messages[1]).toEqual({
            role: 'assistant',
            content: [
                { type: 'text', text: 'Let me greet.' },
                { type: 'tool_use', id: 'toolu_1', name: 'greet', input: { name: 'Taro' } },
            ],
        });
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

    test('an API error ends the stream with an error event and keeps the history', async () => {
        const { sent, send } = fakeClaude([
            new Response('overloaded', { status: 500 }),
            textStream('ok'),
        ]);
        const target = makeApp(send);
        const failed = await post(target, { prompt: 'First', conversationId: 'c1' });
        expect(failed.status).toBe(200);
        expect(await parseEvents(failed)).toEqual([
            { event: 'error', data: { message: 'Agent failed' } },
        ]);
        const retry = await post(target, { prompt: 'Second', conversationId: 'c1' });
        expect((await parseEvents(retry)).map((event) => event.event)).toEqual(['text', 'done']);
        expect(sent[1]?.messages).toEqual([{ role: 'user', content: 'Second' }]);
    });

    test('a stream that ends before message_stop is an error, not a finished answer', async () => {
        const { send } = fakeClaude([sse(...textBlock('partial'))]);
        const events = await parseEvents(await post(makeApp(send), { prompt: 'Hi' }));
        expect(events.map((event) => event.event)).toEqual(['text', 'error']);
    });

    test('an error event from Claude does not leak its details', async () => {
        const { send } = fakeClaude([
            sse({
                type: 'error',
                error: { type: 'overloaded_error', message: 'secret detail' },
            }),
        ]);
        const events = await parseEvents(await post(makeApp(send), { prompt: 'Hi' }));
        expect(events).toEqual([{ event: 'error', data: { message: 'Agent failed' } }]);
    });

    test('a bad body gets a plain 400 before any stream starts', async () => {
        const { sent, send } = fakeClaude([]);
        const response = await post(makeApp(send), {});
        expect(response.status).toBe(400);
        expect(response.headers.get('content-type')).toBe('application/problem+json');
        expect(sent).toHaveLength(0);
    });
});

describe('history in a Durable Object', () => {
    const text = (value: string) => ({ content: [{ type: 'text', text: value }] });

    const makeApp = (send: ReturnType<typeof fakeClaude>['send']) =>
        createApp().agent('assistant', {
            model: 'claude-sonnet-5-5',
            fetch: send,
            history: 'CONVERSATIONS',
        });

    const post = (
        target: Pick<App, 'fetch'>,
        body: object,
        env: Record<string, unknown>,
        headers: Record<string, string> = {},
    ) =>
        target.fetch(
            new Request('http://localhost/agents/assistant', {
                method: 'POST',
                headers,
                body: JSON.stringify(body),
            }),
            env,
        );

    test('continues a conversation after the app restarted', async () => {
        const namespace = fakeNamespace();
        const env = { ANTHROPIC_API_KEY: 'test-key', CONVERSATIONS: namespace };
        const first = fakeClaude([text('Nice to meet you, Taro.')]);
        const reply = await post(
            makeApp(first.send),
            { prompt: 'My name is Taro', conversationId: 'c1' },
            env,
        );
        expect(reply.status).toBe(200);

        // A new app has an empty memory: only the Durable Object can supply the history.
        const second = fakeClaude([text('Taro.')]);
        await post(makeApp(second.send), { prompt: 'What is my name?', conversationId: 'c1' }, env);
        expect(second.sent[0]?.messages).toEqual([
            { role: 'user', content: 'My name is Taro' },
            { role: 'assistant', content: text('Nice to meet you, Taro.').content },
            { role: 'user', content: 'What is my name?' },
        ]);
        expect(new Set(namespace.names)).toEqual(new Set(['assistant:c1']));
    });

    test('a failed request is not stored', async () => {
        const env = { ANTHROPIC_API_KEY: 'test-key', CONVERSATIONS: fakeNamespace() };
        const { sent, send } = fakeClaude([
            new Response('overloaded', { status: 500 }),
            text('ok'),
        ]);
        const target = makeApp(send);
        const failed = await post(target, { prompt: 'First', conversationId: 'c1' }, env);
        expect(failed.status).toBe(500);
        const retry = await post(target, { prompt: 'Second', conversationId: 'c1' }, env);
        expect(retry.status).toBe(200);
        expect(sent[1]?.messages).toEqual([{ role: 'user', content: 'Second' }]);
    });

    test('a streamed answer is stored too', async () => {
        const env = { ANTHROPIC_API_KEY: 'test-key', CONVERSATIONS: fakeNamespace() };
        const streamed = new Response(
            [
                {
                    type: 'content_block_start',
                    index: 0,
                    content_block: { type: 'text', text: '' },
                },
                {
                    type: 'content_block_delta',
                    index: 0,
                    delta: { type: 'text_delta', text: 'Hello' },
                },
                { type: 'content_block_stop', index: 0 },
                { type: 'message_stop' },
            ]
                .map((event) => `data: ${JSON.stringify(event)}\n\n`)
                .join(''),
        );
        const { sent, send } = fakeClaude([streamed, text('Again')]);
        const target = makeApp(send);
        const response = await post(target, { prompt: 'Hi', conversationId: 'c1' }, env, {
            accept: 'text/event-stream',
        });
        // Read the stream to its end: the history is stored just before `done`.
        expect(await response.text()).toContain('event: done');
        await post(target, { prompt: 'More', conversationId: 'c1' }, env);
        expect(sent[1]?.messages).toEqual([
            { role: 'user', content: 'Hi' },
            { role: 'assistant', content: [{ type: 'text', text: 'Hello' }] },
            { role: 'user', content: 'More' },
        ]);
    });

    test('answers 500 without calling Claude when the binding is missing', async () => {
        const { sent, send } = fakeClaude([]);
        const response = await post(
            makeApp(send),
            { prompt: 'Hi' },
            { ANTHROPIC_API_KEY: 'test-key' },
        );
        expect(response.status).toBe(500);
        expect(sent).toHaveLength(0);
    });
});
