// Before a desktop build: make sure desktop/server.json (the app's default server address) exists.
// scripts/build-desktop.ps1 -Server writes the company's address; without it the default is this PC.
const fs = require("fs");
const path = require("path");

const f = path.join(__dirname, "server.json");
if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify({ server: "http://localhost:8000" }, null, 2));
