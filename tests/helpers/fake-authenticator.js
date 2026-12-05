"use strict";
/* A software WebAuthn authenticator for tests: makes the same bytes a real passkey would (ES256 key,
   "none" attestation, user verification flag set) so the real verification code runs against them. */
const crypto = require("node:crypto");

const b64u = (b) => Buffer.from(b).toString("base64url");
function cborBytes(buffer) {
  const n = buffer.length;
  const head = n < 24 ? Buffer.from([0x40 + n]) : n < 256 ? Buffer.from([0x58, n]) : Buffer.from([0x59, n >> 8, n & 255]);
  return Buffer.concat([head, buffer]);
}
const cborText = (text) => Buffer.concat([Buffer.from([0x60 + text.length]), Buffer.from(text)]);

class FakeAuthenticator {
  constructor({ userVerified = true } = {}) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.privateKey = privateKey;
    this.jwk = publicKey.export({ format: "jwk" });
    this.credentialId = crypto.randomBytes(32);
    this.counter = 0;
    this.userVerified = userVerified;
    this.userHandle = null;
  }
  get id() { return b64u(this.credentialId); }
  rpIdHash(rpId) { return crypto.createHash("sha256").update(rpId).digest(); }
  flags(attested) { return 0x01 | (this.userVerified ? 0x04 : 0) | (attested ? 0x40 : 0); }
  coseKey() {
    return Buffer.concat([Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]), Buffer.from(this.jwk.x, "base64url"),
      Buffer.from([0x22, 0x58, 0x20]), Buffer.from(this.jwk.y, "base64url")]);
  }
  clientData(type, challenge, origin) {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }
  /* options: the registration options JSON from the server. */
  register({ options, origin, rpId = options.rp.id }) {
    this.userHandle = options.user.id;
    const counter = Buffer.alloc(4);
    const authData = Buffer.concat([this.rpIdHash(rpId), Buffer.from([this.flags(true)]), counter, Buffer.alloc(16),
      Buffer.from([this.credentialId.length >> 8, this.credentialId.length & 255]), this.credentialId, this.coseKey()]);
    const attestationObject = Buffer.concat([Buffer.from([0xa3]), cborText("fmt"), cborText("none"), cborText("attStmt"), Buffer.from([0xa0]),
      cborText("authData"), cborBytes(authData)]);
    return { id: this.id, rawId: this.id, type: "public-key", authenticatorAttachment: "platform", clientExtensionResults: {},
      response: { clientDataJSON: b64u(this.clientData("webauthn.create", options.challenge, origin)), attestationObject: b64u(attestationObject), transports: ["internal"] } };
  }
  /* options: the authentication options JSON from the server. */
  assert({ options, origin, rpId = options.rpId, counter = undefined }) {
    this.counter = counter === undefined ? this.counter + 1 : counter;
    const count = Buffer.alloc(4); count.writeUInt32BE(this.counter);
    const authData = Buffer.concat([this.rpIdHash(rpId), Buffer.from([this.flags(false)]), count]);
    const clientDataJSON = this.clientData("webauthn.get", options.challenge, origin);
    const signature = crypto.sign("sha256", Buffer.concat([authData, crypto.createHash("sha256").update(clientDataJSON).digest()]), this.privateKey);
    return { id: this.id, rawId: this.id, type: "public-key", authenticatorAttachment: "platform", clientExtensionResults: {},
      response: { clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(authData), signature: b64u(signature), userHandle: this.userHandle } };
  }
}
module.exports = { FakeAuthenticator };
