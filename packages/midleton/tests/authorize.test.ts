import { describe, expect, test } from 'bun:test';
import { bearer, createApp, s } from '../src/index.js';

interface User {
    readonly id: string;
    readonly role: 'admin' | 'member';
}

const users: Record<string, User> = {
    'admin-token': { id: 'u_1', role: 'admin' },
    'member-token': { id: 'u_2', role: 'member' },
};

function build(calls: string[] = []) {
    const app = createApp().authenticate(bearer((token) => users[token]));

    const deleteUser = app.op({
        description: 'Deletes a user. Admins only.',
        // `ctx.caller` is typed as `User` here.
        authorize: (ctx) => ctx.caller.role === 'admin',
        input: s.object({ id: s.string() }),
        handler: (input) => {
            calls.push(input.id);
            return { deleted: input.id };
        },
    });

    const whoami = app.op({
        handler: (_input, ctx) => ({ id: ctx.caller.id }),
    });

    const asyncCheck = app.op({
        authorize: async (ctx) => ctx.caller.role === 'admin',
        handler: () => ({ ok: true }),
    });

    const broken = app.op({
        authorize: () => {
            throw new Error('database is down');
        },
        handler: () => ({ ok: true }),
    });

    return app
        .expose(deleteUser, { rest: 'POST /users/delete', mcp: 'delete_user' })
        .expose(whoami, { rest: 'GET /whoami' })
        .expose(asyncCheck, { rest: 'GET /async' })
        .expose(broken, { rest: 'GET /broken' });
}

function request(path: string, token: string, init: RequestInit = {}) {
    return new Request(`http://localhost${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    });
}

function deleteRequest(token: string, body: unknown = { id: 'u_9' }) {
    return request('/users/delete', token, { method: 'POST', body: JSON.stringify(body) });
}

describe('authorize over REST', () => {
    test('runs the handler when authorize returns true', async () => {
        const calls: string[] = [];
        const response = await build(calls).fetch(deleteRequest('admin-token'));
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ deleted: 'u_9' });
        expect(calls).toEqual(['u_9']);
    });

    test('answers 403 as a problem and skips the handler when it returns false', async () => {
        const calls: string[] = [];
        const response = await build(calls).fetch(deleteRequest('member-token'));
        expect(response.status).toBe(403);
        expect(response.headers.get('Content-Type')).toBe('application/problem+json');
        expect(await response.json()).toMatchObject({ status: 403, title: 'Forbidden' });
        expect(calls).toEqual([]);
    });

    test('an operation without authorize is open to any authenticated caller', async () => {
        const response = await build().fetch(request('/whoami', 'member-token'));
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ id: 'u_2' });
    });

    test('supports an async authorize', async () => {
        const app = build();
        expect((await app.fetch(request('/async', 'admin-token'))).status).toBe(200);
        expect((await app.fetch(request('/async', 'member-token'))).status).toBe(403);
    });

    test('an authorize that throws gives 403, not 500', async () => {
        const response = await build().fetch(request('/broken', 'admin-token'));
        expect(response.status).toBe(403);
    });

    test('is checked before input validation, so a refused caller learns nothing about the schema', async () => {
        const response = await build().fetch(deleteRequest('member-token', { wrong: 1 }));
        expect(response.status).toBe(403);
    });

    test('authentication still comes first: no token gives 401, not 403', async () => {
        const response = await build().fetch(
            new Request('http://localhost/users/delete', { method: 'POST', body: '{}' }),
        );
        expect(response.status).toBe(401);
    });
});

describe('authorize over MCP', () => {
    function call(token: string, args: unknown = { id: 'u_9' }) {
        return request('/mcp', token, {
            method: 'POST',
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'tools/call',
                params: { name: 'delete_user', arguments: args },
            }),
        });
    }

    test('runs the tool when authorize returns true', async () => {
        const calls: string[] = [];
        const response = await build(calls).fetch(call('admin-token'));
        expect(await response.json()).toMatchObject({
            result: { content: [{ type: 'text', text: '{"deleted":"u_9"}' }] },
        });
        expect(calls).toEqual(['u_9']);
    });

    test('returns a tool error and skips the handler when it returns false', async () => {
        const calls: string[] = [];
        const response = await build(calls).fetch(call('member-token'));
        expect(await response.json()).toMatchObject({
            result: { content: [{ type: 'text', text: 'Forbidden' }], isError: true },
        });
        expect(calls).toEqual([]);
    });

    test('is checked before input validation', async () => {
        const response = await build().fetch(call('member-token', { wrong: 1 }));
        expect(await response.json()).toMatchObject({
            result: { content: [{ type: 'text', text: 'Forbidden' }], isError: true },
        });
    });
});
