import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/worker.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "vein-site",
    entrypoint,
    compatibilityDate: "2026-12-25",
    domains: ["vein.luxus.ai"],
    env: {
      DB: bindings.d1({
        id: "3c1ca235-a082-480d-87aa-278d4eb64278",
        name: "vein-auth",
      }),
    },
    assets: {
      htmlHandling: "auto-trailing-slash",
      notFoundHandling: "404-page",
      runWorkerFirst: ["/api/*", "/mobile", "/mobile/*"],
    },
    observability: {
      enabled: true,
      traces: {
        enabled: true,
      },
    },
  },
});
