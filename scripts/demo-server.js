#!/usr/bin/env node
"use strict";
const http = require("http"),
  fs = require("fs"),
  path = require("path");
const root = path.resolve(__dirname, ".."),
  web = path.join(root, "nginx", "html");
process.env.LABOPS_DEMO_MODE = "true";
process.env.PORT = process.env.DEMO_API_PORT || "18081";
process.env.API_BIND_ADDRESS = "127.0.0.1";
delete process.env.PROXMOX_URL;
delete process.env.PROXMOX_TOKEN_ID;
delete process.env.PROXMOX_TOKEN_SECRET;
delete process.env.PROXMOX_CA_FILE;
require("../api/server");
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};
const port = Number(process.env.NGINX_PORT || 18080),
  apiPort = Number(process.env.PORT);
http
  .createServer((req, res) => {
    if (req.url.startsWith("/api/")) {
      const p = http.request(
        {
          hostname: "127.0.0.1",
          port: apiPort,
          path: req.url.slice(4),
          method: req.method,
          // nginx adds this header for the local setup flow; the preview opts in so first-run works on loopback.
          headers: process.env.LABOPS_PREVIEW_LOCAL_SETUP === "true" ? { ...req.headers, "x-labops-local-setup": "1" } : req.headers,
        },
        (r) => {
          res.writeHead(r.statusCode, r.headers);
          r.pipe(res);
        },
      );
      p.on("error", () => {
        res.writeHead(502);
        res.end("API unavailable");
      });
      req.pipe(p);
      return;
    }
    let url = new URL(req.url, "http://localhost"),
      relative = url.pathname === "/" ? "index.html" : url.pathname.slice(1),
      file = path.resolve(web, relative);
    if (
      !file.startsWith(web + path.sep) ||
      !fs.existsSync(file) ||
      !fs.statSync(file).isFile()
    )
      file = path.join(web, "index.html");
    res.writeHead(200, {
      "Content-Type": types[path.extname(file)] || "application/octet-stream",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    fs.createReadStream(file).pipe(res);
  })
  .listen(port, "127.0.0.1", () =>
    console.log(
      `LabOps demo: http://127.0.0.1:${port} (synthetic data; mutations ${process.env.LABOPS_MUTATIONS_ENABLED === "true" ? "enabled" : "disabled"})`,
    ),
  );
