/** A single validation problem, with the location of the offending value. */
export interface Issue {
    /** Keys leading to the offending value, e.g. `['user', 'name']`; empty for the root value. */
    readonly path: readonly string[];
    /** Human-readable description of the problem. */
    readonly message: string;
}

/** Outcome of validating a value: the validated value, or every issue found. */
export type Result<T> =
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly issues: readonly Issue[] };

/** A JSON Schema document, kept loose on purpose: only builders in this file create them. */
export type JsonSchema = Readonly<Record<string, unknown>>;

/** Validates an unknown value and reports the outcome as a {@link Result}. */
export interface Schema<T> {
    /** Never throws: invalid input is reported through the returned {@link Result}. */
    validate(input: unknown): Result<T>;
    /** Describes the accepted values as JSON Schema, for consumers such as MCP clients. */
    toJSONSchema(): JsonSchema;
    /** Set by {@link optional}: an object field with this schema may be left out. */
    readonly optional?: true;
    /**
     * Returns a copy of this schema with a description, shown in the JSON Schema output.
     * Validation and the inferred type do not change.
     */
    describe(description: string): Schema<T>;
}

/** Options for {@link number} and {@link boolean}. */
export interface CoerceOptions {
    /** Accept a string and convert it, for values that arrive as text such as query parameters. */
    readonly coerce?: boolean;
}

/** Options for {@link number}. */
export interface NumberOptions extends CoerceOptions {
    /** The smallest accepted value, inclusive. */
    readonly min?: number;
    /** The largest accepted value, inclusive. */
    readonly max?: number;
}

/** Options for {@link string}. Length are counted in Unicode Code points, as JSON Schema does. */
export interface StringOptions {
    /** The shortest accepted Length. */
    readonly minLength?: number;
    /** The longest accepted length. */
    readonly maxLength?: number;
}

/** The type a schema produces when validation succeeds. */
export type Infer<S> = S extends Schema<infer T> ? T : never;

/** A schema before `describe` is attached; builders write this and `describable` completes it. */
type BaseSchema<T> = Omit<Schema<T>, 'describe'>;

/** Adds `describe()` to a schema. Each call returns a new schema, so the original is untouched. */
function describable<T>(base: BaseSchema<T>): Schema<T> {
    return {
        ...base,
        describe(description) {
            return describable<T>({
                ...base,
                toJSONSchema: () => ({ ...base.toJSONSchema(), description }),
            });
        },
    };
}

/** Schema for a string value. */
function string(options: StringOptions = {}): Schema<string> {
    const { minLength, maxLength } = options;
    return describable<string>({
        validate(input) {
            if (typeof input !== 'string') {
                return { ok: false, issues: [{ path: [], message: 'Expected string' }] };
            }
            if (minLength !== undefined || maxLength !== undefined) {
                // Spreading counts code points, so an emoju is one character, as in JSON Schema.
                const length = [...input].length;
                if (minLength !== undefined && length < minLength) {
                    return {
                        ok: false,
                        issues: [
                            { path: [], message: `Expected at least ${minLength} character(s)` },
                        ],
                    };
                }
                if (maxLength !== undefined && length > maxLength) {
                    return {
                        ok: false,
                        issues: [
                            { path: [], message: `Expected at most ${maxLength} character(s)` },
                        ],
                    };
                }
            }
            return { ok: true, value: input };
        },
        toJSONSchema() {
            // Options that are not set are `undefined` and disappear when the schema is serialized.
            return { type: 'string', minLength, maxLength };
        },
    });
}

/**
 * Schema for a finite number. NaN and Infinity cannot be written in JSON, so they are rejected.
 * With `coerce`, a numeric string such as `'10'` is converted first.
 * `min` and `max` are inclusive nad are checked after the conversion.
 */
function number(options: NumberOptions = {}): Schema<number> {
    const { min, max } = options;
    return describable<number>({
        validate(input) {
            // An empty or blank string would become 0, so it is not treated as a number.
            const value =
                options.coerce && typeof input === 'string' && input.trim() !== ''
                    ? Number(input)
                    : input;
            if (typeof value !== 'number' || !Number.isFinite(value)) {
                return { ok: false, issues: [{ path: [], message: 'Expected number' }] };
            }
            if (min !== undefined && value < min) {
                return { ok: false, issues: [{ path: [], message: `Expected at least ${min}` }] };
            }
            if (max !== undefined && value > max) {
                return { ok: false, issues: [{ path: [], message: `Expected at most ${max}` }] };
            }
            return { ok: true, value: value };
        },
        toJSONSchema() {
            // Options that are not set are `undefined` and disappear when the schema is serialized.
            return { type: 'number', minimum: min, maximum: max };
        },
    });
}

/** Schema for a boolean value. */
function boolean(options: CoerceOptions = {}): Schema<boolean> {
    return describable<boolean>({
        validate(input) {
            let value = input;
            if (options.coerce) {
                if (input === 'true') {
                    value = true;
                } else if (input === 'false') {
                    value = false;
                }
            }
            if (typeof value !== 'boolean') {
                return { ok: false, issues: [{ path: [], message: 'Expected boolean' }] };
            }
            return { ok: true, value: value };
        },
        toJSONSchema() {
            return { type: 'boolean' };
        },
    });
}

/**
 * Schema for one of a fixed set of strings. The validated type is the union of the listed values,
 * e.g. `s.enum(['open', 'done'])` gives `'open' | 'done'`.
 */
function enumeration<const Values extends readonly string[]>(
    values: Values,
): Schema<Values[number]> {
    return describable<Values[number]>({
        validate(input) {
            if (typeof input !== 'string' || !values.includes(input)) {
                return {
                    ok: false,
                    issues: [{ path: [], message: `Expected one of: ${values.join(', ')}` }],
                };
            }
            return { ok: true, value: input as Values[number] };
        },
        toJSONSchema() {
            return { type: 'string', enum: [...values] };
        },
    });
}

/**
 * Schema for a list in which every element matches `item`.
 * Every invalid element is reported, with its index in `path`, e.g. `['tags', '1']`.
 */
function array<T>(item: Schema<T>): Schema<T[]> {
    return describable<T[]>({
        validate(input) {
            if (!Array.isArray(input)) {
                return { ok: false, issues: [{ path: [], message: 'Expected array' }] };
            }
            const value: T[] = [];
            const issues: Issue[] = [];

            // A `for` loop, not `forEach`: it also visits the holes of a sporse array.
            for (let index = 0; index < input.length; index++) {
                const result = item.validate(input[index]);
                if (result.ok) {
                    value.push(result.value);
                } else {
                    for (const issue of result.issues) {
                        issues.push({
                            path: [String(index), ...issue.path],
                            message: issue.message,
                        });
                    }
                }
            }
            return issues.length > 0 ? { ok: false, issues } : { ok: true, value };
        },
        toJSONSchema() {
            return { type: 'array', items: item.toJSONSchema() };
        },
    });
}

/** Makes an object field optional: `undefined` is accepted and the field may be left out. */
function optional<T>(schema: Schema<T>): Schema<T | undefined> {
    return describable<T | undefined>({
        optional: true,
        validate(input) {
            return input === undefined ? { ok: true, value: undefined } : schema.validate(input);
        },
        toJSONSchema() {
            return schema.toJSONSchema();
        },
    });
}

/**
 * Schema for a plain object with the given fields.
 * Keys not listed in `shape` are dropped from the validated value.
 */
export function object<Shape extends Record<string, Schema<unknown>>>(
    shape: Shape,
): Schema<{ [K in keyof Shape]: Infer<Shape[K]> }> {
    type Value = { [K in keyof Shape]: Infer<Shape[K]> };
    return describable<Value>({
        validate(input) {
            // Arrays are objects in JS, but they are not a valid input here.
            if (typeof input !== 'object' || input === null || Array.isArray(input)) {
                return { ok: false, issues: [{ path: [], message: 'Expected object' }] };
            }
            const record = input as Record<string, unknown>;
            const value: Record<string, unknown> = {};
            const issues: Issue[] = [];

            // Collect every issue instead of stopping at the first,
            // so clients can fix all fields in one round trip.
            for (const [key, schema] of Object.entries(shape)) {
                const result = schema.validate(record[key]);
                if (result.ok) {
                    // A left-out optional field stays out of the value instead of becoming `undefined`.
                    if (result.value !== undefined) {
                        value[key] = result.value;
                    }
                } else {
                    for (const issue of result.issues) {
                        issues.push({ path: [key, ...issue.path], message: issue.message });
                    }
                }
            }
            return issues.length > 0
                ? { ok: false, issues }
                : { ok: true, value: value as { [K in keyof Shape]: Infer<Shape[K]> } };
        },
        toJSONSchema() {
            return {
                type: 'object',
                properties: Object.fromEntries(
                    Object.entries(shape).map(([key, schema]) => [key, schema.toJSONSchema()]),
                ),
                required: Object.entries(shape)
                    .filter(([, schema]) => !schema.optional)
                    .map(([key]) => key),
            };
        },
    });
}

/** Schema builders. Example: `s.object({ name: s.string() })`. */
export const s = { object, string, number, boolean, optional, enum: enumeration, array };
