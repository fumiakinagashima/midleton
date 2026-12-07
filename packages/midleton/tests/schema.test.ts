import { describe, expect, test } from 'bun:test';
import { type Infer, s } from '../src/index.js';

describe('number and boolean', () => {
    test('s.number accepts finite numbers only', () => {
        expect(s.number().validate(1.5)).toEqual({ ok: true, value: 1.5 });
        expect(s.number().validate('1').ok).toBe(false);
        expect(s.number().validate(Number.NaN).ok).toBe(false);
        expect(s.number().validate(Number.POSITIVE_INFINITY).ok).toBe(false);
    });

    test('s.boolean accepts booleans only', () => {
        expect(s.boolean().validate(false)).toEqual({ ok: true, value: false });
        expect(s.boolean().validate('true').ok).toBe(false);
    });

    test('they describe themselves as JSON Schema', () => {
        expect(s.number().toJSONSchema()).toEqual({ type: 'number' });
        expect(s.boolean().toJSONSchema()).toEqual({ type: 'boolean' });
    });
});

describe('optional', () => {
    const schema = s.object({ name: s.string(), age: s.optional(s.number()) });

    test('a left-out field is accepted and stays out of the value', () => {
        // `unknown`: the inferred type has a required `age: number | undefined` key, but at runtime the key is absent.
        expect<unknown>(schema.validate({ name: 'Ann' })).toEqual({
            ok: true,
            value: { name: 'Ann' },
        });
    });

    test('a present field is still validated', () => {
        expect(schema.validate({ name: 'Ann', age: 30 })).toEqual({
            ok: true,
            value: { name: 'Ann', age: 30 },
        });
        expect(schema.validate({ name: 'Ann', age: 'old' }).ok).toBe(false);
    });

    test('only non-optional fields are listed as required', () => {
        expect(schema.toJSONSchema()).toEqual({
            type: 'object',
            properties: {
                name: { type: 'string' },
                age: { type: 'number' },
            },
            required: ['name'],
        });
    });
});

describe('coerce', () => {
    test('number: converts a numeric string', () => {
        expect(s.number({ coerce: true }).validate('10')).toEqual({ ok: true, value: 10 });
        expect(s.number({ coerce: true }).validate('-1.5')).toEqual({ ok: true, value: -1.5 });
    });

    test('number: still accepts a real number', () => {
        expect(s.number({ coerce: true }).validate(3)).toEqual({ ok: true, value: 3 });
    });

    test('number: rejects non-numeric, blank and non-finite strings', () => {
        expect(s.number({ coerce: true }).validate('abc').ok).toBe(false);
        expect(s.number({ coerce: true }).validate('').ok).toBe(false);
        expect(s.number({ coerce: true }).validate('  ').ok).toBe(false);
        expect(s.number({ coerce: true }).validate('Infinity').ok).toBe(false);
    });

    test('number: a string is rejected without coerce', () => {
        expect(s.number().validate('10').ok).toBe(false);
    });

    test('boolean: converts "true" and "false"', () => {
        expect(s.boolean({ coerce: true }).validate('true')).toEqual({ ok: true, value: true });
        expect(s.boolean({ coerce: true }).validate('false')).toEqual({ ok: true, value: false });
    });

    test('boolean: rejects other strings', () => {
        expect(s.boolean({ coerce: true }).validate('yes').ok).toBe(false);
        expect(s.boolean({ coerce: true }).validate('1').ok).toBe(false);
    });

    test('boolean: a string is rejected without coerce', () => {
        expect(s.boolean().validate('true').ok).toBe(false);
    });
});

describe('describe', () => {
    test('adds a description to the JSON Schema', () => {
        expect(s.string().describe('User ID').toJSONSchema()).toEqual({
            type: 'string',
            description: 'User ID',
        });
        expect(s.number().describe('Age in years').toJSONSchema()).toEqual({
            type: 'number',
            description: 'Age in years',
        });
        expect(s.boolean().describe('Whether the user is active').toJSONSchema()).toEqual({
            type: 'boolean',
            description: 'Whether the user is active',
        });
    });

    test('does not change validation', () => {
        const schema = s.number({ coerce: true }).describe('Page size');
        expect(schema.validate('10')).toEqual({ ok: true, value: 10 });
        expect(schema.validate('abc').ok).toBe(false);
    });

    test('returns a new schema and leaves the original untouched', () => {
        const base = s.string();
        base.describe('User ID');
        expect(base.toJSONSchema()).toEqual({ type: 'string' });
    });

    test('a second describe replaces the first', () => {
        const schema = s.string().describe('old').describe('new');
        expect(schema.toJSONSchema()).toEqual({ type: 'string', description: 'new' });
    });

    test('works on an object and on its fields', () => {
        const schema = s
            .object({ id: s.string().describe('User ID') })
            .describe('Lookup parameters');
        expect(schema.toJSONSchema()).toEqual({
            type: 'object',
            properties: { id: { type: 'string', description: 'User ID' } },
            required: ['id'],
            description: 'Lookup parameters',
        });
    });

    test('optional keeps the field optional with the description on either side', () => {
        const inner = s.object({ note: s.optional(s.string().describe('Free text')) });
        const outer = s.object({ note: s.optional(s.string()).describe('Free text') });
        const expected = {
            type: 'object',
            properties: { note: { type: 'string', description: 'Free text' } },
            required: [],
        };
        expect(inner.toJSONSchema()).toEqual(expected);
        expect(outer.toJSONSchema()).toEqual(expected);
    });

    test('keeps the inferred type', () => {
        const schema = s.object({ id: s.string().describe('User ID') });
        const result = schema.validate({ id: 'u_1' });
        if (result.ok) {
            const id: string = result.value.id;
            expect(id).toBe('u_1');
        }
    });
});

describe('enum', () => {
    const status = s.enum(['open', 'done']);

    test('accepts each listed value', () => {
        expect(status.validate('open')).toEqual({ ok: true, value: 'open' });
        expect(status.validate('done')).toEqual({ ok: true, value: 'done' });
    });

    test('rejects other strings and non-strings with the allowed values in the message', () => {
        const expected = {
            ok: false as const,
            issues: [{ path: [], message: 'Expected one of: open, done' }],
        };
        expect(status.validate('closed')).toEqual(expected);
        expect(status.validate(1)).toEqual(expected);
        expect(status.validate(undefined)).toEqual(expected);
        expect(status.validate(null)).toEqual(expected);
    });

    test('is case-sensitive', () => {
        expect(status.validate('Open').ok).toBe(false);
    });

    test('describes itself as a string with an enum', () => {
        expect(status.toJSONSchema()).toEqual({ type: 'string', enum: ['open', 'done'] });
    });

    test('works with describe', () => {
        expect(status.describe('Task state').toJSONSchema()).toEqual({
            type: 'string',
            enum: ['open', 'done'],
            description: 'Task state',
        });
    });

    test('works as an object field and reports the field path', () => {
        const schema = s.object({ status: s.enum(['open', 'done']) });
        expect(schema.validate({ status: 'done' })).toEqual({
            ok: true,
            value: { status: 'done' },
        });
        expect(schema.validate({ status: 'closed' })).toEqual({
            ok: false,
            issues: [{ path: ['status'], message: 'Expected one of: open, done' }],
        });
    });

    test('works with optional', () => {
        const schema = s.object({ status: s.optional(s.enum(['open', 'done'])) });
        expect(schema.validate({}).ok).toBe(true);
        expect(schema.toJSONSchema()).toEqual({
            type: 'object',
            properties: { status: { type: 'string', enum: ['open', 'done'] } },
            required: [],
        });
    });

    test('infers the union of the listed values', () => {
        const result = status.validate('open');
        if (result.ok) {
            const value: 'open' | 'done' = result.value;
            expect(value).toBe('open');
        }
    });
});

describe('array', () => {
    const tags = s.array(s.string());

    test('accepts a list whose elements all match, including an empty one', () => {
        expect(tags.validate(['a', 'b'])).toEqual({ ok: true, value: ['a', 'b'] });
        expect(tags.validate([])).toEqual({ ok: true, value: [] });
    });

    test('rejects anything that is not an array', () => {
        const expected = {
            ok: false as const,
            issues: [{ path: [], message: 'Expected array' }],
        };
        expect(tags.validate('a')).toEqual(expected);
        expect(tags.validate({ 0: 'a', length: 1 })).toEqual(expected);
        expect(tags.validate(null)).toEqual(expected);
        expect(tags.validate(undefined)).toEqual(expected);
    });

    test('reports every invalid element with its index', () => {
        expect(tags.validate(['a', 1, 'c', true])).toEqual({
            ok: false,
            issues: [
                { path: ['1'], message: 'Expected string' },
                { path: ['3'], message: 'Expected string' },
            ],
        });
    });

    test('rejects the holes of a sparse array', () => {
        // biome-ignore lint/suspicious/noSparseArray: the hole is the point of this test
        expect(tags.validate(['a', , 'c']).ok).toBe(false);
    });

    test('returns a new array of validated elements', () => {
        const people = s.array(s.object({ id: s.string() }));
        const input = [{ id: 'u_1', extra: true }];
        const result = people.validate(input);
        expect(result).toEqual({ ok: true, value: [{ id: 'u_1' }] });
        if (result.ok) {
            expect(result.value).not.toBe(input);
        }
    });

    test('puts the index between the field and the element path', () => {
        const people = s.array(s.object({ id: s.string() }));
        expect(people.validate([{ id: 'u_1' }, { id: 2 }])).toEqual({
            ok: false,
            issues: [{ path: ['1', 'id'], message: 'Expected string' }],
        });
    });

    test('works as an object field and reports the full path', () => {
        const schema = s.object({ tags: s.array(s.string()) });
        expect(schema.validate({ tags: ['a', 2] })).toEqual({
            ok: false,
            issues: [{ path: ['tags', '1'], message: 'Expected string' }],
        });
    });

    test('describes itself with the schema of its items', () => {
        expect(tags.toJSONSchema()).toEqual({ type: 'array', items: { type: 'string' } });
        expect(s.array(s.enum(['open', 'done'])).toJSONSchema()).toEqual({
            type: 'array',
            items: { type: 'string', enum: ['open', 'done'] },
        });
    });

    test('works with describe', () => {
        expect(tags.describe('Labels').toJSONSchema()).toEqual({
            type: 'array',
            items: { type: 'string' },
            description: 'Labels',
        });
    });

    test('infers the type of the list', () => {
        const result = tags.validate(['a']);
        if (result.ok) {
            const value: string[] = result.value;
            expect(value).toEqual(['a']);
        }
    });
});

describe('string length', () => {
    test('minLength rejects a shorter string and accepts the boundary', () => {
        const schema = s.string({ minLength: 2 });
        expect(schema.validate('a')).toEqual({
            ok: false,
            issues: [{ path: [], message: 'Expected at least 2 character(s)' }],
        });
        expect(schema.validate('ab')).toEqual({ ok: true, value: 'ab' });
    });

    test('minLength: 1 rejects an empty string', () => {
        expect(s.string({ minLength: 1 }).validate('').ok).toBe(false);
    });

    test('maxLength rejects a longer string and accepts the boundary', () => {
        const schema = s.string({ maxLength: 3 });
        expect(schema.validate('abcd')).toEqual({
            ok: false,
            issues: [{ path: [], message: 'Expected at most 3 character(s)' }],
        });
        expect(schema.validate('abc')).toEqual({ ok: true, value: 'abc' });
        expect(schema.validate('')).toEqual({ ok: true, value: '' });
    });

    test('minLength and maxLength work together', () => {
        const schema = s.string({ minLength: 2, maxLength: 3 });
        expect(schema.validate('a').ok).toBe(false);
        expect(schema.validate('ab').ok).toBe(true);
        expect(schema.validate('abc').ok).toBe(true);
        expect(schema.validate('abcd').ok).toBe(false);
    });

    test('counts code points, not UTF-16 units', () => {
        // '😀' is one character, although its `length` is 2.
        expect(s.string({ maxLength: 1 }).validate('😀').ok).toBe(true);
        expect(s.string({ minLength: 2 }).validate('😀').ok).toBe(false);
        expect(s.string({ minLength: 2 }).validate('😀😀').ok).toBe(true);
    });

    test('a value that is not a string is still reported as Expected string', () => {
        expect(s.string({ minLength: 1 }).validate(1)).toEqual({
            ok: false,
            issues: [{ path: [], message: 'Expected string' }],
        });
    });

    test('without options nothing changes', () => {
        expect(s.string().validate('').ok).toBe(true);
        expect(s.string().toJSONSchema()).toEqual({ type: 'string' });
    });

    test('is published in the JSON Schema', () => {
        expect(s.string({ minLength: 1, maxLength: 100 }).toJSONSchema()).toEqual({
            type: 'string',
            minLength: 1,
            maxLength: 100,
        });
        expect(JSON.stringify(s.string({ minLength: 1 }).toJSONSchema())).toBe(
            '{"type":"string","minLength":1}',
        );
    });

    test('works with describe', () => {
        expect(s.string({ minLength: 1 }).describe('Title').toJSONSchema()).toEqual({
            type: 'string',
            minLength: 1,
            description: 'Title',
        });
    });

    test('reports the field path inside an object', () => {
        const schema = s.object({ title: s.string({ minLength: 1 }) });
        expect(schema.validate({ title: '' })).toEqual({
            ok: false,
            issues: [{ path: ['title'], message: 'Expected at least 1 character(s)' }],
        });
    });
});

describe('number min and max', () => {
    test('min rejects a smaller number and accepts the boundary', () => {
        const schema = s.number({ min: 1 });
        expect(schema.validate(0)).toEqual({
            ok: false,
            issues: [{ path: [], message: 'Expected at least 1' }],
        });
        expect(schema.validate(1)).toEqual({ ok: true, value: 1 });
    });

    test('max rejects a larger number and accepts the boundary', () => {
        const schema = s.number({ max: 100 });
        expect(schema.validate(101)).toEqual({
            ok: false,
            issues: [{ path: [], message: 'Expected at most 100' }],
        });
        expect(schema.validate(100)).toEqual({ ok: true, value: 100 });
    });

    test('min and max work together, and a negative bound is allowed', () => {
        const schema = s.number({ min: -5, max: 5 });
        expect(schema.validate(-6).ok).toBe(false);
        expect(schema.validate(-5).ok).toBe(true);
        expect(schema.validate(5).ok).toBe(true);
        expect(schema.validate(6).ok).toBe(false);
    });

    test('a non-number still gives Expected number', () => {
        expect(s.number({ min: 1 }).validate('5')).toEqual({
            ok: false,
            issues: [{ path: [], message: 'Expected number' }],
        });
    });

    test('the range is checked after coerce converts the string', () => {
        const schema = s.number({ coerce: true, min: 1, max: 100 });
        expect(schema.validate('10')).toEqual({ ok: true, value: 10 });
        expect(schema.validate('0').ok).toBe(false);
        expect(schema.validate('101').ok).toBe(false);
    });

    test('toJSONSchema publishes minimum and maximum', () => {
        expect(s.number({ min: 1, max: 100 }).toJSONSchema()).toEqual({
            type: 'number',
            minimum: 1,
            maximum: 100,
        });
        expect(JSON.stringify(s.number({ min: 1 }).toJSONSchema())).toBe(
            '{"type":"number","minimum":1}',
        );
        expect(JSON.stringify(s.number().toJSONSchema())).toBe('{"type":"number"}');
    });

    test('describe keeps minimum and maximum', () => {
        expect(s.number({ min: 1 }).describe('Page').toJSONSchema()).toEqual({
            type: 'number',
            minimum: 1,
            description: 'Page',
        });
    });
});

describe('Infer', () => {
    test('is exported from the entry point and gives the validated type', () => {
        const schema = s.object({
            title: s.string(),
            tags: s.array(s.enum(['a', 'b'])),
        });
        type Input = Infer<typeof schema>;

        const input: Input = { title: 'x', tags: ['a', 'b'] };
        expect(schema.validate(input).ok).toBe(true);

        // @ts-expect-error `zzz` is not a field of the schema
        const unknownField: Input['zzz'] = 1;
        expect(unknownField).toBe(1);
    });
});
