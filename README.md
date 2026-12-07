# Midleton

A lightweight, dependency-free backend framework for AI-native apps on Cloudflare Workers.

Define an **operation** once (description, input schema, handler). Midleton serves it as a REST endpoint and as an MCP tool.

> **Status: pre-release.** The API can still change. Midleton is not published to npm yet; see [Try it](#try-it).

## Example

```ts
import { createApp, s } from 'midleton';

const app = createApp();

const greet = app.op({
    description: 'Say hello to someone',
    input: s.object({
        name: s.string({ minLength: 1 }).describe('Who to greet'),
    }),
    handler: (input) => ({ message: `Hello, ${input.name}!` }),
});

app.expose(greet, { rest: 'POST /greet', mcp: 'greet' });

export default { fetch: app.fetch };
```

The same `greet` operation now answers on two surfaces:

```sh
# REST
curl -X POST http://localhost:8787/greet \
  -H 'Content-Type: application/json' \
  -d '{"name": "Taro"}'

# MCP (Streamable HTTP, JSON-RPC)
curl -X POST http://localhost:8787/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "greet", "arguments": {"name": "Taro"}}}'
```

Invalid input is rejected before your handler runs: REST answers `400` with an [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem, and MCP answers with a tool error. The input schema is also published as JSON Schema through MCP `tools/list`.

For a complete app with D1, `extend()` and full CRUD, see [`examples/todo`](examples/todo).

## What is in it

- **Operations**: one `op()` definition, exposed as REST and MCP with `expose()`. Raw routes (`app.route()`) remain for webhooks and other cases that are not operations.
- **Schema builder `s`**: `string`, `number`, `boolean`, `object`, `array`, `enum` and `optional`, with `minLength`/`maxLength`, `min`/`max`, `coerce` (for query strings) and `.describe()`. Types are inferred with `Infer<typeof schema>`.
- **REST input**: assembled from the JSON body, path parameters (`/todos/:id`) and query parameters. Path beats body, body beats query.
- **Typed context**: `createApp<Env>()` types `ctx.env`; `app.extend((env) => ({ db: env.DB }))` adds your own services to `ctx`.
- **Middleware**: `app.use((request, ctx, next) => Response)`. It wraps REST, MCP and raw routes.
- **Auth**: `app.authenticate(bearer(verify))` or your own `Authenticator` sets a typed `ctx.caller`. A per-operation `authorize(ctx)` hook answers `403` (REST) or a tool error (MCP).
- **MCP**: `initialize`, `ping`, `tools/list` and `tools/call` over Streamable HTTP, stateless. Protocol versions 2025-11-25, 2025-06-18 and 2025-03-26.
- **Errors**: `throw new OpError(404, 'Not found')` becomes an RFC 9457 problem.
- **No runtime dependencies.** The library is about 3 KiB gzipped.

Not done yet: Cloudflare Access authentication, `.meta()` on schemas, the 2026-07-28 MCP revision, the agent runtime and MCP Apps UI.

## Requirements

- Cloudflare Workers (or any runtime with the standard `Request` and `Response`).
- TypeScript 6 or later is recommended. TypeScript 5.0 or later also works. Older versions cannot read the type declarations.

## Try it

Midleton is a Bun workspace. Clone it and build the package:

```sh
git clone https://github.com/fumiakinagashima/midleton.git
cd midleton
bun install
bun run build
```

Then run the sample app on Workers (local D1, no Cloudflare account needed):

```sh
cd examples/todo
bunx wrangler d1 migrations apply DB --local
bunx wrangler dev
```

The example is served at `http://localhost:8787`: `GET /todos` for REST and `POST /mcp` for MCP. `examples/todo` imports `midleton` from `dist`, so run `bun run build` again after changing `packages/midleton/src`.

## Development

```sh
bun test            # unit tests
bun run typecheck   # tsc --noEmit
bun run build       # emits packages/midleton/dist
bunx biome check .  # format and lint
```

`src/` must not use Bun or DOM APIs; `bun run build` enforces this.

## License

MIT
