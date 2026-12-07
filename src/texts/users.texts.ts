import { Order, User, UserRole } from "../types";
import { escapeHtml } from "../utils";

export const USERS_ERRORS = {
	FAILED_LOAD: "Failed to load users.json",
	USER_NOT_FOUND: "User not found",
	USER_NOT_FOUND_MESSAGE: "❌ Пользователь не найден",
	USER_NOT_CHOOSE_MESSAGE: "❌ Пользователь не выбран",
	ENTER_NEW_USER_ID: "❌ Не введен ID нового пользователя",
  ID_NUMBER: "❌ ID должен быть числом",
	ADD_MYSELF: "❌ Нельзя добавить самого себя",
	USER_EXIST: "❌ Пользователь с таким ID уже есть",
  CANT_EDIT_USER: "❌ Не удалось сохранить изменения пользователя",
  EDIT_MYSELF: "❌ Нельзя редактировать самого себя",
  ONLY_ADMIN: "❌ Только администратор может редактировать пользователей",
  ROLE_NOT_ALLOWED: "❌ Эта роль недоступна для назначения",
};

export const USERS_TEXTS = {
  MANAGE_USERS_MESSAGE: "👨‍💼 *Управление пользователями*\n\nВыберите действие:",
  ADD_USER_BTN: "➕ Добавить пользователя",
  ACTIVATE_USER: "✅ Активировать",
  DEACTIVATE_USER: "🚫 Деактивировать",
  ACTIVE: "Активный",
  INACTIVE: "Деактивирован",
  EDIT_USER_BTN: "🤖🔧Редактировать пользователя",
  USERS_LIST: "📋 Список пользователей",
  ENTER_ID_USER_ADD: "🆔 Введи ID пользователя, которого нужно добавить:",
  ADD_SUCCESSFUL: "✅ Пользователь успешно добавлен",
  ENTER_ID_USER_EDIT: "👤 Введи ID пользователя, которого нужно отредактировать:",
	CHOOSE_ROLE: "🔧 Выбери новую роль для пользователя:",
  USER_LIST_EMPTY: "Список пользователей пуст.",
  LAST_ORDER: "Последний заказ:",
  NO_ORDERS: "Заказов нет",
};

export function formatUserLastOrder(order?: Pick<Order, "id" | "createdAt">): string {
  if (!order) return `${USERS_TEXTS.NO_ORDERS}\n`;

  const date = new Date(order.createdAt).toLocaleString("ru-RU", {
    timeZone: "Europe/Minsk",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  return `${USERS_TEXTS.LAST_ORDER} ${date} · <code>#${escapeHtml(String(order.id))}</code>\n`;
}

export function formatUserDates(createdAt?: string, updatedAt?: string): string {
  const lines: string[] = [];
  for (const [label, value] of [["Добавлен", createdAt], ["Отредактирован", updatedAt]] as const) {
    const time = Date.parse(value ?? "");
    if (Number.isFinite(time)) {
      const date = new Date(time).toLocaleDateString("ru-RU", { timeZone: "Europe/Minsk" });
      lines.push(`${label} ${date}\n`);
    } else if (label === "Добавлен") {
      lines.push("Дата добавления неизвестна\n");
    }
  }
  return lines.join("");
}

export const ROLE_LABELS: Record<UserRole, string> = {
	retail: "🛒 Розничный клиент",
	wholesale: "📦 Оптовый клиент",
	manager_retail: "👨‍💼 Менеджер розницы",
	manager_wholesale: "👨‍💼 Менеджер опта",
	admin: "🛠 Админ",
	superadmin: "👑 Суперадмин",
};

export function formatUserRoleChanged(userId: number, role: UserRole): string {
  return `✅ Роль пользователя ${userId} изменена\nНовая роль — ${ROLE_LABELS[role]}`;
}

export function formatUserDetails(user: User): string {
  const status = !user.active ? USERS_TEXTS.INACTIVE : USERS_TEXTS.ACTIVE;
  return `🆔 <code>${user.id}</code>
🔐 ${ROLE_LABELS[user.role]}
Доступ: <b>${status}</b>
`
    + formatUserDates(user.createdAt, user.updatedAt);
}
