// Твич-трекер: профиль канала (через decapi.me, без ключей)
// + вход через Twitch, чтобы показать, на кого человек подписан (нужны ключи Twitch).
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// Локально читаем .env. На Render переменные задаются в настройках сервиса.
try {
  fs.readFileSync(path.join(__dirname, ".env"), "utf8").split(/\r?\n/).forEach((line) => {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  });
} catch (e) {}

const PORT = process.env.PORT || 3000;
const CLIENT_ID = process.env.TWITCH_CLIENT_ID;
const CLIENT_SECRET = process.env.TWITCH_CLIENT_SECRET;
const SITE_URL = (process.env.SITE_URL || `http://localhost:${PORT}`).replace(/\/+$/, "");
const CONFIGURED = !!(CLIENT_ID && CLIENT_SECRET);
const SECURE = SITE_URL.startsWith("https");
const DECAPI = "https://decapi.me/twitch/";

/* ---------- Профиль канала без ключей (decapi.me) ---------- */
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
  if (!/^\d+$/.test(id)) return null;

  const [uptime, title, game, viewers, followers, avatar, created, video] = await Promise.all([
    ask("uptime", login), ask("title", login), ask("game", login), ask("viewercount", login),
    ask("followcount", login), ask("avatar", login), ask("creation", login, "?format=Y-m-d"), ask("videos", login),
  ]);

  const isLive = !!uptime && !/offline|not found|error|unable/i.test(uptime);
  let lastVideo = null;
  const m = (video || "").match(/^(.*?)\s*-\s*(https:\/\/www\.twitch\.tv\/videos\/\d+)/);
  if (m) lastVideo = { title: m[1], url: m[2] };

  return {
    login,
    avatar: avatar && avatar.startsWith("http") ? avatar : null,
    followers: /^\d+$/.test(followers || "") ? Number(followers) : null,
    createdAt: /^\d{4}-\d{2}-\d{2}$/.test(created || "") ? created : null,
    title: title && !/not found|error/i.test(title) ? title : null,
    game: game && !/not found|error/i.test(game) ? game : null,
    live: isLive ? { uptime, viewers: /^\d+$/.test(viewers || "") ? Number(viewers) : null } : null,
    lastVideo,
  };
}

/* ---------- Вход через Twitch ---------- */
const sessions = new Map(); // sid -> { token, userId, login, expires }

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || "").split(";").forEach((p) => {
    const i = p.indexOf("=");
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

function cookie(name, value, maxAge) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${SECURE ? "; Secure" : ""}`;
}

function getSession(req) {
  const sid = parseCookies(req).sid;
  const s = sid && sessions.get(sid);
  if (!s) return null;
  if (Date.now() > s.expires) {
    sessions.delete(sid);
    return null;
  }
  return { sid, ...s };
}

async function helixUser(token, endpoint, params) {
  const res = await fetch(`https://api.twitch.tv/helix/${endpoint}?${params}`, {
    headers: { "Client-Id": CLIENT_ID, Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Twitch ответил ошибкой ${res.status}`);
  return res.json();
}

async function getFollowing(s) {
  // Все каналы, на которые подписан пользователь (до 1000)
  let list = [];
  let cursor = "";
  for (let i = 0; i < 10; i++) {
    const p = new URLSearchParams({ user_id: s.userId, first: "100" });
    if (cursor) p.set("after", cursor);
    const d = await helixUser(s.token, "channels/followed", p);
    list = list.concat(d.data || []);
    cursor = d.pagination && d.pagination.cursor;
    if (!cursor) break;
  }

  // Кто из них сейчас в эфире
  const live = {};
  let lcur = "";
  for (let i = 0; i < 5; i++) {
    const p = new URLSearchParams({ user_id: s.userId, first: "100" });
    if (lcur) p.set("after", lcur);
    const d = await helixUser(s.token, "streams/followed", p);
    (d.data || []).forEach((st) => (live[st.user_id] = { title: st.title, game: st.game_name, viewers: st.viewer_count }));
    lcur = d.pagination && d.pagination.cursor;
    if (!lcur) break;
  }

  // Аватары
  const avatars = {};
  for (let i = 0; i < list.length; i += 100) {
    const p = new URLSearchParams();
    list.slice(i, i + 100).forEach((c) => p.append("id", c.broadcaster_id));
    const d = await helixUser(s.token, "users", p);
    (d.data || []).forEach((u) => (avatars[u.id] = u.profile_image_url));
  }

  return list.map((c) => ({
    id: c.broadcaster_id,
    login: c.broadcaster_login,
    name: c.broadcaster_name,
    followedAt: c.followed_at,
    avatar: avatars[c.broadcaster_id] || null,
    live: live[c.broadcaster_id] || null,
  }));
}

function json(res, code, obj) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(obj));
}

function redirect(res, to, extraHeaders) {
  res.statusCode = 302;
  res.setHeader("Location", to);
  if (extraHeaders) Object.keys(extraHeaders).forEach((k) => res.setHeader(k, extraHeaders[k]));
  res.end();
}

async function handleAuth(req, res, url) {
  if (url.pathname === "/auth/login") {
    if (!CONFIGURED) {
      res.statusCode = 503;
      return res.end("Вход через Twitch не настроен: добавьте TWITCH_CLIENT_ID и TWITCH_CLIENT_SECRET.");
    }
    const state = crypto.randomBytes(16).toString("hex");
    const q = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: `${SITE_URL}/auth/callback`,
      response_type: "code",
      scope: "user:read:follows",
      state,
    });
    return redirect(res, `https://id.twitch.tv/oauth2/authorize?${q}`, { "Set-Cookie": cookie("oauth_state", state, 600) });
  }

  if (url.pathname === "/auth/callback") {
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    if (!CONFIGURED || !code || !state || state !== parseCookies(req).oauth_state) return redirect(res, "/?login=error");
    try {
      const tr = await fetch("https://id.twitch.tv/oauth2/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: CLIENT_ID,
          client_secret: CLIENT_SECRET,
          code,
          grant_type: "authorization_code",
          redirect_uri: `${SITE_URL}/auth/callback`,
        }),
      });
      if (!tr.ok) return redirect(res, "/?login=error");
      const t = await tr.json();
      const me = (await helixUser(t.access_token, "users", new URLSearchParams())).data[0];
      const sid = crypto.randomBytes(24).toString("hex");
      const ttl = Math.min(t.expires_in || 3600, 3600 * 4);
      sessions.set(sid, { token: t.access_token, userId: me.id, login: me.login, expires: Date.now() + ttl * 1000 });
      res.statusCode = 302;
      res.setHeader("Location", "/");
      res.setHeader("Set-Cookie", [cookie("sid", sid, ttl), cookie("oauth_state", "", 0)]);
      return res.end();
    } catch (e) {
      return redirect(res, "/?login=error");
    }
  }

  if (url.pathname === "/auth/logout") {
    const s = getSession(req);
    if (s) sessions.delete(s.sid);
    return redirect(res, "/", { "Set-Cookie": cookie("sid", "", 0) });
  }
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");

    if (url.pathname.startsWith("/auth/")) return handleAuth(req, res, url);

    if (url.pathname === "/api/me") {
      const s = getSession(req);
      if (!s) return json(res, 401, { error: "Не выполнен вход", configured: CONFIGURED });
      return json(res, 200, { login: s.login });
    }

    if (url.pathname === "/api/following") {
      const s = getSession(req);
      if (!s) return json(res, 401, { error: "Войдите через Twitch", configured: CONFIGURED });
      try {
        return json(res, 200, { login: s.login, channels: await getFollowing(s) });
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
    }

    if (url.pathname === "/api/profile") {
      const login = (url.searchParams.get("login") || "").toLowerCase().replace(/[^a-z0-9_]/g, "");
      if (!login) return json(res, 400, { error: "Укажите ник" });
      try {
        const profile = await getProfile(login);
        if (!profile) return json(res, 404, { error: "Пользователь не найден" });
        return json(res, 200, profile);
      } catch (e) {
        return json(res, 500, { error: e.message });
      }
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
  .listen(PORT, () => console.log(`Готово: ${SITE_URL}` + (CONFIGURED ? "" : " (вход через Twitch не настроен)")));
