// Твич-трекер БЕЗ ключей Twitch и без двухфакторной защиты.
// Данные берутся с бесплатного публичного сервиса decapi.me (нужен Node.js 18+).
const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const DECAPI = "https://decapi.me/twitch/";

async function ask(endpoint, login, query) {
  try {
    const res = await fetch(`${DECAPI}${endpoint}/${login}${query || ""}`, {
      headers: { "User-Agent": "twitch-tracker-personal" },
    });
    return (await res.text()).trim();
  } catch (e) {
    return null;
  }
}

async function getProfile(login) {
  const id = await ask("id", login);
  if (id === null) throw new Error("Сервис decapi.me сейчас недоступен. Попробуйте позже.");
  if (!/^\d+$/.test(id)) return null; // пользователь не найден

  const [uptime, title, game, viewers, followers, avatar, created, video] = await Promise.all([
    ask("uptime", login),
    ask("title", login),
    ask("game", login),
    ask("viewercount", login),
    ask("followcount", login),
    ask("avatar", login),
    ask("creation", login, "?format=Y-m-d"),
    ask("videos", login),
  ]);

  const isLive = !!uptime && !/offline|not found|error|unable/i.test(uptime);
  const followersNum = /^\d+$/.test(followers || "") ? Number(followers) : null;
  const viewersNum = /^\d+$/.test(viewers || "") ? Number(viewers) : null;

  let lastVideo = null;
  const m = (video || "").match(/^(.*?)\s*-\s*(https:\/\/www\.twitch\.tv\/videos\/\d+)/);
  if (m) lastVideo = { title: m[1], url: m[2] };

  return {
    login,
    avatar: avatar && avatar.startsWith("http") ? avatar : null,
    followers: followersNum,
    createdAt: /^\d{4}-\d{2}-\d{2}$/.test(created || "") ? created : null,
    title: title && !/not found|error/i.test(title) ? title : null,
    game: game && !/not found|error/i.test(game) ? game : null,
    live: isLive ? { uptime, viewers: viewersNum } : null,
    lastVideo,
  };
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");

    if (url.pathname === "/api/profile") {
      const login = (url.searchParams.get("login") || "").toLowerCase().replace(/[^a-z0-9_]/g, "");
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      if (!login) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ error: "Укажите ник" }));
      }
      try {
        const profile = await getProfile(login);
        if (!profile) {
          res.statusCode = 404;
          return res.end(JSON.stringify({ error: "Пользователь не найден" }));
        }
        res.end(JSON.stringify(profile));
      } catch (e) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: e.message }));
      }
      return;
    }

    const file = path.join(__dirname, "public", url.pathname === "/" ? "index.html" : url.pathname);
    if (!file.startsWith(path.join(__dirname, "public"))) {
      res.statusCode = 403;
      return res.end();
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.statusCode = 404;
        return res.end("Not found");
      }
      res.setHeader("Content-Type", TYPES[path.extname(file)] || "application/octet-stream");
      res.end(data);
    });
  })
  .listen(PORT, () => console.log(`Готово: http://localhost:${PORT}`));
