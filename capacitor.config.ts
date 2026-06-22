import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.gushu.app',
  appName: 'Gushu',
  server: {
    url: 'https://gushu-nine.vercel.app/',
    cleartext: true
  },
  plugins: {
    PushNotifications: {
      presentationOptions: ['badge', 'sound', 'alert'],
      requestPermissions: true
    }
  }
};

export default config;
