import type { CapacitorConfig } from "@capacitor/cli";

// The app bundles the web build (`npm run build:native` -> dist-native) and talks to the live API
// with a bearer token. appId follows the SandFire studio convention.
const config: CapacitorConfig = {
  appId: "com.sandfire.gifttracker",
  appName: "Gifts",
  webDir: "dist-native",
  ios: {
    contentInset: "never",
    backgroundColor: "#1f5c45",
  },
};

export default config;
