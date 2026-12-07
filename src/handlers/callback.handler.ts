import TelegramBot from "node-telegram-bot-api";
import { CALLBACK_TYPE, CATALOG_VALUE, ProductFilters, SECTION } from "../types";
import { getChatState, resetChatState, setChatState } from "../state/chat.state";
import { renderFlow } from "../render/renderFlow";
import {
  downloadCatalogHelpers,
  guardWorkingHours,
  parseCallbackData,
  safeAnswerCallback,
  stripCategoryEmoji,
  isAssignableRole
} from "../utils";
import { handleBack } from "./back.handler";
import { showAdminHelper, sendHelperTopic } from "../services/helper.service";
import { addUser, editUser, startUserManagement, startPriceUpload } from "../services/admin.service";
import { renderProductsList } from "../render/renderProductsList";
import { showUserEditor } from "./users/editUser.handler";
import { showUsersList } from "./users/users.handler";
import {
  ADMIN_TEXTS,
  CART_TEXTS,
  CATALOG_TEXTS,
  ITEM_TEXTS,
  ORDER_TEXTS,
  PAGINATION_TEXTS,
  HELPER_TEXTS,
  USERS_ERRORS,
  USERS_TEXTS,
  formatUserRoleChanged,
} from "../texts";
import { createUser, getUser, getUserRole, isAdmin, isSuperAdmin, setUserActive, updateUserRole } from "../services/users.service";
import { addOrder, buildOrderMessage, createOrder } from "../services/orders.service";
import { orderHandler, ordersHandler } from "./orders.handler";
import { renderScreen } from "../render/renderScreen";
import { editRates } from "../services/price.service";
import {
  loadBrandsFromConfig,
  loadColorsFromConfig,
  loadPricesFormats,
  loadWarehouseFromConfig
} from "../services/sheets.service";
import { renderSection } from "../render/renderSection";
import { sendHiddenProductsReport, sendRawNamesReport, sendIngestSkippedReport, onCostReport } from "../render/reports";
import { sendConfigChangesReport, takeConfigSnapshot } from "../render/configChangesReport";
import { getProductsWithManyRawNames } from "../services/products/products.service";
import { generateRetailCsv, sendPriceList } from "./catalog.hanlder";
import { getCatalogProductById, getCatalogUIProducts } from "../services/catalog/ui/catalog.ui";
import { getCatalogProducts } from "../services/catalog/catalog.builder";
import { getWarehouseIngestResult } from "../services/warehouse.service";
import { takeWarehouseSnapshot, sendWarehouseChangesReport } from "../render/warehouseChangesReport";

const ADMIN_CHAT_ID = Number(process.env.ADMIN_CHAT_ID);

// Действия, доступные только администраторам — UI их скрывает от остальных,
// но callback_data можно прислать напрямую, минуя клавиатуру, поэтому нужна серверная проверка.
const ADMIN_ONLY_ACTIONS = new Set<string>([
  CALLBACK_TYPE.ADMIN_HELPER,
  CALLBACK_TYPE.HELPER_TOPIC,
  CALLBACK_TYPE.HELPER_BACK,
	CALLBACK_TYPE.AAA_STORE_PRICE,
	CALLBACK_TYPE.TODAY_THERE_TOMORROW_HERE_PRICE,
	CALLBACK_TYPE.MANAGE_USERS,
	CALLBACK_TYPE.ADD_USER,
	CALLBACK_TYPE.SET_USER_ACTIVE,
	CALLBACK_TYPE.EDIT_USER,
	CALLBACK_TYPE.USERS_LIST,
	CALLBACK_TYPE.ROLE_FOR_NEW_USER,
	CALLBACK_TYPE.NEW_ROLE_FOR_EXIST_USER,
	CALLBACK_TYPE.EDIT_RUB_TO_BYN,
	CALLBACK_TYPE.EDIT_RUB_TO_USD,
	CALLBACK_TYPE.EDIT_USD_TO_BYN,
	CALLBACK_TYPE.RENEW_PRICE,
	CALLBACK_TYPE.CHECK_RAWNAMES,
]);

export function registerCallbacks(bot: TelegramBot) {
	bot.on("callback_query", async (query) => {
		const chatId = query.message?.chat.id;
		const data = query.data;

		if (!chatId || !data || !getUserRole(chatId)) return;

		await bot.answerCallbackQuery(query.id);
		if (!getUserRole(chatId)) return;

		const parsed = parseCallbackData(data);
		const {action, params} = parsed;

		const adminOnly = ADMIN_ONLY_ACTIONS.has(action);
		if (adminOnly && !isAdmin(chatId)) {
			await renderScreen(bot, chatId, {
				section: SECTION.ADMIN_PANEL,
				text: USERS_ERRORS.ONLY_ADMIN,
				withBackButton: true,
			});
			return;
		}

		switch (action) {
      case CALLBACK_TYPE.ADMIN_HELPER:
      case CALLBACK_TYPE.HELPER_TOPIC:
      case CALLBACK_TYPE.HELPER_BACK: {
        try {
          if (action === CALLBACK_TYPE.HELPER_TOPIC) await sendHelperTopic(bot, chatId, params[0]);
          else await showAdminHelper(bot, chatId, action === CALLBACK_TYPE.HELPER_BACK);
        } catch {
          // Ошибка отправки справки не должна завершать процесс бота.
          await bot.sendMessage(chatId, HELPER_TEXTS.SEND_ERROR).catch(() => {});
        }
        return;
      }
      case CALLBACK_TYPE.BACK: {
        return guardWorkingHours(bot, chatId, async () => {
          await handleBack(chatId);

          await renderSection(bot, chatId);

          return;
        });
      }

			case CALLBACK_TYPE.AAA_STORE_PRICE: {
				await startPriceUpload(bot, chatId, "upload_aaa_store_price");
				return;
			}

      case CALLBACK_TYPE.TODAY_THERE_TOMORROW_HERE_PRICE: {
        await startPriceUpload(bot, chatId, "upload_today_there_tomorrow_here_price");
        return;
      }

			case CALLBACK_TYPE.MANAGE_USERS: {
				await startUserManagement(bot, chatId);
				return;
			}

      case CALLBACK_TYPE.USERS_LIST: {
        const paramValue = params[0];
        const state = getChatState(chatId);
        const adminState = state.sections?.[SECTION.ADMIN_PANEL];

        if (!adminState) return;

        let page = adminState.users?.page ?? 1;

        if (adminState.flowStep === "users_list") {
          if (paramValue === "next") page++;
          if (paramValue === "prev") page--;

          // 👉 GOTO
          if (paramValue === "goto") {
            setChatState(chatId, {
              mode: "await_users_page_number",
            });

            await renderScreen(bot, chatId, {
              section: SECTION.ADMIN_PANEL,
              text: PAGINATION_TEXTS.ENTER_PAGE_NUMBER,
              parse_mode: "HTML",
              withBackButton: true,
            });

            return;
          }
        }

        setChatState(chatId, {
          sections: {
            ...state.sections,
            [SECTION.ADMIN_PANEL]: {
              ...adminState,
              flowStep: "users_list",
              users: {
                ...adminState.users,
                page,
              },
            },
          },
        });

        await showUsersList(bot, chatId);

        return;
      }

			case CALLBACK_TYPE.ADD_USER: {
				await addUser(bot, chatId);
				return;
			}

      case CALLBACK_TYPE.EDIT_USER: {
				await editUser(bot, chatId);
				return;
      }

      case CALLBACK_TYPE.ROLE_FOR_NEW_USER: {
        const role = params[0];
        if (!isAssignableRole(role, isSuperAdmin(chatId))) {
          await renderScreen(bot, chatId, { section: SECTION.ADMIN_PANEL, text: USERS_ERRORS.ROLE_NOT_ALLOWED });
          return;
        }
        const state = getChatState(chatId);
        const mainState = state.sections?.[SECTION.ADMIN_PANEL];

        if (!mainState || mainState.flowStep !== "add_user" || !mainState.users.newUserId) {
          await renderScreen(bot, chatId, {
            section: SECTION.ADMIN_PANEL,
            text: USERS_ERRORS.USER_NOT_CHOOSE_MESSAGE,
          });
          return;
        }

        await createUser({ id: mainState.users.newUserId, role });

        setChatState(chatId, {
          mode: "idle",
          sections: {
            ...state.sections,
            [SECTION.ADMIN_PANEL]: {
              ...mainState,
              users: {
                ...mainState.users,
                newUserId: undefined,
              },
            },
          },
        });

        await renderScreen(bot, chatId, {
          section: SECTION.ADMIN_PANEL,
          text: USERS_TEXTS.ADD_SUCCESSFUL,
          withBackButton: true,
        });

        return;
      }

      case CALLBACK_TYPE.SET_USER_ACTIVE:
      case CALLBACK_TYPE.NEW_ROLE_FOR_EXIST_USER: {
        const state = getChatState(chatId);
        const mainState = state.sections[SECTION.ADMIN_PANEL];
        const userId = mainState?.users.editingUserId;
        if (state.section !== SECTION.ADMIN_PANEL || mainState?.flowStep !== "edit_user" ||
          !userId || userId === chatId) return;

        const user = getUser(userId);
        const superAdmin = isSuperAdmin(chatId);
        if (!user || !isAssignableRole(user.role, superAdmin)) return;

        const changeAccess = action === CALLBACK_TYPE.SET_USER_ACTIVE;
        const value = params[0];
        try {
          if (changeAccess) {
            if (params[1] !== String(userId) || (value !== "0" && value !== "1")) return;
            setUserActive(userId, value === "1");
          } else {
            if (!isAssignableRole(value, superAdmin)) {
              await renderScreen(bot, chatId, {
                section: SECTION.ADMIN_PANEL, text: USERS_ERRORS.ROLE_NOT_ALLOWED, withBackButton: true,
              });
              return;
            }
            await updateUserRole(userId, value);
          }
        } catch (error) {
          console.error("Failed to update user", error);
          await renderScreen(bot, chatId, {
            section: SECTION.ADMIN_PANEL, text: USERS_ERRORS.CANT_EDIT_USER, withBackButton: true,
          });
          return;
        }

        const updated = getUser(userId)!;
        if (changeAccess) {
          setChatState(chatId, { mode: "idle" });
          if (value === "0") resetChatState(userId);
          await showUserEditor(bot, chatId, updated);
          return;
        }

        setChatState(chatId, {
          mode: "idle",
          sections: {
            [SECTION.ADMIN_PANEL]: {
              ...mainState,
              flowStep: "main",
              users: { ...mainState.users, editingUserId: undefined },
            },
          },
        });
        await renderScreen(bot, chatId, {
          section: SECTION.ADMIN_PANEL,
          text: formatUserRoleChanged(updated.id, updated.role),
          withBackButton: true,
        });
        return;
      }

			case CALLBACK_TYPE.EDIT_RUB_TO_BYN: {
				await editRates(bot, chatId, "edit_rub_to_byn");
				return;
			}

			case CALLBACK_TYPE.EDIT_RUB_TO_USD: {
				await editRates(bot, chatId, "edit_rub_to_usd");
				return;
			}

      case CALLBACK_TYPE.EDIT_USD_TO_BYN: {
        await editRates(bot, chatId, "edit_usd_to_byn");
        return;
      }

      case CALLBACK_TYPE.RENEW_PRICE: {
        try {
          const configBefore = takeConfigSnapshot();
          const warehouseBefore = takeWarehouseSnapshot();

          await loadPricesFormats();
          await loadBrandsFromConfig();
          await loadColorsFromConfig();

          await loadWarehouseFromConfig();

          const configAfter = takeConfigSnapshot();

          const updatedProducts = getCatalogProducts({ role: "admin" });
          generateRetailCsv();

          await sendHiddenProductsReport(bot, updatedProducts);

          await sendConfigChangesReport(bot, chatId, configBefore, configAfter);
          await sendWarehouseChangesReport(bot, chatId, warehouseBefore, takeWarehouseSnapshot());
          const warehouseResult = getWarehouseIngestResult();
          await sendIngestSkippedReport(bot, chatId, warehouseResult.skipped);
          if (warehouseResult.aiCost > 0) await onCostReport(bot, warehouseResult.aiCost);
          await safeAnswerCallback(bot, query.id);
        } catch (error) {
          await bot.sendMessage(chatId, ADMIN_TEXTS.RENEW_PRICE_ERROR, {
            parse_mode: "HTML",
          });
          await safeAnswerCallback(bot, query.id);
        }

        return;
      }

      case CALLBACK_TYPE.CHECK_RAWNAMES: {
        const suspicious = getProductsWithManyRawNames(2);
        await sendRawNamesReport(bot, chatId, suspicious, 2);
        await safeAnswerCallback(bot, query.id);
        return;
      }

      case CALLBACK_TYPE.BRAND: {
        return guardWorkingHours(bot, chatId, async () => {
          const state = getChatState(chatId);
          const [brandValue] = params;

          // если выбрали "Все" → сразу рендерим список товаров
          if (brandValue === CATALOG_VALUE.ALL) {
            await renderProductsList(bot, chatId);
            return;
          }

          const currentSection = state.section;

          if (currentSection === SECTION.CATALOG || currentSection === SECTION.CART) {
            setChatState(chatId, {
              sections: {
                ...state.sections,
                [currentSection]: {
                  ...state.sections?.[currentSection],
                  flowStep: "categories",
                  selectedBrand: brandValue,
                  selectedCategory: undefined,
                },
              },
            });
          }

          await renderFlow(bot, chatId);
          return;
        });
      }

      case CALLBACK_TYPE.CATEGORY: {
        return guardWorkingHours(bot, chatId, async () => {
          const [categoryValue] = params;
          const selectedCategory = categoryValue !== CATALOG_VALUE.ALL ? stripCategoryEmoji(categoryValue) : undefined;

          const state = getChatState(chatId);
          const currentSection = state.section;

          if (currentSection === SECTION.CATALOG || currentSection === SECTION.CART) {
            const nextFlowStep = currentSection === SECTION.CATALOG ? "products" : "models";

            setChatState(chatId, {
              sections: {
                ...state.sections,
                [currentSection]: {
                  ...state.sections?.[currentSection],
                  flowStep: nextFlowStep,
                  selectedCategory,
                },
              },
            });

            if (currentSection === SECTION.CATALOG) {
              await renderProductsList(bot, chatId);
            } else {
              await renderFlow(bot, chatId);
            }

            return;
          }

          return;
        });
      }

      case CALLBACK_TYPE.MODEL: {
        return guardWorkingHours(bot, chatId, async () => {
          const [selectedModel] = params;
          const state = getChatState(chatId);

          const catalogSection = state.sections?.[SECTION.CATALOG];

          const role = getUserRole(chatId);
          const filters: ProductFilters = {
            brand: catalogSection?.selectedBrand,
            category: catalogSection?.selectedCategory,
            model: selectedModel,
          };
          const filteredProducts = getCatalogUIProducts(filters, role);

          const hasStorage = filteredProducts.some(p => p.storage);
          const hasNoStorage = filteredProducts.some(p => !p.storage);

          if (isAdmin(chatId)) {
            if (hasStorage && hasNoStorage) {
              console.error("❌ Неконсистентные данные: у модели часть товаров с памятью, часть без", {
                selectedModel,
                filteredProducts
              });
              await renderScreen(bot, chatId, {
                section: SECTION.CATALOG,
                text: ITEM_TEXTS.INCONSISTENT_DATA + "\n" + selectedModel,
              })
            }
          }

          setChatState(chatId, {
            sections: {
              ...state.sections,
              [SECTION.CART]: {
                ...state.sections?.[SECTION.CART],
                flowStep: hasStorage ? "storage" : "products_for_cart",
                selectedModel,
              },
            },
          });

          await renderFlow(bot, chatId);
          return;
        });
      }

      case CALLBACK_TYPE.STORAGE: {
        return guardWorkingHours(bot, chatId, async () => {
          const [selectedStorage] = params;
          const state = getChatState(chatId);

          setChatState(chatId, {
            sections: {
              ...state.sections,
              [SECTION.CART]: {
                ...state.sections?.[SECTION.CART],
                flowStep: "products_for_cart",
                selectedStorage,
              },
            },
          });

          await renderFlow(bot, chatId);
          return;
        });
      }

      case CALLBACK_TYPE.DOWNLOAD_XLSX: {
        return guardWorkingHours(bot, chatId, async () => {
          const filters = downloadCatalogHelpers(params);

          const role = getUserRole(chatId);
          const productsToExport = getCatalogUIProducts(filters, role);

          if (!productsToExport.length) {
            await renderScreen(bot, chatId, {
              section: SECTION.CATALOG,
              text: CATALOG_TEXTS.NOT_ITEMS_FOR_DOWNLOAD,
            });
            return;
          }

          const state = getChatState(chatId);
          setChatState(chatId, {
            section: SECTION.CATALOG,
            sections: {
              ...state.sections,
              [SECTION.CATALOG]: {
                ...state.sections?.[SECTION.CATALOG],
                flowStep: state.sections?.[SECTION.CATALOG]?.flowStep ?? "brands",
                hasFileBelow: true,
              }
            },
          })

          await sendPriceList(bot, chatId, productsToExport);
        });
      }

      case CALLBACK_TYPE.ADD_ITEM_TO_CART: {
        return guardWorkingHours(bot, chatId, async () => {
          const state = getChatState(chatId);

          setChatState(chatId, {
            sections: {
              ...state.sections,
              [SECTION.CART]: {
                ...state.sections?.[SECTION.CART],
                flowStep: "brands",
                selectedBrand: undefined,
                selectedCategory: undefined,
                selectedModel: undefined,
                selectedStorage: undefined,
              },
            },
          });

          await renderFlow(bot, chatId);
          return;
        });
      }

      case CALLBACK_TYPE.CHOOSING_PRODUCT: {
        return guardWorkingHours(bot, chatId, async () => {
          const [selectedProductId] = params;
          const state = getChatState(chatId);

          setChatState(chatId, {
            mode: "amount_product_for_cart",
            sections: {
              ...state.sections,
              [SECTION.CART]: {
                ...state.sections?.[SECTION.CART],
                flowStep: "amount",
                selectedProductId,
              },
            },
          });

          await renderFlow(bot, chatId);
          return;
        });
      }

      case CALLBACK_TYPE.CHOOSING_AMOUNT: {
        return guardWorkingHours(bot, chatId, async () => {
          const state = getChatState(chatId);
          const [amount] = params;
          const productAmount = Number(amount);

          if (Number.isNaN(productAmount)) {
            await renderScreen(bot, chatId, {
              section: SECTION.CART,
              text: CART_TEXTS.AMOUNT_WILL_BE_NUMBER,
            });
            return;
          }

          const role = getUserRole(chatId);
          const chosenProduct = getCatalogProductById(state.sections?.[SECTION.CART]?.selectedProductId, role);

          if (!chosenProduct) {
            await renderScreen(bot, chatId, {
              section: SECTION.CART,
              text: CART_TEXTS.PRODUCT_UNAVAILABLE,
              withBackButton: true,
            });
            return;
          }

          const currentOrder = [...(state.sections?.[SECTION.CART]?.currentOrder || [])];
          const existingProductIndex = currentOrder.findIndex(
            item => item.id === chosenProduct.id
          );

          if (existingProductIndex !== -1) {
            currentOrder[existingProductIndex] = {
              ...currentOrder[existingProductIndex],
              amount: currentOrder[existingProductIndex].amount + productAmount,
            };
          } else {
            currentOrder.push({
              ...chosenProduct,
              amount: productAmount,
            });
          }

          setChatState(chatId, {
            mode: "idle",
            sections: {
              ...state.sections,
              [SECTION.CART]: {
                ...state.sections?.[SECTION.CART],
                selectedProductId: undefined,
                flowStep: "products_for_cart",
                currentOrder,
              },
            },
          });

          await renderFlow(bot, chatId);
          return;
        });
      }

      case CALLBACK_TYPE.CHECK_CART: {
        return guardWorkingHours(bot, chatId, async () => {
          const state = getChatState(chatId);

          setChatState(chatId, {
            sections: {
              ...state.sections,
              [SECTION.CART]: {
                ...state.sections?.[SECTION.CART],
                flowStep: "main",
                selectedBrand: undefined,
                selectedCategory: undefined,
                selectedModel: undefined,
                selectedStorage: undefined,
                selectedAmount: undefined,
              },
            },
          });

          await renderFlow(bot, chatId);
          return;
        });
      }

      case CALLBACK_TYPE.EDITING_ORDER: {
        return guardWorkingHours(bot, chatId, async () => {
          const state = getChatState(chatId);

          setChatState(chatId, {
            sections: {
              ...state.sections,
              [SECTION.CART]: {
                ...state.sections?.[SECTION.CART],
                flowStep: "edit_cart",
              },
            },
          });

          await renderFlow(bot, chatId);
          return;
        });
      }

      case CALLBACK_TYPE.EDIT_CART_ITEM: {
        return guardWorkingHours(bot, chatId, async () => {
          const [productId] = params;
          const state = getChatState(chatId);

          setChatState(chatId, {
            sections: {
              ...state.sections,
              [SECTION.CART]: {
                ...state.sections?.[SECTION.CART],
                flowStep: "edit_product_in_cart",
                selectedProductIdForCart: productId,
              },
            },
          });

          await renderFlow(bot, chatId);
          return;
        });
      }

      case CALLBACK_TYPE.CLEAR_CART: {
        const state = getChatState(chatId);

        setChatState(chatId, {
          sections: {
            ...state.sections,
            [SECTION.CART]: {
              ...state.sections?.[SECTION.CART],
              flowStep: "main",
              currentOrder: undefined,
            },
          },
        });

        await renderFlow(bot, chatId);
        return;
      }

      case CALLBACK_TYPE.INCREASE_AMOUNT: {
        return guardWorkingHours(bot, chatId, async () => {
          const state = getChatState(chatId);
          const cartState = state.sections?.[SECTION.CART];

          if (!cartState?.currentOrder?.length || !cartState.selectedProductIdForCart) {
            await renderScreen(bot, chatId, {
              section: SECTION.ORDERS,
              text: CART_TEXTS.CURRENT_ORDER_ERROR,
            });
            return;
          }

          const updatedOrder = cartState.currentOrder.map(product =>
            product.id === cartState.selectedProductIdForCart
              ? {...product, amount: product.amount + 1}
              : product
          );

          setChatState(chatId, {
            sections: {
              ...state.sections,
              [SECTION.CART]: {
                ...cartState,
                currentOrder: updatedOrder,
              },
            },
          });

          await renderFlow(bot, chatId);
          return;
        });
      }

      case CALLBACK_TYPE.DECREASE_AMOUNT: {
        return guardWorkingHours(bot, chatId, async () => {
          const state = getChatState(chatId);
          const cartState = state.sections?.[SECTION.CART];

          if (!cartState?.currentOrder?.length || !cartState.selectedProductIdForCart) {
            await renderScreen(bot, chatId, {
              section: SECTION.ORDERS,
              text: CART_TEXTS.CURRENT_ORDER_ERROR,
            });
            return;
          }

          const updatedOrder = cartState.currentOrder.map(product =>
            product.id === cartState.selectedProductIdForCart
              ? {...product, amount: product.amount - 1}
              : product
          );

          setChatState(chatId, {
            sections: {
              ...state.sections,
              [SECTION.CART]: {
                ...cartState,
                currentOrder: updatedOrder,
              },
            },
          });

          await renderFlow(bot, chatId);
          return;
        });
      }

      case CALLBACK_TYPE.DELETE_POSITION_FROM_CART: {
        const state = getChatState(chatId);
        const cartState = state.sections?.[SECTION.CART];

        if (!cartState?.currentOrder?.length || !cartState.selectedProductIdForCart) {
          await renderScreen(bot, chatId, {
            section: SECTION.ORDERS,
            text: CART_TEXTS.CURRENT_ORDER_ERROR,
          });
          return;
        }

        const updatedOrder = cartState.currentOrder.filter(
          ({ id }) => id !== cartState.selectedProductIdForCart
        );

        setChatState(chatId, {
          sections: {
            ...state.sections,
            [SECTION.CART]: {
              ...cartState,
              flowStep: "main",
              currentOrder: updatedOrder,
              selectedProductIdForCart: undefined,
            },
          },
        });

        await renderFlow(bot, chatId);
        return;
      }

      case CALLBACK_TYPE.SUBMIT_ORDER: {
        return guardWorkingHours(bot, chatId, async () => {
          const state = getChatState(chatId);
          const cartState = state.sections?.[SECTION.CART];

          if (!cartState?.currentOrder?.length) {
            return;
          }

          const order = createOrder(query.from, cartState.currentOrder);
          addOrder(order);

          const message = buildOrderMessage(order, chatId);

          await bot.sendMessage(ADMIN_CHAT_ID, message, {
            parse_mode: "HTML",
            reply_markup: {
              inline_keyboard: [[
                {
                  text: "✉️ Написать клиенту",
                  url: `tg://user?id=${chatId}`
                }
              ]]
            }
          });

          // очищаем корзину пользователя
          setChatState(chatId, {
            sections: {
              ...state.sections,
              [SECTION.CART]: {
                ...cartState,
                currentOrder: undefined,
                selectedProductIdForCart: undefined,
              },
            },
          });

          // подтверждение пользователю
          await renderScreen(bot, chatId, {
            section: SECTION.CART,
            text: ORDER_TEXTS.ORDER_SENT,
          });

          return;
        });
      }

      case CALLBACK_TYPE.ORDERS: {
        const paramValue = params[0];
        let state = getChatState(chatId);

        // создаём дефолтное состояние раздела ORDERS при первом заходе
        if (!state.sections?.[SECTION.ORDERS]) {
          setChatState(chatId, {
            sections: {
              ...state.sections,
              [SECTION.ORDERS]: {
                messageId: undefined,
                flowStep: "main",
                page: 1,
                totalPages: 1,
                selectedUserId: undefined,
              },
            },
          });
          // берём обновлённый state
          state = getChatState(chatId);
        }

        const ordersState = state.sections[SECTION.ORDERS]!;

        // открыть список заказов заново
        if (!paramValue) {
          await ordersHandler(bot, chatId);
          return;
        }

        // ввести номер страницы вручную
        if (paramValue === "goto") {
          setChatState(chatId, { mode: "await_orders_page_number" });

          await renderScreen(bot, chatId, {
            section: SECTION.ORDERS,
            text: PAGINATION_TEXTS.ENTER_PAGE_NUMBER,
          });
          return;
        }

        // вычисляем новую страницу
        let newPage = ordersState.page;
        if (paramValue === "next") newPage++;
        if (paramValue === "prev") newPage--;

        setChatState(chatId, {
          sections: {
            ...state.sections,
            [SECTION.ORDERS]: {
              ...ordersState,
              page: newPage,
            },
          },
        });

        await ordersHandler(bot, chatId);
        return;
      }

      case CALLBACK_TYPE.CHOOSE_ORDER: {
        const state = getChatState(chatId);
        const ordersState = state.sections?.[SECTION.ORDERS];

        setChatState(chatId, {
          sections: {
            ...state.sections,
            [SECTION.ORDERS]: {
              ...ordersState,
              flowStep: "order",
              page: ordersState?.page ?? 1,
              totalPages: ordersState?.totalPages ?? 1,
              selectedUserId: ordersState?.selectedUserId,
            },
          },
        })
        await orderHandler(bot, chatId, params[0]);
        return;
      }
		}
	});
}
