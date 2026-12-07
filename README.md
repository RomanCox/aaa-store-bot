# AAA Store Bot

Телеграм-бот для управления розничным и оптовым магазином.

## API розничных цен

Чтобы включить HTTP API, задайте `PRODUCTS_API_PORT=3000` в окружении бота и перезапустите процесс. Сервер слушает на `127.0.0.1`. В PowerShell задайте `$env:PRODUCTS_API_PORT = "3000"` в том же окне перед запуском бота. Когда появится сообщение `Products API listening on 127.0.0.1:3000`, выполните пример запроса ниже в другом окне, используя `curl.exe` и обратную кавычку для переноса строк.

Для n8n на другом сервере настройте HTTPS-прокси на VPS. Например, после настройки адрес `https://mobiletime.by/api/products/getproducts` будет передавать запросы на `http://127.0.0.1:3000/api/products/getproducts` внутри VPS. В n8n укажите публичный HTTPS-адрес.

`GET /api/products/getproducts` принимает обязательные параметры `brand`, `category`, `model` и необязательные `color`, `storage`, `sim`, `region`. Значения бренда, категории, модели и цвета сравниваются без учёта регистра. Пропущенный необязательный параметр не ограничивает поиск. Регион можно передать кодом из справочника или флагом.

```bash
curl --get http://127.0.0.1:3000/api/products/getproducts \
  --data-urlencode 'brand=Apple' \
  --data-urlencode 'category=Смартфоны' \
  --data-urlencode 'model=iPhone 17' \
  --data-urlencode 'storage=256GB' \
  --data-urlencode 'sim=SIM + ESIM'
```

Ответ `200 OK` содержит массив `products` с идентификатором, названием, характеристиками, числовой ценой `price` и валютой `currency: "BYN"`. Поле `regions` содержит известные регионы карточки. Позиции без доступной цены пропускаются. Если подходящих позиций с ценой нет, возвращается `{"products":[]}`. При пропущенном обязательном, пустом, повторном или неизвестном параметре сервер возвращает `400` со списками `missing` и `invalid`.

таблица:
https://docs.google.com/spreadsheets/d/1FMiacxRrb3wQTMBL2q3lgaVoNSOrMbepSXK2ujThvHk

таблица ценообразования:

---

## Быстрый запуск на сервере

### 1. Подключение к серверу
```bash
ssh h99447@vh154.hoster.by -p22
```
или
```bash
ssh mobile-time-hoster
```

### 2. Перейти в директорию проекта
```bash
cd ~/bots/aaa-store-bot
```

### 3. Сделать билд (если было обновление с git)
```bash
git fetch
git pull origin main
pnpm run build
```

### 4. Запуск бота
```bash
pm2 start ecosystem.config.js
```

### 5. Сохраняем процесс, чтобы автозапускал при перезагрузке сервера:
```bash
pm2 save
pm2 startup
```

### 6. Проверка, что бот запущен
```bash
pm2 list
```

### Просмотр логов
```bash
pm2 logs aaa-store-bot
```

### Перезапуск или остановка бота
```bash
pm2 start aaa-store-bot
pm2 restart aaa-store-bot
pm2 stop aaa-store-bot
```
