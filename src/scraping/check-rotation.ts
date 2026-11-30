import { argentinaDay } from "./db";

/** Debe coincidir con las 3 corridas diarias del workflow Check offers (08 / 14 / 20 AR). */
export const DAILY_CHECK_SLOTS = 3;

export function argentinaCheckBucket(date = new Date()): number {
  const hour = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Argentina/Buenos_Aires",
      hour: "numeric",
      hour12: false,
    }).format(date),
  );
  return hour < 11 ? 0 : hour < 17 ? 1 : 2;
}

function hashStringToShard(key: string, shards: number): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % shards;
}

/**
 * Rota la cola dentro de un shard para no priorizar siempre los mismos si el job corta.
 */
export function rotateForCheckRun<T>(items: T[], date = new Date()): T[] {
  if (items.length <= 1) return items;

  const bucket = argentinaCheckBucket(date);
  const daySeed = Number(argentinaDay(date).replace(/-/g, ""));
  const offset = (daySeed + bucket) % items.length;

  return [...items.slice(offset), ...items.slice(0, offset)];
}

export type CheckRunSelection<T extends { ean: string }> = {
  products: T[];
  /** 0..slots-1 en modo shard; null si --all */
  slot: number | null;
  slots: number;
  totalProducts: number;
};

/**
 * Reparte productos en N shards estables por EAN. Cada corrida del cron cubre 1 shard;
 * en un día con 3 corridas, todos los activos se chequean al menos una vez.
 */
export function selectProductsForCheckRun<T extends { ean: string }>(
  items: T[],
  opts?: { all?: boolean; date?: Date; slots?: number },
): CheckRunSelection<T> {
  const slots = opts?.slots ?? DAILY_CHECK_SLOTS;
  const totalProducts = items.length;
  const date = opts?.date ?? new Date();

  if (opts?.all || totalProducts <= slots) {
    return {
      products: rotateForCheckRun(items, date),
      slot: null,
      slots: 1,
      totalProducts,
    };
  }

  const slot = argentinaCheckBucket(date);
  const inSlot = items.filter(
    (product) => hashStringToShard(product.ean.trim(), slots) === slot,
  );
  return {
    products: rotateForCheckRun(inSlot, date),
    slot,
    slots,
    totalProducts,
  };
}