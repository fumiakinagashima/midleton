import { createApp, OpError, s } from 'midleton';

export { ConversationStore } from 'midleton';

interface Env {
    DB: D1Database;
    ANTHROPIC_API_KEY: string;
    CONVERSATIONS: DurableObjectNamespace;
}

interface TodoRow {
    id: number;
    title: string;
    done: number;
}

function toTodo(row: TodoRow) {
    return { id: row.id, title: row.title, done: row.done === 1 };
}

function notFound(id: number) {
    return new OpError(404, `Todo ${id} not found`);
}

const app = createApp<Env>().extend((env) => ({ db: env.DB }));

const listTodos = app.op({
    description: 'List all todos',
    input: s.object({}),
    handler: async (_input, ctx) => {
        const { results } = await ctx.db
            .prepare('SELECT id, title, done FROM todos ORDER BY id')
            .all<TodoRow>();
        return results.map(toTodo);
    },
});

const getTodo = app.op({
    description: 'Get one todo by id',
    input: s.object({
        id: s.number({ coerce: true, min: 1 }).describe('Todo id'),
    }),
    handler: async (input, ctx) => {
        const row = await ctx.db
            .prepare('SELECT id, title, done FROM todos WHERE id = ?')
            .bind(input.id)
            .first<TodoRow>();
        if (row === null) {
            throw notFound(input.id);
        }
        return toTodo(row);
    },
});

const createTodo = app.op({
    description: 'Create a todo',
    input: s.object({
        title: s.string({ minLength: 1 }).describe('What needs to be done'),
    }),
    handler: async (input, ctx) => {
        const row = await ctx.db
            .prepare('INSERT INTO todos (title) VALUES (?) RETURNING id, title, done')
            .bind(input.title)
            .first<TodoRow>();
        if (row === null) {
            throw new Error('Insert returned no row');
        }
        return toTodo(row);
    },
});

const updateTodo = app.op({
    description: 'Update the title or the done flag of a todo. Fields left out keep their value',
    input: s.object({
        id: s.number({ coerce: true }).describe('Todo id'),
        title: s.optional(s.string({ minLength: 1 })).describe('New title'),
        done: s.optional(s.boolean()).describe('New done flag'),
    }),
    handler: async (input, ctx) => {
        const done = input.done === undefined ? null : input.done ? 1 : 0;
        const row = await ctx.db
            .prepare(
                `UPDATE todos
                SET title = COALESCE(?, title), done = COALESCE(?, done)
                WHERE id = ?
                RETURNING id, title, done`,
            )
            .bind(input.title ?? null, done, input.id)
            .first<TodoRow>();
        if (row === null) {
            throw notFound(input.id);
        }
        return toTodo(row);
    },
});

const deleteTodo = app.op({
    description: `Delete a todo by id`,
    input: s.object({
        id: s.number({ coerce: true }).describe('Todo id'),
    }),
    handler: async (input, ctx) => {
        const result = await ctx.db.prepare('DELETE FROM todos WHERE id = ?').bind(input.id).run();
        if (result.meta.changes === 0) {
            throw notFound(input.id);
        }
        return { id: input.id };
    },
});

app.expose(listTodos, { rest: 'GET /todos', mcp: 'list_todos', agent: 'list_todos' });
app.expose(getTodo, { rest: 'GET /todos/:id', mcp: 'get_todo', agent: 'get_todo' });
app.expose(createTodo, { rest: 'POST /todos', mcp: 'create_todo', agent: 'create_todo' });
app.expose(updateTodo, { rest: 'PATCH /todos/:id', mcp: 'update_todo', agent: 'update_todo' });
app.expose(deleteTodo, { rest: 'DELETE /todos/:id', mcp: 'delete_todo' });
app.agent('assistant', { model: 'claude-sonnet-5-5', history: 'CONVERSATIONS' });

export default { fetch: app.fetch };
