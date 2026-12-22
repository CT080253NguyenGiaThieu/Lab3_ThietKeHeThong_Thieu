const express = require("express");
const http = require("http");
const { WebSocketServer } = require("ws");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const path = require("path");
const db = require("./db");

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });

const PORT = Number(process.env.PORT) || 3000;
const JWT_SECRET = process.env.JWT_SECRET || "hvktmm_lab3_secret_key_2026";
const DEVICE_API_KEY = process.env.DEVICE_API_KEY || "hvktmm_lab3_device_key_2026";
const DEVICE_TIMEOUT_MS = 25000;

app.use(express.json({ limit: "256kb" }));
app.use(express.static(path.join(__dirname, "public")));

// ==================== TRẠNG THÁI REALTIME TRONG RAM ====================
let farmLatest = null;
let lastHistorySave = 0;
let lastAlertSig = "";
let lastAlertAt = 0;
let farmPendingCmds = [];
let farmPendingOptimistic = null;

let ledRevision = 1;

const deviceStatus = {
  farm: { lastSeen: 0, ip: null },
  led: { lastSeen: 0, ip: null },
};

function isDeviceOnline(key) {
  return Date.now() - deviceStatus[key].lastSeen < DEVICE_TIMEOUT_MS;
}

// ==================== WEBSOCKET BROADCAST ====================
function broadcast(type, payload) {
  const msg = JSON.stringify({ type, payload, ts: Date.now() });
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(msg);
    }
  }
}

wss.on("connection", (ws) => {
  ws.send(
    JSON.stringify({
      type: "hello",
      payload: {
        serverOnline: true,
        farmOnline: isDeviceOnline("farm"),
        ledOnline: isDeviceOnline("led"),
      },
    })
  );
});

// ==================== MIDDLEWARE XÁC THỰC ====================
function authRequired(req, res, next) {
  const token = (req.headers.authorization || "").replace("Bearer ", "");
  if (!token) return res.status(401).json({ error: "Chưa đăng nhập" });
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const user = db.getUser(decoded.username);
    if (!user) return res.status(401).json({ error: "Tài khoản không tồn tại" });
    req.user = user;
    next();
  } catch {
    res.status(401).json({ error: "Token không hợp lệ hoặc đã hết hạn" });
  }
}

function optionalUser(req) {
  const token = (req.headers.authorization || "").replace("Bearer ", "");
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    return db.getUser(decoded.username);
  } catch {
    return null;
  }
}

function adminOnly(req, res, next) {
  if (req.user.role !== "admin") {
    return res.status(403).json({ error: "Chỉ Admin mới có quyền này" });
  }
  next();
}

function deviceAuthRequired(req, res, next) {
  const key = req.headers["x-device-key"] || req.query.key || "";
  if (key !== DEVICE_API_KEY) {
    return res.status(401).json({ error: "Sai Device API Key" });
  }
  next();
}

// ==================== HEALTH & SYSTEM INFO ====================
app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    architecture: "Direct HTTP/HTTPS + WebSocket + SQLite (No Public MQTT Broker)",
    uptimeSec: Math.round(process.uptime()),
    devices: {
      farm: { online: isDeviceOnline("farm"), lastSeen: deviceStatus.farm.lastSeen },
      led: { online: isDeviceOnline("led"), lastSeen: deviceStatus.led.lastSeen },
    },
    db: db.getStats(),
  });
});

// ==================== API ĐĂNG NHẬP & NGƯỜI DÙNG ====================
app.post("/api/auth/login", (req, res) => {
  const { username, password } = req.body || {};
  const user = db.getUser((username || "").trim());
  if (!user || !bcrypt.compareSync(password || "", user.passHash)) {
    return res.status(401).json({ error: "Sai tên đăng nhập hoặc mật khẩu" });
  }
  const token = jwt.sign(
    { username: user.username, role: user.role },
    JWT_SECRET,
    { expiresIn: "12h" }
  );
  db.addAuditLog(user.username, "auth", "LOGIN", `Đăng nhập thành công (${user.role})`);
  res.json({
    token,
    user: { username: user.username, role: user.role, boards: user.boards },
  });
});

app.get("/api/users", authRequired, adminOnly, (req, res) => {
  res.json(db.listUsers());
});

app.post("/api/users", authRequired, adminOnly, (req, res) => {
  const { username, password, boards } = req.body || {};
  const cleanName = (username || "").trim();
  if (!cleanName || !password) {
    return res.status(400).json({ error: "Thiếu username hoặc mật khẩu" });
  }
  if (db.getUser(cleanName)) {
    return res.status(409).json({ error: "Username đã tồn tại" });
  }
  const boardList = Array.isArray(boards) ? boards : [];
  db.createUser(cleanName, password, boardList);
  db.addAuditLog(req.user.username, "led", "CREATE_USER", `Tạo user ${cleanName} (${boardList.join(", ") || "không có biển"})`);
  res.json({ ok: true });
});

app.delete("/api/users/:username", authRequired, adminOnly, (req, res) => {
  const target = req.params.username;
  if (target === "admin") {
    return res.status(400).json({ error: "Không thể xóa admin" });
  }
  db.deleteUser(target);
  db.addAuditLog(req.user.username, "led", "DELETE_USER", `Đã xóa user ${target}`);
  res.json({ ok: true });
});

// ==================== API AUDIT LOGS ====================
app.get("/api/logs", (req, res) => {
  const mod = req.query.module ? String(req.query.module) : null;
  const limit = Number(req.query.limit) || 25;
  res.json(db.getAuditLogs(mod, limit));
});

// ==================== DEVICE SYNC API (ESP32 -> SERVER) ====================
app.post("/api/device/farm/sync", deviceAuthRequired, (req, res) => {
  const data = req.body || {};
  const wasOnline = isDeviceOnline("farm");
  deviceStatus.farm.lastSeen = Date.now();
  deviceStatus.farm.ip = req.ip;
  if (!wasOnline) {
    console.log(`[${db.nowViTime()}] [FARM] ESP32 Smart Farm da ket noi!`);
  }

  let merged = {
    temp: Number(data.temp ?? 0),
    hum: Number(data.hum ?? 0),
    soil: Number(data.soil ?? 0),
    lux: Number(data.lux ?? 0),
    water: Number(data.water ?? 0),
    autoMode: !!data.autoMode,
    soilMin: Number(data.soilMin ?? 35),
    tempMax: Number(data.tempMax ?? 34),
    dev: {
      pump: !!(data.dev && data.dev.pump),
      mist: !!(data.dev && data.dev.mist),
      fan: !!(data.dev && data.dev.fan),
      light: !!(data.dev && data.dev.light),
    },
    updatedAt: db.nowViTime(),
  };

  // Tránh giật UI khi lệnh mới gửi đang trên đường xuống ESP32
  if (farmPendingOptimistic && Date.now() < farmPendingOptimistic.until) {
    const b = farmPendingOptimistic.body || {};
    let synced = false;
    if (typeof b.dev === "string") {
      const expected = b.dev === "pump" && b.state && merged.water < 10 ? false : !!b.state;
      synced = merged.autoMode === false && !!merged.dev[b.dev] === expected;
      if (!synced) {
        merged.autoMode = false;
        merged.dev[b.dev] = expected;
      }
    } else if (typeof b.autoMode === "boolean") {
      synced = merged.autoMode === b.autoMode;
      if (!synced) merged.autoMode = b.autoMode;
    } else if (b.cfg && typeof b.cfg === "object") {
      const sOk = b.cfg.soilMin === undefined || Number(merged.soilMin) === Number(b.cfg.soilMin);
      const tOk = b.cfg.tempMax === undefined || Number(merged.tempMax) === Number(b.cfg.tempMax);
      synced = sOk && tOk;
      if (!synced) {
        if (b.cfg.soilMin !== undefined) merged.soilMin = Number(b.cfg.soilMin);
        if (b.cfg.tempMax !== undefined) merged.tempMax = Number(b.cfg.tempMax);
      }
    }
    if (synced) farmPendingOptimistic = null;
  } else {
    farmPendingOptimistic = null;
  }

  farmLatest = merged;

  // Lưu lịch sử cảm biến vào SQLite mỗi 10 giây
  if (Date.now() - lastHistorySave >= 10000) {
    lastHistorySave = Date.now();
    db.addFarmHistory(merged);
  }

  // Lưu cảnh báo nếu ESP32 gửi kèm
  if (data.alert && data.alert.msg) {
    const sig = `${data.alert.level || "warning"}:${data.alert.msg}`;
    if (sig !== lastAlertSig || Date.now() - lastAlertAt >= 5000) {
      lastAlertSig = sig;
      lastAlertAt = Date.now();
      db.addFarmAlert(data.alert.level || "warning", data.alert.msg);
    }
  }

  // Trả về các lệnh đang chờ để ESP32 thực thi ngay
  const commands = farmPendingCmds;
  farmPendingCmds = [];

  broadcast("farm:update", {
    deviceOnline: true,
    latest: farmLatest,
    alerts: db.getFarmAlerts(15),
  });

  res.json({ ok: true, commands });
});

app.post("/api/device/led/sync", deviceAuthRequired, (req, res) => {
  const wasOnline = isDeviceOnline("led");
  deviceStatus.led.lastSeen = Date.now();
  deviceStatus.led.ip = req.ip;
  if (!wasOnline) {
    console.log(`[${db.nowViTime()}] [LED] ESP32 LED Ads da ket noi!`);
  }

  const clientRev = Number((req.body && req.body.rev) || 0);
  const boards = db.getLedBoardsMap();

  if (clientRev !== ledRevision) {
    return res.json({
      ok: true,
      changed: true,
      rev: ledRevision,
      boards,
    });
  }

  res.json({ ok: true, changed: false, rev: ledRevision });
});

// ==================== WEB API: NÔNG TRẠI THÔNG MINH (BÀI 3.1) ====================
app.get("/api/farm/status", (req, res) => {
  res.json({
    serverOnline: true,
    deviceOnline: isDeviceOnline("farm"),
    lastSeen: deviceStatus.farm.lastSeen,
    latest: farmLatest,
    alerts: db.getFarmAlerts(20),
    logs: db.getAuditLogs("farm", 15),
  });
});

app.get("/api/farm/history", (req, res) => {
  const limit = Number(req.query.limit) || 100;
  res.json(db.getFarmHistory(limit));
});

app.get("/api/farm/history.csv", (req, res) => {
  const rows = db.getFarmHistory(2000);
  const header = "ID,Time,ISO_Timestamp,Temp_C,Humidity_Pct,Soil_Pct,Lux,Water_Pct\n";
  const body = rows
    .map((r) => `${r.id},"${r.time}","${r.createdAt}",${r.temp},${r.hum},${r.soil},${r.lux},${r.water}`)
    .join("\n");
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="smartfarm_history.csv"');
  res.send("\uFEFF" + header + body);
});

app.post("/api/farm/cmd", (req, res) => {
  const body = req.body || {};
  const user = optionalUser(req);
  const actor = user ? user.username : "operator";

  let detail = JSON.stringify(body);
  if (typeof body.dev === "string") {
    detail = `${body.state ? "Bật" : "Tắt"} thiết bị ${body.dev.toUpperCase()}`;
  } else if (typeof body.autoMode === "boolean") {
    detail = `Chuyển chế độ ${body.autoMode ? "AUTO" : "MANUAL"}`;
  } else if (body.cfg && typeof body.cfg === "object") {
    detail = `Cập nhật ngưỡng: Ẩm đất < ${body.cfg.soilMin}%, Nhiệt > ${body.cfg.tempMax}°C`;
  }

  if (farmLatest) {
    if (typeof body.dev === "string") {
      const allowOn = !(body.dev === "pump" && body.state && Number(farmLatest.water) < 10);
      farmLatest.autoMode = false;
      farmLatest.dev = { ...(farmLatest.dev || {}), [body.dev]: allowOn ? !!body.state : false };
    } else if (typeof body.autoMode === "boolean") {
      farmLatest.autoMode = body.autoMode;
    } else if (body.cfg && typeof body.cfg === "object") {
      if (Number.isFinite(Number(body.cfg.soilMin))) farmLatest.soilMin = Number(body.cfg.soilMin);
      if (Number.isFinite(Number(body.cfg.tempMax))) farmLatest.tempMax = Number(body.cfg.tempMax);
    }
    farmPendingOptimistic = { until: Date.now() + 4000, body };
  }

  farmPendingCmds.push(body);
  if (farmPendingCmds.length > 20) farmPendingCmds.shift();

  db.addAuditLog(actor, "farm", "CMD", detail);
  broadcast("farm:update", {
    deviceOnline: isDeviceOnline("farm"),
    latest: farmLatest,
    alerts: db.getFarmAlerts(15),
  });

  res.json({ ok: true, queued: farmPendingCmds.length });
});

// ==================== WEB API: ĐÈN LED QUẢNG CÁO (BÀI 3.2) ====================
app.get("/api/led/boards", authRequired, (req, res) => {
  const allBoards = db.getLedBoardsMap();
  const allowed = {};
  for (const id of req.user.boards) {
    if (allBoards[id]) allowed[id] = allBoards[id];
  }
  res.json({
    serverOnline: true,
    deviceOnline: isDeviceOnline("led"),
    lastSeen: deviceStatus.led.lastSeen,
    rev: ledRevision,
    boards: allowed,
    logs: db.getAuditLogs("led", 15),
  });
});

app.post("/api/led/cmd", authRequired, (req, res) => {
  const { boardId, text, effect, brightness, speed, power } = req.body || {};
  if (!req.user.boards.includes(boardId)) {
    return res.status(403).json({ error: `Bạn không có quyền điều khiển biển ${boardId}` });
  }

  const updated = db.updateLedBoard(boardId, { text, effect, brightness, speed, power });
  if (!updated) {
    return res.status(404).json({ error: `Không tìm thấy biển ${boardId}` });
  }

  ledRevision += 1;
  const actionSummary =
    typeof text === "string"
      ? `${boardId}: "${updated.text}" (${updated.effect}, BR:${updated.brightness}, ${updated.speed}ms)`
      : `${boardId}: ${updated.power ? "BẬT nguồn" : "TẮT nguồn"}`;
  db.addAuditLog(req.user.username, "led", "UPDATE_BOARD", actionSummary);

  broadcast("led:update", {
    deviceOnline: isDeviceOnline("led"),
    rev: ledRevision,
    boardId,
  });

  res.json({ ok: true, rev: ledRevision, board: updated });
});

// ==================== KHỞI CHẠY SERVER ====================
server.listen(PORT, "0.0.0.0", () => {
  console.log(`========================================================`);
  console.log(`HVKTMM Lab 3 IoT Server (HTTP/HTTPS + WebSocket + SQLite)`);
  console.log(`  - Dashboard:   http://localhost:${PORT}/`);
  console.log(`  - Bài 3.1:     http://localhost:${PORT}/farm.html`);
  console.log(`  - Bài 3.2:     http://localhost:${PORT}/led.html`);
  console.log(`  - Health API:  http://localhost:${PORT}/api/health`);
  console.log(`  - SQLite DB:   ${db.DB_PATH}`);
  console.log(`========================================================`);
});
