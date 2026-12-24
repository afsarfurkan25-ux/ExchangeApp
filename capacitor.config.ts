import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.kurmatik.exchangeapp',
  appName: 'Kurmatik Exchange',
  webDir: 'dist',
  backgroundColor: '#0A0E1A',
  server: {
    // Yerel APK varlıklarını (https://localhost) kullanır: Sabah 08:00'de modem geç açılsa
    // veya gün içinde internet kopsa dahi Android TV asla "Web sayfası kullanılamıyor" ekranına düşmez.
    androidScheme: 'https',
    cleartext: false
  },
  android: {
    allowMixedContent: false,
    backgroundColor: '#0A0E1A',
    initialFocus: false
  },
  plugins: {
    // Capacitor 8 yerleşik SystemBars eklentisinin MainActivity tam ekran (immersive) modunu
    // asenkron olarak ezip durum/navigasyon çubuklarını açmasını kesin olarak engeller.
    SystemBars: {
      hidden: true,
      style: 'DARK',
      insetsHandling: 'disable'
    }
  }
};

export default config;
