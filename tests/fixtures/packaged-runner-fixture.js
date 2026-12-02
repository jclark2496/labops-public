"use strict";
const https = require("https"), fs = require("fs");
const server = https.createServer({ key: fs.readFileSync("/fixture/fixture.key"), cert: fs.readFileSync("/fixture/fixture.crt") }, (req, res) => {
  let raw = "";
  req.on("data", chunk => raw += chunk);
  req.on("end", () => {
    const body = JSON.parse(raw);
    fs.writeFileSync("/fixture/received.json", JSON.stringify({ body, authorizationPresent: /^Basic /.test(req.headers.authorization || "") }));
    res.writeHead(200, { "content-type": "application/json" }); res.end('{"ok":true}');
    setTimeout(() => server.close(), 20);
  });
});
server.listen(18443, "127.0.0.1", () => fs.writeFileSync("/fixture/ready", "ready"));
