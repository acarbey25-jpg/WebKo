# WebKO — Vercel + Render kurulum paketi

Bu paket iki servis olarak çalışır:
- Vercel: `public/` klasöründeki web istemcisi.
- Render: kökteki Node.js + WebSocket oyun sunucusu.

## 1. Oyun sunucusunu Render'a yükle
1. Bu klasörü GitHub'a yükle (ZIP'i doğrudan Render'a vermek yerine GitHub deposu kullan).
2. Render'da **New + → Blueprint** seçip bu depoyu bağla. `render.yaml` oyun sunucusunu ve kalıcı disk tanımını içerir.
3. Dağıtım tamamlanınca servis adresini al. Örnek biçim: `https://webko-game-server.onrender.com`.
4. Render ücretsiz olmayan bir disk/servis planı isteyebilir. Kalıcı disk etkin değilse `webko-data.json` kayıtlarının yeniden başlatmada korunacağı garanti edilmez.

## 2. Web arayüzünü Vercel'e yükle
1. Vercel'de **Add New → Project** ile aynı GitHub deposunu seç.
2. Framework Preset: **Other**.
3. Root Directory: depo kökü.
4. `vercel.json`, `public` klasörünü yayın çıktısı olarak tanımlar. Build command boş/kapalı kalsın.
5. Deploy et.

## 3. Vercel'deki arayüzü oyun sunucusuna bağla
1. `public/index.html` dosyasını aç.
2. `const WS_URL =` ifadesini bul (yaklaşık 1950. satır).
3. Şu satırı Render adresinle değiştir:
   `: 'wss://SENIN-BACKEND-SUNUCUN.onrender.com';`
   Örneğin:
   `: 'wss://webko-game-server.onrender.com';`
   Burada `https://` değil, `wss://` kullanılır.
4. Dosyayı GitHub'a commit/push et. Vercel otomatik yeniden dağıtır.
5. Vercel adresini aç ve hesap oluşturma/giriş/karakter seçmeyi dene.

## Önemli notlar
- `webko-data.json` eski bilgisayarındaki kayıtları içeriyorsa, sunucuya ayrıca ve güvenli biçimde taşınması gerekir. Bu dosya bu pakete özellikle kopyalanmadı.
- Gerçek oyuncular için yayınlamadan önce giriş/oturum güvenliği, hız sınırlama, veri yedekleme ve kötüye kullanım korumaları ayrıca gözden geçirilmeli.
- Bu paket yapılandırma başlangıcıdır; dağıtımdan sonra Render logları ve tarayıcı konsolu kontrol edilmelidir.
- Herhangi bir secret/şifreyi GitHub'a koyma.
