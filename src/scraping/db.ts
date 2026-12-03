import type { SupabaseClient } from "@supabase/supabase-js";
import { isStoreId } from "../lib/stores";
import {
  DEFAULT_ALERT_DAYS,
  DEFAULT_ALERT_SHIFTS,
  isWeekday,
  normalizeAlertShifts,
  type AlertShift,
  type Weekday,
} from "../lib/schedule";
import {
  ALL_STORES,
  type AlertRow,
  type OfferMatch,
  type OfferSnapshot,
  type StoreId,
  type TrackedProduct,
} from "../lib/types";
import { promotionsForStorage } from "../lib/promotions";

export type JobSettings = {
  alertEmail?: string;
  stores: StoreId[];
  alertDays: Weekday[];
  /** Valores en DB (`alert_hours`): morning | afternoon | evening (o HH:MM legado). */
  alertHours: AlertShift[];
};

export const FALLBACK_JOB_SETTINGS: JobSettings = {
  stores: [...ALL_STORES],
  alertDays: [...DEFAULT_ALERT_DAYS],
  alertHours: [...DEFAULT_ALERT_SHIFTS],
};

function parseStoreList(value: unknown): StoreId[] {
  if (!Array.isArray(value)) return [...ALL_STORES];
  const stores = value.map(String).filter(isStoreId);
  return stores.length > 0 ? stores : [...ALL_STORES];
}

function parseDayList(value: unknown): Weekday[] {
  if (!Array.isArray(value)) return [...DEFAULT_ALERT_DAYS];
  const days = value.map(String).filter(isWeekday);
  return days.length > 0 ? days : [...DEFAULT_ALERT_DAYS];
}

function parseHourList(value: unknown): AlertShift[] {
  return normalizeAlertShifts(value);
}

function settingsFromRow(
  row: {
    alert_email?: string | null;
    default_stores?: unknown;
    alert_days?: unknown;
    alert_hours?: unknown;
  } | null,
  fallbackEmail?: string,
): JobSettings {
  return {
    alertEmail: row?.alert_email || fallbackEmail,
    stores: parseStoreList(row?.default_stores),
    alertDays: parseDayList(row?.alert_days),
    alertHours: parseHourList(row?.alert_hours),
  };
}

function isMissingRelation(error: { code?: string; message: string }): boolean {
  return error.code === "PGRST205" || error.message.includes("app_settings");
}

function isMissingColumn(error: { code?: string; message: string }): boolean {
  return (
    error.code === "PGRST204" ||
    error.message.includes("alert_days") ||
    error.message.includes("alert_hours")
  );
}

export function isMissingImageUrlColumn(error: {
  code?: string;
  message: string;
}): boolean {
  return error.code === "PGRST204" || error.message.includes("image_url");
}

export async function loadTrackedProducts(
  db: SupabaseClient,
): Promise<TrackedProduct[]> {
  const withAlerts = await db
    .from("tracked_products")
    .select("name, ean, target_price, active, alerts_enabled, stores")
    .eq("active", true)
    .order("created_at", { ascending: true });

  const result =
    withAlerts.error &&
    (withAlerts.error.code === "PGRST204" ||
      withAlerts.error.message.includes("alerts_enabled"))
      ? await db
          .from("tracked_products")
          .select("name, ean, target_price, active, stores")
          .eq("active", true)
          .order("created_at", { ascending: true })
      : withAlerts;

  if (result.error) {
    throw new Error(`Supabase tracked_products: ${result.error.message}`);
  }

  return (result.data ?? []).map((row) => {
    const data = row as {
      name: unknown;
      ean: unknown;
      target_price: unknown;
      alerts_enabled?: boolean;
      stores?: unknown;
    };

    const stores = parseStoreList(data.stores);

    return {
      name: String(data.name),
      ean: String(data.ean),
      target_price: Number(data.target_price),
      alertsEnabled: data.alerts_enabled !== false,
      stores,
    };
  });
}

export async function loadJobSettings(
  db: SupabaseClient,
  fallbackEmail?: string,
): Promise<JobSettings> {
  const full = await db
    .from("app_settings")
    .select("alert_email, default_stores, alert_days, alert_hours")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!full.error) {
    return settingsFromRow(full.data, fallbackEmail);
  }

  if (isMissingRelation(full.error)) {
    return { ...FALLBACK_JOB_SETTINGS, alertEmail: fallbackEmail };
  }

  if (!isMissingColumn(full.error)) {
    throw new Error(`Supabase app_settings: ${full.error.message}`);
  }

  const legacy = await db
    .from("app_settings")
    .select("alert_email, default_stores")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (legacy.error) {
    if (isMissingRelation(legacy.error)) {
      return { ...FALLBACK_JOB_SETTINGS, alertEmail: fallbackEmail };
    }
    throw new Error(`Supabase app_settings: ${legacy.error.message}`);
  }

  return settingsFromRow(legacy.data, fallbackEmail);
}

export async function loadAlertEmail(
  db: SupabaseClient,
  fallback?: string,
): Promise<string | undefined> {
  const settings = await loadJobSettings(db, fallback);
  return settings.alertEmail;
}

export function argentinaDay(date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Argentina/Buenos_Aires",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function promotionsPayload(snapshot: OfferSnapshot) {
  return promotionsForStorage(
    snapshot.promotions,
    snapshot.onlineExclusiveLabel,
  );
}

function samePromotions(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? []) === JSON.stringify(right ?? []);
}

export async function savePriceHistory(
  db: SupabaseClient,
  snapshot: OfferSnapshot,
): Promise<"inserted" | "skipped"> {
  const nextPromotions = promotionsPayload(snapshot);
  const { data: latest, error: selectError } = await db
    .from("price_history")
    .select("price, list_price, promotions, checked_at")
    .eq("ean", snapshot.ean)
    .eq("store", snapshot.store)
    .order("checked_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (selectError) {
    throw new Error(`Supabase price_history select: ${selectError.message}`);
  }

  if (latest) {
    const samePrice = Number(latest.price) === snapshot.price;
    const sameList =
      (latest.list_price == null && snapshot.listPrice == null) ||
      Number(latest.list_price) === snapshot.listPrice;
    const sameOffer =
      samePrice && sameList && samePromotions(latest.promotions, nextPromotions);
    const checkedToday =
      latest.checked_at != null &&
      argentinaDay(new Date(latest.checked_at)) === argentinaDay();
    if (sameOffer && checkedToday) {
      return "skipped";
    }
  }

  const { error } = await db.from("price_history").insert({
    ean: snapshot.ean,
    store: snapshot.store,
    product_name: snapshot.productName,
    price: snapshot.price,
    list_price: snapshot.listPrice,
    promotions: nextPromotions,
    checked_at: snapshot.checkedAt,
  });

  if (error) {
    throw new Error(`Supabase price_history: ${error.message}`);
  }

  return "inserted";
}

export async function updateTrackedProductImage(
  db: SupabaseClient,
  ean: string,
  imageUrl: string | undefined,
): Promise<void> {
  const url = imageUrl?.trim();
  if (!url) return;

  const { error } = await db
    .from("tracked_products")
    .update({ image_url: url })
    .eq("ean", ean.trim())
    .is("image_url", null);

  if (error) {
    if (isMissingImageUrlColumn(error)) {
      return;
    }
    throw new Error(`Supabase tracked_products image: ${error.message}`);
  }
}

export async function wasAlertSentToday(
  db: SupabaseClient,
  match: OfferMatch,
  day = argentinaDay(),
): Promise<boolean> {
  const { data, error } = await db
    .from("alerts_sent")
    .select("id")
    .eq("ean", match.snapshot.ean)
    .eq("store", match.snapshot.store)
    .eq("fingerprint", match.fingerprint)
    .eq("alert_day", day)
    .limit(1);

  if (error) {
    throw new Error(`Supabase alerts_sent select: ${error.message}`);
  }

  return (data?.length ?? 0) > 0;
}

function isMissingEmailedAtColumn(error: {
  code?: string;
  message: string;
}): boolean {
  return error.code === "PGRST204" || error.message.includes("emailed_at");
}

export async function recordOfferDetected(
  db: SupabaseClient,
  match: OfferMatch,
  day = argentinaDay(),
): Promise<void> {
  const payload = {
    ean: match.snapshot.ean,
    store: match.snapshot.store,
    fingerprint: match.fingerprint,
    alert_day: day,
    emailed_at: null,
    payload: {
      trackedName: match.trackedName,
      targetPrice: match.targetPrice,
      triggers: match.triggers,
      snapshot: match.snapshot,
    },
  };

  const { error } = await db.from("alerts_sent").insert(payload);

  if (error) {
    if (error.code === "23505") return;
    if (isMissingEmailedAtColumn(error)) {
      const { error: legacyError } = await db.from("alerts_sent").insert({
        ean: match.snapshot.ean,
        store: match.snapshot.store,
        fingerprint: match.fingerprint,
        alert_day: day,
        payload: payload.payload,
      });
      if (legacyError?.code === "23505") return;
      if (legacyError) {
        throw new Error(`Supabase alerts_sent insert: ${legacyError.message}`);
      }
      return;
    }
    throw new Error(`Supabase alerts_sent insert: ${error.message}`);
  }
}

/** Medianoche a medianoche en Argentina (UTC-3 sin DST). */
export function argentinaDayUtcRange(day: string): {
  startIso: string;
  endIso: string;
} {
  const [year, month, dayNum] = day.split("-").map(Number);
  const start = new Date(Date.UTC(year, month - 1, dayNum, 3, 0, 0, 0));
  const end = new Date(Date.UTC(year, month - 1, dayNum + 1, 3, 0, 0, 0));
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

export async function wasAlertEmailSentOnDay(
  db: SupabaseClient,
  day = argentinaDay(),
): Promise<boolean> {
  const { startIso, endIso } = argentinaDayUtcRange(day);
  const { data, error } = await db
    .from("alerts_sent")
    .select("id")
    .not("emailed_at", "is", null)
    .gte("emailed_at", startIso)
    .lt("emailed_at", endIso)
    .limit(1);

  if (error) {
    throw new Error(`Supabase alerts_sent digest check: ${error.message}`);
  }

  return (data?.length ?? 0) > 0;
}

/** Ofertas detectadas aún sin incluir en un email (día acumulado, incluye días anteriores colgados). */
export async function listPendingAlertsForDay(
  db: SupabaseClient,
  day = argentinaDay(),
): Promise<AlertRow[]> {
  const withEmailFilter = await db
    .from("alerts_sent")
    .select("*")
    .lte("alert_day", day)
    .is("emailed_at", null)
    .order("sent_at", { ascending: true });

  if (!withEmailFilter.error) {
    return (withEmailFilter.data ?? []) as AlertRow[];
  }

  if (!isMissingEmailedAtColumn(withEmailFilter.error)) {
    throw new Error(`Supabase alerts_sent select: ${withEmailFilter.error.message}`);
  }

  console.warn(
    "Columna alerts_sent.emailed_at ausente; ejecutá la migración en Supabase antes de enviar emails.",
  );
  return [];
}

export async function markAlertsEmailed(
  db: SupabaseClient,
  alertIds: string[],
  emailedAt = new Date().toISOString(),
): Promise<void> {
  if (alertIds.length === 0) return;

  const { error } = await db
    .from("alerts_sent")
    .update({ emailed_at: emailedAt })
    .in("id", alertIds)
    .is("emailed_at", null);

  if (error) {
    if (isMissingEmailedAtColumn(error)) return;
    throw new Error(`Supabase alerts_sent update: ${error.message}`);
  }
}

export async function recordAlertSent(
  db: SupabaseClient,
  match: OfferMatch,
  day = argentinaDay(),
): Promise<void> {
  await recordOfferDetected(db, match, day);
  const { data, error } = await db
    .from("alerts_sent")
    .select("id")
    .eq("ean", match.snapshot.ean)
    .eq("store", match.snapshot.store)
    .eq("fingerprint", match.fingerprint)
    .eq("alert_day", day)
    .limit(1);

  if (error) {
    throw new Error(`Supabase alerts_sent select: ${error.message}`);
  }

  const id = data?.[0]?.id;
  if (id) {
    await markAlertsEmailed(db, [String(id)]);
  }
}
