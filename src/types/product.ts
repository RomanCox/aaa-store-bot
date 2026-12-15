export type PriceListType = "AAA-store" | "Today there tomorrow here" | "warehouse"

// Только доступные складские позиции: количество не хранится в каталоге.
export interface WarehousePriceRow {
	warehouseCostUsd?: string;
	name: string;
	price: string;
}

export interface IngestItem {
	warehouseCostUsd?: string;
	product: CachedProduct;
	price: string;
	rawNameForMatch: string;
	isNew: boolean;
	country?: string;
}

// Группа строк прайса, которые не попали в итоговый каталог — чтобы админ видел,
// куда делась разница между "строк в файле" и "товаров в каталоге", а не гадал.
export interface IngestSkippedGroup {
	title: string;
	names: string[];
	// true — по этой группе уже отправлен отдельный отчёт (⚠️ Не удалось определить бренд/модель),
	// повторно список не шлём, только считаем в сводке.
	reportedSeparately?: boolean;
}

export interface IngestResult {
	items: IngestItem[];
	// строк в файле без учёта строки с заголовками
	totalRows: number;
	skipped: IngestSkippedGroup[];
}

// Подготовленные изменения кеша публикуются сервисом склада только после сохранения снимка.
export interface WarehouseIngestResult extends IngestResult {
	aiCost: number;
	cacheUpdates: CachedProduct[];
}

export interface CachedProduct {
	id: string;

	brand: string;
	category: string;

	name: string;
	model: string;

	attributes?: {
		storage?: string;
		color?: string;
		// Регион/вилка — заполняется, если он указан в прайсе, для любой категории,
		// кроме iPhone (там регион превращается в тип SIM, см. normalizeSimByRules).
		country?: string;
		sim?: string;
		activated?: boolean;
		// connectivity?: "WiFi" | "LTE" | "";
    // chip?: string;
		// displayFinish?: "Nano Texture" | "";
	};

	rawNames: string[];
}

export interface AiCandidate {
	id: string;
	name: string;
	brand: string;
	category: string;
	model: string;
	storage?: string;
	color?: string;
	sim?: string;
	// country?: string;
	activated?: boolean;
	// connectivity?: "WiFi" | "LTE" | "";
  // chip?: string;
	// displayFinish?: "Nano Texture" | "";
}

export interface UpsertProductInput {
	rawName: string;
	brand: string;
	model: string;
	category: string;
	name: string;
	attributes?: {
		storage?: string;
		color?: string;
		country?: string;
		sim?: string;
		activated?: boolean;
		// connectivity?: "WiFi" | "LTE" | "";
  	// chip?: string;
		// displayFinish?: "Nano Texture" | "";
	};
}

interface OfferType {
	warehouseCostUsd?: string;
	observedAt?: string;
	price: string;
	source: PriceListType;
	country?: string;
}

export interface CatalogItem {
	productId: string;
	offers: OfferType[];
	lastMarketPrice?: { priceUsd: number; observedAt: string | null; source?: PriceListType };
}

export interface ProductCore {
	id: string;
	category: string;
	name: string;
	brand?: string;
	model: string;
	storage?: string;
	price: string;
	country?: string;
	sim?: string;
	activated?: boolean;
}

export interface Product extends ProductCore {
	offers?: OfferType[];
	// Признак для разрешённых ролей; не зависит от выбранного источника цены.
	inWarehouse?: boolean;
}

export interface ProductForUI extends Product {
	source: PriceListType;
	hidden: boolean;
}

export interface ProductForCart extends Product {
	amount: number;
	// Старые сохранённые заказы могут не содержать источник.
	source?: PriceListType;
}

export const PRODUCT_XLSX_HEADERS: Record<keyof ProductCore, string> = {
	id: "SKU",
	category: "Категория",
	name: "Название",
	brand: "Бренд",
	model: "Модель",
	storage: "Хранилище",
	price: "Цена",
	country: "Страна",
	sim: "Тип SIM",
	activated: "Активирован?"
};

export type MatchInput = {
	rawName: string;
	brand: string;
	category: string;
	model: string;
	storage?: string;
	color?: string;
	// country?: string;
	sim?: string;
	activated?: boolean;
	// connectivity?: "WiFi" | "LTE";
  	// chip?: string;
};

export type SimType = "ESIM" | "SIM" | "Dual SIM" | "SIM + ESIM" | undefined;

export const OLD_ESIM_ONLY_COUNTRIES = new Set([
	"🇺🇸","🇵🇷","🇬🇺","🇻🇮",
]);

export const NEW_ESIM_ONLY_COUNTRIES = new Set([
	"🇺🇸","🇵🇷","🇨🇦","🇯🇵","🇲🇽","🇶🇦","🇧🇭","🇰🇼","🇴🇲","🇸🇦","🇦🇪","🇬🇺","🇻🇮","🇦🇺","🇪🇺"
]);

export const OLD_SIM_ONLY_COUNTRIES = new Set([
	"🇨🇳","🇭🇰","🇲🇴",
]);

export const NEW_SIM_ONLY_COUNTRIES = new Set([
	"🇨🇳",
]);
