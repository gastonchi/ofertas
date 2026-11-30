import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveEnabledStores } from "../lib/stores";
import type { StoreId, TrackedProduct } from "../lib/types";
import { fetchProductStore, sleep } from "./fetch-store";
import { processOfferSnapshot } from "./process-offer-snapshot";

export type RefreshProductPricesResult = {
  saved: number;
  notFound: StoreId[];
  errors: { store: StoreId; message: string }[];
  offersRecorded: number;
};

export async function refreshProductPrices(
  db: SupabaseClient,
  product: TrackedProduct,
  enabledStores: StoreId[],
  opts?: { recordOffers?: boolean },
): Promise<RefreshProductPricesResult> {
  const stores = resolveEnabledStores(enabledStores);
  const recordOffers = opts?.recordOffers ?? true;
  const result: RefreshProductPricesResult = {
    saved: 0,
    notFound: [],
    errors: [],
    offersRecorded: 0,
  };

  for (const store of stores) {
    const { snapshot, error } = await fetchProductStore(product, store);
    await sleep(400);

    if (error) {
      result.errors.push({ store, message: error });
      continue;
    }

    if (!snapshot) {
      result.notFound.push(store);
      continue;
    }

    const processed = await processOfferSnapshot({
      db,
      product,
      snapshot,
      recordOffers,
    });

    if (processed.priceSaved === "inserted") result.saved += 1;
    if (processed.offerRecorded) result.offersRecorded += 1;
  }

  return result;
}