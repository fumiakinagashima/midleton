import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { ConversationStore } from '../src/index.js';

/** A stand-in for `DurableObjectState`: the SQL storage of one Durable Object, on bun:sqlite. */
export const fakeState = (db = new Database(':memory:')) => ({
    storage: {
        sql: {
            exec: (query: string, ...bindings: unknown[]) => {
                const rows = db.query(query).all(...(bindings as SQLQueryBindings[]));
                return { toArray: () => rows };
            },
        },
    },
});

/** A stand-in for a namespace binding: one `ConversationStore` per name. */
export const fakeNamespace = () => {
    const stores = new Map<string, ConversationStore>();
    const names: string[] = [];
    return {
        names,
        idFromName: (name: string) => {
            names.push(name);
            return name;
        },
        get: (id: string) => {
            let store = stores.get(id);
            if (store === undefined) {
                store = new ConversationStore(fakeState());
                stores.set(id, store);
            }
            const target = store;
            return {
                fetch: (url: string, init?: RequestInit) => target.fetch(new Request(url, init)),
            };
        },
    };
};
