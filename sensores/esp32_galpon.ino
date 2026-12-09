/*
  Sensor de galpón para Julitas Farm
  Placa: ESP32 DevKit · Sensor: DHT22 (temperatura y humedad) · Opcional: MQ-137 (amoníaco, lectura aproximada)
  Conexión DHT22: VCC -> 3.3V, GND -> GND, DATA -> GPIO 4 (con resistencia de 10k entre DATA y VCC)
  Librerías (Arduino IDE > Gestor de librerías): "DHT sensor library" de Adafruit y "Adafruit Unified Sensor"
  Llena WIFI_NOMBRE, WIFI_CLAVE y CLAVE_SENSOR (la que imprimió setup.sh en sensores/clave.txt).
*/
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include "DHT.h"

const char* WIFI_NOMBRE  = "NOMBRE_DE_TU_WIFI";
const char* WIFI_CLAVE   = "CLAVE_DE_TU_WIFI";
const char* URL_API      = "https://julitas-farm.pages.dev/api/sensor";
const char* CLAVE_SENSOR = "PEGA_AQUI_LA_CLAVE";
const char* NOMBRE_EQUIPO = "galpon-1";

#define PIN_DHT 4
#define PIN_MQ137 34      // entrada analógica; deja -1 si no tienes el sensor
#define CADA_MINUTOS 10

DHT dht(PIN_DHT, DHT22);

void conectarWifi() {
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_NOMBRE, WIFI_CLAVE);
  for (int i = 0; i < 40 && WiFi.status() != WL_CONNECTED; i++) delay(500);
}

void setup() {
  Serial.begin(115200);
  dht.begin();
  conectarWifi();
}

void loop() {
  if (WiFi.status() != WL_CONNECTED) conectarWifi();
  float t = dht.readTemperature();
  float h = dht.readHumidity();
  String nh3 = "null";
  if (PIN_MQ137 >= 0) {
    int raw = analogRead(PIN_MQ137);
    // Aproximación lineal: calibra con un medidor de referencia antes de confiar en este número
    nh3 = String(raw / 4095.0 * 100.0, 1);
  }
  if (!isnan(t) && WiFi.status() == WL_CONNECTED) {
    WiFiClientSecure cliente;
    cliente.setInsecure();
    HTTPClient http;
    http.begin(cliente, URL_API);
    http.addHeader("Content-Type", "application/json");
    http.addHeader("X-Key", CLAVE_SENSOR);
    String cuerpo = String("{\"device\":\"") + NOMBRE_EQUIPO + "\",\"temp\":" + String(t, 1) + ",\"hum\":" + (isnan(h) ? String("null") : String(h, 0)) + ",\"nh3\":" + nh3 + "}";
    int codigo = http.POST(cuerpo);
    Serial.printf("Enviado %s -> %d\n", cuerpo.c_str(), codigo);
    http.end();
  }
  delay(CADA_MINUTOS * 60UL * 1000UL);
}
