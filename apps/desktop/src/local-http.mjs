import express from "express";
import { matchesAgentServiceToken } from "@orbit/service-auth";
import { join } from "node:path";
import { desktopAuthorization, desktopHost } from "./endpoint.mjs";

/** 将 Web 构建产物和产品 API 放在同一受保护的回环来源。 */
export function configureLocalHttp(http, { webRoot, windowToken, serviceToken }) {
  http.disable("x-powered-by");
  http.use((req, res, next) => {
    const host = `${desktopHost}:${req.socket.localPort}`;
    const origin = req.get("origin");
    const fromWindow = req.get("sec-fetch-site") !== "cross-site"
      && matchesAgentServiceToken(req.get(desktopAuthorization), windowToken);
    const runtimeCallback = req.method === "POST" && req.url === "/api/workbench/internal/tools"
      && !origin && !req.get("sec-fetch-site") && matchesAgentServiceToken(req.get("authorization"), serviceToken);
    if (req.get("host") !== host || (origin && origin !== `http://${host}`) || !(fromWindow || runtimeCallback)) {
      res.status(403).json({ ok: false, error: { code: "DESKTOP_ACCESS_REQUIRED", message: "请从 Orbit 桌面应用打开工作台。" } });
      return;
    }
    res.set({
      "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; font-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
    next();
  });
  http.use(express.static(webRoot, { index: false, redirect: false }));
  http.get(["/", "/studio", "/about"], (_req, res) => res.sendFile(join(webRoot, "index.html"), {
    headers: { "Cache-Control": "no-store" },
  }));
}
