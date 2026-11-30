import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

const worker = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");

async function renew(fetch: typeof globalThis.fetch) {
  const handlers = new Map<string, (event: unknown) => void>();
  runInNewContext(worker, {
    self: {
      addEventListener(type: string, handler: (event: unknown) => void) {
        handlers.set(type, handler);
      },
    },
    fetch,
    AbortSignal,
    setTimeout: queueMicrotask,
  });
  let work: Promise<void> | undefined;
  handlers.get("pushsubscriptionchange")!({
    oldSubscription: { endpoint: "old" },
    newSubscription: { toJSON: () => ({ endpoint: "new" }) },
    waitUntil: (promise: Promise<void>) => { work = promise; },
  });
  await work;
}

it("retries a temporary server failure with the same renewed subscription", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 200 }));
  await renew(fetch);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1]).toEqual([
    "/api/push/resubscribe",
    expect.objectContaining({ body: JSON.stringify({ oldEndpoint: "old", subscription: { endpoint: "new" } }) }),
  ]);
});

it("does not retry an unknown subscription", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 404 }));
  await renew(fetch);
  expect(fetch).toHaveBeenCalledOnce();
});
