// Prepares desktop/runtime so the desktop app can ship its built-in AI fully offline:
//   runtime/llama/   llama-server.exe + the DLLs it needs (llama.cpp, MIT)
//   runtime/models/  Qwen2.5-Coder-3B-Instruct GGUF (the implementation agent's model)
// Everything comes from runtime/manifest.json and is checked against its SHA-256. Safe to re-run:
// files that are already present and correct are kept. Run: npm run fetch-ai (npm run dist runs it too).
const crypto = require("crypto");
const fs = require("fs");
const https = require("https");
const path = require("path");

// the app's default server address (build-desktop.ps1 -Server writes the company's); keep a default so the build always has one
if (!fs.existsSync(path.join(__dirname, "server.json")))
  fs.writeFileSync(path.join(__dirname, "server.json"), JSON.stringify({ server: "http://localhost:8000" }, null, 2));
const { execFileSync } = require("child_process");

const RT = path.join(__dirname, "runtime");
const manifest = JSON.parse(fs.readFileSync(path.join(RT, "manifest.json"), "utf8"));
// llama-server.exe and the libraries it loads; the other llama.cpp tools are not shipped.
const KEEP = [/^llama-server\.exe$/i, /^llama-server-impl\.dll$/i, /^llama-common\.dll$/i, /^llama\.dll$/i,
  /^mtmd\.dll$/i, /^ggml.*\.dll$/i, /^libomp\.dll$/i, /^LICENSE/i];

const sha256 = (file) => new Promise((res, rej) => {
  const h = crypto.createHash("sha256");
  fs.createReadStream(file).on("data", (d) => h.update(d)).on("end", () => res(h.digest("hex"))).on("error", rej);
});

function get(url, headers, n = 0) {
  return new Promise((res, rej) => https.get(url, { headers: { "User-Agent": "nexus-desktop-build", ...headers } }, (r) => {
    if ([301, 302, 303, 307, 308].includes(r.statusCode) && r.headers.location && n < 8) {
      r.resume(); return res(get(new URL(r.headers.location, url).toString(), headers, n + 1));
    }
    if (r.statusCode !== 200 && r.statusCode !== 206) { r.resume(); return rej(new Error(`HTTP ${r.statusCode} for ${url}`)); }
    res(r);
  }).on("error", rej));
}

async function fetchFile(item, dest) {
  if (fs.existsSync(dest) && fs.statSync(dest).size === item.size) return dest;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = dest + ".part";
  let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
  const r = await get(item.url, have ? { Range: `bytes=${have}-` } : {});
  if (r.statusCode === 200) { have = 0; fs.rmSync(part, { force: true }); }
  await new Promise((res, rej) => {
    let last = 0;
    r.on("data", (c) => {
      have += c.length;
      if (Date.now() - last > 2000) { last = Date.now(); process.stdout.write(`\r  ${item.file}: ${(have / item.size * 100).toFixed(1)}%   `); }
    });
    const out = fs.createWriteStream(part, { flags: "a" });
    r.on("error", rej); out.on("error", rej); out.on("finish", res);
    r.pipe(out);
  });
  process.stdout.write(`\r  ${item.file}: verifying...        \n`);
  if ((await sha256(part)) !== item.sha256) { fs.rmSync(part); throw new Error(`Checksum mismatch for ${item.file}; run again.`); }
  fs.renameSync(part, dest);
  return dest;
}

async function main() {
  const llamaDir = path.join(RT, "llama");
  if (!fs.existsSync(path.join(llamaDir, "llama-server.exe"))) {
    console.log(`llama.cpp ${manifest.llama_cpp.build}...`);
    const zip = await fetchFile(manifest.llama_cpp, path.join(RT, "downloads", manifest.llama_cpp.file));
    const tmp = path.join(RT, "llama.tmp");
    fs.rmSync(tmp, { recursive: true, force: true });
    execFileSync("powershell.exe", ["-NoProfile", "-Command",
      `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${tmp.replace(/'/g, "''")}' -Force`]);
    fs.mkdirSync(llamaDir, { recursive: true });
    for (const f of fs.readdirSync(tmp)) if (KEEP.some((k) => k.test(f))) fs.copyFileSync(path.join(tmp, f), path.join(llamaDir, f));
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(path.join(RT, "downloads"), { recursive: true, force: true });
  }
  const m = manifest.models["desktop-coder"];
  console.log(`${m.label}...`);
  await fetchFile(m, path.join(RT, "models", m.file));
  console.log("Desktop AI ready in", RT);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
