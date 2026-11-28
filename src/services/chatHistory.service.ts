import fs from "fs";
import path from "path";
import TelegramBot from "node-telegram-bot-api";
import { resetChatState } from "../state/chat.state";
import { isAllowed } from "./users.service";
import { DATA_PATH } from "../constants";
import { safeDelete, writeJsonFileAtomic } from "../utils";

const DELETE_WINDOW_SECONDS = 48 * 60 * 60;
type TrackedMessage = [id: number, sentAt: number];

function historyPath(chatId: number) {
  return path.join(DATA_PATH, `chat-messages-${chatId}.json`);
}

function recentMessages(chatId: number): TrackedMessage[] {
  try {
    const messages = JSON.parse(fs.readFileSync(historyPath(chatId), "utf-8")) as TrackedMessage[];
    const cutoff = Date.now() / 1000 - DELETE_WINDOW_SECONDS;
    return messages.filter(([id, date]) => Number.isSafeInteger(id) && date > cutoff);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error("Failed to read chat history IDs", error);
    return [];
  }
}

function saveMessages(chatId: number, messages: TrackedMessage[]) {
  try {
    writeJsonFileAtomic(historyPath(chatId), messages);
  } catch (error) {
    console.error("Failed to save chat history IDs", error);
  }
}

export function trackChatMessages(bot: TelegramBot) {
  function remember(message: TelegramBot.Message) {
    const { chat, date, message_id: messageId } = message;
    if (chat.type !== "private" || !isAllowed(chat.id)) return;
    const messages = recentMessages(chat.id);
    if (!messages.some(([id]) => id === messageId)) {
      messages.push([messageId, date]);
      saveMessages(chat.id, messages);
    }
  }

  async function trackSent(wasAllowed: boolean, sent: Promise<TelegramBot.Message>) {
    const message = await sent;
    if (wasAllowed && !isAllowed(message.chat.id)) {
      await safeDelete(bot, message.chat.id, message.message_id);
    } else {
      remember(message);
    }
    return message;
  }

  bot.on("message", remember);
  const sendMessage = bot.sendMessage.bind(bot);
  bot.sendMessage = (...args) => trackSent(isAllowed(Number(args[0])), sendMessage(...args));
  const sendDocument = bot.sendDocument.bind(bot);
  bot.sendDocument = (...args) => trackSent(isAllowed(Number(args[0])), sendDocument(...args));
}

export async function clearUserChat(bot: TelegramBot, userId: number) {
  if (isAllowed(userId)) return;
  resetChatState(userId);
  const messages = recentMessages(userId);
  for (const [id] of messages) {
    if (isAllowed(userId)) return;
    await safeDelete(bot, userId, id);
  }
  if (messages.length && !isAllowed(userId)) saveMessages(userId, []);
}
