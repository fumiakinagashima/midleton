import { describe, expect, test } from 'bun:test';
import { createApp, OpError, op, s } from '../src/index';

const hello = op({
    handler: () => ({ message: 'Hello, Midleton!' }),
});

const app = createApp().expose(hello, { rest: 'GET /hello' });

describe('REST', () => {
    test('returns the handler output as JSON', async () => {
        const response = await app.fetch(new Request('http://localhost/hello'));
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('application/json');
        expect(await response.json()).toEqual({ message: 'Hello, Midleton!' });
    });

    test('supports async handlers', async () => {
        const numbers = op({ handler: async () => [1, 2, 3] });
        const asyncApp = createApp().expose(numbers, { rest: 'GET /numbers' });
        const response = await asyncApp.fetch(new Request('http://localhost/numbers'));
        expect(await response.json()).toEqual([1, 2, 3]);
    });

    test('returns 404 for an unknown path', async () => {
        const response = await app.fetch(new Request('http://localhost/nope'));
        expect(response.status).toBe(404);
    });

    test('returns 404 for a different method', async () => {
        const response = await app.fetch(new Request('http://localhost/hello', { method: 'POST' }));
        expect(response.status).toBe(404);
    });

    test('returns 404 as problem details', async () => {
        const response = await app.fetch(new Request('http://localhost/nope'));
        expect(response.status).toBe(404);
        expect(response.headers.get('content-type')).toBe('application/problem+json');
        expect(await response.json()).toEqual({
            type: 'about:blank',
            title: 'Not Found',
            status: 404,
            detail: 'No route matches this request',
        });
    });

    test('returns 500 when the handler throws', async () => {
        const broken = op({
            handler: () => {
                throw new Error('secret internal detail');
            },
        });
        const brokenApp = createApp().expose(broken, { rest: 'GET /broken' });

        const response = await brokenApp.fetch(new Request('http://localhost/broken'));
        expect(response.status).toBe(500);
        expect(response.headers.get('content-type')).toBe('application/problem+json');
        const body = await response.json();
        expect(body).toEqual({
            type: 'about:blank',
            title: 'Internal Server Error',
            status: 500,
            detail: 'Internal error',
        });
        // The error message must not leak to the client.
        expect(JSON.stringify(body)).not.toContain('secret internal detail');
    });

    test('returns the status and message of an OpError', async () => {
        const missing = op({
            handler: () => {
                throw new OpError(404, 'User not found');
            },
        });
        const missingApp = createApp().expose(missing, { rest: 'GET /missing' });

        const response = await missingApp.fetch(new Request('http://localhost/missing'));
        expect(response.status).toBe(404);
        expect(response.headers.get('content-type')).toBe('application/problem+json');
        expect(await response.json()).toEqual({
            type: 'about:blank',
            title: 'Not Found',
            status: 404,
            detail: 'User not found',
        });
    });
});

describe('input validation', () => {
    const greet = op({
        input: s.object({ name: s.string() }),
        handler: (input) => ({ message: `Hello, ${input.name}!` }),
    });
    const greetApp = createApp().expose(greet, { rest: 'POST /greet' });

    const post = (body: string) =>
        greetApp.fetch(new Request('http://localhost/greet', { method: 'POST', body }));

    test('passes valid input to the handler', async () => {
        const response = await post(JSON.stringify({ name: 'Ada' }));
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ message: 'Hello, Ada!' });
    });

    test('returns 400 with issues for invalid input', async () => {
        const response = await post(JSON.stringify({ name: 42 }));
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({
            type: 'about:blank',
            title: 'Bad Request',
            status: 400,
            detail: 'Invalid input',
            issues: [{ path: ['name'], message: 'Expected string' }],
        });
    });

    test('returns 400 for a missing field', async () => {
        const response = await post('{}');
        expect(response.status).toBe(400);
    });

    test('returns 400 for a non-JSON body', async () => {
        const response = await post('not json');
        expect(response.status).toBe(400);
    });

    test('accepts a request without a body when the path supplies the input', async () => {
        const remove = op({
            input: s.object({ id: s.string() }),
            handler: (input) => ({ id: input.id }),
        });
        const removeApp = createApp().expose(remove, { rest: 'DELETE /items/:id' });
        const response = await removeApp.fetch(
            new Request('http://localhost/items/42', { method: 'DELETE' }),
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ id: '42' });
    });

    test('an empty body falls back to input validation, not Invalid JSON', async () => {
        const response = await post('');
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ detail: 'Invalid input' });
    });
});

describe('path parameters', () => {
    const getUser = op({
        input: s.object({ id: s.string() }),
        handler: (input) => ({ id: input.id }),
    });
    const usersApp = createApp()
        .expose(getUser, { rest: 'GET /users/:id' })
        .expose(getUser, { rest: 'POST /users/:id' });

    test('passes the path parameter as input', async () => {
        const response = await usersApp.fetch(new Request('http://localhost/users/42'));
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ id: '42' });
    });

    test('returns 404 when the parameter segment is missing', async () => {
        const response = await usersApp.fetch(new Request('http://localhost/users/'));
        expect(response.status).toBe(404);
    });

    test('path parameters win over the request body', async () => {
        const response = await usersApp.fetch(
            new Request('http://localhost/users/42', {
                method: 'POST',
                body: JSON.stringify({ id: '999' }),
            }),
        );
        expect(await response.json()).toEqual({ id: '42' });
    });

    test('passes env to the handler as ctx.env', async () => {
        const whoami = op({
            handler: (_input, ctx) => ({ greeting: ctx.env.GREETING }),
        });
        const app = createApp().expose(whoami, { rest: 'GET /whoami' });
        const response = await app.fetch(new Request('http://localhost/whoami'), {
            GREETING: 'hello',
        });
        expect(await response.json()).toEqual({ greeting: 'hello' });
    });
});

describe('query parameters', () => {
    const search = op({
        input: s.object({ q: s.string(), tag: s.optional(s.string()) }),
        handler: (input) => input,
    });
    const searchApp = createApp()
        .expose(search, { rest: 'GET /search' })
        .expose(search, { rest: 'POST /search' });

    test('passes query parameters as input', async () => {
        const response = await searchApp.fetch(
            new Request('http://localhost/search?q=abc&tag=news'),
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ q: 'abc', tag: 'news' });
    });

    test('returns 400 when a required query parameter is missing', async () => {
        const response = await searchApp.fetch(new Request('http://localhost/search'));
        expect(response.status).toBe(400);
    });

    test('the body wins over the query', async () => {
        const response = await searchApp.fetch(
            new Request('http://localhost/search?q=from-query', {
                method: 'POST',
                body: JSON.stringify({ q: 'from-body' }),
            }),
        );
        expect(await response.json()).toEqual({ q: 'from-body' });
    });

    test('the query fills fields the body leaves out', async () => {
        const response = await searchApp.fetch(
            new Request('http://localhost/search?tag=news', {
                method: 'POST',
                body: JSON.stringify({ q: 'abc' }),
            }),
        );
        expect(await response.json()).toEqual({ q: 'abc', tag: 'news' });
    });

    test('path parameters win over the query', async () => {
        const getUser = op({
            input: s.object({ id: s.string() }),
            handler: (input) => ({ id: input.id }),
        });
        const app = createApp().expose(getUser, { rest: 'GET /users/:id' });
        const response = await app.fetch(new Request('http://localhost/users/42?id=999'));
        expect(await response.json()).toEqual({ id: '42' });
    });

    test('coerces query strings for schemas that opt in', async () => {
        const listItems = op({
            input: s.object({
                limit: s.number({ coerce: true }),
                archived: s.optional(s.boolean({ coerce: true })),
            }),
            handler: (input) => ({ limit: input.limit, archived: input.archived ?? false }),
        });
        const app = createApp().expose(listItems, { rest: 'GET /items' });
        const response = await app.fetch(
            new Request('http://localhost/items?limit=10&archived=true'),
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ limit: 10, archived: true });
    });

    test('a query string is rejected for schemas that do not opt in', async () => {
        const strict = op({
            input: s.object({ limit: s.number() }),
            handler: (input) => ({ limit: input.limit }),
        });
        const app = createApp().expose(strict, { rest: 'GET /items' });
        const response = await app.fetch(new Request('http://localhost/items?limit=10'));
        expect(response.status).toBe(400);
    });
});

describe('typed env', () => {
    test('app.op types ctx.env from the app Env', async () => {
        interface Env {
            GREETING: string;
        }
        const app = createApp<Env>();
        const whoami = app.op({
            handler: (_input, ctx) => {
                // @ts-expect-error UNKNOWN is not part of Env
                ctx.env.UNKNOWN;
                return { greeting: ctx.env.GREETING.toUpperCase() };
            },
        });
        app.expose(whoami, { rest: 'GET /whoami' });

        const response = await app.fetch(new Request('http://localhost/whoami'), {
            GREETING: 'hello',
        });
        expect(await response.json()).toEqual({ greeting: 'HELLO' });
    });
});

describe('extend', () => {
    interface Env {
        GREETING: string;
    }

    test('extend() adds typed services to ctx for REST and MCP', async () => {
        const app = createApp<Env>().extend((env) => ({
            greeter: { greet: (name: string) => `${env.GREETING}, ${name}` },
        }));

        const hello = app.op({
            input: s.object({ name: s.string() }),
            handler: (input, ctx) => ctx.greeter.greet(input.name),
        });
        app.expose(hello, { rest: 'POST /hello', mcp: 'hello' });

        const rest = await app.fetch(
            new Request('http://localhost/hello', {
                method: 'POST',
                body: JSON.stringify({ name: 'Ann' }),
            }),
            { GREETING: 'Hi' },
        );
        expect(await rest.json()).toBe('Hi, Ann');
    });

    test('extend() factory runs once per request', async () => {
        let calls = 0;
        const app = createApp().extend(() => {
            calls++;
            return {};
        });
        app.expose(app.op({ handler: () => 'ok' }), { rest: 'GET /ping' });
        await app.fetch(new Request('http://localhost/ping'));
        await app.fetch(new Request('http://localhost/ping'));
        expect(calls).toBe(2);
    });

    test('ctx.greeter is not visible before extend()', () => {
        const app = createApp<Env>();
        app.op({
            // @ts-expect-error `greeter` is only on the ctx of an app that called extend()
            handler: (_input, ctx) => ctx.greeter,
        });
    });
});

describe('middleware', () => {
    const hello = op({
        handler: () => ({ hello: 'world' }),
    });

    test('wraps the response', async () => {
        const app = createApp()
            .use(async (_request, _ctx, next) => {
                const response = await next();
                response.headers.set('x-powered-by', 'midleton');
                return response;
            })
            .expose(hello, { rest: 'GET /hello' });
        const response = await app.fetch(new Request('http://localhost/hello'));
        expect(response.status).toBe(200);
        expect(response.headers.get('x-powered-by')).toBe('midleton');
        expect(await response.json()).toEqual({ hello: 'world' });
    });

    test('can stop the request by not calling next', async () => {
        let called = false;
        const guarded = op({
            handler: () => {
                called = true;
                return {};
            },
        });
        const app = createApp()
            .use(() => new Response('denied', { status: 401 }))
            .expose(guarded, { rest: 'GET /secret' });
        const response = await app.fetch(new Request('http://localhost/secret'));
        expect(response.status).toBe(401);
        expect(called).toBe(false);
    });

    test('runs in the order it was added, the first one outermost', async () => {
        const calls: string[] = [];
        const app = createApp()
            .use(async (_request, _ctx, next) => {
                calls.push('a before');
                const response = await next();
                calls.push('a after');
                return response;
            })
            .use(async (_request, _ctx, next) => {
                calls.push('b before');
                const response = await next();
                calls.push('b after');
                return response;
            })
            .expose(hello, { rest: 'GET /hello' });
        await app.fetch(new Request('http://localhost/hello'));
        expect(calls).toEqual(['a before', 'b before', 'b after', 'a after']);
    });

    test('also wraps MCP requests', async () => {
        const app = createApp()
            .use(() => new Response('denied', { status: 401 }))
            .expose(hello, { mcp: 'hello' });
        const response = await app.fetch(
            new Request('http://localhost/mcp', {
                method: 'POST',
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
            }),
        );
        expect(response.status).toBe(401);
    });

    test('receives ctx, including extend() services', async () => {
        let seen: string | undefined;
        const app = createApp()
            .extend(() => ({ greeter: 'hi' }))
            .use((_request, ctx, next) => {
                seen = ctx.greeter;
                return next();
            })
            .expose(hello, { rest: 'GET /hello' });
        await app.fetch(new Request('http://localhost/hello'));
        expect(seen).toBe('hi');
    });
});

describe('raw routes', () => {
    test('serves a raw route and returns its Response as is', async () => {
        const app = createApp().route('GET /health', () => new Response('ok'));
        const response = await app.fetch(new Request('http://localhost/health'));
        expect(response.status).toBe(200);
        expect(await response.text()).toBe('ok');
    });

    test('gives the handler the raw request body', async () => {
        const app = createApp().route('POST /webhooks/echo', async (request) => {
            return new Response(await request.text(), { status: 202 });
        });
        const response = await app.fetch(
            new Request('http://localhost/webhooks/echo', {
                method: 'POST',
                body: 'not json at all',
            }),
        );
        expect(response.status).toBe(202);
        expect(await response.text()).toBe('not json at all');
    });

    test('passes path parameters', async () => {
        const app = createApp().route('GET /files/:name', (_request, _ctx, params) => {
            return new Response(params.name);
        });
        const response = await app.fetch(new Request('http://localhost/files/report.pdf'));
        expect(await response.text()).toBe('report.pdf');
    });

    test('can return a redirect', async () => {
        const app = createApp().route('GET /callback', () => {
            return new Response(null, {
                status: 302,
                headers: { location: 'http://localhost/done' },
            });
        });
        const response = await app.fetch(new Request('http://localhost/callback'));
        expect(response.status).toBe(302);
        expect(response.headers.get('location')).toBe('http://localhost/done');
    });

    test('receives ctx, including env and extend() services', async () => {
        const app = createApp<{ SECRET: string }>()
            .extend(() => ({ greeter: 'hi' }))
            .route('GET /whoami', (_request, ctx) => {
                return new Response(`${ctx.greeter}:${ctx.env.SECRET}`);
            });
        const response = await app.fetch(new Request('http://localhost/whoami'), { SECRET: 's3' });
        expect(await response.text()).toBe('hi:s3');
    });

    test('returns 500 when the handler throws', async () => {
        const app = createApp().route('GET /boom', () => {
            throw new Error('secret detail');
        });
        const response = await app.fetch(new Request('http://localhost/boom'));
        expect(response.status).toBe(500);
        expect(await response.text()).not.toContain('secret detail');
    });

    test('middleware wraps raw routes too', async () => {
        const app = createApp()
            .use(() => new Response('denied', { status: 401 }))
            .route('GET /health', () => new Response('ok'));
        const response = await app.fetch(new Request('http://localhost/health'));
        expect(response.status).toBe(401);
    });

    test('an unknown path is still 404', async () => {
        const app = createApp().route('GET /health', () => new Response('ok'));
        const response = await app.fetch(new Request('http://localhost/nope'));
        expect(response.status).toBe(404);
    });
});
