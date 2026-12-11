# Твич-трекер

Показывает информацию о канале Twitch и (после входа через Twitch) каналы, на которые вы подписаны.

## Запуск на своём компьютере
    node server.js
Откройте http://localhost:3000. Профиль канала работает без ключей.

## Подписки (вход через Twitch)
Нужны ключи Twitch и включённая двухфакторная защита аккаунта.
1. dev.twitch.tv/console: «Подать заявку», OAuth Redirect URL = `АДРЕС_САЙТА/auth/callback`
   (например `https://название.onrender.com/auth/callback`).
2. Переменные окружения (на Render: Environment):
   - TWITCH_CLIENT_ID
   - TWITCH_CLIENT_SECRET
   - SITE_URL (например `https://название.onrender.com`, без слэша в конце)
3. Перезапустите сервис и нажмите на сайте «Войти через Twitch».

Каждый посетитель видит только СВОИ подписки: так устроен Twitch.
