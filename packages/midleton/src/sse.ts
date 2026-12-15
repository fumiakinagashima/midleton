/** Reads the `data:` of each server-sent event of a response, as JSON */
export async function* readEvents(response: Response): AsyncGenerator<unknown> {
    if (response.body === null) {
        throw new Error('The response has no body');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) {
                return;
            }
            buffer += decoder.decode(value, { stream: true });
            const blocks = buffer.replace(/\r\n/g, '\n').split('\n\n');
            // The last piece may be on event that is not complete yet.
            buffer = blocks.pop() ?? '';
            for (const block of blocks) {
                const data = block
                    .split('\n')
                    .filter((line) => line.startsWith('data:'))
                    .map((line) => line.slice(5).replace(/^ /, ''))
                    .join('\n');
                if (data !== '') {
                    yield JSON.parse(data);
                }
            }
        }
    } finally {
        await reader.cancel();
    }
}

export type Send = (event: string, data: unknown) => void;

/**
 * Answers with a server-sent event stream. `run` writes events with `send`; if it throws,
 * the client gets an `error` event with a fixed message (the details stay server-side).
 */
export function eventStream(run: (send: Send) => Promise<void>): Response {
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();
    // Writes go one after another; a client that went away must not leave a rejection behind.
    let pending: Promise<unknown> = Promise.resolve();
    const send: Send = (event, data) => {
        const chunk = encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        pending = pending.then(() => writer.write(chunk)).catch(() => undefined);
    };
    const finish = async (): Promise<void> => {
        try {
            await run(send);
        } catch {
            send('error', { message: 'Agent failed' });
        }
        await pending;
        await writer.close().catch(() => undefined);
    };
    finish();
    return new Response(readable, {
        headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
    });
}
