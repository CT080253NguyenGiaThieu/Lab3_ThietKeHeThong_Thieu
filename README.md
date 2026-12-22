# Lab 3 - Hệ thống IoT Server Độc lập (Smart Farm & LED Ads)

Hệ thống IoT cho Lab 3 môn **Thiết kế Hệ thống Nhúng (HVKTMM)** — triển khai **Application Server riêng** (Express + SQLite + WebSocket + JWT + Device API Key), **loại bỏ hoàn toàn sự phụ thuộc vào Public MQTT Broker (`broker.hivemq.com`)**.

## Kiến trúc hệ thống

```
ESP32 (Wokwi) ──[HTTPS POST + X-Device-Key]──► Node.js Server (Render) ──[WebSocket + REST]──► Web Dashboard
                                                        │
                                                        ▼
                                                 SQLite (lab3.db)
                                      (Users, History, Alerts, LED, Audit Log)
```

## Tính năng nổi bật phía Server
- **Giao tiếp trực tiếp ESP32 ↔ Server (HTTP/HTTPS REST)** có xác thực thiết bị bằng `X-Device-Key`.
- **Cơ sở dữ liệu SQLite (`lab3.db`)**: lưu tài khoản, lịch sử cảm biến (tối đa 2.000 mẫu), cảnh báo, trạng thái biển LED và nhật ký thao tác (Audit Log).
- **Realtime WebSocket (`/ws`)**: đẩy dữ liệu cảm biến và trạng thái biển LED tức thì xuống Web Dashboard.
- **Bảo mật 2 lớp**: JWT + RBAC phân quyền người dùng (Admin/User) và `Device API Key` cho ESP32.
- **Theo dõi trạng thái thiết bị Online/Offline** theo cơ chế heartbeat.
- **Xuất báo cáo CSV** (`/api/farm/history.csv`) mở trực tiếp bằng Excel.

## Chạy cục bộ (Local)

```bash
cd Lab3_Final
npm install
npm start
```

Mở trình duyệt:
- Tổng quan: `http://localhost:3000/`
- Bài 3.1 (Smart Farm): `http://localhost:3000/farm.html`
- Bài 3.2 (LED Ads): `http://localhost:3000/led.html`
- Health Check: `http://localhost:3000/api/health`

Tài khoản mặc định:
- `admin` / `admin123` (Toàn quyền: `LED_01`, `LED_02`, quản lý User)
- `user1` / `123456` (Chỉ `LED_01`)
- `user2` / `123456` (Chỉ `LED_02`)

## Triển khai miễn phí lên Render.com
1. Vào [https://render.com](https://render.com) → Đăng nhập bằng GitHub.
2. Chọn **New +** → **Blueprint** (hoặc **Web Service**) → chọn repository `Lab3_ThietKeHeThong_Thieu`.
3. Render sẽ tự đọc file `render.yaml` (`Root Directory: Lab3_Final`, `Build: npm install`, `Start: npm start`).
4. Sau khi deploy xong, copy đường link `https://<ten-app>.onrender.com` dán vào biến `SERVER_URL` trong:
   - `Lab3_Final/Lab3.1/sketch.ino`
   - `Lab3_Final/Lab3.2/sketch.ino`
5. Chạy mô phỏng trên Wokwi và mở link Render trên trình duyệt để giám sát & điều khiển.
