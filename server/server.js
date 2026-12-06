#!/usr/bin/env node
/* ============ Alex Play — сервер ============
   Один процесс: статический сайт + API аккаунтов/подписок/покупок.
   Без внешних зависимостей (нужен Node ≥ 18).

   Запуск:   node server/server.js          → http://127.0.0.1:8099
   Другой порт/адрес:  PORT=3000 HOST=0.0.0.0 node server/server.js
   Данные:   server/data/db.json (создаётся сам, в git не попадает)

   API:
     GET    /api/me         — текущий пользователь (Bearer-токен)
     POST   /api/register   {login, password, profile?}  → {token, user}
     POST   /api/login      {login, password}            → {token, user}
     POST   /api/logout     — завершить сессию
     POST   /api/subscribe  {plan: "vip"|"premium"}      — подписка на 30 дней
     GET    /api/library    — купленные приложения
     POST   /api/library    {ids: [...]}                 — добавить покупки
*/
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(__dirname, "data");
const DB_FILE = path.join(DATA_DIR, "db.json");
const PORT = Number(process.env.PORT || 8099);
const HOST = process.env.HOST || "127.0.0.1";
const TOKEN_TTL = 90 * 24 * 3600 * 1000; /* токен живёт 90 дней */
const LOGIN_RE = /^[A-Za-zА-Яа-яЁё0-9_-]{3,20}$/;

/* ================= база данных (JSON-файл) ================= */
let db = { users: {}, tokens: {} };

const scrypt = (pass, salt) => crypto.scryptSync(String(pass), salt, 64).toString("hex");

function loadDB() {
  try {
    const raw = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
    db = { users: raw.users || {}, tokens: raw.tokens || {} };
  } catch (e) {
    db = { users: {}, tokens: {} };
  }
  seedALEX();
}

function saveDB() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DB_FILE + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

/* Главный аккаунт магазина: ALEX / 6767 — админ, всё бесплатно */
function seedALEX() {
  const cur = findUser("ALEX");
  if (cur && cur.u.admin && cur.u.passHash) return;
  const salt = crypto.randomBytes(16).toString("hex");
  db.users.ALEX = {
    passHash: scrypt("6767", salt),
    salt,
    admin: true,
    tier: "admin",
    library: [],
    created: Date.now(),
  };
  saveDB();
}

function findUser(name) {
  const low = String(name || "").toLowerCase();
  for (const k of Object.keys(db.users)) {
    if (k.toLowerCase() === low) return { key: k, u: db.users[k] };
  }
  return null;
}

function publicUser(name, u) {
  return {
    name,
    admin: !!u.admin,
    tier: u.admin ? "admin" : (u.tier === "vip" || u.tier === "premium" ? u.tier : "free"),
    until: u.until || null,
  };
}

function issueToken(login) {
  const token = crypto.randomBytes(24).toString("hex");
  db.tokens[token] = { user: login, created: Date.now() };
  return token;
}

function authUser(req) {
  const m = String(req.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const t = db.tokens[m[1]];
  if (!t) return null;
  if (Date.now() - (t.created || 0) > TOKEN_TTL) {
    delete db.tokens[m[1]];
    saveDB();
    return null;
  }
  const u = db.users[t.user];
  if (!u) return null;
  return { token: m[1], name: t.user, u };
}

/* ================= HTTP-помощники ================= */
function sendJSON(res, code, obj) {
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", c => {
      size += c.length;
      if (size > 64 * 1024) {
        reject(new Error("too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8") || "{}"));
    req.on("error", reject);
  });
}

async function readJSON(req) {
  try {
    const b = JSON.parse(await readBody(req));
    return b && typeof b === "object" ? b : {};
  } catch (e) {
    return null;
  }
}

function timingSafeStr(a, b) {
  const ba = Buffer.from(String(a), "utf8");
  const bb = Buffer.from(String(b), "utf8");
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/* ================= API ================= */
async function handleAPI(req, res, pathname) {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    });
    res.end();
    return;
  }

  const route = pathname.replace(/\/+$/, "");

  /* текущий пользователь */
  if (req.method === "GET" && route === "/api/me") {
    const a = authUser(req);
    return sendJSON(res, 200, { ok: true, user: a ? publicUser(a.name, a.u) : null });
  }

  /* регистрация и вход */
  if (req.method === "POST" && (route === "/api/register" || route === "/api/login")) {
    const body = await readJSON(req);
    if (body === null) return sendJSON(res, 400, { ok: false, err: "Неверный запрос" });
    const login = String(body.login || "").trim();
    const password = String(body.password || "");

    if (route === "/api/register") {
      if (!LOGIN_RE.test(login))
        return sendJSON(res, 400, { ok: false, err: "Логин: 3–20 символов (буквы, цифры, _ и -)" });
      if (password.length < 4)
        return sendJSON(res, 400, { ok: false, err: "Пароль: минимум 4 символа" });
      if (findUser(login))
        return sendJSON(res, 409, { ok: false, err: "Такой логин уже занят" });

      const salt = crypto.randomBytes(16).toString("hex");
      const u = { passHash: scrypt(password, salt), salt, tier: "free", library: [], created: Date.now() };

      /* миграция локальных аккаунтов: переносим действующую подписку */
      const prof = body.profile && typeof body.profile === "object" ? body.profile : {};
      if (prof.tier === "vip" || prof.tier === "premium") {
        u.tier = prof.tier;
        if (Number(prof.until) > Date.now()) u.until = Number(prof.until);
      }

      db.users[login] = u;
      const token = issueToken(login);
      saveDB();
      return sendJSON(res, 200, { ok: true, token, user: publicUser(login, u) });
    }

    /* вход */
    const f = findUser(login);
    if (!f) return sendJSON(res, 404, { ok: false, err: "Аккаунт не найден" });
    if (!f.u.passHash || !f.u.salt)
      return sendJSON(res, 500, { ok: false, err: "Аккаунт повреждён" });
    if (!timingSafeStr(scrypt(password, f.u.salt), f.u.passHash))
      return sendJSON(res, 401, { ok: false, err: "Неверный пароль" });

    const token = issueToken(f.key);
    saveDB();
    return sendJSON(res, 200, { ok: true, token, user: publicUser(f.key, f.u) });
  }

  /* выход */
  if (req.method === "POST" && route === "/api/logout") {
    const a = authUser(req);
    if (a) {
      delete db.tokens[a.token];
      saveDB();
    }
    return sendJSON(res, 200, { ok: true });
  }

  /* подписка VIP/Premium на 30 дней */
  if (req.method === "POST" && route === "/api/subscribe") {
    const a = authUser(req);
    if (!a) return sendJSON(res, 401, { ok: false, err: "Войдите в аккаунт" });
    const body = await readJSON(req);
    if (body === null) return sendJSON(res, 400, { ok: false, err: "Неверный запрос" });
    const plan = body.plan;
    if (plan !== "vip" && plan !== "premium")
      return sendJSON(res, 400, { ok: false, err: "Неизвестный тариф" });
    if (!a.u.admin) {
      a.u.tier = plan;
      a.u.until = Date.now() + 30 * 24 * 3600 * 1000;
      saveDB();
    }
    return sendJSON(res, 200, { ok: true, user: publicUser(a.name, a.u) });
  }

  /* библиотека покупок */
  if (route === "/api/library") {
    const a = authUser(req);
    if (!a) return sendJSON(res, 401, { ok: false, err: "Войдите в аккаунт" });

    if (req.method === "GET") {
      return sendJSON(res, 200, { ok: true, ids: Array.isArray(a.u.library) ? a.u.library : [] });
    }
    if (req.method === "POST") {
      const body = await readJSON(req);
      if (body === null || !Array.isArray(body.ids))
        return sendJSON(res, 400, { ok: false, err: "Неверный запрос" });
      const lib = Array.isArray(a.u.library) ? a.u.library : [];
      for (const id of body.ids.slice(0, 200)) {
        const s = String(id);
        if (/^[A-Za-z0-9_-]{1,64}$/.test(s) && !lib.includes(s)) lib.push(s);
      }
      a.u.library = lib.slice(0, 500);
      saveDB();
      return sendJSON(res, 200, { ok: true, ids: a.u.library });
    }
  }

  return sendJSON(res, 404, { ok: false, err: "Не найдено" });
}

/* ================= статика сайта ================= */
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
  ".map": "application/json",
};

function notFound(res, head) {
  const f = path.join(ROOT, "404.html");
  res.writeHead(404, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
  if (head || !fs.existsSync(f)) return res.end();
  fs.createReadStream(f).pipe(res);
}

function serveFile(res, full, head) {
  let st;
  try {
    st = fs.statSync(full);
  } catch (e) {
    return notFound(res, head);
  }
  const ext = path.extname(full).toLowerCase();
  const type = MIME[ext] || "application/octet-stream";
  res.writeHead(200, {
    "Content-Type": type,
    "Content-Length": st.size,
    "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=300",
  });
  if (head) return res.end();
  fs.createReadStream(full).pipe(res);
}

function serveStatic(req, res, pathname) {
  const head = req.method === "HEAD";
  let p = pathname;
  if (p.endsWith("/")) p += "index.html";

  let full;
  try {
    full = path.normalize(path.join(ROOT, decodeURIComponent(p)));
  } catch (e) {
    return notFound(res, head);
  }
  if (full !== ROOT && !full.startsWith(ROOT + path.sep)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }

  /* не отдаём служебное: .git, данные базы */
  const rel = path.relative(ROOT, full);
  if (rel === ".git" || rel.startsWith(".git" + path.sep) || rel.startsWith("server" + path.sep + "data")) {
    return notFound(res, head);
  }

  let st;
  try {
    st = fs.statSync(full);
  } catch (e) {
    return notFound(res, head);
  }
  if (st.isDirectory()) return serveFile(res, path.join(full, "index.html"), head);
  serveFile(res, full, head);
}

/* ================= сервер ================= */
const server = http.createServer(async (req, res) => {
  let pathname = "/";
  try {
    pathname = new URL(req.url, "http://localhost").pathname;
  } catch (e) {}

  if (pathname === "/api" || pathname.startsWith("/api/")) {
    try {
      await handleAPI(req, res, pathname);
    } catch (e) {
      console.error("[api]", e);
      if (!res.headersSent) sendJSON(res, 500, { ok: false, err: "Ошибка сервера" });
    }
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" });
    return res.end();
  }
  serveStatic(req, res, pathname);
});

loadDB();
server.listen(PORT, HOST, () => {
  const shown = HOST === "0.0.0.0" ? "localhost" : HOST;
  console.log("▶ Alex Play сервер запущен:  http://" + shown + ":" + PORT);
  console.log("  Аккаунты и подписки хранятся в  server/data/db.json");
  console.log("  Главный аккаунт: ALEX / 6767");
});
