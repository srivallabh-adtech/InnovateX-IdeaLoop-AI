// Nexus Desktop - Electron main process
const { app, BrowserWindow, ipcMain, dialog, Notification, session, shell } = require("electron");
const fs = require("fs");
const path = require("path");
const { Agent } = require("./agent");
const localai = require("./localai");
const tts = require("./tts");

app.commandLine.appendSwitch("disable-renderer-backgrounding"); // keep live socket + agent snappy
const SETTINGS = () => path.join(app.getPath("userData"), "settings.json");
let win;
const agents = new Map(); // ticketId -> Agent

// Default server address: preset by scripts/build-desktop.ps1 (resources/server.json), else this PC.
function presetServer() {
  const f = app.isPackaged ? path.join(process.resourcesPath, "server.json") : path.join(__dirname, "server.json");
  try { return JSON.parse(fs.readFileSync(f, "utf8").replace(/^﻿/, "")).server || "http://localhost:8000"; } catch { return "http://localhost:8000"; }
}
function readSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS(), "utf8")); } catch { return { server: presetServer() }; }
}
function writeSettings(s) {
  fs.mkdirSync(path.dirname(SETTINGS()), { recursive: true });
  fs.writeFileSync(SETTINGS(), JSON.stringify(s, null, 2));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 980, minHeight: 640,
    backgroundColor: "#03060c", title: "Nexus Desktop", show: false, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.once("ready-to-show", () => win.show());
  win.loadFile(path.join(__dirname, "renderer", "index.html"));
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: "deny" }; });
}

// One copy only: a second launch would start a second built-in AI on the same ports and fight over the
// settings file. It just brings the open window to the front instead.
const firstCopy = app.requestSingleInstanceLock();
if (!firstCopy) app.quit();
app.on("second-instance", () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
});

app.whenReady().then(() => {
  if (!firstCopy) return;
  // microphone for voice ideas; nothing else
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === "media" || perm === "notifications"));
  createWindow();
  localai.onState((st) => win?.webContents.send("localai:state", st));
  // The coding agent uses the Nexus server's AI (whatever the admin set in AI Settings) unless this PC
  // chose "Built-in"; only then is the local model started (and downloaded once if this build lacks it).
  if (readSettings().agentAI === "builtin") localai.boot();
  app.on("activate", () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});
app.on("window-all-closed", () => { for (const a of agents.values()) a.stop(); localai.stop(); if (process.platform !== "darwin") app.quit(); });
app.on("will-quit", () => { localai.stop(); tts.stop(); });

// spoken replies with Windows' own voices (e.g. Microsoft Heera, English India); see tts.js
ipcMain.handle("tts:voices", () => tts.voices().catch(() => []));
ipcMain.handle("tts:synth", (_e, { text, voice }) => tts.synth(text, voice));
ipcMain.handle("localai:state", () => localai.state());
ipcMain.handle("localai:boot", () => localai.boot());
ipcMain.handle("localai:structure", (_e, { text, department }) => localai.structure(text, department));

ipcMain.handle("settings:get", () => readSettings());
ipcMain.handle("settings:set", (_e, s) => { writeSettings({ ...readSettings(), ...s }); return readSettings(); });
ipcMain.handle("dialog:file", async (_e, filters) => {
  const r = await dialog.showOpenDialog(win, { properties: ["openFile"], filters: filters || [{ name: "Spreadsheets", extensions: ["xlsx", "xlsm", "csv"] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  const p = r.filePaths[0];
  const size = fs.statSync(p).size;
  if (size > 5 * 1024 * 1024) return { name: path.basename(p), error: `The file is ${(size / 1048576).toFixed(1)} MB; the limit is 5 MB.` };
  return { name: path.basename(p), data: fs.readFileSync(p).toString("base64") };
});
ipcMain.handle("dialog:save", async (_e, { name, data }) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath("downloads"), name),
    filters: [{ name: "Excel workbook", extensions: ["xlsx"] }] });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, Buffer.from(data, "base64"));
  shell.showItemInFolder(r.filePath);
  return r.filePath;
});
ipcMain.handle("dialog:folder", async () => {
  const r = await dialog.showOpenDialog(win, { properties: ["openDirectory", "createDirectory"], title: "Choose the workspace folder for this idea" });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle("notify", (_e, { title, body }) => { if (Notification.isSupported()) new Notification({ title, body, silent: false }).show(); });
ipcMain.handle("open:folder", (_e, p) => shell.openPath(p));

ipcMain.handle("agent:start", async (_e, opts) => {
  if (agents.get(opts.ticketId)?.running) return { ok: false, error: "Agent already running for this ticket" };
  const useBuiltIn = readSettings().agentAI === "builtin";
  const agent = new Agent({ ...opts, llm: useBuiltIn ? localai.chat : null, emit: (ev) => win?.webContents.send("agent:event", { ticketId: opts.ticketId, ...ev }) });
  agents.set(opts.ticketId, agent);
  agent.run()
    .catch((err) => win?.webContents.send("agent:event", { ticketId: opts.ticketId, type: "error", text: String(err?.message || err) }))
    .finally(() => { agent.running = false; });   // a crashed run must not block starting the agent again
  return { ok: true };
});
ipcMain.handle("agent:stop", (_e, ticketId) => { agents.get(ticketId)?.stop(); return { ok: true }; });
// a message from the prompt box while the agent runs (it reads it at its next step)
ipcMain.handle("agent:say", (_e, { ticketId, text }) => {
  const a = agents.get(ticketId);
  if (!a?.running) return { ok: false, error: "The agent is not running" };
  a.say(text);
  return { ok: true };
});
ipcMain.handle("agent:approve", (_e, { ticketId, id, ok }) => { agents.get(ticketId)?.resolveApproval(id, ok); return { ok: true }; });
