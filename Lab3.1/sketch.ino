#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <DHTesp.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>

const char* WIFI_SSID = "Wokwi-GUEST";
const char* WIFI_PASS = "";

// Dán link HTTPS của Cloudflare Tunnel (từ start_tunnel.bat), KHÔNG có dấu / ở cuối
const char* SERVER_URL     = "https://catherine-trails-header-dvd.trycloudflare.com";
const char* DEVICE_API_KEY = "hvktmm_lab3_device_key_2026";

#define PIN_DHT   15
#define PIN_SOIL  34
#define PIN_LDR   32
#define PIN_TRIG   5
#define PIN_ECHO  18
#define PIN_BZ    14

#define RL_PUMP   23
#define RL_MIST   19
#define RL_FAN    26
#define RL_LIGHT  25

WiFiClientSecure secureClient;
WiFiClient plainClient;
DHTesp dht;
LiquidCrystal_I2C lcd(0x27, 20, 4);

struct Device { const char* key; uint8_t pin; bool on; };
Device devs[] = {
  {"pump",  RL_PUMP,  false},
  {"mist",  RL_MIST,  false},
  {"fan",   RL_FAN,   false},
  {"light", RL_LIGHT, false}
};
enum { D_PUMP, D_MIST, D_FAN, D_LIGHT };

bool autoMode = true;
float soilMin = 35.0, soilMax = 75.0; // Ngưỡng tưới tự động (%)
float tempMax = 34.0, luxMin  = 250.0;
const float TANK_H = 150.0;           // Chiều cao bồn nước (cm)

float temp = 0, hum = 0, soil = 0, lux = 0, waterLvl = 100;
uint32_t tSensor = 0, tDht = 0, tSync = 0, tLcd = 0, tWifi = 0, tAlert = 0;
String lastLcd[4] = {"", "", "", ""};

bool hasPendingAlert = false;
String pendingAlertLevel = "";
String pendingAlertMsg = "";

void setDev(int i, bool on) {
  if (devs[i].on == on) return;
  devs[i].on = on;
  digitalWrite(devs[i].pin, on ? HIGH : LOW);
}

void queueAlert(const char* level, const String& msg) {
  if (millis() - tAlert < 5000) return;
  tAlert = millis();
  hasPendingAlert = true;
  pendingAlertLevel = level;
  pendingAlertMsg = msg;
}

float readLux() {
  int a = analogRead(PIN_LDR);
  float v = a / 4095.0 * 3.3;
  if (v >= 3.29) return 0;
  float r = 2000.0 * v / (1.0 - v / 3.3);
  return r <= 0 ? 100000 : pow(50.0 * 1e3 * pow(10, 0.7) / r, 1.0 / 0.7);
}

float readWaterLevel() {
  digitalWrite(PIN_TRIG, LOW); delayMicroseconds(2);
  digitalWrite(PIN_TRIG, HIGH); delayMicroseconds(10);
  digitalWrite(PIN_TRIG, LOW);
  unsigned long us = pulseIn(PIN_ECHO, HIGH, 30000);
  if (us == 0) return waterLvl;
  float dist = us / 58.0;
  return constrain((TANK_H - dist) / TANK_H * 100.0, 0, 100);
}

void readSensors() {
  if (millis() - tDht >= 2000 || tDht == 0) {
    tDht = millis();
    TempAndHumidity th = dht.getTempAndHumidity();
    if (dht.getStatus() == 0) { temp = th.temperature; hum = th.humidity; }
  }
  soil = analogRead(PIN_SOIL) / 4095.0 * 100.0;
  lux = readLux();
  waterLvl = readWaterLevel();
}

void autoLogic() {
  if (waterLvl < 10.0) {
    if (devs[D_PUMP].on) setDev(D_PUMP, false);
    tone(PIN_BZ, 1800, 150);
    queueAlert("danger", "Bồn nước cạn (<10%)! Đã ngắt bơm bảo vệ.");
  }
  if (!autoMode) return;

  if (soil < soilMin && waterLvl >= 15.0) setDev(D_PUMP, true);
  else if (soil > soilMax) setDev(D_PUMP, false);

  setDev(D_FAN, temp >= tempMax);
  setDev(D_MIST, temp >= tempMax + 2.0 || hum < 45.0);
  setDev(D_LIGHT, lux < luxMin);
}

void updateLcd() {
  auto line = [&](int r, String s) {
    while (s.length() < 20) s += ' ';
    s = s.substring(0, 20);
    if (lastLcd[r] == s) return;
    lastLcd[r] = s;
    lcd.setCursor(0, r); lcd.print(s);
  };
  line(0, String("SMART FARM ") + (autoMode ? "[AUTO]" : "[MAN] "));
  line(1, "T:" + String(temp, 1) + "C H:" + String(hum, 0) + "% D:" + String(soil, 0) + "%");
  line(2, "Lux:" + String((int)lux) + " Nuoc:" + String(waterLvl, 0) + "%");
  line(3, String("B:") + devs[D_PUMP].on + " S:" + devs[D_MIST].on +
          " Q:" + devs[D_FAN].on + " L:" + devs[D_LIGHT].on);
}

void applyCommand(JsonObject d) {
  if (d["dev"].is<const char*>()) {
    autoMode = false;
    const char* key = d["dev"];
    bool st = d["state"] | false;
    for (int i = 0; i < 4; i++) {
      if (strcmp(key, devs[i].key) == 0) {
        if (i == D_PUMP && st && waterLvl < 10.0) {
          queueAlert("warning", "Không thể bật bơm vì bồn cạn nước!");
        } else {
          setDev(i, st);
        }
      }
    }
  } else if (d["autoMode"].is<bool>()) {
    autoMode = d["autoMode"];
    if (autoMode) autoLogic();
  } else if (d["cfg"].is<JsonObject>()) {
    soilMin = d["cfg"]["soilMin"] | soilMin;
    tempMax = d["cfg"]["tempMax"] | tempMax;
    if (autoMode) autoLogic();
  }
}

void syncWithServer() {
  if (WiFi.status() != WL_CONNECTED) return;

  JsonDocument req;
  req["temp"] = round(temp * 10.0) / 10.0;
  req["hum"] = round(hum * 10.0) / 10.0;
  req["soil"] = round(soil * 10.0) / 10.0;
  req["lux"] = (int)lux;
  req["water"] = round(waterLvl * 10.0) / 10.0;
  req["autoMode"] = autoMode;
  req["soilMin"] = soilMin;
  req["tempMax"] = tempMax;
  JsonObject sw = req["dev"].to<JsonObject>();
  for (int i = 0; i < 4; i++) sw[devs[i].key] = devs[i].on;

  if (hasPendingAlert) {
    JsonObject al = req["alert"].to<JsonObject>();
    al["level"] = pendingAlertLevel;
    al["msg"] = pendingAlertMsg;
  }

  String body;
  serializeJson(req, body);

  String url = String(SERVER_URL) + "/api/device/farm/sync";
  HTTPClient http;
  http.useHTTP10(true);
  http.setReuse(false);
  http.setConnectTimeout(15000);
  http.setTimeout(15000);

  bool begun = false;
  if (url.startsWith("https://")) {
    secureClient.stop();
    begun = http.begin(secureClient, url);
  } else {
    plainClient.stop();
    begun = http.begin(plainClient, url);
  }
  if (!begun) return;

  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Key", DEVICE_API_KEY);
  http.addHeader("Connection", "close");

  int code = http.POST(body);
  if (code == 200) {
    hasPendingAlert = false;
    String respStr = http.getString();
    JsonDocument resp;
    if (!deserializeJson(resp, respStr) && resp["commands"].is<JsonArray>()) {
      JsonArray cmds = resp["commands"].as<JsonArray>();
      bool applied = false;
      for (JsonObject cmd : cmds) {
        applyCommand(cmd);
        applied = true;
      }
      if (applied) {
        updateLcd();
        Serial.println("[SERVER] Da thuc thi lenh dieu khien!");
      }
    }
  } else {
    Serial.printf("[SERVER] Sync failed, HTTP=%d (%s)\n", code, http.errorToString(code).c_str());
  }
  http.end();
  secureClient.stop();
}

void ensureWifi() {
  if (WiFi.status() == WL_CONNECTED) return;
  if (millis() - tWifi >= 5000) {
    tWifi = millis();
    Serial.println("[WIFI] Reconnecting...");
    WiFi.disconnect();
    WiFi.begin(WIFI_SSID, WIFI_PASS);
  }
}

void setup() {
  Serial.begin(115200);
  for (int i = 0; i < 4; i++) { pinMode(devs[i].pin, OUTPUT); digitalWrite(devs[i].pin, LOW); }
  pinMode(PIN_TRIG, OUTPUT); pinMode(PIN_ECHO, INPUT); pinMode(PIN_BZ, OUTPUT);
  analogReadResolution(12);
  dht.setup(PIN_DHT, DHTesp::DHT22);
  lcd.init(); lcd.backlight();
  lcd.setCursor(0, 0); lcd.print("SMART FARM HTTP...");

  secureClient.setInsecure();
  secureClient.setHandshakeTimeout(15);

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS, 6);
  Serial.print("[WIFI] Connecting");
  uint32_t t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 10000) {
    delay(250);
    Serial.print(".");
  }
  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("\n[WIFI] Connected! IP: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("\n[WIFI] Timeout, will retry in loop.");
  }
  lcd.clear();
}

void loop() {
  uint32_t now = millis();
  ensureWifi();
  if (now - tSensor >= 1000) { tSensor = now; readSensors(); autoLogic(); }
  if (now - tLcd >= 1000) { tLcd = now; updateLcd(); }
  if (WiFi.status() == WL_CONNECTED && (tSync == 0 || now - tSync >= 3000)) {
    tSync = now ? now : 1;
    syncWithServer();
  }
  delay(10);
}
