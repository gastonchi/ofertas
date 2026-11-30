import { createDbFromConfig } from "../lib/db/client";
import { resolveProductStores } from "../lib/stores";
import { type TrackedProduct } from "../lib/types";
import { activateApiResponseLogging } from "./api-response-log";
import { selectProductsForCheckRun } from "./check-rotation";
import {
  getPriceCheckConfig,
  isCheckAll,
  isDryRun,
  isForceAlert,
  loadProductsFile,
} from "./config";
import {
  FALLBACK_JOB_SETTINGS,
  loadJobSettings,
  loadTrackedProducts,
} from "./db";
import { fetchProductStore, sleep } from "./fetch-store";
import { processOfferSnapshot } from "./process-offer-snapshot";

export async function runOfferCheck(argv = process.argv): Promise<void> {
  const dryRun = isDryRun(argv);
  const forceAlert = isForceAlert(argv);
  const checkAll = isCheckAll(argv);
  const config = getPriceCheckConfig(dryRun);

  const canUseDb = Boolean(config.supabaseUrl && config.supabaseKey);
  const db = canUseDb
    ? createDbFromConfig(config.supabaseUrl!, config.supabaseKey!)
    : null;
  if (!dryRun && !db) {
    throw new Error(
      "SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY son obligatorios fuera de dry-run",
    );
  }

  const jobSettings = db
    ? await loadJobSettings(db, config.alertTo)
    : { ...FALLBACK_JOB_SETTINGS, alertEmail: config.alertTo };

  let products: TrackedProduct[];
  let source: "supabase" | "products.json";

  if (db) {
    const fromDb = await loadTrackedProducts(db);
    if (fromDb.length > 0) {
      products = fromDb;
      source = "supabase";
    } else {
      products = loadProductsFile();
      source = "products.json";
    }
  } else {
    products = loadProductsFile();
    source = "products.json";
  }

  const selection = selectProductsForCheckRun(products, { all: checkAll });
  products = selection.products;

  const slotLabel =
    selection.slot === null
      ? "todos"
      : `turno ${selection.slot + 1}/${selection.slots}`;

  console.log(
    `Chequeo de precios · ${slotLabel} · productos=${products.length}/${selection.totalProducts}` +
      ` · source=${source}` +
      ` · tiendas=${jobSettings.stores.join(",")}` +
      ` · dryRun=${dryRun} · force=${forceAlert}` +
      (checkAll ? " · all=true" : ""),
  );

  let errors = 0;
  let offersDetected = 0;
  let pricesInserted = 0;
  let pricesSkipped = 0;

  for (const product of products) {
    const stores = resolveProductStores(product.stores, jobSettings.stores);
    console.log(`\n→ ${product.name} (${product.ean}) objetivo $${product.target_price}`);

    for (const store of stores) {
      const { snapshot, error } = await fetchProductStore(product, store);
      await sleep(400);

      if (error) {
        console.error(`  ERROR: ${error}`);
        errors += 1;
        continue;
      }

      if (!snapshot) {
        console.warn(`  [${store}] EAN ${product.ean} no encontrado`);
        continue;
      }

      console.log(
        `  [${store}] ${snapshot.productName} → $${snapshot.price}` +
          (snapshot.promotions.length
            ? ` | promos: ${snapshot.promotions.map((p) => p.name).join("; ")}`
            : ""),
      );

      const processed = await processOfferSnapshot({
        db,
        product,
        snapshot,
        dryRun,
        forceAlert,
      });

      if (processed.priceSaved === "inserted") pricesInserted += 1;
      else if (processed.priceSaved === "skipped") pricesSkipped += 1;
      if (processed.offerRecorded) offersDetected += 1;
    }
  }

  console.log(
    `\nResumen · precios nuevos=${pricesInserted} · precios sin cambios=${pricesSkipped}` +
      ` · ofertas registradas=${offersDetected}`,
  );

  if (errors > 0) process.exitCode = 1;
}