import fs from "fs";
import { CatalogItem, IngestItem, PriceListType, Rates } from "../../types";
import { normalizeOfferPrice, writeJsonFileAtomic } from "../../utils";
import { getRates } from "../price.service";

const CATALOG_PATH = "./data/catalog.json";

const catalog = new Map<string, CatalogItem>();

export function findBestCatalogOffer(offers: CatalogItem["offers"], rates: Rates, warehouse: boolean) {
  let best: { offer: CatalogItem["offers"][number]; priceUsd: number } | undefined;
  for (const offer of offers) {
    if ((offer.source === "warehouse") !== warehouse) continue;
    const priceUsd = normalizeOfferPrice(offer, rates);
    if (Number(offer.price) <= 0 || !Number.isFinite(priceUsd) || priceUsd <= 0) continue;
    if (!best || priceUsd < best.priceUsd) best = { offer, priceUsd };
  }
  return best;
}

const minskDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Minsk" });

const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Minsk", weekday: "short" });

export function isSaturdayInMinsk(now: number) {
  return weekday.format(now) === "Sat";
}

export function isTodayInMinsk(date: string | null | undefined, now: number) {
  const time = Date.parse(date ?? "");
  return time <= now && minskDate.format(time) === minskDate.format(now);
}

// ---------------- LOAD/SAVE ----------------

export function loadCatalog() {
  if (!fs.existsSync(CATALOG_PATH)) return;

  const raw = fs.readFileSync(CATALOG_PATH, "utf8");
  const list: CatalogItem[] = JSON.parse(raw);

  catalog.clear();

  for (const item of list) {
    if (item.lastMarketPrice && Number.isFinite(item.lastMarketPrice.priceUsd)) {
      item.lastMarketPrice.priceUsd = Math.round(item.lastMarketPrice.priceUsd);
    }
    catalog.set(item.productId, item);
  }
}

export function saveCatalog() {
  writeJsonFileAtomic(CATALOG_PATH, Array.from(catalog.values()));
}

// ---------------- CLEAR PRICES ----------------

export function clearCatalogSource(source: PriceListType) {
  for (const [id, item] of catalog.entries()) {
    item.offers = item.offers.filter(
      o => o.source !== source
    );

    if (item.offers.length === 0 && !item.lastMarketPrice) {
      catalog.delete(id);
    }
  }
}

// Общая замена снимка одного источника для импорта и локального восстановления.
export function replaceCatalogSource(source: PriceListType, items: IngestItem[]) {
  const affected = new Set<string>();
  const rates = getRates();
  if (source !== "warehouse") {
    for (const item of catalog.values()) {
      if (!item.offers.some(offer => offer.source === source)) continue;
      affected.add(item.productId);
      // Старый файл не содержит даты исходного предложения.
      if (!item.lastMarketPrice) {
        const previous = findBestCatalogOffer(item.offers, rates, false);
        if (previous) item.lastMarketPrice = {
          priceUsd: Math.round(previous.priceUsd),
          observedAt: null,
          source: previous.offer.source,
        };
      }
    }
    for (const item of items) affected.add(item.product.id);
  }

  const now = Date.now();
  const saturday = isSaturdayInMinsk(now);
  clearCatalogSource(source);
  for (const item of items) {
    upsertCatalog(item.product.id, item.price, source, item.country, now, item.warehouseCostUsd);
  }

  for (const id of affected) {
    const item = catalog.get(id);
    if (!item) continue;
    const current = findBestCatalogOffer(
      item.offers.filter(offer => isTodayInMinsk(offer.observedAt, now) &&
        (!saturday || offer.source === "AAA-store")), rates, false
    );
    if (!current) continue;
    item.lastMarketPrice = {
      priceUsd: Math.round(current.priceUsd),
      observedAt: current.offer.observedAt!,
      source: current.offer.source,
    };
  }
}

// ---------------- UPSERT ----------------

export function upsertCatalog(
  productId: string,
  price: string,
  source: PriceListType,
  country?: string,
  now = Date.now(),
  warehouseCostUsd?: string,
) {
  const offer = {
    price, source, country,
    ...(source !== "warehouse" && { observedAt: new Date(now).toISOString() }),
    ...(source === "warehouse" && warehouseCostUsd && { warehouseCostUsd }),
  };
  const existing = catalog.get(productId);

  if (existing) {
    if (!existing.offers) {
      existing.offers = [];
    }

    const offerIndex = existing.offers.findIndex(
      o => o.source === source && o.country === country
    );

    if (offerIndex >= 0) {
      existing.offers[offerIndex] = offer;
    } else {
      existing.offers.push(offer);
    }
  } else {
    catalog.set(productId, {
      productId,
      offers: [offer],
    });
  }
}

// ---------------- GET ----------------

export function getCatalog(includeHistory = false): CatalogItem[] {
  return Array.from(catalog.values()).filter(item => includeHistory || item.offers.length > 0);
}

export function getCatalogItem(productId: string) {
  const item = catalog.get(productId);
  return item?.offers.length ? item : undefined;
}
