# Midleton

A lightweight, dependency-free backend framework for AI-native apps on Cloudflare Workers.

Define an **operation** once (description, input schema, handler). Midleton serves it as a REST endpoint, an MCP tool and an agent tool.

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

## Agents

An operation can also be a tool for an LLM. Add `agent` to `expose()`, and register an agent with `app.agent()`:

```ts
import { createApp, s } from 'midleton';

interface Env {
    ANTHROPIC_API_KEY: string;
}

const app = createApp<Env>();

const greet = app.op({
    description: 'Say hello to someone',
    input: s.object({ name: s.string({ minLength: 1 }) }),
    handler: (input) => ({ message: `Hello, ${input.name}!` }),
});

app.expose(greet, { rest: 'POST /greet', mcp: 'greet', agent: 'greet' });
app.agent('assistant', { model: 'claude-sonnet-5-5' });

export default { fetch: app.fetch };
```

`app.agent()` serves `POST /agents/assistant`. The model may call the operations exposed with `agent`; each call runs your handler and the result goes back to the model, until it answers in text:

```sh
curl -X POST http://localhost:8787/agents/assistant \
  -H 'Content-Type: application/json' \
  -d '{"prompt": "Greet Taro"}'
# {"answer": "..."}
```

- The API key is read from `env.ANTHROPIC_API_KEY` on each request. Locally, put it in `.dev.vars`; when deployed, use `wrangler secret put ANTHROPIC_API_KEY`.
- Only operations exposed with `agent` are offered to the model, so an operation can stay on REST and MCP only (as `delete` does in `examples/todo`).
- Tools run with the request's `ctx`, so `authenticate()` and `authorize()` apply to what the model does, too.
- Outside a request, `app.ask(prompt, { apiKey, model })` runs the same loop. There is no `ctx.caller` there, so an operation whose `authorize` needs the caller is refused.
- The LLM service is a `Provider`. Claude is the default (`claude()`); `maxTokens` and `maxSteps` are options.

### Conversations

The reply carries a `conversationId`. Send it back with the next prompt and the agent remembers the conversation:

```sh
curl -X POST http://localhost:8787/agents/assistant \
  -H 'Content-Type: application/json' \
  -d '{"prompt": "Add milk to my todos", "conversationId": "<id from the last reply>"}'
```

Without a `conversationId`, a new conversation starts and its id is returned. A request that fails leaves the history as it was.

By default the history is kept in memory, so it is lost when the Worker restarts and is not shared between instances. For a durable history, use a Durable Object (SQLite). Export `ConversationStore` from your Worker, bind it, and name the binding in `app.agent()`:

```ts
export { ConversationStore } from 'midleton';

app.agent('assistant', { model: 'claude-sonnet-5-5', history: 'CONVERSATIONS' });
```

```jsonc
// wrangler.jsonc
"durable_objects": { "bindings": [{ "name": "CONVERSATIONS", "class_name": "ConversationStore" }] },
"migrations": [{ "tag": "v1", "new_sqlite_classes": ["ConversationStore"] }]
```

Anyone who knows a `conversationId` can continue that conversation. Ids made by Midleton are random UUIDs, but there is no check yet that a conversation belongs to the caller.

### Streaming

Send `Accept: text/event-stream` and the answer arrives as server-sent events while the model writes it:

```sh
curl -N -X POST http://localhost:8787/agents/assistant \
  -H 'Content-Type: application/json' -H 'Accept: text/event-stream' \
  -d '{"prompt": "List my todos"}'
```

```
event: text
data: {"text":"You have "}

event: text
data: {"text":"three todos."}

event: done
data: {"conversationId":"..."}
```

`text` events carry pieces of the answer (text written before a tool call is streamed too). `done` ends a successful answer. If something fails after the stream has started, an `error` event with a fixed message ends it, because the HTTP status is already 200. Without the header the reply is the single JSON answer described above.

## What is in it

- **Operations**: one `op()` definition, exposed as REST and MCP with `expose()`. Raw routes (`app.route()`) remain for webhooks and other cases that are not operations.
- **Schema builder `s`**: `string`, `number`, `boolean`, `object`, `array`, `enum` and `optional`, with `minLength`/`maxLength`, `min`/`max`, `coerce` (for query strings) and `.describe()`. Types are inferred with `Infer<typeof schema>`.
- **REST input**: assembled from the JSON body, path parameters (`/todos/:id`) and query parameters. Path beats body, body beats query.
- **Typed context**: `createApp<Env>()` types `ctx.env`; `app.extend((env) => ({ db: env.DB }))` adds your own services to `ctx`.
- **Middleware**: `app.use((request, ctx, next) => Response)`. It wraps REST, MCP and raw routes.
- **Auth**: `app.authenticate(bearer(verify))` or your own `Authenticator` sets a typed `ctx.caller`. A per-operation `authorize(ctx)` hook answers `403` (REST) or a tool error (MCP).
- **MCP**: `initialize`, `ping`, `tools/list` and `tools/call` over Streamable HTTP, stateless. Protocol versions 2025-11-25, 2025-06-18 and 2025-03-26.
- **Agents**: `expose(op, { agent })` and `app.agent(name, { model })`. A tool loop over the Claude Messages API with `fetch`, no dependencies, with conversation history (in memory or in a Durable Object) and server-sent event streaming. Tools run through the same `authenticate()` and `authorize()` as REST and MCP.
- **Errors**: `throw new OpError(404, 'Not found')` becomes an RFC 9457 problem.
- **No runtime dependencies.** The library is about 5 KiB gzipped, agent included.

Not done yet: Cloudflare Access authentication, `.meta()` on schemas, the 2026-07-28 MCP revision, providers other than Claude, an owner check for conversations, and MCP Apps UI.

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

To try the `assistant` agent in the example, put `ANTHROPIC_API_KEY=<your key>` in `examples/todo/.dev.vars` (git-ignored), restart `wrangler dev`, and `POST` a `{ "prompt": "..." }` to `http://localhost:8787/agents/assistant`.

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
