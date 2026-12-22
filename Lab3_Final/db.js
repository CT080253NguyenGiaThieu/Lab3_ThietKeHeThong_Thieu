const path = require("path");
const bcrypt = require("bcryptjs");
const { DatabaseSync } = require("node:sqlite");

const DB_PATH = process.env.DB_PATH || path.join(__dirname, "lab3.db");
const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    username TEXT PRIMARY KEY,
    pass_hash TEXT NOT NULL,
    role TEXT NOT NULL,
    boards_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS farm_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    time_label TEXT NOT NULL,
    created_at TEXT NOT NULL,
    temp REAL NOT NULL,
    hum REAL NOT NULL,
    soil REAL NOT NULL,
    lux REAL NOT NULL DEFAULT 0,
    water REAL NOT NULL
  );

  CREATE TABLE IF NOT EXISTS farm_alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    time_label TEXT NOT NULL,
    created_at TEXT NOT NULL,
    level TEXT NOT NULL,
    msg TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS led_boards (
    board_id TEXT PRIMARY KEY,
    power INTEGER NOT NULL,
    brightness INTEGER NOT NULL,
    speed INTEGER NOT NULL,
    effect TEXT NOT NULL,
    text TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    time_label TEXT NOT NULL,
    created_at TEXT NOT NULL,
    actor TEXT NOT NULL,
    module TEXT NOT NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL
  );
`);

function nowIso() {
  return new Date().toISOString();
}

function nowViTime() {
  return new Date().toLocaleTimeString("vi-VN", {
    hour12: false,
    timeZone: "Asia/Ho_Chi_Minh",
  });
}

// Seed default users if empty
const userCount = db.prepare("SELECT COUNT(*) AS c FROM users").get().c;
if (userCount === 0) {
  const insertUser = db.prepare(
    "INSERT INTO users (username, pass_hash, role, boards_json, created_at) VALUES (?, ?, ?, ?, ?)"
  );
  const now = nowIso();
  insertUser.run("admin", bcrypt.hashSync("admin123", 10), "admin", JSON.stringify(["LED_01", "LED_02"]), now);
  insertUser.run("user1", bcrypt.hashSync("123456", 10), "user", JSON.stringify(["LED_01"]), now);
  insertUser.run("user2", bcrypt.hashSync("123456", 10), "user", JSON.stringify(["LED_02"]), now);
}

// Seed default LED boards if empty
const boardCount = db.prepare("SELECT COUNT(*) AS c FROM led_boards").get().c;
if (boardCount === 0) {
  const insertBoard = db.prepare(
    "INSERT INTO led_boards (board_id, power, brightness, speed, effect, text, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  );
  const now = nowIso();
  insertBoard.run("LED_01", 1, 5, 60, "SCROLL", "KHUYEN MAI 50% - BIEN 01", now);
  insertBoard.run("LED_02", 1, 5, 60, "SCROLL", "CHAO MUNG QUY KHACH - BIEN 02", now);
}

// ==================== USERS ====================
function getUser(username) {
  const row = db.prepare("SELECT * FROM users WHERE username = ?").get(username);
  if (!row) return null;
  return {
    username: row.username,
    passHash: row.pass_hash,
    role: row.role,
    boards: JSON.parse(row.boards_json || "[]"),
    createdAt: row.created_at,
  };
}

function listUsers() {
  return db
    .prepare("SELECT username, role, boards_json, created_at FROM users ORDER BY role ASC, username ASC")
    .all()
    .map((r) => ({
      username: r.username,
      role: r.role,
      boards: JSON.parse(r.boards_json || "[]"),
      createdAt: r.created_at,
    }));
}

function createUser(username, password, boards) {
  db.prepare(
    "INSERT INTO users (username, pass_hash, role, boards_json, created_at) VALUES (?, ?, 'user', ?, ?)"
  ).run(username, bcrypt.hashSync(password, 10), JSON.stringify(boards), nowIso());
}

function deleteUser(username) {
  db.prepare("DELETE FROM users WHERE username = ?").run(username);
}

// ==================== FARM HISTORY & ALERTS ====================
function addFarmHistory({ temp, hum, soil, lux, water }) {
  db.prepare(
    "INSERT INTO farm_history (time_label, created_at, temp, hum, soil, lux, water) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(
    nowViTime(),
    nowIso(),
    Number(temp || 0),
    Number(hum || 0),
    Number(soil || 0),
    Number(lux || 0),
    Number(water || 0)
  );
  // Keep latest 2000 rows to bound disk size
  db.prepare(
    "DELETE FROM farm_history WHERE id NOT IN (SELECT id FROM farm_history ORDER BY id DESC LIMIT 2000)"
  ).run();
}

function getFarmHistory(limit = 100) {
  const safeLimit = Math.max(1, Math.min(2000, Number(limit) || 100));
  return db
    .prepare(
      "SELECT id, time_label AS time, created_at AS createdAt, temp, hum, soil, lux, water FROM farm_history ORDER BY id DESC LIMIT ?"
    )
    .all(safeLimit)
    .reverse();
}

function addFarmAlert(level, msg) {
  db.prepare(
    "INSERT INTO farm_alerts (time_label, created_at, level, msg) VALUES (?, ?, ?, ?)"
  ).run(nowViTime(), nowIso(), String(level || "warning"), String(msg || ""));
  db.prepare(
    "DELETE FROM farm_alerts WHERE id NOT IN (SELECT id FROM farm_alerts ORDER BY id DESC LIMIT 200)"
  ).run();
}

function getFarmAlerts(limit = 20) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 20));
  return db
    .prepare(
      "SELECT id, time_label AS time, created_at AS createdAt, level, msg FROM farm_alerts ORDER BY id DESC LIMIT ?"
    )
    .all(safeLimit);
}

// ==================== LED BOARDS ====================
function getLedBoardsMap() {
  const rows = db.prepare("SELECT * FROM led_boards ORDER BY board_id ASC").all();
  const map = {};
  for (const r of rows) {
    map[r.board_id] = {
      power: !!r.power,
      brightness: Number(r.brightness),
      speed: Number(r.speed),
      effect: r.effect,
      text: r.text,
      updatedAt: r.updated_at,
    };
  }
  return map;
}

function updateLedBoard(boardId, patch) {
  const cur = getLedBoardsMap()[boardId];
  if (!cur) return null;
  const next = {
    power: typeof patch.power === "boolean" ? patch.power : cur.power,
    brightness: Number.isFinite(Number(patch.brightness))
      ? Math.max(0, Math.min(15, Math.round(Number(patch.brightness))))
      : cur.brightness,
    speed: Number.isFinite(Number(patch.speed))
      ? Math.max(20, Math.min(200, Math.round(Number(patch.speed))))
      : cur.speed,
    effect: typeof patch.effect === "string" && patch.effect ? patch.effect : cur.effect,
    text: typeof patch.text === "string" ? patch.text.slice(0, 120) : cur.text,
  };
  db.prepare(
    "UPDATE led_boards SET power = ?, brightness = ?, speed = ?, effect = ?, text = ?, updated_at = ? WHERE board_id = ?"
  ).run(next.power ? 1 : 0, next.brightness, next.speed, next.effect, next.text, nowIso(), boardId);
  return { ...next, updatedAt: nowIso() };
}

// ==================== AUDIT LOGS ====================
function addAuditLog(actor, moduleName, action, detail) {
  db.prepare(
    "INSERT INTO audit_logs (time_label, created_at, actor, module, action, detail) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(nowViTime(), nowIso(), String(actor || "system"), String(moduleName), String(action), String(detail));
  db.prepare(
    "DELETE FROM audit_logs WHERE id NOT IN (SELECT id FROM audit_logs ORDER BY id DESC LIMIT 500)"
  ).run();
}

function getAuditLogs(moduleName, limit = 30) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 30));
  if (moduleName) {
    return db
      .prepare(
        "SELECT id, time_label AS time, created_at AS createdAt, actor, module, action, detail FROM audit_logs WHERE module = ? ORDER BY id DESC LIMIT ?"
      )
      .all(moduleName, safeLimit);
  }
  return db
    .prepare(
      "SELECT id, time_label AS time, created_at AS createdAt, actor, module, action, detail FROM audit_logs ORDER BY id DESC LIMIT ?"
    )
    .all(safeLimit);
}

function getStats() {
  return {
    users: db.prepare("SELECT COUNT(*) AS c FROM users").get().c,
    farmHistory: db.prepare("SELECT COUNT(*) AS c FROM farm_history").get().c,
    farmAlerts: db.prepare("SELECT COUNT(*) AS c FROM farm_alerts").get().c,
    auditLogs: db.prepare("SELECT COUNT(*) AS c FROM audit_logs").get().c,
  };
}

module.exports = {
  DB_PATH,
  nowViTime,
  getUser,
  listUsers,
  createUser,
  deleteUser,
  addFarmHistory,
  getFarmHistory,
  addFarmAlert,
  getFarmAlerts,
  getLedBoardsMap,
  updateLedBoard,
  addAuditLog,
  getAuditLogs,
  getStats,
};
