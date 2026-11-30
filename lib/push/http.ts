import { NextResponse } from "next/server";

const MAX_BODY_BYTES = 8 * 1024;

export function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/** The request body as JSON, or null if it is missing, too large or broken. */
export async function readJson(request: Request): Promise<unknown> {
  if (!request.body) return null;

  const reader = request.body.getReader();
  const bytes = new Uint8Array(MAX_BODY_BYTES);
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.byteLength > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      bytes.set(value, length);
      length += value.byteLength;
    }
    return JSON.parse(new TextDecoder().decode(bytes.subarray(0, length)));
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export const notConfigured = () =>
  json({ error: "Benachrichtigungen sind auf diesem Server nicht eingerichtet." }, 503);
