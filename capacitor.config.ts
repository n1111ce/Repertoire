import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.n1111ce.repertoire',
  appName: 'Repertoire',
  webDir: 'dist',
  android: {
    backgroundColor: '#161512',
    allowMixedContent: false,
  },
  plugins: {
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#161512',
    },
    CapacitorUpdater: {
      autoUpdate: false,
    },
  },
};

export default config;
