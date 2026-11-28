import fs from "fs";
import { Order, SECTION, User, UserRole } from "../types";
import { PAGINATION_TEXTS, USERS_ERRORS } from "../texts";
import TelegramBot from "node-telegram-bot-api";
import { getChatState, setChatState } from "../state/chat.state";
import { showUsersList } from "../handlers/users/users.handler";
import { renderScreen } from "../render/renderScreen";
import { USERS_PATH } from "../constants";
import { writeJsonFileAtomic } from "../utils";

let users = new Map<number, User>();
const ORDER_INACTIVITY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

type StoredUser = Omit<User, "active" | "createdAt"> &
	Partial<Pick<User, "active" | "createdAt">> & { username?: unknown };

export function loadUsers(now = Date.now()) {
	if (!fs.existsSync(USERS_PATH)) {
		users = new Map();
		return;
	}

	let raw: StoredUser[];
	try {
		raw = JSON.parse(fs.readFileSync(USERS_PATH, "utf-8")) as StoredUser[];
		if (!Array.isArray(raw) || raw.some(user => !Number.isSafeInteger(user?.id))) {
			throw new Error("Invalid user list");
		}
	} catch (error) {
		console.error(USERS_ERRORS.FAILED_LOAD, error);
		users = new Map();
		return;
	}

	const next = new Map<number, User>();
	let changed = false;
	for (const stored of raw) {
		const { username: _legacyUsername, ...user } = stored;
		const active = typeof user.active === "boolean" ? user.active : true;
		const createdAt = user.createdAt && Number.isFinite(Date.parse(user.createdAt))
			? user.createdAt
			: new Date(now).toISOString();
		changed ||= "username" in stored || active !== user.active || createdAt !== user.createdAt;
		next.set(user.id, { ...user, active, createdAt });
	}
	if (changed) persist(next);
	else users = next;
}

export function getUser(userId: number): User | undefined {
	return users.get(userId);
}

export function getUserRole(userId: number): UserRole | undefined {
	return isAllowed(userId) ? users.get(userId)?.role : undefined;
}

export function getAllUsers(): User[] {
	return Array.from(users.values());
}

export async function createUser({ id, role }: Pick<User, "id" | "role">) {
	if (users.has(id)) {
		throw new Error(USERS_ERRORS.USER_EXIST);
	}

	const next = new Map(users);
	next.set(id, { id, role, active: true, createdAt: new Date().toISOString() });
	persist(next);
}

export function setUserActive(userId: number, active: boolean) {
	const user = users.get(userId);
	if (!user) throw new Error(USERS_ERRORS.USER_NOT_FOUND);
	if (user.active === active) return;

	const updatedAt = new Date().toISOString();
	const next = new Map(users);
	next.set(userId, {
		...user,
		active,
		updatedAt,
	});
	persist(next);
}

export async function updateUserRole(userId: number, role: User["role"]) {
	const user = users.get(userId);
	if (!user) throw new Error(USERS_ERRORS.USER_NOT_FOUND);

	const updatedAt = new Date().toISOString();
	const next = new Map(users);
	next.set(userId, { ...user, role, updatedAt });
	persist(next);
}

export function deactivateInactiveWholesaleUsers(orders: readonly Pick<Order, "userId" | "createdAt">[], now = Date.now()): number[] {
	const cutoff = now - ORDER_INACTIVITY_WINDOW_MS;
	const usersWithRecentOrders = new Set<number>();
	for (const order of orders) {
		const orderedAt = Date.parse(order.createdAt);
		if (orderedAt > cutoff && orderedAt <= now) usersWithRecentOrders.add(order.userId);
	}
	const deactivated: number[] = [];
	const next = new Map(users);
	for (const user of users.values()) {
		if (!user.active || user.role !== "wholesale" || usersWithRecentOrders.has(user.id)) continue;
		const since = Date.parse(user.createdAt);
		if (Number.isFinite(since) && since <= cutoff) {
			next.set(user.id, { ...user, active: false, updatedAt: new Date(now).toISOString() });
			deactivated.push(user.id);
		}
	}
	if (deactivated.length) persist(next);
	return deactivated;
}

function persist(next: Map<number, User>) {
	writeJsonFileAtomic(USERS_PATH, Array.from(next.values()));
	users = next;
}

export function isAllowed(userId: number): boolean {
	const user = users.get(userId);
	return user?.active === true;
}

export function isAdmin(userId: number): boolean {
	const role = getUserRole(userId);
	return role === "admin" || role === "superadmin";
}

export function isSuperAdmin(userId: number): boolean {
	return getUserRole(userId) === "superadmin";
}

export async function usersPageInputHandler(
  bot: TelegramBot,
  chatId: number,
  text: string
) {
  const page = Number(text);
  let state = getChatState(chatId);

  // создаём дефолтное состояние MAIN при первом обращении
  if (!state.sections?.[SECTION.ADMIN_PANEL]) {
    setChatState(chatId, {
      sections: {
        ...state.sections,
        [SECTION.ADMIN_PANEL]: {
          messageId: undefined,
          flowStep: "main",
          users: {
            page: 1,
            totalPages: 1,
            editingUserId: undefined,
            newUserId: undefined,
          },
        },
      },
    });
    // получаем обновлённый state
    state = getChatState(chatId);
  }

  const adminState = state.sections[SECTION.ADMIN_PANEL]!;
  const usersState = adminState.users;

  // проверка на число
  if (!Number.isInteger(page) || page < 1) {
    await renderScreen(bot, chatId, {
      section: SECTION.ADMIN_PANEL,
      text: PAGINATION_TEXTS.ERROR_PAGE,
    });
    return;
  }

  // проверка на диапазон страниц
  const totalPages = usersState.totalPages ?? 0;
  if (page > totalPages) {
    await renderScreen(bot, chatId, {
      section: SECTION.ADMIN_PANEL,
      text: PAGINATION_TEXTS.PAGE_FROM_TO + totalPages,
    });
    return;
  }

  // обновляем страницу
  setChatState(chatId, {
    sections: {
      ...state.sections,
      [SECTION.ADMIN_PANEL]: {
        ...adminState,
        users: {
          ...usersState,
          page,
        },
      },
    },
  });

  // показываем список пользователей
  await showUsersList(bot, chatId);
}
