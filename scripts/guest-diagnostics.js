"use strict";

// Only fixed codes and messages cross the guest execution boundary.
const categories = {
  "runner-start": [25, "LabOps could not start the packaged guest runner. Check the API image and its runner entry point."],
  "runner-load": [28, "The guest runner reported a module loading error. Verify the packaged API and runner. Its guest outcome is unknown."],
  "runner-exit": [26, "The guest runner exited without a verification result. The guest outcome is unknown."],
  "account-read-denied": [34, "Signed in. This account can’t read local accounts."],
  "account-helper": [35, "The account helper did not return a verified list."],
  "guest-script": [27, "The guest script task failed before returning verification evidence. Inspect the guest before retrying any change."],
  "controller-init": [10, "LabOps could not initialize its private automation workspace. Check the API image and its writable temporary mount."],
  "controller-dependency": [11, "The LabOps API image is missing a required automation component. Verify the packaged API and playbooks."],
  "guest-transport": [12, "The guest connection failed before the operation started. Check the address, port and service in Guest setup."],
  "guest-auth": [13, "The guest rejected remote sign-in. Review the account and remote sign-in policy in Guest setup."],
  "guest-trust": [14, "The guest certificate or SSH host key failed verification. Review the current identity in Guest setup."],
  "guest-preflight": [15, "The read-only guest preflight failed. Check the guest connection and management permissions in Guest setup."],
  "interrupted": [16, "The operation was interrupted. Its outcome is unknown. Inspect the guest before retrying any change."],
  "result-invalid": [17, "LabOps received incomplete or invalid result data. Inspect the guest before retrying any change."],
  "execution-unknown": [18, "LabOps lost the guest result during execution. Inspect the guest before retrying any change."],
  "sophos-setup": [20, "The guest could not prepare the Sophos installer. Check the guest platform, package availability and staging permissions."],
  "sophos-download": [21, "The guest could not retrieve a usable Sophos installer. Check the tenant package and the guest’s HTTPS access to Sophos."],
  "sophos-publisher": [22, "Windows could not verify the installer signature. Check Digital Signatures on a fresh tenant installer."],
  "sophos-signature-untrusted": [30, "Windows does not trust the installer’s signing certificate. Check the guest clock and certificate trust."],
  "sophos-signature-unsigned": [31, "Windows found no signature on the download. Get a fresh installer from the destination tenant."],
  "sophos-signature-mismatch": [32, "The download does not match its signed contents. Get a fresh installer from the destination tenant."],
  "sophos-publisher-unexpected": [33, "The installer has a valid signature from an unrecognized publisher. Verify the package with Sophos."],
  "sophos-installer-exit": [23, "The Sophos installer returned a nonzero exit code. Check its installation log in the guest before retrying."],
  "sophos-deregistration": [24, "The Linux installer finished. Template deregistration could not be confirmed. Inspect the device registration before cloning or retrying."],
};
const beforeDispatch = new Set(["runner-start", "controller-init", "controller-dependency", "guest-transport", "guest-auth", "guest-trust", "guest-preflight",
  "sophos-setup", "sophos-download", "sophos-publisher", "sophos-signature-untrusted", "sophos-signature-unsigned", "sophos-signature-mismatch", "sophos-publisher-unexpected"]);
function diagnosticMessage(key) { return typeof key === "string" && Object.hasOwn(categories, key) ? categories[key][1] : null; }
function diagnosticExit(key) { return typeof key === "string" && Object.hasOwn(categories, key) ? categories[key][0] : null; }
function diagnosticFromExit(code) { return Object.keys(categories).find(key => categories[key][0] === code); }
// Account evidence v1 is shared by the runner and the API. The outer phase and
// process exit code are checked independently by the API before accepting it.
const ACCOUNT_EVIDENCE_VERSION = 1;
const VM_ACCOUNT_STATUSES = {
  list: ["listed", "unverified"],
  create: ["created", "exists", "protected", "unverified"],
  disable: ["disabled", "protected", "absent", "changed", "unverified"],
  reset: ["password-reset", "protected", "absent", "changed", "unverified"],
};
function exactFields(record, keys) {
  return record !== null && typeof record === "object" && !Array.isArray(record) &&
    keys.every(key => Object.hasOwn(record, key)) && Object.keys(record).length === keys.length;
}
function validIdentity(os, identity) {
  if (typeof identity !== "string") return false;
  const uint32 = part => /^(0|[1-9][0-9]{0,9})$/.test(part) && Number(part) <= 4294967295;
  if (os === "linux") return uint32(identity);
  if (identity.length > 184) return false;
  const [prefix, revision, authority, ...sub] = identity.split("-");
  return prefix === "S" && revision === "1" && /^(0|[1-9][0-9]{0,14})$/.test(authority) &&
    Number(authority) <= 281474976710655 && sub.length >= 1 && sub.length <= 15 && sub.every(uint32);
}
function normalizeAccountEvidence(os, action, result, truncate = false) {
  if (!["windows", "linux"].includes(os) || !Object.hasOwn(VM_ACCOUNT_STATUSES, action) ||
      !VM_ACCOUNT_STATUSES[action].includes(result?.status)) return null;
  if (result.status !== "listed") return exactFields(result, ["status"]) ? { status: result.status } : null;
  if (!exactFields(result, ["status", "accounts", "truncated"]) || typeof result.truncated !== "boolean" ||
      !Array.isArray(result.accounts) || (!truncate && result.accounts.length > 128)) return null;
  const accounts = [];
  for (const row of result.accounts.slice(0, 128)) {
    if (!exactFields(row, ["name", "identity", "enabled", "manageable"]) || typeof row.name !== "string" ||
        !row.name.trim() || [...row.name].length > 256 || /[\u0000-\u001f\u007f-\u009f]/.test(row.name) ||
        !row.name.isWellFormed() || !validIdentity(os, row.identity) ||
        ![true, false, null].includes(row.enabled) || typeof row.manageable !== "boolean") return null;
    accounts.push({ name: row.name, identity: row.identity, enabled: row.enabled, manageable: row.manageable });
  }
  return { status: "listed", accounts, truncated: result.truncated || result.accounts.length > accounts.length };
}
const accountDiagnostics = new Set(["runner-start", "runner-load", "runner-exit", "controller-init", "controller-dependency",
  "guest-trust", "execution-unknown", "result-invalid", "interrupted"]);
const accountReadDiagnostics = new Set(["guest-auth", "guest-transport", "guest-preflight", "account-read-denied", "account-helper"]);
function validAccountDiagnostic(action, diagnostic) {
  return Object.hasOwn(VM_ACCOUNT_STATUSES, action) && (accountDiagnostics.has(diagnostic) ||
    (action === "list" && accountReadDiagnostics.has(diagnostic)));
}
function accountReadMessage(diagnostic, os) {
  const guest = os === "windows" ? "Windows" : "The guest";
  if (diagnostic === "guest-auth") return guest + " rejected remote sign-in. Review the account and remote sign-in policy, then verify the saved sign-in.";
  if (diagnostic === "account-read-denied") return "Signed in. This account can’t read local accounts. Review its permission to read local accounts.";
  const reasons = {
    "runner-start": "LabOps couldn’t start the packaged guest runner.",
    "runner-load": "The guest runner couldn’t load a required module.",
    "runner-exit": "The guest runner stopped before reporting a result.",
    "controller-init": "LabOps couldn’t create its private automation workspace.",
    "controller-dependency": "The automation controller is missing a required component.",
    "guest-trust": "The connection failed identity verification. Review the presented certificate or SSH host key.",
    "guest-transport": "The connection to the management endpoint failed. Review its address, port and service.",
    "guest-preflight": "The management connection check was inconclusive.",
    "account-helper": "The account helper did not return a verified list.",
    "result-invalid": "The account report was incomplete or invalid.",
    "interrupted": "The read was interrupted.",
    "execution-unknown": "The runner did not confirm the result.",
  };
  const code = typeof diagnostic === "string" && Object.hasOwn(reasons, diagnostic) ? diagnostic : "execution-unknown";
  return "Accounts couldn’t be read. " + reasons[code] + " You can read accounts again. Reference " + code + ".";
}
const chromeInspectionReasons = {
  "platform-query": "Windows could not report its OS version or processor architecture.",
  "install-paths": "Windows could not identify both system installation paths.",
  "installer-query": "Windows could not check the LabOps staging directory or Windows Installer activity.",
  "browser-verification": "Windows could not read or verify the existing Chrome binary’s version, signature and x64 identity.",
};
const chromeInstallFailures = {
  ...chromeInspectionReasons,
  preflight: "Windows could not complete the Chrome preflight.",
  busy: "Another installer, a LabOps staging directory or a Chrome installation lock is present.",
  privilege: "Windows could not confirm administrator privileges for the guest sign-in.",
  stage: "Windows could not prepare or open the Chrome installer in its private staging directory.",
  download: "The guest could not download the Chrome installer from Google.",
  publisher: "Windows could not verify the installer’s Google signature.",
  installer: "Windows Installer returned an error while installing Google Chrome. Review its installation events in the guest.",
};
const chromeUnverifiedReasons = {
  "installer-observation": "LabOps could not observe Windows Installer finishing. Check Chrome from this request in Activity.",
  "installer-restart": "Windows Installer reported that a restart had started. When the guest is running, check Chrome from this request in Activity.",
  "readback-absent": "Windows Installer finished. Chrome was absent from the system installation paths during verification. Check Chrome from this request in Activity.",
  "readback-verification": "Windows Installer finished. Windows could not read or verify the installed Chrome binary’s version, signature and x64 identity. Check Chrome from this request in Activity.",
};
function validChromeEvidence(phase, result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) return false;
  const status = result.status, keys = new Set(["status"]);
  const versioned = ["present", "installed", "already-installed"].includes(status);
  if (versioned) {
    if (typeof result.version !== "string" || !/^\d{1,5}(?:\.\d{1,5}){3}$/.test(result.version)) return false;
    keys.add("version");
  }
  let reasons;
  if (phase === "software-chrome-inspect") {
    if (!["present", "absent", "busy", "unsupported", "inconclusive"].includes(status)) return false;
    if (status === "inconclusive") reasons = chromeInspectionReasons;
  } else {
    if (!["installed", "already-installed", "failed", "unverified", "unsupported"].includes(status)) return false;
    if (status === "failed") reasons = chromeInstallFailures;
    if (status === "unverified") reasons = chromeUnverifiedReasons;
    if (Object.hasOwn(result, "installerFinished")) {
      if (status !== "unverified" || result.installerFinished !== true) return false;
      keys.add("installerFinished");
    }
    if (Object.hasOwn(result, "cleanupPending")) {
      if (!["installed", "failed", "unverified"].includes(status) || result.cleanupPending !== true) return false;
      keys.add("cleanupPending");
    }
    if (Object.hasOwn(result, "rebootRequired")) {
      if (!["installed", "unverified"].includes(status) || typeof result.rebootRequired !== "boolean") return false;
      keys.add("rebootRequired");
    }
  }
  if (Object.hasOwn(result, "reason")) {
    if (!reasons || typeof result.reason !== "string" || !Object.hasOwn(reasons, result.reason)) return false;
    if (status === "unverified" && result.reason.startsWith("readback-") !== (result.installerFinished === true)) return false;
    keys.add("reason");
  }
  return Object.keys(result).length === keys.size && Object.keys(result).every(key => keys.has(key));
}
function validSophosInspectionFacts(facts, local, hasMac) {
  const unread = ["inaccessible", "failed"];
  const values = {
    hardware: !hasMac ? ["unknown"] : ["matches", "different", "unknown", ...unread],
    tenant: ["matches", "different", "missing", "unknown", ...unread],
    endpoint: [...(local ? ["present"] : ["matches", "different"]), "missing", "unknown", ...unread],
    components: ["detected", "none-found", ...unread], services: ["running", "stopped", "missing", "incomplete", ...unread],
    tamper: ["on", "off", "missing", "unknown", ...unread], edition: ["computer", "server", "unknown", ...unread],
    installer: ["idle", "busy", ...unread],
  };
  const pinnedSource = !local && facts?.tenant === "different" && facts?.endpoint === "different" &&
    typeof facts.registrationHash === "string" && /^[a-f0-9]{64}$/.test(facts.registrationHash);
  return facts !== null && typeof facts === "object" && !Array.isArray(facts) &&
    Object.keys(facts).length === Object.keys(values).length + (pinnedSource ? 1 : 0) &&
    Object.entries(values).every(([key, allowed]) => Object.hasOwn(facts, key) && allowed.includes(facts[key]));
}
module.exports = {
  ACCOUNT_EVIDENCE_VERSION, normalizeAccountEvidence, validAccountDiagnostic, accountReadMessage, exactFields, validIdentity,
  validChromeEvidence, validSophosInspectionFacts, chromeInspectionReasons, chromeInstallFailures, chromeUnverifiedReasons,
  beforeDispatch, diagnosticMessage, diagnosticExit, diagnosticFromExit,
};
