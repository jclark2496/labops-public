"use strict";
const fs = require("fs"), crypto = require("crypto"), path = require("path");
const target = process.argv[2] || "/var/lib/labops/setup-pairing.json";
const ttlSeconds = Number(process.argv[3] || 600);
if (!Number.isInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 1800) {
  console.error("pairing lifetime must be between 60 and 1800 seconds");
  process.exit(2);
}
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
let raw = "";
while (raw.length < 20) raw += alphabet[crypto.randomInt(alphabet.length)];
const code = raw.match(/.{1,5}/g).join("-");
const salt = crypto.randomBytes(32).toString("hex");
const record = {
  schemaVersion: 1,
  salt,
  codeHash: crypto.createHash("sha256").update(`${salt}\0${code}`).digest("hex"),
  expiresAt: Date.now() + ttlSeconds * 1000,
};
const directory = path.dirname(target);
fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
fs.chmodSync(directory, 0o700);
const temporary = path.join(directory, `.${path.basename(target)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`);
const fd = fs.openSync(temporary, "wx", 0o600);
try { fs.writeFileSync(fd, `${JSON.stringify(record)}\n`); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
fs.renameSync(temporary, target);
fs.chmodSync(target, 0o600);
const dirfd = fs.openSync(directory, "r");
try { fs.fsyncSync(dirfd); } finally { fs.closeSync(dirfd); }
console.log(`One-use LabOps pairing code (expires in ${Math.floor(ttlSeconds / 60)} minutes): ${code}`);
console.log("Enter it only at the configured named HTTPS LabOps origin. It cannot be retrieved again.");
