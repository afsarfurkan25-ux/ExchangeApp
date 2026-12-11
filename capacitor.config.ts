import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.kurmatik.exchangeapp',
  appName: 'Kurmatik Exchange',
  webDir: 'dist',
  server: {
    // Yerel APK varlıklarını (https://localhost) kullanır: Sabah 08:00'de modem geç açılsa
    // veya gün içinde internet kopsa dahi Android TV asla "Web sayfası kullanılamıyor" ekranına düşmez.
    androidScheme: 'https',
    cleartext: true
  },
  android: {
    allowMixedContent: true
  }
};

export default config;
