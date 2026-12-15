import {
  findPriceRule,
  normalizeProductRegionCodes,
  normalizeStorageInName,
  priceFormat,
  replaceStorageInName,
  toUsdPrice,
  canSeeWarehouse
} from "../../utils";
import { getProductFromCacheById } from "../products/products.service";
import { findBestCatalogOffer, getCatalog } from "./catalog.service";
import { CachedProduct, ProductForUI, UserRole } from "../../types";
import { getPriceFormation, getRates } from "../price.service";
import { getNamedIphoneDeviceModel } from "../products/iphone.models";

const LAST_MARKET_PRICE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MINSK_WEEKDAY = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Minsk", weekday: "short" });

function getAppleWarehouseKey(product: CachedProduct, category: string): string | undefined {
  if (product.brand !== "Apple") return;

  const name = normalizeStorageInName(normalizeProductRegionCodes(product.name))
    .replace(/[\u{1F1E6}-\u{1F1FF}]{2}/gu, " ")
    .trim()
    .toLowerCase()
    .replace(/^apple\s+/, "")
    .replace(/\bwi[\s-]*fi\b/g, "wifi")
    .replace(/\b(\d+)\s*(?:gb|гб)(?![\p{L}\p{N}])/gu, "$1")
    .replace(/\s+/g, " ");
  return JSON.stringify([category.toLowerCase(), name, product.attributes?.sim, product.attributes?.activated === true]);
}

export function getCatalogProducts(options?: {
  role?: UserRole | "retail";
  includeOffers?: boolean;
  includeRegionalWarehouseAppleProducts?: boolean;
}): ProductForUI[] {
  const role = options?.role;
  const isNoMarkupRole =
    !role ||
    role === "admin" ||
    role === "superadmin";
  const includeOffers = options?.includeOffers ?? false;

  const rates = getRates();
  const priceFormation = getPriceFormation();
  const now = Date.now();
  const isSaturday = MINSK_WEEKDAY.format(now) === "Sat";

  const result: ProductForUI[] = [];

  const catalogItems = getCatalog().flatMap(item => {
    const cached = getProductFromCacheById(item.productId);
    if (!cached) return [];
    const namedModel = cached.brand === "Apple" ? getNamedIphoneDeviceModel(cached.name) : undefined;
    const category = namedModel ? "Смартфоны" : cached.category;
    const offers = isSaturday
      ? item.offers.filter(offer => offer.source !== "Today there tomorrow here")
      : item.offers;
    return [{
      item,
      cached,
      offers,
      category,
      model: namedModel ?? cached.model,
      appleKey: getAppleWarehouseKey(cached, category),
      marketOffer: findBestCatalogOffer(offers, rates, false),
      warehouseOffer: findBestCatalogOffer(offers, rates, true),
    }];
  });
  const marketAppleKeys = new Set<string>();
  const warehouseAppleKeys = new Set<string>();
  for (const { appleKey, marketOffer, warehouseOffer } of catalogItems) {
    if (appleKey === undefined) continue;
    if (marketOffer) marketAppleKeys.add(appleKey);
    if (warehouseOffer) warehouseAppleKeys.add(appleKey);
  }
  for (const { item, cached, offers, category, model, appleKey, marketOffer, warehouseOffer } of catalogItems) {
    // Показываем складское наличие на карточке из прайса с её собственным регионом.
    if (!options?.includeRegionalWarehouseAppleProducts &&
      !marketOffer && appleKey !== undefined && marketAppleKeys.has(appleKey)) continue;
    const selected = marketOffer ?? warehouseOffer;
    if (!selected) continue;

    const lastPriceUsd = !isSaturday || item.lastMarketPrice?.source === "AAA-store"
      ? item.lastMarketPrice?.priceUsd
      : undefined;
    const lastPriceAge = now - Date.parse(item.lastMarketPrice?.observedAt ?? "");
    const basePrice = !marketOffer && lastPriceUsd !== undefined &&
      Number.isFinite(lastPriceUsd) && lastPriceUsd > 0 &&
      lastPriceAge >= 0 && lastPriceAge <= LAST_MARKET_PRICE_MAX_AGE_MS
      ? String(lastPriceUsd)
      : selected.offer.price;
    const source = selected.offer.source;
    let country = selected.offer.country;
    if (cached.brand === 'Apple' && category === 'Смартфоны') {
      country = undefined;
    }

    const price = isNoMarkupRole
      ? basePrice
      : priceFormat(
        basePrice,
        rates,
        priceFormation,
        category,
        cached.brand,
        source,
        role,
        cached.name
      );

    const basePriceUSD = toUsdPrice(Number(basePrice), rates, source);
    const hidden =
      !findPriceRule(basePriceUSD, category, cached.brand, "wholesale", priceFormation, cached.name) &&
      !findPriceRule(basePriceUSD, category, cached.brand, "retail", priceFormation, cached.name);

    result.push({
      id: cached.id,
      category,
      name: replaceStorageInName(cached.name),
      brand: cached.brand,
      model,

      storage: cached.attributes?.storage,
      country,
      sim: cached.attributes?.sim,
      activated: cached.attributes?.activated,

      price,
      source,
      hidden,

      ...(canSeeWarehouse(role) && {
        inWarehouse: offers.some(offer => offer.source === "warehouse") ||
          (appleKey !== undefined && warehouseAppleKeys.has(appleKey)),
      }),

      ...(includeOffers && { offers }),
    });
  }

  return result;
}
