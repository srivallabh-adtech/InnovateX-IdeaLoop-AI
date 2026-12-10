// Built-in AI for Nexus Desktop: llama.cpp (llama-server.exe) + the Qwen2.5-Coder GGUF model. Optional: it
// starts only when the user picks "Built-in" as the agent model (the default is the Nexus server's AI).
// The offline build ships both inside the app (desktop/runtime -> resources/runtime); the standard (lite)
// build does not, so the first use downloads them once (SHA-256 verified) into the user's AppData.
const { app } = require("electron");
const crypto = require("crypto");
const fs = require("fs");
const https = require("https");
const path = require("path");
const { spawn, execFile } = require("child_process");

const MODEL_KEY = "desktop-coder";
const PORT = 18091;
const dev = !app.isPackaged;
const bundled = dev ? path.join(__dirname, "runtime") : path.join(process.resourcesPath, "runtime");
const userRuntime = () => path.join(app.getPath("userData"), "runtime");

const manifest = JSON.parse(fs.readFileSync(path.join(bundled, "manifest.json"), "utf8"));
const model = manifest.models[MODEL_KEY];

// shipped: this build has the model inside (offline build); otherwise picking Built-in downloads it once
const shipped = fs.existsSync(path.join(bundled, "models", model.file));
const state = { phase: "idle", detail: "", progress: null, error: null, ready: false, model: model.label, port: PORT, shipped };
let proc = null, listeners = [], booting = null;
const set = (patch) => { Object.assign(state, patch); listeners.forEach((f) => f({ ...state })); return { ...state }; };

function findExe(dir) {
  if (!fs.existsSync(dir)) return null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name.toLowerCase() === "llama-server.exe") return p;
    if (e.isDirectory()) { const r = findExe(p); if (r) return r; }
  }
  return null;
}

function sha256(file) {
  return new Promise((res, rej) => {
    const h = crypto.createHash("sha256");
    fs.createReadStream(file).on("data", (d) => h.update(d)).on("end", () => res(h.digest("hex"))).on("error", rej);
  });
}

function get(url, headers, redirects = 0) {
  return new Promise((res, rej) => {
    https.get(url, { headers: { "User-Agent": "nexus-desktop", ...headers } }, (r) => {
      if ([301, 302, 303, 307, 308].includes(r.statusCode) && r.headers.location && redirects < 8) {
        r.resume(); return res(get(new URL(r.headers.location, url).toString(), headers, redirects + 1));
      }
      if (r.statusCode !== 200 && r.statusCode !== 206) { r.resume(); return rej(new Error(`HTTP ${r.statusCode} for ${url}`)); }
      res(r);
    }).on("error", rej);
  });
}

// Resumable download with progress, verified against the manifest checksum.
async function download(item, dest, label) {
  if (fs.existsSync(dest) && fs.statSync(dest).size === item.size) return dest;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = dest + ".part";
  let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
  if (have > item.size) { fs.unlinkSync(part); have = 0; }
  set({ phase: "downloading", detail: label, progress: Math.round((have / item.size) * 1000) / 10 });
  const r = await get(item.url, have ? { Range: `bytes=${have}-` } : {});
  if (r.statusCode === 200 && have) { fs.unlinkSync(part); have = 0; }
  await new Promise((res, rej) => {
    const out = fs.createWriteStream(part, { flags: "a" });
    let last = 0;
    r.on("data", (c) => {
      have += c.length;
      if (Date.now() - last > 400) { last = Date.now(); set({ progress: Math.round((have / item.size) * 1000) / 10 }); }
    });
    r.on("error", rej); out.on("error", rej); out.on("finish", res);
    r.pipe(out);
  });
  set({ detail: `Verifying ${label}`, progress: 100 });
  if ((await sha256(part)) !== item.sha256) { fs.unlinkSync(part); throw new Error(`Checksum mismatch for ${label}; please retry.`); }
  fs.renameSync(part, dest);
  return dest;
}

async function ensureExe() {
  let exe = findExe(path.join(bundled, "llama")) || findExe(path.join(userRuntime(), "llama"));
  if (exe) return exe;
  // Not shipped with this build: fetch the pinned llama.cpp release once.
  const item = manifest.llama_cpp;
  const zip = await download(item, path.join(userRuntime(), "downloads", item.file), `llama.cpp ${item.build}`);
  set({ detail: "Unpacking llama.cpp" });
  const dest = path.join(userRuntime(), "llama");
  await new Promise((res, rej) => execFile("powershell.exe", ["-NoProfile", "-Command",
    `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`],
    (err) => (err ? rej(err) : res())));
  exe = findExe(dest);
  if (!exe) throw new Error("llama-server.exe not found in the llama.cpp download");
  return exe;
}

async function ensureModel() {
  const shipped = path.join(bundled, "models", model.file);
  if (fs.existsSync(shipped) && fs.statSync(shipped).size === model.size) return shipped;   // normal case: inside the app
  return download(model, path.join(userRuntime(), "models", model.file), model.label);
}

async function healthy() {
  try { return (await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; }
}

async function boot() {
  if (state.ready) return state;
  if (booting) return booting;
  booting = (async () => {
    try {
      set({ error: null });
      if (await healthy()) return set({ phase: "ready", ready: true, detail: "Built-in AI ready", progress: null });
      const exe = await ensureExe();
      const gguf = await ensureModel();
      set({ phase: "loading", detail: "Loading model into memory", progress: null });
      const logDir = path.join(userRuntime(), "logs");
      fs.mkdirSync(logDir, { recursive: true });
      const log = fs.openSync(path.join(logDir, "desktop-ai.log"), "a");
      proc = spawn(exe, ["-m", gguf, "--host", "127.0.0.1", "--port", String(PORT), "-c", String(model.ctx || 16384), "-np", "1", "--jinja"],
        { cwd: path.dirname(exe), windowsHide: true, stdio: ["ignore", log, log] });
      proc.on("exit", (code) => { proc = null; if (state.ready) set({ ready: false, phase: "error", error: `AI process stopped (code ${code}); restart Nexus Desktop` }); });
      for (let i = 0; i < 600; i++) {
        if (!proc) throw new Error("llama-server exited while loading; see logs/desktop-ai.log");
        if (await healthy()) return set({ phase: "ready", ready: true, detail: "Built-in AI ready", progress: null });
        await new Promise((r) => setTimeout(r, 500));
      }
      throw new Error("Built-in AI did not start in time");
    } catch (e) {
      set({ phase: "error", error: e.message, progress: null });
    } finally { booting = null; }
    return state;
  })();
  return booting;
}

async function completion(messages, responseFormat, maxTokens = 2048) {
  if (!state.ready) await boot();
  if (!state.ready) throw new Error(`Built-in AI not ready: ${state.error || state.detail || state.phase}`);
  const r = await fetch(`http://127.0.0.1:${PORT}/v1/chat/completions`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages, temperature: 0.1, max_tokens: maxTokens, ...(responseFormat ? { response_format: responseFormat } : {}) }),
  });
  if (!r.ok) throw new Error(`Built-in AI error ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return (await r.json()).choices[0].message.content;
}

module.exports = {
  state: () => ({ ...state }),
  onState: (f) => { listeners.push(f); return () => (listeners = listeners.filter((x) => x !== f)); },
  boot,
  stop: () => { if (proc) proc.kill(); proc = null; },
  // Agent turns: one JSON object per reply, constrained to `schema` when given.
  chat: async (messages, schema) => ({
    content: await completion(messages, schema ? { type: "json_schema", json_schema: { name: "AgentReply", schema } } : { type: "json_object" }),
    provider: "built-in", model: model.label }),
  // Voice fallback: transcript -> structured idea, schema-constrained.
  structure: async (text, department) => JSON.parse(await completion([
    { role: "system", content: "Convert an employee's spoken idea into a structured submission. Keep their meaning; do not invent numbers. Title max 8 words. JSON only." },
    { role: "user", content: `Department hint: ${department || ""}\nTranscript: ${text}` },
  ], { type: "json_schema", json_schema: { name: "StructuredIdea", schema: {
    type: "object", required: ["title", "department", "description", "expected_impact"],
    properties: { title: { type: "string" }, department: { type: "string" }, description: { type: "string" }, expected_impact: { type: "string" } },
  } } }, 600)),
};
