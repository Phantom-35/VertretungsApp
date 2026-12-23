import { Redis } from "@upstash/redis";
import type { NotifyGroup } from "@/lib/notify";
import type { PlanState } from "@/lib/push/diff";

export type PushSubscriptionData = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

export type Subscriber = {
  /** Derived from the endpoint, see `subscriberId`. */
  id: string;
  subscription: PushSubscriptionData;
  /** Empty in the teacher version. */
  schoolClass: string;
  teachers: string[];
  /** Teacher version: only changes for this abbreviation, none for a class. */
  teacher?: string;
  createdAt: string;
  updatedAt: string;
  /** Last test notification (ms), to limit how often one can be sent. */
  lastTestAt?: number;
  /** Kinds of changes to notify about; all when missing (older subscribers). */
  notifyGroups?: NotifyGroup[];
  /** Summary of the next school day in the evening. */
  eveningSummary?: boolean;
  /** Summary of the day in the morning. */
  morningSummary?: boolean;
  /** Chosen times ("19:00", "06:30"); the defaults when missing (older subscribers). */
  eveningSummaryTime?: string;
  morningSummaryTime?: string;
};

export interface PushStore {
  getSubscriber(id: string): Promise<Subscriber | null>;
  saveSubscriber(subscriber: Subscriber): Promise<void>;
  moveSubscriber(oldId: string, subscriber: Subscriber): Promise<boolean>;
  deleteSubscriber(id: string): Promise<void>;
  listSubscribers(): Promise<Subscriber[]>;
  countSubscribers(): Promise<number>;
  getPlanState(): Promise<PlanState | null>;
  savePlanState(state: PlanState): Promise<void>;
  /** Small bookkeeping values, e.g. the day of the last evening summary. */
  getMeta(name: string): Promise<string | null>;
  setMeta(name: string, value: string): Promise<void>;
  /** True if the lock was free; it expires by itself after `seconds`. */
  acquireLock(name: string, seconds: number): Promise<boolean>;
  releaseLock(name: string): Promise<void>;
  /** Counts up a value that starts afresh after `seconds` (e.g. per hour); returns the new count. */
  countUp(name: string, seconds: number): Promise<number>;
}

const SUBSCRIBERS_KEY = "push:subscribers";
const PLAN_KEY = "push:plan";
const LOCK_PREFIX = "push:lock:";
const META_PREFIX = "push:meta:";
const COUNT_PREFIX = "push:count:";

// Check that the old registration still exists and commit both changes together.
const MOVE_SUBSCRIBER = `
local old = redis.call("HGET", KEYS[1], ARGV[1])
if not old then return 0 end
redis.call("HSET", KEYS[1], ARGV[2], ARGV[3])
if ARGV[1] ~= ARGV[2] then redis.call("HDEL", KEYS[1], ARGV[1]) end
return 1
`;

// Repair an older counter without a TTL and leave an active window unchanged.
const COUNT_WITH_EXPIRY = `
if redis.call("TTL", KEYS[1]) < 0 then
  redis.call("SET", KEYS[1], 1, "EX", ARGV[1])
  return 1
end
return redis.call("INCR", KEYS[1])
`;

/** Upstash may return stored JSON already parsed. */
function parse<T>(value: unknown): T | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return null;
    }
  }
  return value as T;
}

class RedisStore implements PushStore {
  constructor(private readonly redis: Redis) {}

  async getSubscriber(id: string) {
    return parse<Subscriber>(await this.redis.hget(SUBSCRIBERS_KEY, id));
  }

  async saveSubscriber(subscriber: Subscriber) {
    await this.redis.hset(SUBSCRIBERS_KEY, { [subscriber.id]: JSON.stringify(subscriber) });
  }

  async moveSubscriber(oldId: string, subscriber: Subscriber) {
    return (await this.redis.eval<[string, string, string], number>(MOVE_SUBSCRIBER, [SUBSCRIBERS_KEY], [
      oldId, subscriber.id, JSON.stringify(subscriber),
    ])) === 1;
  }

  async deleteSubscriber(id: string) {
    await this.redis.hdel(SUBSCRIBERS_KEY, id);
  }

  async listSubscribers() {
    const all = (await this.redis.hgetall<Record<string, unknown>>(SUBSCRIBERS_KEY)) ?? {};
    return Object.values(all)
      .map((value) => parse<Subscriber>(value))
      .filter((value): value is Subscriber => value !== null);
  }

  async countSubscribers() {
    return this.redis.hlen(SUBSCRIBERS_KEY);
  }

  async getPlanState() {
    return parse<PlanState>(await this.redis.get(PLAN_KEY));
  }

  async savePlanState(state: PlanState) {
    await this.redis.set(PLAN_KEY, JSON.stringify(state));
  }

  async getMeta(name: string) {
    const value = await this.redis.get<unknown>(META_PREFIX + name);
    if (value === null || value === undefined) {
      return null;
    }
    // Upstash hands back stored JSON already parsed: an object must become its
    // JSON text again, not "[object Object]" (which read as "nothing stored").
    return typeof value === "string" ? value : JSON.stringify(value);
  }

  async setMeta(name: string, value: string) {
    await this.redis.set(META_PREFIX + name, value);
  }

  async acquireLock(name: string, seconds: number) {
    return (await this.redis.set(LOCK_PREFIX + name, "1", { nx: true, ex: seconds })) === "OK";
  }

  async releaseLock(name: string) {
    await this.redis.del(LOCK_PREFIX + name);
  }

  async countUp(name: string, seconds: number) {
    return this.redis.eval<[number], number>(COUNT_WITH_EXPIRY, [COUNT_PREFIX + name], [seconds]);
  }
}

/** Keeps everything in memory. Only for tests: serverless instances do not share memory. */
export class MemoryStore implements PushStore {
  subscribers = new Map<string, Subscriber>();
  plan: PlanState | null = null;
  locks = new Map<string, number>();
  counts = new Map<string, { count: number; until: number }>();
  meta = new Map<string, string>();

  async getSubscriber(id: string) {
    return structuredClone(this.subscribers.get(id) ?? null);
  }
  async saveSubscriber(subscriber: Subscriber) {
    this.subscribers.set(subscriber.id, structuredClone(subscriber));
  }
  async moveSubscriber(oldId: string, subscriber: Subscriber) {
    if (!this.subscribers.has(oldId)) return false;
    this.subscribers.set(subscriber.id, structuredClone(subscriber));
    if (oldId !== subscriber.id) this.subscribers.delete(oldId);
    return true;
  }
  async deleteSubscriber(id: string) {
    this.subscribers.delete(id);
  }
  async listSubscribers() {
    return [...this.subscribers.values()].map((value) => structuredClone(value));
  }
  async countSubscribers() {
    return this.subscribers.size;
  }
  async getPlanState() {
    return structuredClone(this.plan);
  }
  async savePlanState(state: PlanState) {
    this.plan = structuredClone(state);
  }
  async getMeta(name: string) {
    return this.meta.get(name) ?? null;
  }
  async setMeta(name: string, value: string) {
    this.meta.set(name, value);
  }
  async acquireLock(name: string, seconds: number) {
    const now = Date.now();
    if ((this.locks.get(name) ?? 0) > now) {
      return false;
    }
    this.locks.set(name, now + seconds * 1000);
    return true;
  }
  async releaseLock(name: string) {
    this.locks.delete(name);
  }
  async countUp(name: string, seconds: number) {
    const now = Date.now();
    const current = this.counts.get(name);
    const next = current && current.until > now ? { ...current, count: current.count + 1 } : { count: 1, until: now + seconds * 1000 };
    this.counts.set(name, next);
    return next.count;
  }
}

const globalStore = globalThis as typeof globalThis & { __pushMemoryStore?: MemoryStore };

/**
 * Upstash Redis, configured by the Vercel integration (KV_REST_API_* or
 * UPSTASH_REDIS_REST_*). PUSH_STORE=memory is for local tests only.
 * Null when nothing is configured: notifications are then switched off.
 */
export function getPushStore(): PushStore | null {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) {
    return new RedisStore(new Redis({ url, token }));
  }
  if (process.env.PUSH_STORE === "memory") {
    return (globalStore.__pushMemoryStore ??= new MemoryStore());
  }
  return null;
}
