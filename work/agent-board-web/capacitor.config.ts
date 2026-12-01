import type { CapacitorConfig } from "@capacitor/cli";

export default {
  appId: "io.github.lovodllt.lookout",
  appName: "lovod-lookout",
  webDir: "dist",
  server: { androidScheme: "https" },
} satisfies CapacitorConfig;
