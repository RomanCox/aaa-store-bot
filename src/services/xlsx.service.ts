import * as XLSX from "xlsx";
import { CachedProduct, IngestItem, IngestResult, IngestSkippedGroup, WarehousePriceRow, WarehouseIngestResult } from "../types";
import { callAIForProduct, callAIForProductMatch, extractModelOnly } from "../ai/productAI";
import {
	cleanProductName,
	extractActivated,
	extractFlags,
	normalizeSimByRules,
	normalizeStorageForCatalog,
	extractSim,
	// hasConnectivity,
	// hasChip,
	// extractDisplayFinish,
	normalizeModelForIPadMini,
	normalizeStorageInName,
	normalizeProductRegion,
	normalizeProductRegionCodes,
} from "../utils";
import { extractBrandFromStart, resolveBrandFromName } from "./brands.service";
import {
	addRawNameIfNeeded,
	buildAAAStoreRawName,
	buildTodayThereTomorrowHereRawName,
	upsertProduct,
	normalize,
} from "./products/product.builder";
import {
	findByRawName,
	getProductCache,
	// matchProduct,
	saveProductCache,
	getProductFromCacheById,
	setProductToCache,
} from "./products/products.service";
import { SAVE_EVERY_NUMBER_ITEMS, TODAY_THERE_TOMORROW_HERE_PRICE_DELIVERY, CATEGORY_MAP } from "../constants";
import { ADMIN_TEXTS } from "../texts";
import { resolveColorFromName, normalizeColorInProductName, removeColorFromName } from "./colors.service";
import { generateId } from "./products/productId";
import { getNamedIphoneDeviceModel } from "./products/iphone.models";

const WAREHOUSE_SIM_TOKEN = "(?:dual\\s*sim|sim\\s*\\+\\s*esim|esim\\s*\\+\\s*sim|[12]?sim|esim)";
const WAREHOUSE_SIM_SUFFIX = new RegExp(`\\s+(\\(${WAREHOUSE_SIM_TOKEN}\\)|${WAREHOUSE_SIM_TOKEN})$`, "i");

function normalizeWarehouseSimSuffix(name: string): string {
  if (!/^(?:apple\s+)?iphone\b/i.test(name)) return name;
  const activeSuffix = name.match(/\s+\(active\)\s*$/i);
  const withoutActive = activeSuffix ? name.slice(0, activeSuffix.index) : name;
  const match = withoutActive.match(WAREHOUSE_SIM_SUFFIX);
  if (!match) return name;

  // Передаём явно указанный SIM как колонку прайса: не выводим его из региона
  // или модели. Остальное название, включая цвет и память, не меняется.
  const sim = normalizeSimByRules({
    name,
    category: "Смартфоны",
    country: "",
    simTypeRaw: match[1],
  });
  if (!sim) return name;
  return buildAAAStoreRawName({ name: withoutActive.slice(0, match.index), sim }) + (activeSuffix?.[0] ?? "");
}

function warehouseNameParts(name: string) {
  name = normalizeProductRegionCodes(name);
  const activated = extractActivated(name);
  const withoutFlags = name.replace(/[\u{1F1E6}-\u{1F1FF}]{2}/gu, " ").replace(/\s+/g, " ").trim();
  const withoutActive = withoutFlags.replace(/\s+\(active\)\s*$/i, "");
  const country = extractFlags(name);
  const suffix = withoutActive.match(WAREHOUSE_SIM_SUFFIX);
  const baseName = (suffix ? withoutActive.slice(0, suffix.index) : withoutActive).trim();
  const isIphone = /\biphone\b/i.test(name) && getCategory(normalizeWarehouseSimSuffix(withoutActive)) === "Смартфоны";
  const sim = suffix
    ? normalizeSimByRules({ name, country, category: "Смартфоны", simTypeRaw: suffix[1] })
    : extractSim(name) ?? (isIphone && country ? normalizeSimByRules({ name, country, category: "Смартфоны" }) : undefined);
  const rawName = isIphone
    ? buildTodayThereTomorrowHereRawName({ name: baseName, sim, activated })
    : buildAAAStoreRawName({ name: baseName, sim, country: country || undefined }) + (activated ? " (Active)" : "");
  return { country: isIphone ? undefined : country || undefined, activated, sim, rawName, isIphone, recognitionName: baseName };
}

function findWarehouseProduct(name: string, cache: ReadonlyMap<string, CachedProduct>) {
  const parts = warehouseNameParts(name);
  for (const raw of new Set([name, normalizeWarehouseSimSuffix(name), parts.rawName])) {
    const product = findByRawName(raw, {
      activated: parts.activated,
      country: parts.isIphone ? undefined : parts.country ?? "",
      cache,
    });
    if (!product) continue;
    return { product, rawNameForMatch: raw === name && normalizeProductRegionCodes(name) !== name ? parts.rawName : raw, country: parts.country };
  }
  return undefined;
}

// Восстановление из файла и поиск существующих товаров: без AI и записи.
export function ingestWarehousePrices(rows: WarehousePriceRow[], cache: ReadonlyMap<string, CachedProduct> = getProductCache()): IngestResult {
  const items = new Map<string, IngestItem>();
  const unmatched: string[] = [];
  const invalid: string[] = [];

  for (const row of rows) {
    const name = normalizeStorageInName(row.name.trim());
    const price = Number(row.price);
    if (!name || !row.price.trim() || !Number.isFinite(price) || price <= 0) {
      invalid.push(row.name || "(без названия)");
      continue;
    }

    const match = findWarehouseProduct(name, cache);
    if (!match) {
      unmatched.push(row.name);
      continue;
    }
    const { product, rawNameForMatch, country } = match;

    const existing = items.get(product.id);
    if (!existing || price < Number(existing.price)) {
      const cost = Number(row.warehouseCostUsd);
      items.set(product.id, {
        product,
        price: String(price),
        ...(Number.isFinite(cost) && cost > 0 && { warehouseCostUsd: String(cost) }),
        rawNameForMatch,
        isNew: false,
        country,
      });
    }
  }

  const skipped: IngestSkippedGroup[] = [];
  if (unmatched.length) skipped.push({ title: ADMIN_TEXTS.WAREHOUSE_UNMATCHED, names: [...new Set(unmatched)] });
  if (invalid.length) skipped.push({ title: ADMIN_TEXTS.WAREHOUSE_INVALID, names: invalid });
  return { items: [...items.values()], totalRows: rows.length, skipped };
}

// Подготовка создания выполняется только по кнопке обновления склада.
// Копия кеша не даёт сетевому распознаванию менять рабочую память до сохранения.
export async function ingestWarehouseProducts(rows: WarehousePriceRow[]): Promise<WarehouseIngestResult> {
  const original = getProductCache();
  const cache = new Map([...original].map(([id, product]) => [id, structuredClone(product)]));
  const failures = new Map<string, string[]>();
  let aiCost = 0;
  const cost = (value: number | null) => { if (value !== null && Number.isFinite(value) && value > 0) aiCost += value; };
  const fail = (title: string, name: string) => failures.set(title, [...(failures.get(title) ?? []), name]);
  const initial = ingestWarehousePrices(rows, cache);
  const unmatched = initial.skipped.find(group => group.title === ADMIN_TEXTS.WAREHOUSE_UNMATCHED)?.names ?? [];

  for (const originalName of unmatched) {
    const name = normalizeStorageInName(originalName.trim());
    if (findWarehouseProduct(name, cache)) continue;
    try {
      const brand = resolveBrandFromName(name) ?? extractBrandFromStart(name).brand;
      if (!brand) { fail(ADMIN_TEXTS.WAREHOUSE_UNKNOWN_BRAND, originalName); continue; }
      const parts = warehouseNameParts(name);
      let category: string = brand === "Apple" ? getCategory(parts.rawName) : "Другое";
      let model = getNamedIphoneDeviceModel(parts.rawName) ?? "";
      const storage = normalizeStorageForCatalog(parts.recognitionName);
      let color = resolveColorFromName(parts.recognitionName);
      if (parts.isIphone && (!parts.sim || !storage)) {
        fail(ADMIN_TEXTS.WAREHOUSE_MISSING_ATTRIBUTES, originalName); continue;
      }
      if (parts.isIphone && !model) {
        const models = [...new Set([...cache.values()].filter(p => p.brand === brand && p.category === category).map(p => p.model))];
        const extracted = await extractModelOnly(parts.recognitionName, models);
        if (extracted) cost(extracted.cost);
        if (!extracted?.model) { fail(ADMIN_TEXTS.WAREHOUSE_UNRESOLVED, originalName); continue; }
        model = extracted.model;
      }

      const nameWithoutBrand = parts.rawName.toLowerCase().startsWith(brand.toLowerCase() + " ")
        ? parts.rawName.slice(brand.length).trim() : parts.rawName;
      const displayName = normalizeColorInProductName(cleanProductName(nameWithoutBrand));
      if ((!parts.isIphone && category !== "Аксессуары") || (parts.isIphone && !color)) {
        const extracted = await callAIForProduct(parts.recognitionName, brand, category);
        cost(extracted.cost);
        const parsed = extracted.result;
        if (parsed.status !== "ok" || typeof parsed.confidence !== "number" || !Number.isFinite(parsed.confidence) || parsed.confidence < 0.5 || parsed.confidence > 1) {
          fail(ADMIN_TEXTS.WAREHOUSE_UNRESOLVED, originalName); continue;
        }
        if (category === "Другое") category = parsed.category ?? "Другое";
        if (!parts.isIphone) model = parsed.model?.trim() ?? "";
        const aiColor = parsed.color?.trim();
        if (!color && aiColor && normalize(parts.recognitionName).replace(/\s/g, "").includes(normalize(aiColor).replace(/\s/g, ""))) {
          color = resolveColorFromName(aiColor) ?? aiColor;
        }
      }
      if (category === "Аксессуары") model = displayName;
      if (!model || category === "Другое" || !(Object.values(CATEGORY_MAP) as string[]).includes(category)) {
        fail(ADMIN_TEXTS.WAREHOUSE_UNRESOLVED, originalName); continue;
      }
      if ((parts.isIphone || (brand === "Apple" && ["Ноутбуки", "Планшеты"].includes(category))) && !color) {
        fail(ADMIN_TEXTS.WAREHOUSE_MISSING_ATTRIBUTES, originalName); continue;
      }
      const same = (a?: string, b?: string) => normalize(a ?? "") === normalize(b ?? "");
      const existing = [...cache.values()].find(p =>
        p.brand === brand && p.category === category && same(p.model, model) &&
        same(normalizeStorageForCatalog(p.attributes?.storage ?? ""), storage) &&
        same(p.attributes?.color, color) && same(p.attributes?.sim, parts.sim) &&
        same(normalizeProductRegion(p.attributes?.country ?? ""), parts.country) && (p.attributes?.activated === true) === parts.activated
      );
      const product = existing ?? upsertProduct({
        rawName: parts.rawName, brand, category, model, name: displayName,
        attributes: { storage, color, sim: parts.sim, country: parts.country, activated: parts.activated },
      }, cache);
      // Храним канонические алиасы: регион уже представлен флагом,
      // SIM/активация — стандартными суффиксами. Исходную строку не дублируем.
      for (const raw of [parts.rawName, nameWithoutBrand]) addRawNameIfNeeded(product, raw);
    } catch {
      fail(ADMIN_TEXTS.WAREHOUSE_AI_ERROR, originalName);
    }
  }
  const result = ingestWarehousePrices(rows, cache);
  const skipped = result.skipped.filter(group => group.title !== ADMIN_TEXTS.WAREHOUSE_UNMATCHED);
  for (const [title, names] of failures) {
    const unresolved = [...new Set(names)].filter(name => !findWarehouseProduct(normalizeStorageInName(name.trim()), cache));
    if (unresolved.length) skipped.push({ title, names: unresolved });
  }
  return {
    ...result, skipped, aiCost,
    items: result.items.map(item => ({ ...item, isNew: !original.has(item.product.id) })),
    cacheUpdates: [...cache.values()].filter(product => {
      const before = original.get(product.id);
      return !before || product.rawNames.some(raw => !before.rawNames.some(previous => normalize(raw) === normalize(previous)));
    }),
  };
}

function hasRequiredColumns(row: Record<string, unknown>): boolean {
	return ["SKU", "Категория", "Название", "Модель", "Цена"]
		.every(col => col in row);
}

// Токен модели iPhone: "iPhone 17 Pro Max", "iPhone SE", "iPhone Air" и т.п.
const IPHONE_MODEL_TOKEN = /iphone\s*(se|air|duo|xr|xs|x)\b|iphone\s*\d{1,2}\s*(pro\s*max|pro|max|plus|mini|e)?/gi;

// Вычитаем из названия все токены, которые умеем распознавать у "чистого" iPhone
// (модель, память, цвет, sim/(active), флаги стран) — чтобы посмотреть, что останется.
function stripKnownIphoneTokens(name: string): string {
	let rest = name;

	rest = rest.replace(/\bapple\b/gi, " "); // бренд в начале строки, getCategory вызывается ещё до extractBrandFromStart
	rest = rest.replace(IPHONE_MODEL_TOKEN, " ");
	rest = rest.replace(/[\u{1F1E6}-\u{1F1FF}]{2}/gu, " "); // флаги стран
	rest = rest.replace(/\(active\)/gi, " ").replace(/\bactive\b/gi, " ");
	rest = rest.replace(/\([^)]*(?:sim|esim|dual|1sim|2sim)[^)]*\)/gi, " ");
	rest = rest.replace(/\b(?:sim|esim|dual|1sim|2sim)\b/gi, " ");
	rest = rest.replace(/\b\d{1,4}\s*(gb|tb)\b/gi, " "); // "256GB", "1 TB"
	rest = rest.replace(/\b(64|128|256|512|1024|2048|3072|4096)\b/g, " "); // голое число памяти
	rest = rest.replace(/\bspace\b/gi, " "); // "Space Gray"/"Space Black" — colors.json не всегда знает составной синоним целиком

	rest = removeColorFromName(rest);

	return rest.replace(/\s+/g, " ").trim();
}

// Если после вычитания всех известных iPhone-токенов остаётся значимый хвост слов
// (например "Tilta Khronos Street Snap Kit") — это не сам телефон, а что-то с ним в комплекте/на его основе.
function isIphoneAccessoryName(name: string): boolean {
	const rest = stripKnownIphoneTokens(name);
	const words = rest.split(/\s+/).filter(Boolean);
	return words.length > 1; // 1 слово оставляем как запас на шум распознавания
}

function getCategory(name: string) {
	if (getNamedIphoneDeviceModel(name)) return "Смартфоны";
	const normalizeString = name.toLowerCase()
	if (normalizeString.includes("iphone")) {
		return isIphoneAccessoryName(name) ? "Аксессуары" : "Смартфоны";
	}
	if (normalizeString.includes("macbook")) return "Ноутбуки";
	if (normalizeString.includes("mac ")) return "Компьютер";
	if (normalizeString.includes("ipad")) return "Планшеты";
	if (normalizeString.includes("airpods")) return "Наушники";
	if (normalizeString.includes("watch")) return "Часы";
	if (normalizeString.includes("display")) return "Монитор";
	return "Аксессуары";
}

// export async function ingestAAAStorePrice(
// 	buffer: Buffer,
// 	options?: {
// 		onUnknownBrand?: (names: string[]) => Promise<void> | void;
// 		onAiError?: (names: string[]) => Promise<void> | void;
// 		onUnresolvedItems?: (names: string[]) => Promise<void> | void;
// 		onCostReport?: (cost: number) => Promise<void> | void;
// 	}
// ): Promise<IngestItem[]> {
// 	const workbook = XLSX.read(buffer, { type: "buffer" });
// 	const sheet = workbook.Sheets[workbook.SheetNames[0]];
//
// 	const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
// 		defval: "",
// 	});
//
// 	if (!rows.length || !hasRequiredColumns(rows[0])) {
// 		throw new Error("Неверный формат XLSX файла");
// 	}
//
// 	const result: IngestItem[] = [];
// 	const unknownBrands = new Set<string>();
// 	const unresolvedItems = new Set<string>();
// 	const aiErrors = new Set<string>();
//
// 	const chunkSize = 15;
// 	let unsavedCount = 0;
// 	let totalAICost = 0;
//
// 	for (let i = 0; i < rows.length; i += chunkSize) {
// 		const chunk = rows.slice(i, i + chunkSize);
//
// 		const chunkResults = await Promise.all(
// 			chunk.map(async (row): Promise<IngestItem | undefined> => {
// 				const category = String(row["Категория"] ?? "").trim();
// 				const nameRaw = String(row["Название"] ?? "").trim();
// 				const model = String(row["Модель"] ?? "").trim();
// 				const storageRaw = String(row["Хранилище"] ?? "").trim();
// 				const price = String(row["Цена"] ?? "").trim();
// 				const country = String(row["Страна"] ?? "");
// 				const simTypeRaw = String(row["Тип SIM"] ?? "");
//
// 				const name = normalizeStorageInName(nameRaw);
//
// 				if (!name || !price) return;
//
// 				const brand = resolveBrandFromName(name);
// 				if (!brand) {
// 					unknownBrands.add(name);
// 					return;
// 				}
//
// 				let finalModel = model;
// 				if (brand === "Apple" && category === "Планшеты") {
// 					finalModel = normalizeModelForIPadMini(finalModel, name);
// 				}
// 				const color = resolveColorFromName(name);
// 				const isAppleSmartphone =
// 					brand === "Apple" && category === "Смартфоны";
// 				const sim = normalizeSimByRules({
// 					name,
// 					category,
// 					country,
// 					simTypeRaw,
// 				});
// 				// const displayFinish = extractDisplayFinish(name);
//
// 				const rawNameForMatch = buildAAAStoreRawName({
// 					name,
// 					// country: isAppleSmartphone ? undefined : country,
// 					sim,
// 				});
//
// 				// 1. Прямой поиск по rawName
// 				let match = findByRawName(rawNameForMatch);
// 				if (match) {
// 					return {
// 						product: match,
// 						price,
// 						rawNameForMatch,
// 						isNew: false,
// 						country,
// 					};
// 				}
//
// 				if (!isAppleSmartphone) {
// 					const finalStorage = storageRaw || normalizeStorageForCatalog(name);
// 					// const finalCountry = country;
//
// 					// 1. Пытаемся найти существующий товар по rawName
// 					let existingProduct = findByRawName(rawNameForMatch);
//
// 					if (!existingProduct) {
// 						// 2. Не нашли — создаём новый товар с уникальным ID (не детерминированным)
// 						const id = generateId({
// 							brand,
// 							category,
// 							model,
// 							storage: storageRaw,
// 							color,
// 							// country,
// 							sim,
// 							rawName: name,
// 						});
// 						const newProduct: CachedProduct = {
// 							id,
// 							brand,
// 							category,
// 							model: finalModel || "",
// 							name: name,
// 							attributes: {
// 								storage: finalStorage,
// 								color,
// 								// country: finalCountry,
// 								sim,
// 							},
// 							rawNames: [rawNameForMatch],
// 						};
// 						setProductToCache(id, newProduct);
// 						existingProduct = newProduct;
// 					}
//
// 					return { product: existingProduct, price, rawNameForMatch, isNew: !existingProduct, country: country, };
// 				}
//
// 				// 2. Извлечение атрибутов через AI (один запрос)
//         const extracted = await extractProductAttributes(name, category);
//         if (!extracted.attrs) {
//           unresolvedItems.add(name);
//           return;
//         }
//
// 				let { model: extractedModel, connectivity, chip } = extracted.attrs;
//         const { cost } = extracted;
//         if (cost !== null) totalAICost += cost;
//
// 				// 3. Фильтрация кандидатов
//         const cachedProducts = getProductCache();
//         const candidates = [...cachedProducts.values()].filter(p => {
//           if (p.brand !== brand) return false;
//           if (p.category !== category) return false;
//           const storage = storageRaw.length ? storageRaw : normalizeStorageForCatalog(name);
//           if (storage && normalizeStorageForCatalog(p.attributes?.storage || "") !== storage) return false;
//           if (sim && p.attributes?.sim !== sim) return false;
//           if (connectivity) {
//             const match = p.rawNames.some(raw => hasConnectivity(raw, connectivity)) ||
//                           hasConnectivity(p.name, connectivity);
//             if (!match) return false;
//           }
//           if (chip) {
//             const match = p.rawNames.some(raw => hasChip(raw, chip)) ||
//                           hasChip(p.name, chip);
//             if (!match) return false;
//           }
//           // if (displayFinish && p.attributes?.displayFinish !== displayFinish) return false;
//           return true;
//         }).map(p => ({
//           id: p.id,
//           name: p.name,
//           brand: p.brand,
//           category: p.category,
//           model: p.model,
//           storage: p.attributes?.storage ?? "",
//           color: p.attributes?.color,
//           // connectivity: p.attributes?.connectivity,
//           // chip: p.attributes?.chip,
//           // displayFinish: p.attributes?.displayFinish,
//         }));
//
// 				let matchedProduct = null;
//
// 				// 4. Детерминированный поиск по model (извлечённой AI)
// 				if (extractedModel) {
//           const foundCandidate = candidates.find(p =>
//             p.model.toLowerCase() === extractedModel.toLowerCase() &&
//             (!storageRaw || normalizeStorageForCatalog(p.storage) === normalizeStorageForCatalog(storageRaw)) &&
//             // (!connectivity || p.connectivity === connectivity) &&
//             // (!chip || p.chip === chip) &&
//             (!color || p.color === color)
//           );
//           if (foundCandidate) {
//             const candidateProduct = await getProductFromCacheById(foundCandidate.id);
//             if (candidateProduct) {
//               const incomingColor = color;
//               const candidateColor = candidateProduct.attributes?.color;
//               if (incomingColor && candidateColor && incomingColor.toLowerCase() !== candidateColor.toLowerCase()) {
//                 aiErrors.add(name);
//               } else {
//                 matchedProduct = candidateProduct;
//               }
//             }
//           }
//         }
//
// 				// 5. AI‑матчинг (если не нашли и есть кандидаты) - только для iPhone
// 				if (isAppleSmartphone && !matchedProduct && candidates.length > 0) {
// 					const { result: ai, cost: matchCost } = await callAIForProductMatch(name, candidates, category);
//           if (matchCost !== null) totalAICost += matchCost;
//           if (!ai || ai.status === "error") {
//             aiErrors.add(name);
//             return;
//           }
//           if (ai.status === "matched" && ai.productId) {
//             matchedProduct = await getProductFromCacheById(ai.productId);
//           }
// 				}
//
// 				// 6. Если нашли – добавляем синоним и возвращаем
// 				if (matchedProduct) {
//           addRawNameIfNeeded(matchedProduct, rawNameForMatch);
//           return { product: matchedProduct, price, rawNameForMatch, isNew: false };
//         }
//
// 				// 7. Не нашли – создаём новый товар
// 				const finalStorage = storageRaw.length ? storageRaw : normalizeStorageForCatalog(name);
// 				// const finalCountry = isAppleSmartphone ? undefined : country;
//         const newProduct = upsertProduct({
//           rawName: rawNameForMatch,
//           brand,
//           category,
//           model: finalModel || extractedModel || "",
//           name: name,
//           attributes: {
//             storage: finalStorage,
//             color,
//             // country: finalCountry,
//             sim,
//             // connectivity: connectivity || undefined,
//             // chip: chip || undefined,
//             // displayFinish: displayFinish || undefined,
//           },
//         });
//         return { product: newProduct, price, rawNameForMatch, isNew: true };
// 			})
// 		);
//
// 		const grouped = new Map<string, IngestItem>();
//
// 		for (const item of chunkResults) {
//
// 			if (!item) continue;
// 			// 👇 ключ — товар в рамках ПРАЙСА, а не кеша
// 			const key = item.rawNameForMatch + "|" + item.product.id;
// 			const existing = grouped.get(key);
// 			if (!existing) {
// 				grouped.set(key, item);
// 				continue;
// 			}
// 			if (Number(item.price) < Number(existing.price)) {
// 				grouped.set(key, item);
// 			}
// 		}
//
// 		const valid = [...grouped.values()];
//
// 		result.push(...valid);
//
// 		unsavedCount += valid.length;
//
// 		if (unsavedCount >= SAVE_EVERY_NUMBER_ITEMS) {
// 			saveProductCache();
// 			unsavedCount = 0;
// 		}
// 	}
//
// 	if (unknownBrands.size && options?.onUnknownBrand) {
// 		await options.onUnknownBrand([...unknownBrands]);
// 	}
//
// 	if (aiErrors.size && options?.onAiError) {
// 		await options.onAiError([...aiErrors]);
// 	}
//
// 	if (unresolvedItems.size && options?.onUnresolvedItems) {
// 		await options.onUnresolvedItems([...unresolvedItems]);
// 	}
//
// 	if (totalAICost > 0 && options?.onCostReport) {
//     await options.onCostReport(totalAICost);
//   }
//
// 	saveProductCache();
//
// 	return result;
// }

export async function ingestAAAStorePrice(
	buffer: Buffer,
	options?: {
		onUnknownBrand?: (names: string[]) => Promise<void> | void;
		onAiError?: (names: string[]) => Promise<void> | void;
		onUnresolvedItems?: (names: string[]) => Promise<void> | void;
		onCostReport?: (cost: number) => Promise<void> | void;
	}
): Promise<IngestResult> {
	const workbook = XLSX.read(buffer, { type: "buffer" });
	const sheet = workbook.Sheets[workbook.SheetNames[0]];

	const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
		defval: "",
	});

	if (!rows.length || !hasRequiredColumns(rows[0])) {
		throw new Error("Неверный формат XLSX файла");
	}

	const result: IngestItem[] = [];
	const unknownBrands = new Set<string>();
	const unresolvedItems = new Set<string>();
	const aiErrors = new Set<string>();
	// Строки без названия/цены — раньше пропадали молча, теперь собираем их,
	// чтобы показать админу в сводке после загрузки.
	const emptyRows: string[] = [];

	const chunkSize = 15;
	let unsavedCount = 0;
	let totalAICost = 0;

	for (let i = 0; i < rows.length; i += chunkSize) {
		const chunk = rows.slice(i, i + chunkSize);

		const chunkResults = await Promise.all(
			chunk.map(async (row, idx): Promise<IngestItem | undefined> => {
				const sourceCategory = String(row["Категория"] ?? "").trim();
				const nameRaw = String(row["Название"] ?? "").trim();
				const model = String(row["Модель"] ?? "").trim();
				const storageRaw = String(row["Хранилище"] ?? "").trim();
				const price = String(row["Цена"] ?? "").trim();
				const countryRaw = String(row["Страна"] ?? "").trim();
				const simTypeRaw = String(row["Тип SIM"] ?? "");

				const nameWithRegion = normalizeProductRegionCodes(nameRaw);
				const country = normalizeProductRegion(countryRaw) || extractFlags(nameWithRegion);
				const name = normalizeStorageInName(nameWithRegion.replace(/[\u{1F1E6}-\u{1F1FF}]{2}/gu, " ").replace(/\s+/g, " ").trim());
				const namedModel = getNamedIphoneDeviceModel(name);
				const category = namedModel ? "Смартфоны" : sourceCategory;

				if (!name || !price) {
					// +2: строка 1 — заголовки, sheet_to_json 0-индексирует данные с 0
					emptyRows.push(`Строка ${i + idx + 2}`);
					return;
				}

				const brand = resolveBrandFromName(name);
				if (!brand) {
					unknownBrands.add(name);
					return;
				}

				let finalModel = namedModel ?? model;
				if (brand === "Apple" && category === "Планшеты") {
					finalModel = normalizeModelForIPadMini(finalModel, name);
				}
				const color = resolveColorFromName(name);
				// В названии карточки синоним цвета меняем только по правилам с моделями
				// ("iPhone 18 Pro Max 2TB Blue" → "... Glacier"), остальное — как в прайсе.
				// Для rawName, AI-подбора и SIM по-прежнему используется исходный name.
				const nameForCatalog = normalizeColorInProductName(name, { scopedOnly: true });
				const isAppleSmartphone =
					brand === "Apple" && category === "Смартфоны";
				// Регион участвует в идентичности товара для ЛЮБОЙ категории, у которой
				// он указан в прайсе — разные региональные версии (вилка/комплектация)
				// нельзя схлопывать в одну карточку каталога с одной ценой. Исключение —
				// iPhone: там регион уже превращается в тип SIM (см. normalizeSimByRules),
				// отдельно как регион не хранится.
				const hasRegion = Boolean(country) && !isAppleSmartphone;
				const sim = normalizeSimByRules({
					name,
					category,
					country,
					simTypeRaw,
				});

				const rawNameForMatch = buildAAAStoreRawName({
					name,
					sim,
					country: hasRegion ? country : undefined,
				});

				// 1. Прямой поиск по rawName
				// В этом прайсе нет активированных товаров, поэтому ищем только среди
				// неактивированных — иначе строка может прилипнуть к "(Active)"-карточке.
				let match = findByRawName(rawNameForMatch, { activated: false });
				if (match) {
					return {
						product: match,
						price,
						rawNameForMatch,
						isNew: false,
						country,
					};
				}

				if (!isAppleSmartphone) {
					const finalStorage = storageRaw || normalizeStorageForCatalog(name);
					let existingProduct = findByRawName(rawNameForMatch, { activated: false });
					if (!existingProduct) {
						const id = generateId({
							brand, category, model: finalModel || model,
							storage: storageRaw, color, sim, rawName: name,
							country: hasRegion ? country : undefined,
						});
						const newProduct: CachedProduct = {
							id, brand, category, model: finalModel || "",
							name: nameForCatalog,
							attributes: {
								storage: finalStorage, color, sim,
								country: hasRegion ? country : undefined,
							},
							rawNames: [rawNameForMatch]
						};
						setProductToCache(id, newProduct);
						existingProduct = newProduct;
					}
					return { product: existingProduct, price, rawNameForMatch, isNew: !existingProduct, country };
				}

				let matchedProduct: CachedProduct | null = null;
				const rawMatch = findByRawName(rawNameForMatch, { activated: false });
				if (rawMatch) matchedProduct = rawMatch;

				if (!matchedProduct) {
					const storage = storageRaw.length ? storageRaw : normalizeStorageForCatalog(name);
					const cachedProducts = getProductCache();
					const candidates = [...cachedProducts.values()].filter(p => {
						if (p.brand !== brand) return false;
						if (p.category !== category) return false;
						if (p.attributes?.activated === true) return false;
						if (storage && normalizeStorageForCatalog(p.attributes?.storage || '') !== storage) return false;
						if (sim && p.attributes?.sim !== sim) return false;
						return !(color && p.attributes?.color && p.attributes.color !== color);

					}).map(p => ({
						id: p.id, name: p.name, brand: p.brand, category: p.category,
						model: p.model, storage: p.attributes?.storage ?? '', color: p.attributes?.color
					}));

					if (candidates.length > 0) {
						const { result: ai, cost: matchCost } = await callAIForProductMatch(name, candidates, category);
						if (matchCost !== null) totalAICost += matchCost;
						if (ai && ai.status === 'matched' && ai.productId) {
							matchedProduct = getProductFromCacheById(ai.productId);
							if (matchedProduct) addRawNameIfNeeded(matchedProduct, rawNameForMatch);
						}
					}
				}

				if (matchedProduct) {
					return { product: matchedProduct, price, rawNameForMatch, isNew: false };
				}

				// Создаём новый iPhone
				const finalStorage = storageRaw.length ? storageRaw : normalizeStorageForCatalog(name);
				const newProduct = upsertProduct({
					rawName: rawNameForMatch, brand, category,
					model: finalModel || model, name: nameForCatalog,
					attributes: { storage: finalStorage, color, sim }
				});

				return { product: newProduct, price, rawNameForMatch, isNew: true };
			})
		);

		const grouped = new Map<string, IngestItem>();

		for (const item of chunkResults) {

			if (!item) continue;
			// 👇 ключ — товар в рамках ПРАЙСА, а не кеша
			const key = item.rawNameForMatch + "|" + item.product.id;
			const existing = grouped.get(key);
			if (!existing) {
				grouped.set(key, item);
				continue;
			}
			if (Number(item.price) < Number(existing.price)) {
				grouped.set(key, item);
			}
		}

		const valid = [...grouped.values()];

		result.push(...valid);

		unsavedCount += valid.length;

		if (unsavedCount >= SAVE_EVERY_NUMBER_ITEMS) {
			saveProductCache();
			unsavedCount = 0;
		}
	}

	if (unknownBrands.size && options?.onUnknownBrand) {
		await options.onUnknownBrand([...unknownBrands]);
	}

	if (aiErrors.size && options?.onAiError) {
		await options.onAiError([...aiErrors]);
	}

	if (unresolvedItems.size && options?.onUnresolvedItems) {
		await options.onUnresolvedItems([...unresolvedItems]);
	}

	if (totalAICost > 0 && options?.onCostReport) {
		await options.onCostReport(totalAICost);
	}

	saveProductCache();

	const skipped: IngestSkippedGroup[] = [];
	if (emptyRows.length) {
		skipped.push({ title: "Пустые строки (нет названия или цены)", names: emptyRows });
	}
	if (unknownBrands.size) {
		skipped.push({ title: "Не удалось определить бренд", names: [...unknownBrands], reportedSeparately: true });
	}
	if (unresolvedItems.size) {
		skipped.push({ title: "Не удалось определить модель", names: [...unresolvedItems], reportedSeparately: true });
	}
	if (aiErrors.size) {
		skipped.push({ title: "Ошибка AI-подбора", names: [...aiErrors], reportedSeparately: true });
	}

	return { items: result, totalRows: rows.length, skipped };
}

export async function ingestTodayThereTomorrowHerePrice(
	buffer: Buffer,
	options?: {
		onUnknownBrand?: (names: string[]) => Promise<void> | void;
		onAiError?: (names: string[]) => Promise<void> | void;
		onUnresolvedItems?: (names: string[]) => Promise<void> | void;
		onCostReport?: (cost: number) => Promise<void> | void;
	}
): Promise<IngestResult> {
	const workbook = XLSX.read(buffer, { type: "buffer" });
	const sheet = workbook.Sheets[workbook.SheetNames[0]];

	const range = XLSX.utils.decode_range(sheet["!ref"]!);
	const rows: { name: string; price: string }[] = [];
	// Строка 0 — заголовки, поэтому строк данных в файле ровно range.e.r.
	const totalRows = range.e.r;
	const emptyRows: string[] = [];
	const categoryMismatch: string[] = [];

	for (let r = 1; r <= range.e.r; r++) {
		const name = normalizeProductRegionCodes(
			sheet[XLSX.utils.encode_cell({ r, c: 0 })]?.v?.toString().trim() ?? "",
		);
		const priceRaw =
			sheet[XLSX.utils.encode_cell({ r, c: 1 })]?.v?.toString().trim() ?? "";

		if (!name || !priceRaw) {
			emptyRows.push(`Строка ${r + 1}`); // r 0-индексный, в самом файле это строка r+1
			continue;
		}

		const category = getCategory(name);
		// Аксессуары пропускаем только если в названии всё ещё явно фигурирует iPhone (например,
		// кейсы/крепления "для iPhone 17 Pro Max ...") — для них есть отдельная лёгкая ветка обработки ниже.
		// Остальные категории этого прайса пока не матчатся стабильно — добавим позже.
		const isIphoneAccessoryRow = category === "Аксессуары" && name.toLowerCase().includes("iphone");
		if (category !== "Смартфоны" && !isIphoneAccessoryRow) {
			categoryMismatch.push(name);
			continue;
		}

		// В файле цена отображается как целое число, но в самой ячейке из-за числового формата
		// может быть скрыта дробная часть (например видно "210", а .v === 210.09) — округляем,
		// чтобы в каталоге не оседали эти невидимые копейки.
		const price = String(Math.round(Number(priceRaw)) + TODAY_THERE_TOMORROW_HERE_PRICE_DELIVERY);

		rows.push({ name, price });
	}

	const result: IngestItem[] = [];
	const unknownBrands = new Set<string>();
	const unresolvedItems = new Set<string>();
	const aiErrors = new Set<string>();

	const chunkSize = 15;
	let unsavedCount = 0;
	let totalAICost = 0;

	for (let i = 0; i < rows.length; i += chunkSize) {
		const chunk = rows.slice(i, i + chunkSize);

		const chunkResults = await Promise.all(
			chunk.map(async ({ name, price }): Promise<IngestItem | undefined> => {
				const { brand, nameWithoutBrand } = extractBrandFromStart(name);

				if (!brand || !nameWithoutBrand) {
					unknownBrands.add(name);
					return;
				}

				const category = getCategory(name);
				const country = extractFlags(name);
				const color = resolveColorFromName(name);
				const storage = normalizeStorageForCatalog(name);
				let nameForCatalog = cleanProductName(nameWithoutBrand);
				nameForCatalog = normalizeColorInProductName(nameForCatalog);

				// const isAppleSmartphone =
				// 	brand === "Apple" && category === "Смартфоны";

				const activated = extractActivated(name);
				const sim = extractSim(name) ?? normalizeSimByRules({ name, category, country });
				// const displayFinish = extractDisplayFinish(name);
				const rawNameForMatch = buildTodayThereTomorrowHereRawName({
					name,
					sim,
					activated,
				});
				
				// 1. Поиск по rawName
				// Активированные строки ищем только среди активированных товаров, остальные — среди неактивированных
				const existingByRaw = findByRawName(rawNameForMatch, { activated: activated });

				if (existingByRaw) {
					addRawNameIfNeeded(existingByRaw, rawNameForMatch);
					return {
						product: existingByRaw,
						price,
						rawNameForMatch,
						isNew: false,
					};
				}

				// Для "iPhone-аксессуаров" не гоняем AI-подбор модели телефона — model там почти всегда
				// один и тот же ("iPhone 17 Pro Max"), из-за чего разные по сути товары (кейс/крепление/kit)
				// схлопывались бы в один и тот же id. Вместо этого модель = само уникальное название товара,
				// уникальность обеспечивается уже пройденной проверкой по rawName выше.
				if (category === "Аксессуары") {
					const newProduct = upsertProduct({
						rawName: rawNameForMatch,
						brand,
						category,
						model: nameForCatalog,
						name: nameForCatalog,
						attributes: {
							storage,
							color,
							sim,
							activated,
						},
					});

					return { product: newProduct, price, rawNameForMatch, isNew: true };
				}

				// 2. Извлечение атрибутов через AI (один запрос)
				// const extracted = await extractProductAttributes(name, category);
				// if (!extracted.attrs) {
				// 	unresolvedItems.add(name);
				// 	return;
				// }
				// const { attrs: {model, connectivity: extractedConnectivity, chip}, cost } = extracted;
				// if (cost !== null) totalAICost += cost;
				// const connectivity = category === "Планшеты" ? extractedConnectivity : undefined;

				// 3. Фильтрация кандидатов с учётом извлечённых полей
				const cachedProducts = getProductCache();
				const existingModels = [...cachedProducts.values()]
					.filter(p => p.brand === 'Apple' && p.category === 'Смартфоны' && p.model)
					.map(p => p.model)
					.filter((v, i, a) => a.indexOf(v) === i);

				const extracted = await extractModelOnly(name, existingModels);
				if (!extracted || !extracted.model) {
					unresolvedItems.add(name);
					return;
				}
				const model = getNamedIphoneDeviceModel(name) ?? extracted.model;
				if (extracted.cost !== null) totalAICost += extracted.cost;

				const candidates = [...cachedProducts.values()].filter(p => {
  				if (p.brand !== brand) return false;
					if (p.category !== category) return false;
					if (storage && normalizeStorageForCatalog(p.attributes?.storage || "") !== storage) return false;
  				if (sim && p.attributes?.sim !== sim) return false;
					if (color && p.attributes?.color && p.attributes.color !== color) return false;

					const incomingActivated = activated ?? false;
					const productActivated = p.attributes?.activated === true;
					if (incomingActivated !== productActivated) return false;

					// if (connectivity) {
					// 	const match = p.rawNames.some(raw => hasConnectivity(raw, connectivity)) ||
					// 								hasConnectivity(p.name, connectivity);
					// 	if (!match) return false;
					// }
					// if (chip) {
					// 	const match = p.rawNames.some(raw => hasChip(raw, chip)) ||
					// 								hasChip(p.name, chip);
					// 	if (!match) return false;
					// }
					// if (displayFinish && p.attributes?.displayFinish !== displayFinish) return false;
					return true;
				}).map(p => ({
					id: p.id,
					name: p.name,
					brand: p.brand,
					category: p.category,
					model: p.model,
					storage: p.attributes?.storage ?? "",
					color: p.attributes?.color,
					sim: p.attributes?.sim,
					activated: p.attributes?.activated,
					// connectivity: p.attributes?.connectivity,
          // chip: p.attributes?.chip,
					// displayFinish: p.attributes?.displayFinish,
				}));

				let matchedProduct = null;

				// 4. Детерминированный поиск по model (если есть)
				if (model) {
					const foundCandidate = candidates.find(p =>
    				p.model.toLowerCase() === model.toLowerCase() &&
						(!storage || normalizeStorageForCatalog(p.storage) === storage)
						// (!connectivity || p.connectivity === connectivity) &&
						// (!chip || p.chip === chip) &&
					);
					if (foundCandidate) {
						matchedProduct = await getProductFromCacheById(foundCandidate.id);
					}
				}

				// 5. Если не нашли – AI-матчинг (только если есть кандидаты)
				// if (!matchedProduct && candidates.length > 0) {
				// 	const { result: ai, cost: matchCost } = await callAIForProductMatch(name, candidates, category);
				// 	if (matchCost !== null) totalAICost += matchCost;
				// 	if (!ai || ai.status === "error") {
				// 		aiErrors.add(name);
				// 		return;
				// 	}
				// 	if (ai.status === "matched" && ai.productId) {
				// 		matchedProduct = await getProductFromCacheById(ai.productId);
				// 	}
				// }

				// 6. Если всё ещё не нашли – создаём новый продукт (без второго AI-запроса)
				if (!matchedProduct) {
  				// const finalCountry = isAppleSmartphone ? undefined : country;
					const newProduct = upsertProduct({
            rawName: rawNameForMatch,
            brand,
            category,
            model: model,
            name: nameForCatalog,
            attributes: {
              storage: storage,
              color,
              // country: finalCountry,
              sim,
              activated,
              // connectivity: connectivity || undefined,
              // chip: chip || undefined,
							// displayFinish: displayFinish || undefined,
            },
          });
					
					return { product: newProduct, price, rawNameForMatch, isNew: true };
				}
				
				// 7. Нашли существующий продукт
				addRawNameIfNeeded(matchedProduct, rawNameForMatch);
        return {
          product: matchedProduct,
          price,
          rawNameForMatch,
          isNew: false,
        };
			})
		);

		const grouped = new Map<string, IngestItem>();

		for (const item of chunkResults) {

			if (!item) continue;
			// 👇 ключ — товар в рамках ПРАЙСА, а не кеша
			const key = item.rawNameForMatch + "|" + item.product.id;
			const existing = grouped.get(key);
			if (!existing) {
				grouped.set(key, item);
				continue;
			}
			if (Number(item.price) < Number(existing.price)) {
				grouped.set(key, item);
			}
		}

		const valid = [...grouped.values()];

		result.push(...valid);

		unsavedCount += valid.length;

		if (unsavedCount >= SAVE_EVERY_NUMBER_ITEMS) {
			saveProductCache();
			unsavedCount = 0;
		}
	}

	if (unknownBrands.size && options?.onUnknownBrand) {
		await options.onUnknownBrand([...unknownBrands]);
	}

	if (aiErrors.size && options?.onAiError) {
		await options.onAiError([...aiErrors]);
	}

	if (unresolvedItems.size && options?.onUnresolvedItems) {
		await options.onUnresolvedItems([...unresolvedItems]);
	}

	if (totalAICost > 0 && options?.onCostReport) {
    await options.onCostReport(totalAICost);
  }

	saveProductCache();

	const skipped: IngestSkippedGroup[] = [];
	if (emptyRows.length) {
		skipped.push({ title: "Пустые строки (нет названия или цены)", names: emptyRows });
	}
	if (categoryMismatch.length) {
		skipped.push({ title: "Не телефон (эта категория не обрабатывается в этом прайсе)", names: categoryMismatch });
	}
	if (unknownBrands.size) {
		skipped.push({ title: "Не удалось определить бренд", names: [...unknownBrands], reportedSeparately: true });
	}
	if (unresolvedItems.size) {
		skipped.push({ title: "Не удалось определить модель", names: [...unresolvedItems], reportedSeparately: true });
	}
	if (aiErrors.size) {
		skipped.push({ title: "Ошибка AI-подбора", names: [...aiErrors], reportedSeparately: true });
	}

	return { items: result, totalRows, skipped };
}
