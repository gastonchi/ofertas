import type { SupabaseClient } from "@supabase/supabase-js";
import type { OfferSnapshot, TrackedProduct } from "../lib/types";
import {
  recordOfferDetected,
  savePriceHistory,
  updateTrackedProductImage,
  wasAlertSentToday,
} from "./db";
import { evaluateOffer } from "./offers/evaluate";

export type ProcessOfferSnapshotOptions = {
  db: SupabaseClient | null;
  product: TrackedProduct;
  snapshot: OfferSnapshot;
  dryRun?: boolean;
  forceAlert?: boolean;
  /** Si es false, solo persiste precios (sin evaluar/registrar ofertas). */
  recordOffers?: boolean;
};

export type ProcessOfferSnapshotResult = {
  priceSaved: "inserted" | "skipped" | "none";
  offerRecorded: boolean;
};

export async function processOfferSnapshot(
  opts: ProcessOfferSnapshotOptions,
): Promise<ProcessOfferSnapshotResult> {
  const {
    db,
    product,
    snapshot,
    dryRun = false,
    forceAlert = false,
    recordOffers = true,
  } = opts;
  let priceSaved: ProcessOfferSnapshotResult["priceSaved"] = "none";

  if (db) {
    priceSaved = await savePriceHistory(db, snapshot);
    await updateTrackedProductImage(db, snapshot.ean, snapshot.imageUrl);
  }

  if (!recordOffers) {
    return { priceSaved, offerRecorded: false };
  }

  const match = evaluateOffer(product, snapshot);
  if (!match) {
    return { priceSaved, offerRecorded: false };
  }

  if (db && !forceAlert && !dryRun) {
    const already = await wasAlertSentToday(db, match);
    if (already) {
      console.log("  (oferta ya registrada hoy con el mismo fingerprint)");
      return { priceSaved, offerRecorded: false };
    }
  }

  console.log(`  OFERTA: ${match.triggers.map((t) => t.message).join(" | ")}`);
  if (product.alertsEnabled === false) {
    console.log("  (alertas desactivadas para este producto)");
    return { priceSaved, offerRecorded: false };
  }

  if (dryRun) {
    return { priceSaved, offerRecorded: true };
  }

  if (db) {
    await recordOfferDetected(db, match);
    console.log("  (oferta registrada; email en el horario configurado)");
    return { priceSaved, offerRecorded: true };
  }

  return { priceSaved, offerRecorded: false };
}