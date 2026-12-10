// Spoken replies with Windows' own voices (main process). One PowerShell helper (tts.ps1) stays running and
// turns each sentence into WAV audio with the OneCore voices, e.g. Microsoft Heera / Ravi (English, India),
// which Chromium's speechSynthesis cannot use. Windows only; elsewhere the renderer falls back to speechSynthesis.
const fs = require("fs");
const path = require("path");
const readline = require("readline");
const { spawn } = require("child_process");

let proc = null, seq = 0, failed = null;
const waiting = new Map();   // request id -> { resolve, reject, timer }

function start() {
  if (proc) return proc;
  if (process.platform !== "win32") throw new Error("Windows voices are only available on Windows");
  if (failed) throw failed;
  // read the script ourselves (it is inside the app archive when packaged) and hand it to PowerShell
  const script = fs.readFileSync(path.join(__dirname, "tts.ps1"), "utf8");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  proc = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
    { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  readline.createInterface({ input: proc.stdout }).on("line", (line) => {
    let r; try { r = JSON.parse(line); } catch { return; }
    const w = waiting.get(r.id);
    if (!w) return;
    waiting.delete(r.id); clearTimeout(w.timer);
    r.error ? w.reject(new Error(r.error)) : w.resolve(r);
  });
  proc.stderr.on("data", () => {});
  proc.on("error", (e) => { failed = e; });
  proc.on("exit", () => {
    proc = null;
    for (const [, w] of waiting) { clearTimeout(w.timer); w.reject(new Error("The speech helper stopped")); }
    waiting.clear();
  });
  return proc;
}

function ask(req, ms = 15000) {
  const p = start();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error("The speech helper did not answer")); }, ms);
    waiting.set(id, { resolve, reject, timer });
    p.stdin.write(JSON.stringify({ id, ...req }) + "\n");
  });
}

/** The Windows voices on this PC: [{ name, lang, gender }]. */
async function voices() { return (await ask({ cmd: "voices" }, 20000)).voices || []; }
/** One sentence as WAV audio (base64). */
async function synth(text, voice) { return (await ask({ text: String(text).slice(0, 1500), voice: voice || "" })).wav; }
function stop() { try { proc?.stdin.end(); proc?.kill(); } catch {} proc = null; }

module.exports = { voices, synth, stop };
