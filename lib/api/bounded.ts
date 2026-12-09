/**
 * A request or response body read in full, or null once it passes `max` bytes: the declared length
 * is checked first, then every chunk counted, since a length header can lie or be missing.
 */
export async function boundedBytes(source: Request | Response, max: number) {
  if (Number(source.headers.get("content-length")) > max) {
    await source.body?.cancel();
    return null;
  }
  const reader = source.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > max) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  } finally {
    reader.releaseLock();
  }
}
