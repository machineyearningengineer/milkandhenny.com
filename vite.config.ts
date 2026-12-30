import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

import { getRuntimeCommitSha } from "./lib/platform/runtime-metadata.server";
import {
  EMAIL_ASSET_HEADERS,
  MUTABLE_PUBLIC_MEDIA_CACHE_CONTROL,
  STATIC_IMAGE_CACHE_CONTROL,
  STATIC_ROOT_IMAGE_PATHS,
  VERSIONED_PUBLIC_MEDIA_CACHE_CONTROL,
} from "./lib/shared/media-cache";

const buildId = getRuntimeCommitSha() ?? `local-${new Date().toISOString()}`;

export default defineConfig({
  envDir: process.env.MAH_LOCAL_DEV === "1" ? false : undefined,
  define: {
    __BUILD_ID__: JSON.stringify(buildId),
  },
  server: {
    port: 3000,
    watch: { ignored: ["**/coverage/**", "**/test-results/**", "**/playwright-report/**"] },
  },
  worker: {
    format: "es",
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
      clsx: fileURLToPath(new URL("./lib/shared/clsx-compat.ts", import.meta.url)),
      "tailwind-merge": "cn",
    },
  },
  plugins: [
    tanstackStart(),
    nitro({
      serverDir: "server",
      serverAssets: [
        { baseName: "event-scoring", dir: "./assets/event-scoring" },
        { baseName: "party-audio", dir: "./assets/party-spelling-audio" },
      ],
      features: {
        websocket: true,
      },
      routeRules: {
        "/_build/**": {
          headers: {
            "Cache-Control": VERSIONED_PUBLIC_MEDIA_CACHE_CONTROL,
            "Cross-Origin-Resource-Policy": "same-site",
            "X-Content-Type-Options": "nosniff",
          },
        },
        "/assets/**": {
          headers: {
            "Cache-Control": VERSIONED_PUBLIC_MEDIA_CACHE_CONTROL,
            "Cross-Origin-Resource-Policy": "same-site",
            "X-Content-Type-Options": "nosniff",
          },
        },
        "/sw.js": {
          headers: {
            "Cache-Control": "no-cache, max-age=0, must-revalidate",
            "Service-Worker-Allowed": "/",
            "X-Content-Type-Options": "nosniff",
          },
        },
        "/fonts/**": {
          headers: {
            "Cache-Control": "public, max-age=31536000, immutable",
            ...EMAIL_ASSET_HEADERS,
            "X-Content-Type-Options": "nosniff",
          },
        },
        "/audio/**": {
          headers: {
            "Cache-Control": "public, max-age=31536000, immutable",
            "Cross-Origin-Resource-Policy": "same-site",
            "X-Content-Type-Options": "nosniff",
          },
        },
        "/og/**": {
          headers: {
            "Cache-Control": "public, max-age=31536000, immutable",
            "Cross-Origin-Resource-Policy": "same-site",
            "X-Content-Type-Options": "nosniff",
          },
        },
        // Every reference carries ?v=<build>, so a deploy is a new address.
        "/invitation/**": {
          headers: {
            "Cache-Control": "public, max-age=31536000, immutable",
            "Cross-Origin-Resource-Policy": "same-site",
            "X-Content-Type-Options": "nosniff",
          },
        },
        "/excalidraw/fonts/**": {
          headers: {
            "Cache-Control": STATIC_IMAGE_CACHE_CONTROL,
            "Cross-Origin-Resource-Policy": "same-site",
            "X-Content-Type-Options": "nosniff",
          },
        },
        "/media/email/**": { headers: EMAIL_ASSET_HEADERS },
        "/media/**": {
          headers: {
            "Cache-Control": MUTABLE_PUBLIC_MEDIA_CACHE_CONTROL,
            "Cross-Origin-Resource-Policy": "same-site",
            "X-Content-Type-Options": "nosniff",
          },
        },
        ...Object.fromEntries(
          STATIC_ROOT_IMAGE_PATHS.map((path) => [
            path,
            { headers: { "Cache-Control": STATIC_IMAGE_CACHE_CONTROL } },
          ]),
        ),
        "/manifest.json": {
          headers: {
            "Cache-Control": "public, max-age=3600, must-revalidate",
            "X-Content-Type-Options": "nosniff",
          },
        },
        "/manifest-forehead.webmanifest": {
          headers: {
            "Cache-Control": "public, max-age=3600, must-revalidate",
            "X-Content-Type-Options": "nosniff",
          },
        },
      },
    }),
    viteReact(),
    VitePWA({
      strategies: "injectManifest",
      srcDir: "src",
      outDir: ".output/public",
      filename: "sw.ts",
      injectRegister: null,
      manifest: false,
      injectManifest: {
        injectionPoint: undefined,
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
});
