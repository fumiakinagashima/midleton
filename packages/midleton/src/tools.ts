import { type AnyOp, type Ctx, isAllowed } from './op.js';
import { OpError } from './op-error.js';
import type { JsonSchema } from './schema.js';

/** What a model needs to know about a tool. */
export interface ToolDefinition {
    readonly name: string;
    /** Left out of the JSON when undefined. */
    readonly description?: string;
    /** An object schema, even for an operation without input. */
    readonly inputSchema: JsonSchema;
}

/** Describes on operation as a tool called `name`. */
export function toolDefinition(name: string, operation: AnyOp): ToolDefinition {
    return {
        name,
        description: operation.description,
        inputSchema: operation.input?.toJSONSchema() ?? { type: 'object' },
    };
}

/** Outcome of running a tool: the handler's output, or a message the model can read. */
export type ToolResult =
    | { readonly ok: true; readonly value: unknown }
    | { readonly ok: false; readonly message: string };

/** Runs on operation as a tool: authorize, validate, handler. Never throws. */
export async function runTool(
    operation: AnyOp,
    args: unknown,
    ctx: Ctx<unknown>,
): Promise<ToolResult> {
    if (!(await isAllowed(operation, ctx))) {
        return { ok: false, message: 'Forbidden' };
    }
    let input: unknown;
    if (operation.input !== undefined) {
        const validated = operation.input.validate(args);
        if (!validated.ok) {
            return { ok: false, message: JSON.stringify(validated.issues) };
        }
        input = validated.value;
    }
    try {
        return { ok: true, value: await operation.handler(input, ctx) };
    } catch (error) {
        return { ok: false, message: error instanceof OpError ? error.message : 'Internal error' };
    }
}
