import { describe, expect, test } from 'bun:test';
import { readEvents } from '../src/sse.js';

const responseOf = (chunks: Uint8Array[]) =>
    new Response(
        new ReadableStream<Uint8Array>({
            start(controller) {
                for (const chunk of chunks) {
                    controller.enqueue(chunk);
                }
                controller.close();
            },
        }),
    );

const collect = async (response: Response) => {
    const events: unknown[] = [];
    for await (const event of readEvents(response)) {
        events.push(event);
    }
    return events;
};

describe('readEvents', () => {
    test('reads the data of each event, however the bytes are cut', async () => {
        const bytes = new TextEncoder().encode(
            'event: a\ndata: {"text":"日本"}\n\ndata: {"n":2}\r\n\r\n',
        );
        // 25 and 28 cut inside a character; the last cut splits the closing CRLF CRLF.
        const chunks = [
            bytes.slice(0, 25),
            bytes.slice(25, 28),
            bytes.slice(28, bytes.length - 1),
            bytes.slice(bytes.length - 1),
        ];
        expect(await collect(responseOf(chunks))).toEqual([{ text: '日本' }, { n: 2 }]);
    });

    test('skips comments and blocks without data', async () => {
        const bytes = new TextEncoder().encode(': ping\n\nevent: x\n\ndata: {"a":1}\n\n');
        expect(await collect(responseOf([bytes]))).toEqual([{ a: 1 }]);
    });
});
