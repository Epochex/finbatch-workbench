import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  // API_TARGET 可把开发代理指向其他端口的后端，例如同时运行两套实例时
  server: { proxy: { "/api": process.env.API_TARGET ?? "http://127.0.0.1:8000" } },
});
