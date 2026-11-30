import { argentinaDay } from "./db";

/**
 * Rota la cola de productos según día y hora AR para que el cron no omita
 * siempre los mismos ítems cuando el job se corta por tiempo.
 */
export function rotateForCheckRun<T>(items: T[], date = new Date()): T[] {
  if (items.length <= 1) return items;

  const hour = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Argentina/Buenos_Aires",
      hour: "numeric",
      hour12: false,
    }).format(date),
  );
  const bucket = hour < 11 ? 0 : hour < 17 ? 1 : 2;
  const daySeed = Number(argentinaDay(date).replace(/-/g, ""));
  const offset = (daySeed + bucket) % items.length;

  return [...items.slice(offset), ...items.slice(0, offset)];
}