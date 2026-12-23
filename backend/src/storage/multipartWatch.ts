import type { FastifyRequest } from 'fastify';
import { BadRequestError } from '../errors.js';

/**
 * @fastify/multipart ends `request.parts()` normally when the client disconnects or
 * the body stops short of its closing boundary, which is indistinguishable from a
 * complete upload. This watches the raw bytes for the close delimiter.
 *
 * Must be called in the same tick as `request.parts()` starts piping the raw stream.
 */
export function watchMultipartCompletion(request: FastifyRequest) {
  const contentType = request.headers['content-type'] ?? '';
  const match = /;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  const boundary = match?.[1] ?? match?.[2];
  if (!boundary) {
    throw new BadRequestError('INVALID_MULTIPART', 'Multipart boundary is missing');
  }

  const delimiter = Buffer.from(`\r\n--${boundary}--`, 'latin1');
  const overlap = delimiter.length - 1;
  // Seeded with CRLF so a close delimiter at the very start of the body also matches.
  let tail: Buffer = Buffer.from('\r\n', 'latin1');
  let complete = false;
  let rejectAborted: (err: Error) => void = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAborted = reject;
  });
  aborted.catch(() => {});

  const incompleteError = () =>
    new BadRequestError('INCOMPLETE_UPLOAD', 'Upload ended before the multipart body was complete');

  const onData = (chunk: Buffer) => {
    if (complete) return;
    const seam = Buffer.concat([tail, chunk.subarray(0, overlap)]);
    if (seam.includes(delimiter) || chunk.includes(delimiter)) {
      complete = true;
      return;
    }
    tail =
      chunk.length >= overlap
        ? Buffer.from(chunk.subarray(chunk.length - overlap))
        : seam.subarray(Math.max(0, seam.length - overlap));
  };
  const onTerminated = () => {
    if (!complete) rejectAborted(incompleteError());
  };

  const raw = request.raw;
  raw.on('data', onData);
  raw.once('end', onTerminated);
  raw.once('close', onTerminated);
  raw.once('error', onTerminated);

  return {
    aborted,
    assertComplete(): void {
      if (!complete) throw incompleteError();
    },
    dispose(): void {
      raw.off('data', onData);
      raw.off('end', onTerminated);
      raw.off('close', onTerminated);
      raw.off('error', onTerminated);
    },
  };
}
