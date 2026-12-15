import type { Message } from './provider';

/** Where the messages of conversations are kept. */
export interface ConversationHistory {
    load(id: string): Promise<Message[]>;
    append(id: string, messages: readonly Message[]): Promise<void>;
}

/** In memory: gone when the isolate restarts, and not shared between isolates. */
export function memoryHistory(): ConversationHistory {
    const conversations = new Map<string, Message[]>();
    return {
        async load(id) {
            return conversations.get(id) ?? [];
        },
        async append(id, messages) {
            conversations.set(id, [...(conversations.get(id) ?? []), ...messages]);
        },
    };
}

/** The part of Durable Object namespace binding that the history uses. */
export interface ConversationNamespace {
    idFromName(name: string): unknown;
    get(id: never): { fetch(url: string, init?: RequestInit): Promise<Response> };
}

/** Finds the namespace binding called `binding` in `env`, or `undefined` if it is not one. */
export function readNamespace(env: unknown, binding: string): ConversationNamespace | undefined {
    if (typeof env !== 'object' || env === null) {
        return undefined;
    }
    const value = (env as Record<string, unknown>)[binding];
    return typeof value === 'object' && value !== null && 'idFromName' in value && 'get' in value
        ? (value as ConversationNamespace)
        : undefined;
}

/** One `ConversationStore` Durable Object per conversation. */
export function durableHistory(
    namespace: ConversationNamespace,
    agent: string,
): ConversationHistory {
    const stub = (id: string) => namespace.get(namespace.idFromName(`${agent}:${id}`) as never);
    return {
        async load(id) {
            const response = await stub(id).fetch('http://conversation/');
            if (!response.ok) {
                throw new Error(`Conversation store error: ${response.status}`);
            }
            return ((await response.json()) as { messages: Message[] }).messages;
        },
        async append(id, messages) {
            const response = await stub(id).fetch('http://conversation/', {
                method: 'POST',
                body: JSON.stringify({ messages }),
            });
            if (!response.ok) {
                throw new Error(`Conversation store error: ${response.status}`);
            }
        },
    };
}

/** The part of `DurableObjectState` that `ConversationStore` uses. */
export interface ConversationState {
    readonly storage: {
        readonly sql: {
            exec(query: string, ...binding: unknown[]): { toArray(): unknown[] };
        };
    };
}

/**
 * The Durable Object that keeps one conversation, one raw per message, in its SQLite storage,
 * Export it from your Worker and bind it (see `history` of `app.agent()`);
 * `export { ConversationStore } from 'midleton';`
 */
export class ConversationStore {
    readonly #state: ConversationState;

    constructor(state: ConversationState) {
        this.#state = state;
        state.storage.sql.exec(
            'CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL)',
        );
    }

    /** `GET` reads `{ messages }`; `POST` with `{ messages }` appends them. */
    async fetch(request: Request): Promise<Response> {
        const sql = this.#state.storage.sql;
        if (request.method === 'POST') {
            const { messages } = (await request.json()) as { messages: Message[] };
            for (const message of messages) {
                sql.exec('INSERT INTO messages (body) VALUES (?)', JSON.stringify(message));
            }
            return new Response(null, { status: 204 });
        }
        const rows = sql.exec('SELECT body FROM messages ORDER BY id').toArray() as Array<{
            body: string;
        }>;
        return Response.json({ messages: rows.map((row) => JSON.parse(row.body) as Message) });
    }
}
