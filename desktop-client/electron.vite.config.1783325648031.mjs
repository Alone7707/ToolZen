// electron.vite.config.ts
import { resolve } from "node:path";
import { defineConfig } from "electron-vite";
import vue from "@vitejs/plugin-vue";
var __electron_vite_injected_dirname = "C:\\Work\\AToolBox\\desktop-client";
var rootPath = __electron_vite_injected_dirname;
var electron_vite_config_default = defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: resolve(rootPath, "src/main/index.ts")
      }
    }
  },
  preload: {
    build: {
      rollupOptions: {
        input: resolve(rootPath, "src/preload/index.ts")
      }
    }
  },
  renderer: {
    root: resolve(rootPath, "src/renderer"),
    plugins: [vue()]
  }
});
export {
  electron_vite_config_default as default
};
