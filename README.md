# Kurmatik Exchange (Kiosk, Windows Masaüstü & Android TV)

Kuyumcular, sarraflar ve döviz büroları için tasarlanmış; **7/24 / 08:00–20:00 kesintisiz vitrin ekranı**, **çok kiracılı (multi-tenant) dükkan marj izolasyonu** ve **sıfır hata matematiksel fiyat koruması** sunan ticari kur panosu ve yönetim sistemidir.

---

## 1. Mimari Bileşenler

| Katman | Dizin / Paket | Açıklama |
| :--- | :--- | :--- |
| **Web / Kiosk / Yönetim UI** | `src/` | React 19 + TypeScript + Vite (`/` Vitrin Panosu, `/admin` Merkez Yönetim, `/panel` İzole Üye Paneli) |
| **Windows Kiosk Kurulumu** | `electron/` → `Kurmatik-Exchange-PC-Setup.exe` | Tek tıkla kurulan NSIS paketi, `powerSaveBlocker`, yerel `electron-store` çevrimdışı önbellek ve GitHub Releases otomatik güncelleme |
| **Android TV & TV Box** | `android/` → `Kurmatik-Exchange-TV.apk` | Android 8.0–15.0 Leanback TV desteği, D-Pad kumanda navigasyonu, sabah şalter açılışında otomatik başlatma (`BootReceiver`), WebView çökme kurtarma ve 27+ yıllık Release imzası |
| **7/24 Canlı Kur Toplayıcı** | `ingestion/` | AltınAPI Socket.IO + 30 sn REST yedekli, Watchdog (`supervisor.js`) korumalı ve `/healthz` uç noktalı arka plan servisi |
| **Veritabanı & Güvenlik** | `sql/schema.sql` | Tek dosyada idempotent Supabase PostgreSQL şeması, RLS politikaları, sunucu tarafı Bcrypt doğrulama RPC'si (`verify_member_credentials`) ve `pg_cron` otomatik temizlik |

---

## 2. Hızlı Kurulum

### A. Supabase Veritabanı
1. Supabase Dashboard → **SQL Editor** ekranını açın.
2. [`sql/schema.sql`](./sql/schema.sql) dosyasının tamamını yapıştırıp **Run** tuşuna basın.
3. İlk kurulumda rastgele şifreli `admin` kaydı oluşur; kendi yönetici şifrenizi SQL Editor'dan belirleyin:
   ```sql
   UPDATE public.members
   SET password = extensions.crypt('GucluSifreniz2026!', extensions.gen_salt('bf', 10))
   WHERE username = 'admin';
   ```

### B. İstemci Ortam Değişkenleri (`.env`)
`.env.example` dosyasını `.env` olarak kopyalayıp Supabase proje bilgilerinizi girin:
```env
VITE_SUPABASE_URL=https://<proje-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<anon-publishable-key>
```

```bash
npm install
npm run dev
```

### C. 7/24 Canlı Kur Toplayıcı (`ingestion/`)
`ingestion/.env.example` dosyasını `ingestion/.env` olarak kopyalayıp `SUPABASE_URL`, `SUPABASE_SECRET_KEY` ve `ALTINAPI_KEY` değerlerini girin (`REST_POLL_MS=30000`).

- **PM2 ile 7/24 Çalıştırma:**
  ```bash
  cd ingestion
  npm ci --omit=dev
  pm2 start ecosystem.config.cjs
  pm2 save
  ```
- **Docker ile Çalıştırma:**
  ```bash
  docker build -t kurmatik-ingestion ./ingestion
  docker run -d --restart always --env-file ./ingestion/.env -p 127.0.0.1:9090:9090 --name kurmatik-ingestion kurmatik-ingestion
  ```
- **Systemd Servisi:** [`ingestion/kurmatik-ingestion.service`](./ingestion/kurmatik-ingestion.service) dosyasını `/etc/systemd/system/` altına kopyalayıp `systemctl enable --now kurmatik-ingestion` komutunu çalıştırın.
- **Sağlık Kontrolü:** `GET http://127.0.0.1:9090/healthz` (`200 OK` taze veri akışı, `503` veri kesintisi/bayatlık).

---

## 3. Doğrulama ve Ticari Paket Üretimi

```bash
# 1. Tip kontrolü, sıfır uyarı ESLint ve tüm Vitest testleri
npm run typecheck
npm run lint
npx vitest run

# 2. Windows Masaüstü Setup (.exe) üretimi
npm run electron:build

# 3. Android TV Release APK üretimi (android/local.properties içinde keystore tanımlı olmalıdır)
npm run cap:sync
cd android && ./gradlew assembleRelease
```
