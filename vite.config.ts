import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { randomBytes } from "node:crypto";
const nonce = randomBytes(18).toString("base64");
export default defineConfig({
  base: "./",
  html: { cspNonce: nonce },
  plugins: [
    react(),
    {
      name: "development-csp",
      apply: "serve",
      transformIndexHtml: (html) =>
        html.replace("script-src 'self'", `script-src 'self' 'nonce-${nonce}'`),
    },
  ],
  server: { host: "127.0.0.1", port: 5370, strictPort: false },
  preview: { host: "127.0.0.1", port: 5370, strictPort: false },
});
