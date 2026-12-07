import fs from "fs";
import { CachedProduct, MatchInput } from "../../types";
import { PRODUCTS_CACHE_PATH } from "../../constants";
import { normalize } from "./product.builder";
import { extractFlags, normalizeProductRegion, normalizeProductRegionCodes, writeJsonFileAtomic } from "../../utils";

let productCache = new Map<string, CachedProduct>();

export function getProductCache() {
  return productCache;
}

export function getProductFromCacheById(productId: string) {
  return productCache.get(productId) ?? null;
}

export function setProductToCache(id: string, newProduct: CachedProduct) {
  productCache.set(id, newProduct);
}

export function getProductCacheValues() {
  return Array.from(productCache.values());
}

// В норме у товара 1-2 rawNames (одно и то же название с разных прайсов,
// с/без SIM-суффикса). Если их заметно больше — вероятно, под одним id
// по ошибке схлопнулось несколько разных физических товаров.
export function getProductsWithManyRawNames(minRawNames = 2): CachedProduct[] {
  return [...productCache.values()]
    .filter(p => (p.rawNames?.length ?? 0) > minRawNames)
    .sort((a, b) => (b.rawNames?.length ?? 0) - (a.rawNames?.length ?? 0));
}

export function loadProductCache() {
  if (!fs.existsSync(PRODUCTS_CACHE_PATH)) return;

  const raw = fs.readFileSync(PRODUCTS_CACHE_PATH, "utf8");
  const list: CachedProduct[] = JSON.parse(raw);

  productCache.clear();

  for (const p of list) {
    productCache.set(p.id, p);
  }
}

export function saveProductCache() {
  // productCache в памяти — единственный источник правды (только этот модуль пишет
  // в PRODUCTS_CACHE_PATH), поэтому не нужно перечитывать и мёржить файл с диска
  // на каждый вызов — это блокирующий full-file I/O на каждые SAVE_EVERY_NUMBER_ITEMS
  // товаров при импорте прайса.
  writeJsonFileAtomic(PRODUCTS_CACHE_PATH, [...productCache.values()]);
}


// activated — если передан, ищем только среди активированных (true) или
// неактивированных (false) товаров: иначе строка прайса может попасть
// в карточку с другим статусом активации, у которой случайно совпал rawName.
export function findByRawName(raw: string, options?: { activated?: boolean; country?: string; cache?: ReadonlyMap<string, CachedProduct> }) {
  const key = normalize(raw);
  const hasFlag = Boolean(extractFlags(raw));
  const rawCountry = options?.country !== undefined ? extractFlags(normalizeProductRegionCodes(raw)) : "";
  for (const product of (options?.cache ?? productCache).values()) {
    if (
      options?.activated !== undefined &&
      (product.attributes?.activated === true) !== options.activated
    ) {
      continue;
    }
    if (options?.country !== undefined &&
      (normalizeProductRegion(product.attributes?.country ?? "") || rawCountry) !== options.country) {
      continue;
    }
    if (
      product.rawNames.some(n => normalize(n) === key || (hasFlag && normalize(normalizeProductRegionCodes(n)) === key))
    ) {
      return product;
    }
  }
  return undefined;
}

export function matchProduct(input: MatchInput) {
  // 1. FAST PATH — RAW NAME MATCH
  const productByRaw = findByRawName(input.rawName);

  if (productByRaw) {
    return {
      product: productByRaw,
      matchType: "raw",
    };
  }

  // 2. STRUCTURAL MATCH (no AI)
  for (const product of productCache.values()) {
  const attrs = product.attributes || {};

  if (product.brand !== input.brand) continue;
  if (product.model !== input.model) continue;
  if (input.storage && attrs.storage !== input.storage) continue;
  if (input.color && normalize(attrs.color ?? "") !== normalize(input.color)) continue;
  if (input.sim && attrs.sim !== input.sim) continue;
  if (input.activated !== undefined && attrs.activated !== input.activated) continue;
  // if (input.connectivity !== undefined && attrs.connectivity !== input.connectivity) continue;
  // if (input.chip !== undefined && attrs.chip !== input.chip) continue;

  return { product, matchType: "structural" };
}

  // 3. NO MATCH → NEW PRODUCT
  return null;
}
