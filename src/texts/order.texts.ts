export function formatOrderCustomer(userId: number): string {
  return `\n👤 Клиент: <code>${userId}</code>\n`;
}

export const ORDER_TEXTS = {
  CHOOSE_ORDER: "Выберите заказ:",
  NO_ORDERS: "У вас пока нет заказов",
  NO_ORDERS_FOR_ADMIN: "У этого пользователя нет заказов",
  ORDER_ID: "📦 Заказ №",
  ORDER_FROM: " от ",
  ENTER_USER_ID: "Введите ID пользователя, чьи заказы вы хотите увидеть",
  ORDER_NOT_FOUND: "Заказ не найден.",
  AMOUNT: "Кол-во: ",
  PRICE: "Цена: ",
  SUM: "Сумма: ",
  ORDER_DATE: "📅 Дата: ",
  FULL_SUM: "💰 Общая сумма: ",
  ORDER_SENT: "✅ Заказ отправлен администратору!",
}
