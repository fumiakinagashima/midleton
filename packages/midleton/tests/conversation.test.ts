import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { ConversationStore, type Message } from '../src/index.js';
import { fakeState } from './fake-durable.js';

const user: Message = { role: 'user', text: 'Hello' };
const assistant: Message = {
    role: 'assistant',
    reply: { text: 'Hi', calls: [], raw: [{ type: 'text', text: 'Hi' }] },
};
const tool: Message = {
    role: 'tool',
    results: [{ id: 't1', content: '{"ok":true}', isError: false }],
};

const append = (store: ConversationStore, messages: Message[]) =>
    store.fetch(
        new Request('http://conversation/', { method: 'POST', body: JSON.stringify({ messages }) }),
    );

const read = async (store: ConversationStore) =>
    (
        (await (await store.fetch(new Request('http://conversation/'))).json()) as {
            messages: Message[];
        }
    ).messages;

describe('ConversationStore', () => {
    test('keeps the messages in the order they were appended', async () => {
        const store = new ConversationStore(fakeState());
        expect(await read(store)).toEqual([]);
        expect((await append(store, [user])).status).toBe(204);
        await append(store, [assistant, tool]);
        expect(await read(store)).toEqual([user, assistant, tool]);
    });

    test('a new instance on the same storage sees the earlier messages', async () => {
        const db = new Database(':memory:');
        await append(new ConversationStore(fakeState(db)), [user, assistant]);
        expect(await read(new ConversationStore(fakeState(db)))).toEqual([user, assistant]);
    });
});
