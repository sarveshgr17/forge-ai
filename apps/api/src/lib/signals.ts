import type { Redis } from "ioredis";

type Listener = () => void;

/**
 * "Something changed, look again", between API instances. Signals carry no data and one may be
 * lost, so listeners read the current state themselves.
 */
export interface Signals {
  send: (topic: string) => Promise<void>;
  /** Resolves to a function that stops listening. */
  listen: (topic: string, listener: Listener) => Promise<() => void>;
  close: () => void;
}

const CHANNEL = "forge:signal:";

export function createSignals(redis: Redis, onError: (error: Error) => void): Signals {
  // A subscribed connection cannot do anything else, so it is opened when first needed.
  const subscriber = redis.duplicate({ lazyConnect: true });
  const listeners = new Map<string, Set<Listener>>();
  subscriber.on("error", onError);
  subscriber.on("message", (channel: string) => {
    for (const listener of listeners.get(channel) ?? []) listener();
  });
  subscriber.on("ready", () => {
    // Signals sent while the connection was down are gone.
    for (const listener of [...listeners.values()].flatMap((set) => [...set])) listener();
  });

  return {
    async send(topic) {
      await redis.publish(CHANNEL + topic, "").catch(onError);
    },

    async listen(topic, listener) {
      const channel = CHANNEL + topic;
      const set = listeners.get(channel) ?? new Set();
      listeners.set(channel, set.add(listener));
      const stop = () => {
        if (!set.delete(listener) || set.size > 0) return;
        listeners.delete(channel);
        subscriber.unsubscribe(channel).catch(() => undefined);
      };
      try {
        await subscriber.subscribe(channel); // again is harmless
      } catch (error) {
        stop();
        throw error;
      }
      return stop;
    },

    close() {
      subscriber.disconnect();
    },
  };
}
