import { createApp, s } from "midleton";

interface Env {
    DB: D1Database;
}

interface TodoRow {
    id: number;
    title: string;
    done: number;
}

const app = createApp<Env>().extend((env) => ({ db: env.DB }));

const listTodos = app.op({
    description: 'List all todos',
    input: s.object({}),
    handler: async (_input, ctx) => {
        const { results } = await ctx.db
            .prepare('SELECT id, title, done FROM todos ORDER BY id')
            .all<TodoRow>();
        return results.map((row) => ({
            id: row.id,
            title: row.title,
            done: row.done === 1,
        }));
    },
});

app.expose(listTodos, { rest: 'GET /todos', mcp: 'list_todos' });

export default { fetch: app.fetch } ;