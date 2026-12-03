"use strict";
// CI: make preview must show everything with nothing connected. Creates the preview administrator,
// then checks the synthetic Sophos tenant, the simulation catalog and a simulated guest-free send.
const base = (process.argv[2] || "http://127.0.0.1:18180").replace(/\/$/, "");
const jar = new Map();
async function call(path, { method = "GET", body, csrf } = {}) {
  const headers = { Origin: base, Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") };
  if (body) headers["Content-Type"] = "application/json";
  if (csrf) headers["X-CSRF-Token"] = csrf;
  const res = await fetch(base + "/api" + path, { method, headers, body: body && JSON.stringify(body), redirect: "manual" });
  for (const c of res.headers.getSetCookie?.() || []) { const [pair] = c.split(";"); const i = pair.indexOf("="); jar.set(pair.slice(0, i), pair.slice(i + 1)); }
  let data = null; try { data = await res.json(); } catch {}
  return { status: res.status, data };
}
function check(ok, what, detail) { if (!ok) { console.error("FAIL", what, JSON.stringify(detail)); process.exit(1); } console.log("ok  ", what); }
(async () => {
  const status = await call("/auth/setup/status");
  check(status.status === 200 && status.data.setupRequired, "fresh preview asks for an administrator", status);
  const password = "preview-smoke-password-1";
  const setup = await call("/auth/setup", { method: "POST", csrf: status.data.csrfToken,
    body: { username: "preview-owner", password, confirmPassword: password } });
  check(setup.status < 300 && setup.data.signedIn, "setup signs the administrator in", setup);
  const csrf = setup.data.csrfToken;
  const sophos = await call("/sophos");
  check(sophos.status === 200 && sophos.data.connected && sophos.data.preview && /synthetic/i.test(sophos.data.tenant?.name || ""),
    "Sophos page shows the synthetic tenant", sophos);
  const refused = await call("/sophos/connection", { method: "DELETE", csrf });
  check(refused.status === 409, "the synthetic tenant cannot be disconnected or replaced", refused);
  const targets = await call("/sophos/simulations/detect-pack/targets");
  check(targets.status === 200 && (targets.data.targets || []).length > 0, "simulations list synthetic machines", targets);
  const catalog = await call("/sophos/simulations/detect-pack/catalog");
  check(catalog.status === 200, "the detect pack catalog answers", catalog.status);
  const populate = await call("/sophos/simulations/detect-pack/populate-fusion", { method: "POST", csrf, body: { paceMs: 0, categories: ["firewall"] } });
  check(populate.status === 202, "Populate Fusion starts against the synthetic tenant", populate);
  let job = null;
  for (let i = 0; i < 60; i++) {
    job = (await call("/sophos/simulations/detect-pack/populate-fusion")).data;
    if (job && job.status !== "running") break;
    await new Promise((r) => setTimeout(r, 500));
  }
  check(job && job.status === "completed" && job.accepted > 0, "Populate Fusion completes locally (nothing leaves the machine)", job);
  // The Library's Installer media works in preview: the built-in catalog, and a download that lands on storage.
  const media = await call("/media/catalog");
  check(media.status === 200 && media.data.entries.length === 12 && media.data.permissions.state === "granted",
    "the Library media catalog lists the built-in images", media.status);
  const download = await call("/media/downloads", { method: "POST", csrf, body: { source: { catalog: "ubuntu-2604-server" },
    node: "lab-a", storage: "iso-library", confirmation: "ADD MEDIA ubuntu-2604-server TO iso-library" } });
  check(download.status === 202 && download.data.task.operation === "media-download", "Add media starts a download task", download);
  let stored = null;
  for (let i = 0; i < 20 && !stored; i++) {
    await new Promise((r) => setTimeout(r, 200));
    stored = ((await call("/storage")).data.images || []).find((image) => image.volid === "iso-library:iso/ubuntu-2604-server.iso");
  }
  check(stored, "the downloaded media shows on storage", stored);
  const machines = await call("/inventory");
  check(machines.status === 200, "inventory answers", machines.status);
  console.log("preview smoke passed");
})().catch((e) => { console.error(e); process.exit(1); });
