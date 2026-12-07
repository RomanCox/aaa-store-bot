import "dotenv/config";
import fs from "fs";
import cron from "node-cron";
import { createBot } from "./bot";
import { loadUsers, deactivateInactiveWholesaleUsers } from "./services/users.service";
import { resetChatState } from "./state/chat.state";
import { registerStart } from "./handlers/start.handler";
import { registerCallbacks } from "./handlers/callback.handler";
import { registerMessages } from "./handlers/message.handler";
import { registerDocumentHandler } from "./handlers/document.handler";
import { loadPriceFormation, loadRates } from "./services/price.service";
import { getOrdersForAdmin, loadOrdersFromFile } from "./services/orders.service";
import { loadBrandsFromFile } from "./services/brands.service";
import { cleanOldFiles } from "./utils";
import { TIME_LIMIT_DELETING_OLD_FILES, TMP_PATH } from "./constants";
import { loadProductCache } from "./services/products/products.service";
import { loadCatalog } from "./services/catalog/catalog.service";
import { loadColorsFromFile } from "./services/colors.service";
import { startAppleSimWatcher } from "./services/appleSimWatcher.service";
import { loadWarehouseFromFile } from "./services/warehouse.service";
import { startProductsApi } from "./services/productsApi.service";

async function bootstrap() {
  loadColorsFromFile();
  loadUsers();
	const bot = await createBot();
  loadProductCache();
  loadCatalog();
  loadRates();
	loadPriceFormation();
  const ordersLoaded = loadOrdersFromFile();
  loadBrandsFromFile();
  loadWarehouseFromFile();

	registerStart(bot);
	registerMessages(bot);
	registerCallbacks(bot);
	registerDocumentHandler(bot);

  startAppleSimWatcher(bot);

  if (!fs.existsSync(TMP_PATH)) {
    fs.mkdirSync(TMP_PATH, { recursive: true });
  }

  await cleanOldFiles(TMP_PATH, 10, '.xlsx');
  startProductsApi(process.env.PRODUCTS_API_PORT);

  if (ordersLoaded) {
    const cleanupInactiveWholesaleUsers = () => {
      try {
        for (const userId of deactivateInactiveWholesaleUsers(getOrdersForAdmin())) {
          resetChatState(userId);
        }
      } catch (error) {
        console.error("Failed to deactivate inactive wholesale users", error);
      }
    };
    cron.schedule("0 8 * * *", cleanupInactiveWholesaleUsers, { timezone: "Europe/Minsk" });
  }

  setInterval(() => {
    cleanOldFiles(TMP_PATH, 10, '.xlsx').catch(console.error);
  }, TIME_LIMIT_DELETING_OLD_FILES);

  console.log("🤖 Bot started");
}

bootstrap().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

