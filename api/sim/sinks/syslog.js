"use strict";
// Syslog delivery to the Sophos XDR data collector: UDP/514 (default, as the peer used) or TCP/601
// (newline-framed, no loss). Paced, with an optional dry-run file so a run can be reviewed before sending.
const dgram = require("node:dgram");
const net = require("node:net");
const fs = require("node:fs");

const sleep = ms => new Promise(r => setTimeout(r, ms));

function createSyslogSink({ host, port = 514, protocol = "udp", ratePerSec = 50, dryRunFile = null, trailingNewline = false, pri = null }) {
  // pri: optional "<PRI>" prefix, e.g. 173 = local5.notice (FortiGate guide), 141 = local1.notice (PAN-OS guide).
  // Default null: send the line exactly as the peer did (no PRI). Decided by test T-COL.
  if (!dryRunFile && (!host || host === "COLLECTOR_IP")) throw new Error("syslog: collector host not configured");
  if (!["udp", "tcp"].includes(protocol)) throw new Error("syslog: protocol must be udp or tcp");
  const gap = Math.ceil(1000 / Math.max(1, ratePerSec));

  const frame = l => (pri == null ? l : `<${pri}>${l}`);
  async function send(lines) {
    lines = lines.map(frame);
    if (dryRunFile) {
      fs.appendFileSync(dryRunFile, lines.map(l => l + "\n").join(""));
      return { sent: lines.length, bytes: lines.reduce((n, l) => n + Buffer.byteLength(l) + 1, 0), dryRun: true };
    }
    let bytes = 0;
    if (protocol === "udp") {
      const sock = dgram.createSocket(host.includes(":") ? "udp6" : "udp4");
      try {
        for (const l of lines) {
          const buf = Buffer.from(trailingNewline ? l + "\n" : l, "utf8");
          if (buf.length > 65000) throw new Error("syslog: record too large for one UDP datagram");
          await new Promise((res, rej) => sock.send(buf, port, host, e => (e ? rej(e) : res())));
          bytes += buf.length;
          await sleep(gap);
        }
      } finally { sock.close(); }
    } else {
      const sock = net.createConnection({ host, port });
      await new Promise((res, rej) => { sock.once("connect", res); sock.once("error", rej); });
      try {
        for (const l of lines) {
          const buf = Buffer.from(l + "\n", "utf8");
          if (!sock.write(buf)) await new Promise(r => sock.once("drain", r));
          bytes += buf.length;
          await sleep(gap);
        }
      } finally { await new Promise(r => sock.end(r)); }
    }
    return { sent: lines.length, bytes, dryRun: false };
  }
  return { send, describe: () => ({ host, port, protocol, ratePerSec, pri, dryRun: !!dryRunFile }) };
}
module.exports = { createSyslogSink };
