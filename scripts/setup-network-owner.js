"use strict";

// Runs inside the API container. Only the local API ever receives the setup token.
const fs = require("node:fs");
async function main() {
  const action = process.argv[2];
  if (!["status", "create"].includes(action)) throw new Error();
  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error();
  const origin = `http://127.0.0.1:${port}`;
  let route = "/auth/setup/status";
  const options = { redirect: "error", signal: AbortSignal.timeout(10000) };
  if (action === "create") {
    const token = process.env.LABOPS_SETUP_TOKEN;
    if (!token || token.length < 32) throw new Error();
    route = "/auth/setup/recovery";
    options.method = "POST";
    options.headers = { "Content-Type": "application/json", "X-Setup-Token": token,
      "X-LabOps-Local-Setup": "1", Origin: origin };
    options.body = fs.readFileSync(0, "utf8");
  }
  const response = await fetch(origin + route, options);
  const result = await response.json();
  // Return only the fields the local installer needs, even if the API rejects the request.
  console.log(JSON.stringify({ status: response.status, setupRequired: result.setupRequired, ok: result.ok }));
}

main().catch(() => {
  console.error("Unable to contact the local LabOps owner setup endpoint.");
  process.exitCode = 1;
});
