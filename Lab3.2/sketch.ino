#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <MD_Parola.h>
#include <MD_MAX72xx.h>
#include <SPI.h>

const char* WIFI_SSID = "Wokwi-GUEST";
const char* WIFI_PASS = "";

// Dán link HTTPS của Cloudflare Tunnel (từ start_tunnel.bat), KHÔNG có dấu / ở cuối
const char* SERVER_URL     = "https://catherine-trails-header-dvd.trycloudflare.com";
const char* DEVICE_API_KEY = "hvktmm_lab3_device_key_2026";

#define HW_TYPE MD_MAX72XX::PAROLA_HW
#define MAX_DEV 4

// Biển 1 (SPI cứng) & Biển 2 (SPI mềm)
MD_Parola led1 = MD_Parola(HW_TYPE, 23, 18, 5, MAX_DEV);
MD_Parola led2 = MD_Parola(HW_TYPE, 13, 14, 15, MAX_DEV);
MD_Parola* boards[2] = { &led1, &led2 };

struct BoardState {
  const char* id;
  bool power;
  uint8_t brightness;
  uint16_t speed;
  char effect[16];
  char text[128];
};

BoardState st[2] = {
  {"LED_01", true, 5, 60, "SCROLL", "KHUYEN MAI 50% - BIEN 01"},
  {"LED_02", true, 5, 60, "SCROLL", "CHAO MUNG QUY KHACH - BIEN 02"}
};

WiFiClientSecure secureClient;
WiFiClient plainClient;
long currentRev = 0;
uint32_t tSync = 0, tWifi = 0;

void applyBoard(int i) {
  boards[i]->setIntensity(st[i].brightness);
  if (!st[i].power) {
    boards[i]->displayClear();
    return;
  }
  textEffect_t ef = PA_SCROLL_LEFT;
  if (strcmp(st[i].effect, "PRINT") == 0) ef = PA_PRINT;
  else if (strcmp(st[i].effect, "BLINK") == 0) ef = PA_BLINDS;
  else if (strcmp(st[i].effect, "SCROLL_RIGHT") == 0) ef = PA_SCROLL_RIGHT;

  boards[i]->displayText(st[i].text, PA_CENTER, st[i].speed, 800, ef, ef);
  boards[i]->displayReset();
}

void syncWithServer() {
  if (WiFi.status() != WL_CONNECTED) return;

  String url = String(SERVER_URL) + "/api/device/led/sync";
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

  String payload = "{\"rev\":" + String(currentRev) + "}";
  int code = http.POST(payload);

  if (code == 200) {
    String respStr = http.getString();
    JsonDocument resp;
    if (!deserializeJson(resp, respStr)) {
      bool changed = resp["changed"] | false;
      if (changed && resp["boards"].is<JsonObject>()) {
        currentRev = resp["rev"] | currentRev;
        JsonObject bMap = resp["boards"].as<JsonObject>();
        for (int i = 0; i < 2; i++) {
          if (!bMap[st[i].id].is<JsonObject>()) continue;
          JsonObject b = bMap[st[i].id].as<JsonObject>();

          bool newPower = b["power"] | st[i].power;
          uint8_t newBr = constrain((int)(b["brightness"] | st[i].brightness), 0, 15);
          uint16_t newSp = constrain((int)(b["speed"] | st[i].speed), 20, 200);
          const char* newEf = b["effect"] | st[i].effect;
          const char* newTxt = b["text"] | st[i].text;

          bool diff = (newPower != st[i].power) ||
                      (newBr != st[i].brightness) ||
                      (newSp != st[i].speed) ||
                      (strcmp(newEf, st[i].effect) != 0) ||
                      (strcmp(newTxt, st[i].text) != 0);

          if (diff) {
            st[i].power = newPower;
            st[i].brightness = newBr;
            st[i].speed = newSp;
            strncpy(st[i].effect, newEf, sizeof(st[i].effect) - 1);
            st[i].effect[sizeof(st[i].effect) - 1] = '\0';
            strncpy(st[i].text, newTxt, sizeof(st[i].text) - 1);
            st[i].text[sizeof(st[i].text) - 1] = '\0';
            applyBoard(i);
            Serial.printf("[SERVER] Updated %s -> \"%s\" (%s)\n", st[i].id, st[i].text, st[i].effect);
          }
        }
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
    WiFi.disconnect();
    WiFi.begin(WIFI_SSID, WIFI_PASS);
  }
}

void setup() {
  Serial.begin(115200);
  for (int i = 0; i < 2; i++) { boards[i]->begin(); applyBoard(i); }

  secureClient.setInsecure();
  secureClient.setHandshakeTimeout(15);

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS, 6);
  while (WiFi.status() != WL_CONNECTED) delay(250);
  Serial.print("[WIFI] Connected! IP: ");
  Serial.println(WiFi.localIP());
}

void loop() {
  ensureWifi();
  for (int i = 0; i < 2; i++) {
    if (st[i].power && boards[i]->displayAnimate()) boards[i]->displayReset();
  }
  if (WiFi.status() == WL_CONNECTED && (tSync == 0 || millis() - tSync >= 3500)) {
    tSync = millis() ? millis() : 1;
    syncWithServer();
  }
  delay(10);
}
