import { createApp, op, s } from "midleton";

const listTodos = op({
    description: 'List all todos',
    input: s.object({}),
    handler: () => [
        { id: '1', title: 'Write the framework', done: true },
        { id: '2', title: 'Run it on Workers', done: false },
    ],
});

const app = createApp().expose(listTodos, { rest: 'GET /todos', mcp: 'list_todos' });

export default { fetch: app.fetch } ;