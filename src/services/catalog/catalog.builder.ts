import {
  findPriceRule,
  normalizeProductRegionCodes,
  normalizeStorageInName,
  priceFormat,
  replaceStorageInName,
  toUsdPrice,
  getPricingRole,
  canSeeWarehouse
} from "../../utils";
import { getProductFromCacheById } from "../products/products.service";
import { findBestCatalogOffer, getCatalog, isSaturdayInMinsk, isTodayInMinsk } from "./catalog.service";
import { CachedProduct, ProductForUI, UserRole } from "../../types";
import { getPriceFormation, getRates } from "../price.service";
import { getNamedIphoneDeviceModel } from "../products/iphone.models";

export function withoutRegion(name: string) {
  return normalizeProductRegionCodes(name).replace(/[\u{1F1E6}-\u{1F1FF}]{2}/gu, " ").replace(/\s+/g, " ").trim();
}

export function getAppleWarehouseKey(product: CachedProduct): string | undefined {
  if (product.brand !== "Apple") return;

  const category = getNamedIphoneDeviceModel(product.name) ? "Смартфоны" : product.category;
  const name = normalizeStorageInName(withoutRegion(product.name))
    .toLowerCase()
    .replace(/^apple\s+/, "")
    .replace(/\bwi[\s-]*fi\b/g, "wifi")
    .replace(/\b(\d+)\s*(?:gb|гб)(?![\p{L}\p{N}])/gu, "$1")
    .replace(/\s+/g, " ");
  const { storage, color, sim, activated } = product.attributes ?? {};
  const memory = normalizeStorageInName(storage ?? "").toLowerCase().replace(/\s*(gb|гб)$/u, "").trim();
  return JSON.stringify([category.toLowerCase(), name, memory, color?.trim().toLowerCase() || "", sim, activated === true]);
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
  const isSaturday = isSaturdayInMinsk(now);

  const result: ProductForUI[] = [];

  const catalogItems = getCatalog(true).flatMap(item => {
    const cached = getProductFromCacheById(item.productId);
    if (!cached || (!item.offers.length && !isTodayInMinsk(item.lastMarketPrice?.observedAt, now))) return [];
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
      key: getAppleWarehouseKey(cached) ?? cached.id,
      warehouseOffer: findBestCatalogOffer(offers, rates, true),
    }];
  });
  const warehouseKeys = new Set(catalogItems.filter(row => row.warehouseOffer).map(row => row.key));
  const history = new Map<string, number>();
  const marketKeys = new Set<string>();
  const priced = catalogItems.map(row => {
    const { key, item } = row;
    const stocked = warehouseKeys.has(key);
    const offers = stocked
      ? row.offers.filter(o => o.source === "warehouse" || isTodayInMinsk(o.observedAt, now))
      : row.offers;
    const marketOffer = findBestCatalogOffer(offers, rates, false);
    if (marketOffer) marketKeys.add(key);

    // История региональной карточки доступна даже после удаления всех её предложений.
    const last = item.lastMarketPrice;
    if (stocked && last && isTodayInMinsk(last.observedAt, now) &&
      (!isSaturday || last.source === "AAA-store") && Number.isFinite(last.priceUsd) && last.priceUsd > 0) {
      history.set(key, Math.min(history.get(key) ?? Infinity, last.priceUsd));
    }
    return { ...row, offers, marketOffer };
  });

  for (const { cached, offers, category, model, key, marketOffer, warehouseOffer } of priced) {
    if (!options?.includeRegionalWarehouseAppleProducts && !marketOffer && marketKeys.has(key)) continue;
    const selected = marketOffer ?? warehouseOffer;
    if (!selected) continue;

    const lastPrice = marketOffer ? undefined : history.get(key);
    const useOpt = !marketOffer && lastPrice === undefined;
    const source = selected.offer.source;
    const basePrice = lastPrice === undefined ? selected.offer.price : String(lastPrice);
    let country = selected.offer.country;
    if (cached.brand === 'Apple' && category === 'Смартфоны') {
      country = undefined;
    }

    // OPT уже включает оптовую наценку. Для розницы восстанавливаем входящую цену.
    const priceUsd = toUsdPrice(Number(basePrice), rates, source);
    const wholesaleMarkup = findPriceRule(priceUsd, category, cached.brand, "wholesale", priceFormation, cached.name);
    const basePriceUSD = useOpt ? priceUsd - wholesaleMarkup : priceUsd;
    const adminPrice = useOpt ? selected.offer.warehouseCostUsd ?? basePrice : basePrice;
    const price = isNoMarkupRole ? adminPrice : useOpt && getPricingRole(role) === "wholesale"
      ? basePrice
      : priceFormat(
        useOpt ? String(basePriceUSD) : basePrice,
        rates,
        priceFormation,
        category,
        cached.brand,
        source,
        role,
        cached.name
      );

    const hidden =
      !wholesaleMarkup &&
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
        inWarehouse: warehouseKeys.has(key),
      }),

      ...(includeOffers && { offers }),
    });
  }

  return result;
}
