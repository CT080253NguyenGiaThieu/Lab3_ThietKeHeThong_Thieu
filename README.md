# Lab 3 - Hệ thống IoT Server Độc lập (Smart Farm & LED Ads)

Hệ thống IoT cho Lab 3 môn **Thiết kế Hệ thống Nhúng (HVKTMM)** — xây dựng **Application Server riêng** bằng Node.js (Express + SQLite + WebSocket + JWT + Device API Key), **loại bỏ hoàn toàn sự phụ thuộc vào Public MQTT Broker (`broker.hivemq.com`)**.

## Kiến trúc hệ thống

```
ESP32 (Wokwi) ──[HTTPS POST + X-Device-Key]──► Cloudflare Tunnel ──► Node.js Server (Local) ──[WebSocket + REST]──► Web Dashboard
                                                                              │
                                                                              ▼
                                                                       SQLite (lab3.db)
                                                            (Users, History, Alerts, LED, Audit Log)
```

## Điểm nổi bật phần Server
- **Giao tiếp trực tiếp ESP32 ↔ Server (HTTP/HTTPS REST)** kèm xác thực thiết bị bằng header `X-Device-Key`.
- **Cơ sở dữ liệu SQLite (`lab3.db`)**: lưu tài khoản, lịch sử cảm biến (tối đa 2.000 mẫu), cảnh báo, trạng thái biển LED và nhật ký thao tác (Audit Log).
- **WebSocket Realtime (`/ws`)**: đẩy dữ liệu cảm biến và trạng thái biển LED tức thì xuống trình duyệt.
- **Bảo mật 2 lớp**: JWT + phân quyền RBAC cho người dùng (Admin/User) và `Device API Key` cho thiết bị ESP32.
- **Giám sát kết nối (Heartbeat)**: tự động nhận biết trạng thái `Online / Offline` của từng ESP32.
- **Xuất báo cáo CSV** (`/api/farm/history.csv`) mở trực tiếp bằng Excel.

## Cấu trúc dự án

```
├── server.js          # Express + WebSocket + Device/Web REST API
├── db.js              # Tầng cơ sở dữ liệu SQLite (node:sqlite)
├── public/            # Giao diện Web (index.html, farm.html, led.html, styles.css)
├── Lab3.1/            # Firmware & sơ đồ Wokwi Bài 3.1 (Smart Farm)
├── Lab3.2/            # Firmware & sơ đồ Wokwi Bài 3.2 (LED Quảng cáo)
├── start_tunnel.bat   # Khởi chạy nhanh Server + Cloudflare Tunnel trên Windows
└── package.json
```

## Hướng dẫn chạy & Demo

### 1. Cài đặt (chỉ cần chạy lần đầu)
```bash
npm install
```

### 2. Chạy Server + Cloudflare Tunnel
- **Cách nhanh (Windows):** nháy đúp vào file `start_tunnel.bat`.
- **Hoặc chạy bằng lệnh (2 terminal):**
  ```bash
  npm start
  npm run tunnel
  ```

### 3. Kết nối Wokwi
1. Copy đường link `https://xxxx.trycloudflare.com` hiện trên cửa sổ Cloudflare Tunnel.
2. Dán vào biến `SERVER_URL` ở đầu `Lab3.1/sketch.ino` và `Lab3.2/sketch.ino` trên Wokwi rồi bấm **Start**.
3. Mở trình duyệt truy cập `http://localhost:3000/` (hoặc link `https://xxxx.trycloudflare.com` từ điện thoại/máy khác).

### Tài khoản mặc định (Bài 3.2)
- `admin` / `admin123` — Toàn quyền (`LED_01`, `LED_02`, quản lý User)
- `user1` / `123456` — Chỉ điều khiển `LED_01`
- `user2` / `123456` — Chỉ điều khiển `LED_02`
