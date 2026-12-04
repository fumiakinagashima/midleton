import { describe, expect, test } from 'bun:test';
import { createApp, OpError, op, s } from '../src/index.js';

const greet = op({
    input: s.object({ name: s.string() }),
    handler: (input) => ({ message: `Hello, ${input.name}!` }),
});

const app = createApp().expose(greet, { rest: 'POST /greet', mcp: 'greet' });

interface Rpc {
    // biome-ignore lint/suspicious/noExplicitAny: test helper, shapes are asserted below
    result: any;
    error: { code: number };
}

const rpc = async (body: unknown): Promise<Rpc> => {
    const response = await app.fetch(
        new Request('http://localhost/mcp', { method: 'POST', body: JSON.stringify(body) }),
    );
    return (await response.json()) as Rpc;
};

describe('MCP', () => {
    test('tools/list returns the tool with its JSON Schema', async () => {
        const res = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
        expect(res.result).toEqual({
            tools: [
                {
                    name: 'greet',
                    inputSchema: {
                        type: 'object',
                        properties: { name: { type: 'string' } },
                        required: ['name'],
                    },
                },
            ],
        });
    });

    test('tools/call runs the handler', async () => {
        const res = await rpc({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'greet', arguments: { name: 'Taro' } },
        });
        expect(res.result.content[0].text).toBe('{"message":"Hello, Taro!"}');
    });

    test('tools/call reports invalid arguments as a tool error', async () => {
        const res = await rpc({
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'greet', arguments: {} },
        });
        expect(res.result.isError).toBe(true);
    });

    test('unknown tool and unknown method are JSON-RPC errors', async () => {
        const tool = await rpc({
            jsonrpc: '2.0',
            id: 4,
            method: 'tools/call',
            params: { name: 'x' },
        });
        expect(tool.error.code).toBe(-32602);
        const method = await rpc({ jsonrpc: '2.0', id: 5, method: 'nope' });
        expect(method.error.code).toBe(-32601);
    });

    test('REST still works for the same op', async () => {
        const response = await app.fetch(
            new Request('http://localhost/greet', { method: 'POST', body: '{"name":"A"}' }),
        );
        expect(await response.json()).toEqual({ message: 'Hello, A!' });
    });

    const callTool = async (handler: () => never) => {
        const failing = createApp().expose(op({ handler }), { mcp: 'fail' });
        const response = await failing.fetch(
            new Request('http://localhost/mcp', {
                method: 'POST',
                body: JSON.stringify({
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'tools/call',
                    params: { name: 'fail', arguments: {} },
                }),
            }),
        );
        return ((await response.json()) as Rpc).result;
    };

    test('an OpError becomes a tool error with its message', async () => {
        const result = await callTool(() => {
            throw new OpError(404, 'User not found');
        });
        expect(result).toEqual({
            content: [{ type: 'text', text: 'User not found' }],
            isError: true,
        });
    });

    test('an unexpected error becomes a generic tool error', async () => {
        const result = await callTool(() => {
            throw new Error('secret internal detail');
        });
        expect(result).toEqual({
            content: [{ type: 'text', text: 'Internal error' }],
            isError: true,
        });
    });

    test('tools/call passes env to the handler', async () => {
        const app = createApp().expose(
            op({ handler: (_input, ctx) => ({ greeting: ctx.env.GREETING }) }),
            { mcp: 'whoami' },
        );
        const response = await app.fetch(
            new Request('http://localhost/mcp', {
                method: 'POST',
                body: JSON.stringify({
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'tools/call',
                    params: { name: 'whoami' },
                }),
            }),
            { GREETING: 'hello' },
        );
        const res = (await response.json()) as { result: { content: [{ text: string }] } };
        expect(JSON.parse(res.result.content[0].text)).toEqual({ greeting: 'hello' });
    });

    test('tools/list includes the description when the op has one', async () => {
        const described = createApp().expose(
            op({ description: 'Says hello.', handler: () => 'hi' }),
            { mcp: 'hello' },
        );
        const response = await described.fetch(
            new Request('http://localhost/mcp', {
                method: 'POST',
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
            }),
        );
        const res = (await response.json()) as { result: { tools: [{ description?: string }] } };
        expect(res.result.tools[0].description).toBe('Says hello.');
    });

    test('extend() services are available on ctx for MCP', async () => {
        interface Env {
            GREETING: string;
        }
        const extended = createApp<Env>().extend((env) => ({
            greeter: { greet: (name: string) => `${env.GREETING}, ${name}` },
        }));
        const hello = extended.op({
            input: s.object({ name: s.string() }),
            handler: (input, ctx) => ({ message: ctx.greeter.greet(input.name) }),
        });
        extended.expose(hello, { mcp: 'hello' });

        const response = await extended.fetch(
            new Request('http://localhost/mcp', {
                method: 'POST',
                body: JSON.stringify({
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'tools/call',
                    params: { name: 'hello', arguments: { name: 'Ann' } },
                }),
            }),
            { GREETING: 'Hi' },
        );
        const res = (await response.json()) as Rpc;
        expect(res.result.content[0].text).toBe(`{"message":"Hi, Ann"}`);
    });

    test('initialize echoes a supported protocol version', async () => {
        const res = await rpc({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
                protocolVersion: '2025-06-18',
                capabilities: {},
                clientInfo: { name: 'test', version: '1.0.0' },
            },
        });
        expect(res.result).toEqual({
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'midleton', version: '0.0.0' },
        });
    });

    test('initialize answers with the latest version when the requested one is unknown', async () => {
        const res = await rpc({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: { protocolVersion: '1999-01-01' },
        });
        expect(res.result.protocolVersion).toBe('2025-11-25');
    });

    test('initialize without params still answers', async () => {
        const res = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize' });
        expect(res.result.protocolVersion).toBe('2025-11-25');
    });

    test('ping answers with an empty result', async () => {
        const res = await rpc({ jsonrpc: '2.0', id: 7, method: 'ping' });
        expect(res.result).toEqual({});
    });

    test('a notification gets 202 with no body', async () => {
        const response = await app.fetch(
            new Request('http://localhost/mcp', {
                method: 'POST',
                body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
            }),
        );
        expect(response.status).toBe(202);
        expect(await response.text()).toBe('');
    });
    
    const withVersion = (version: string, body: unknown): Promise<Response> =>
        Promise.resolve(
            app.fetch(
                new Request('http://localhost/mcp', {
                    method: 'POST',
                    headers: { 'MCP-Protocol-Version': version },
                    body: JSON.stringify(body),
                }),
            ),
        );

    test('a supported MCP-Protocol-Version header is accepted', async () => {
        const response = await withVersion('2025-06-18', {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/list',
        });
        expect(response.status).toBe(200);
    });

    test('an unsupported MCP-Protocol-Version header gives 400', async () => {
        const response = await withVersion('1999-01-01', {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/list',
        });
        expect(response.status).toBe(400);
        const body = (await response.json()) as Rpc;
        expect(body.error.code).toBe(-32600);
    });

    test('initialize ignores the header, because the version is negotiated there', async () => {
        const response = await withVersion('1999-01-01', {
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: { protocolVersion: '2025-11-25' },
        });
        expect(response.status).toBe(200);
    });

});
