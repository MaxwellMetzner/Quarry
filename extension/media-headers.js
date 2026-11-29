export function responseBytes(status, length, range) {
  const bytes = Number(status === 206 ? range?.match(/\/(\d+)$/)?.[1] : length);
  return Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
}

export async function fetchMediaHeaders(url, signal, byteRange = false) {
  const reply = await fetch(url, { method: byteRange ? "GET" : "HEAD", credentials: "include", signal,
    ...(byteRange && { headers: { Range: "bytes=0-0" } }) });
  if (reply.body) reply.body.cancel().catch(() => {});
  if (!reply.ok) return null;
  const contentType = (reply.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const contentLength = responseBytes(reply.status, reply.headers.get("content-length"), reply.headers.get("content-range"));
  return { contentType, contentLength };
}
