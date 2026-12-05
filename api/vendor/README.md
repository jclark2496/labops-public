# Vendored WebAuthn libraries

LabOps has no npm install step, so the passkey libraries are vendored as built files.

| File | What it is |
| --- | --- |
| `simplewebauthn-server.js` | [`@simplewebauthn/server`](https://github.com/MasterKale/SimpleWebAuthn) 13.3.3 (MIT), bundled with its dependencies by esbuild into one CommonJS file (minified, Node 20 target). It exports `generateRegistrationOptions`, `verifyRegistrationResponse`, `generateAuthenticationOptions` and `verifyAuthenticationResponse`. |
| `../../nginx/html/vendor/simplewebauthn-browser.umd.min.js` | [`@simplewebauthn/browser`](https://github.com/MasterKale/SimpleWebAuthn) 13.3.0 (MIT), the library's own UMD build. It defines `window.SimpleWebAuthnBrowser`. |
| `THIRD_PARTY_LICENSES.txt` | The license text of each bundled package. |

The 13.x line is used because 14.x needs Node 22 and the API image runs Node 20.

## Rebuild

```sh
mkdir build && cd build && npm init -y
npm i @simplewebauthn/server@13.3.3 @simplewebauthn/browser@13.3.0 esbuild
cat > entry.js <<'JS'
const s = require("@simplewebauthn/server");
module.exports = {
  generateRegistrationOptions: s.generateRegistrationOptions,
  verifyRegistrationResponse: s.verifyRegistrationResponse,
  generateAuthenticationOptions: s.generateAuthenticationOptions,
  verifyAuthenticationResponse: s.verifyAuthenticationResponse,
};
JS
npx esbuild entry.js --bundle --platform=node --target=node20 --format=cjs --minify --legal-comments=none \
  --outfile=../api/vendor/simplewebauthn-server.js
cp node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js ../nginx/html/vendor/simplewebauthn-browser.umd.min.js
```

`npm audit --omit=dev` reported no known vulnerabilities for these versions when they were vendored.
