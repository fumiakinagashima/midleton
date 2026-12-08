import type { AnyOp, Ctx } from './op.js';
import { runTool, toolDefinition } from './tools.js';

type Id = string | number | null;

function result(id: Id, value: unknown): Response {
    return Response.json({ jsonrpc: '2.0', id, result: value });
}

function failure(id: Id, code: number, message: string, status = 200): Response {
    return Response.json({ jsonrpc: '2.0', id, error: { code, message } }, { status });
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const LATEST_VERSION = '2025-11-25';

/** Protocol versions this server speaks. `tools/list` and `tools/call` are the same in all of them. */
const SUPPORTED_VERSIONS: readonly string[] = [LATEST_VERSION, '2025-06-18', '2025-03-26'];

const SERVER_INFO = { name: 'midleton', version: '0.0.0' };

/** Handles one MCP JSON-RPC request (Streamable HTTP, JSON responses only). */
export async function handleMcp(
    tools: ReadonlyMap<string, AnyOp>,
    request: Request,
    ctx: Ctx<unknown>,
): Promise<Response> {
    let body: unknown;
    try {
        body = await request.json();
    } catch {
        return failure(null, -32700, 'Parse error', 400);
    }
    if (!isRecord(body) || typeof body.method !== 'string') {
        return failure(null, -32600, 'Invalid Request', 400);
    }
    const id = (body.id ?? null) as Id;

    // After `initialize`, clients name the version they speak in a header.
    // A missing header is allowed (the spec says to assume 2025-03-26).
    const version = request.headers.get('MCP-Protocol-Version');
    if (body.method !== 'initialize' && version !== null && !SUPPORTED_VERSIONS.includes(version)) {
        return failure(id, -32600, `Unsupported protocol version: ${version}`, 400);
    }

    // A notification needs no answer; thetransport says to accept it with 202 and no body.
    if (body.method.startsWith('notifications/')) {
        return new Response(null, { status: 202 });
    }

    if (body.method === 'initialize') {
        const params = isRecord(body.params) ? body.params : {};
        const requested = params.protocolVersion;
        // Echo the client's version if we speak it; otherwise offer our latest.
        const protocolVersion =
            typeof requested === 'string' && SUPPORTED_VERSIONS.includes(requested)
                ? requested
                : LATEST_VERSION;
        return result(id, {
            protocolVersion,
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO,
        });
    }

    // A liveness check: the spec asks for an empty result, whatever the params are.
    if (body.method === 'ping') {
        return result(id, {});
    }

    if (body.method === 'tools/list') {
        return result(id, {
            tools: [...tools].map(([name, operation]) => toolDefinition(name, operation)),
        });
    }

    if (body.method === 'tools/call') {
        const params = isRecord(body.params) ? body.params : {};
        const operation = typeof params.name === 'string' ? tools.get(params.name) : undefined;
        if (operation === undefined) {
            return failure(id, -32602, 'Unknown tool');
        }
        const outcome = await runTool(operation, params.arguments ?? {}, ctx);
        // Failures are tool errors (not protocol errors) so the model can see what went wrong.
        if (!outcome.ok) {
            return result(id, {
                content: [{ type: 'text', text: outcome.message }],
                isError: true,
            });
        }
        return result(id, { content: [{ type: 'text', text: JSON.stringify(outcome.value) }] });
    }

    return failure(id, -32601, 'Method not found');
}
