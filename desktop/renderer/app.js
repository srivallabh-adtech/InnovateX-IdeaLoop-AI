// Nexus Desktop renderer - vanilla JS for instant startup.
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const S = { server: "", token: "", user: null, ws: null, mine: [], tickets: [], sel: null, ticket: null, workspace: {}, running: {}, instr: {}, ran: {} };

// ------------------------------------------------------------------ api
async function api(path, { method, body, form } = {}) {
  const headers = {};
  if (S.token) headers.Authorization = `Bearer ${S.token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const r = await fetch(`${S.server}/api${path}`, { method: method || (body !== undefined || form ? "POST" : "GET"), headers, body: form || (body !== undefined ? JSON.stringify(body) : undefined) });
  if (!r.ok) {
    let m = r.statusText, detail = null;
    try { const j = await r.json(); detail = j.detail; m = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail); } catch {}
    if (r.status === 401 && S.user && !path.startsWith("/auth/")) await endSession(/expired|ended/i.test(m));
    if (r.status === 403 && r.headers.get("x-nexus-password-change") === "required" && S.user) { showPasswordChange(true); }
    throw Object.assign(new Error(m), { status: r.status, detail });
  }
  return r.json();
}
function toast(title, body = "", tone = "hud") {
  const el = document.createElement("div");
  el.className = "toast"; el.style.borderColor = { hud: "#22d3ee66", ok: "#34d39966", bad: "#f8717166", warn: "#fbbf2466" }[tone];
  el.innerHTML = `<b>${esc(title)}</b><span class="tiny muted">${esc(body)}</span>`;
  $("#toasts").append(el); setTimeout(() => el.remove(), 5200);
}
const avatar = (name) => {
  const hue = [...(name || "?")].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
  const init = (name || "?").split(" ").slice(-2).map((x) => x[0]).join("");
  return `<div class="avatar" style="background:linear-gradient(135deg,hsl(${hue} 70% 45%),hsl(${(hue + 40) % 360} 70% 35%))">${esc(init)}</div>`;
};
// CSS variables, so score colours follow the light / dark theme
const tone = (s) => (s == null ? "var(--mut)" : s >= 70 ? "var(--ok)" : s >= 50 ? "var(--hud)" : s >= 35 ? "var(--warn)" : "var(--bad)");
const chip = (status) => `<span class="chip s-${status.replace(/ /g, "-")}">● ${esc(status)}</span>`;

// ------------------------------------------------------------------ login
// Sign out locally (token removed) and show the sign-in screen; `expired` explains why.
async function endSession(expired) {
  S.user = null; S.token = "";
  await window.nexus.setSettings({ token: null, user: null, expires_at: null });
  if (expired) localStorage.setItem("nexus.expired", "1");
  location.reload();
}
async function boot() {
  const st = await window.nexus.getSettings();
  $("#server").value = st.server || "http://localhost:8000";
  if (localStorage.getItem("nexus.expired")) {
    localStorage.removeItem("nexus.expired");
    $("#login-note").textContent = "Your session ended. Please sign in again.";
  }
  if (st.token && st.user) {
    S.server = st.server; S.token = st.token; S.user = st.user;
    try {
      const me = await api("/me"); S.expiresAt = me.expires_at;
      return me.must_change_password ? showPasswordChange(true) : enter();
    } catch { S.user = null; S.token = ""; }
  }
  connect();
}
async function connect() {
  S.server = $("#server").value.trim().replace(/\/$/, "");
  $("#personas").innerHTML = `<p class="muted tiny">Connecting…</p>`;
  try {
    // The web portal (port 3000) forwards /api/* to the API, so /users answers there too, but it does not
    // forward the live-update socket. Check the socket first so a wrong address fails here, not silently later.
    if (!(await socketReachable(S.server))) {
      const u = new URL(S.server);
      const hint = u.port === "3000" ? ` Port 3000 is the web portal; the desktop app needs the API, for example ${u.protocol}//${u.hostname}:8000.` : "";
      $("#personas").innerHTML = `<p class="bad tiny">Cannot reach the Nexus API at ${esc(S.server)}: no live-update connection (/ws).${esc(hint)}</p>`;
      if (u.port === "3000") {   // offer (never apply silently) the API address on the same machine
        const api = `${u.protocol}//${u.hostname}:8000`;
        if (await socketReachable(api)) {
          $("#personas").insertAdjacentHTML("beforeend", `<button class="btn ghost" id="use-api">Use ${esc(api)}</button>`);
          $("#use-api").onclick = () => { $("#server").value = api; connect(); };
        }
      }
      return;
    }
    await api("/auth/policy");   // a Nexus API answers this without signing in
    $("#personas").innerHTML = `<p class="ok tiny">Connected to ${esc(S.server)}</p>`;
    $("#signin").classList.remove("hidden");
    const st = await window.nexus.getSettings();
    if (st.last_email && !$("#li-email").value) $("#li-email").value = st.last_email;
    ($("#li-email").value ? $("#li-pass") : $("#li-email")).focus();
  } catch (e) { $("#signin").classList.add("hidden"); $("#personas").innerHTML = `<p class="bad tiny">Cannot reach ${esc(S.server)}: ${esc(e.message)}</p>`; }
}
function socketReachable(server, ms = 4000) {
  return new Promise((resolve) => {
    let ws;
    const done = (ok) => { clearTimeout(t); try { ws && ws.close(); } catch {} resolve(ok); };
    const t = setTimeout(() => done(false), ms);
    try { ws = new WebSocket(server.replace(/^http/, "ws") + "/ws"); } catch { return done(false); }
    ws.onopen = () => done(true);
    ws.onerror = () => done(false);
  });
}
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
function fieldError(id, msg) {
  $(id).classList.toggle("invalid", !!msg);
  $(id).querySelector(".msg").textContent = msg || "";
}
async function saveSession(r) {
  S.token = r.token; S.user = r.user; S.expiresAt = r.expires_at;
  await window.nexus.setSettings({ server: S.server, token: S.token, user: S.user, expires_at: r.expires_at, last_email: r.user.email });
}
async function login(e) {
  e.preventDefault();
  const email = $("#li-email").value.trim(), password = $("#li-pass").value;
  fieldError("#fl-email", !email ? "Enter your work email" : !EMAIL_RE.test(email) ? "Enter a valid email address, like name@company.com" : "");
  fieldError("#fl-pass", password ? "" : "Enter your password");
  $("#signin-error").classList.add("hidden");
  if (!email || !EMAIL_RE.test(email) || !password) return;
  const btn = $("#signin-btn"); btn.disabled = true; btn.textContent = "Signing in…";
  try {
    const r = await api("/auth/login", { body: { email, password } });
    await saveSession(r);
    $("#li-pass").value = "";
    if (r.must_change_password) showPasswordChange(true); else enter();
  } catch (err) {
    $("#signin-error").textContent = err.status === 422 ? "Enter your email and password." : err.message;
    $("#signin-error").classList.remove("hidden");
    $("#li-pass").value = ""; $("#li-pass").focus();
  } finally { btn.disabled = false; btn.textContent = "Sign in"; }
}
$("#signin").onsubmit = login;
$$("[data-eye]").forEach((b) => (b.onclick = () => {
  const ids = b.dataset.eye.split(","), show = $("#" + ids[0]).type === "password";
  ids.forEach((id) => ($("#" + id).type = show ? "text" : "password"));
}));

// ------------------------------------------------------------------ password change
// Same rules as server/app/auth.py (password_problems); the server checks again.
function passwordChecks(pw) {
  const low = pw.toLowerCase();
  const parts = [(S.user?.email || "").split("@")[0], ...(S.user?.name || "").replace(/\./g, " ").split(/\s+/)].map((w) => w.toLowerCase()).filter((w) => w.length >= 3);
  return [
    ["10-128 characters", pw.length >= 10 && pw.length <= 128],
    ["An uppercase letter (A-Z)", /[A-Z]/.test(pw)],
    ["A lowercase letter (a-z)", /[a-z]/.test(pw)],
    ["A number (0-9)", /[0-9]/.test(pw)],
    ["A symbol such as ! @ # $ % - _", /[^A-Za-z0-9\s]/.test(pw)],
    ["Not your email name or your name", !!pw && !parts.some((w) => low.includes(w))],
  ];
}
function drawRules() {
  const pw = $("#pw-new").value;
  $("#pw-rules").innerHTML = passwordChecks(pw).map(([l, ok]) => `<li class="${ok ? "ok" : ""}">${ok ? "✓" : "✕"} ${esc(l)}</li>`).join("");
  let lvl = 0;
  if (pw.length >= 10) lvl++; if (pw.length >= 14) lvl++;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) lvl++; if (/[0-9]/.test(pw) && /[^A-Za-z0-9\s]/.test(pw)) lvl++;
  $("#pw-meter").className = "meter" + (lvl ? " l" + lvl : "");
}
let pwForced = false;
function showPasswordChange(forced) {
  pwForced = forced;
  $("#login").classList.add("hidden"); $("#app").classList.add("hidden"); $("#pwc").classList.remove("hidden");
  $("#pwc-title").textContent = forced ? `Welcome, ${(S.user?.name || "").split(" ")[0]}` : "Change your password";
  $("#pwc-sub").textContent = forced ? "CHOOSE YOUR OWN PASSWORD TO CONTINUE" : "THIS SIGNS YOU OUT ON OTHER DEVICES";
  $("#pw-cur-label").textContent = forced ? "Temporary password (from your email)" : "Current password";
  $("#pwc-btn").textContent = forced ? "Set password and continue" : "Change password";
  $("#pwc-cancel").textContent = forced ? "Sign out" : "Cancel";
  ["#pw-cur", "#pw-new", "#pw-new2"].forEach((i) => ($(i).value = ""));
  ["#fp-cur", "#fp-new", "#fp-new2"].forEach((i) => fieldError(i, ""));
  $("#pw-rules").classList.remove("tried"); $("#pwc-error").classList.add("hidden");
  drawRules(); $("#pw-cur").focus();
}
$("#pw-new").oninput = () => { drawRules(); fieldError("#fp-new", ""); };
$("#pw-new2").oninput = () => fieldError("#fp-new2", $("#pw-new2").value && $("#pw-new2").value !== $("#pw-new").value ? "The two passwords don't match" : "");
$("#pw-cur").oninput = () => fieldError("#fp-cur", "");
$("#chpw").onclick = () => showPasswordChange(false);
$("#pwc-cancel").onclick = async () => {
  if (pwForced) { await window.nexus.setSettings({ token: null, user: null, expires_at: null }); location.reload(); }
  else { $("#pwc").classList.add("hidden"); $("#app").classList.remove("hidden"); }
};
$("#pwc-form").onsubmit = async (e) => {
  e.preventDefault();
  const cur = $("#pw-cur").value, pw = $("#pw-new").value, pw2 = $("#pw-new2").value;
  $("#pw-rules").classList.add("tried"); $("#pwc-error").classList.add("hidden");
  const rulesOk = passwordChecks(pw).every(([, ok]) => ok);
  fieldError("#fp-cur", cur ? "" : pwForced ? "Enter the temporary password from your email" : "Enter your current password");
  fieldError("#fp-new", rulesOk ? "" : "Meet every rule in the list below");
  fieldError("#fp-new2", !pw2 ? "Type the new password again" : pw2 !== pw ? "The two passwords don't match" : "");
  if (!cur || !rulesOk || !pw2 || pw2 !== pw) return;
  const btn = $("#pwc-btn"), label = btn.textContent; btn.disabled = true; btn.textContent = "Saving…";
  try {
    const r = await api("/auth/change-password", { body: { current_password: cur, new_password: pw } });
    await saveSession(r);
    toast("Password changed", pwForced ? "Welcome to Nexus." : "Other devices were signed out.", "ok");
    if (pwForced) { $("#pwc").classList.add("hidden"); enter(); }
    else { $("#pwc").classList.add("hidden"); $("#app").classList.remove("hidden"); reopenSocket(); }
  } catch (err) {
    if (err.status === 400) fieldError("#fp-cur", err.message);
    else if (err.status === 422 && Array.isArray(err.detail)) fieldError("#fp-new", err.detail.map((d) => d.msg).join(" · "));
    else { $("#pwc-error").textContent = err.message; $("#pwc-error").classList.remove("hidden"); }
  } finally { btn.disabled = false; btn.textContent = label; }
};
function enter() {
  $("#login").classList.add("hidden"); $("#app").classList.remove("hidden");
  $("#me-name").textContent = S.user.name; $("#me-role").textContent = S.user.role.toUpperCase();
  $("#me-avatar").outerHTML = avatar(S.user.name).replace('class="avatar"', 'id="me-avatar" class="avatar"');
  $("#f-dept").value = S.user.department || "";
  openSocket(); refreshAll(); aiStatus(); setInterval(aiStatus, 30000); loadRules();
  scheduleExpiry();
}
// sign out exactly when the server-side session ends, even if the app is idle
function scheduleExpiry() {
  clearTimeout(S.expiryTimer);
  const at = Date.parse(S.expiresAt || "");
  if (Number.isNaN(at)) return;
  $("#me-session").textContent = `session until ${new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  const ms = at - Date.now();
  if (ms <= 0) endSession(true); else if (ms < 2 ** 31 - 1) S.expiryTimer = setTimeout(() => endSession(true), ms);
}
// after a password change: the live connection and the sign-out timer follow the new session
function reopenSocket() { scheduleExpiry(); try { S.ws && S.ws.close(); } catch {} }
$("#connect").onclick = connect;
$("#logout").onclick = async () => { await window.nexus.setSettings({ token: null, user: null, expires_at: null }); location.reload(); };

async function aiStatus() {
  try {
    const a = await api("/ai/status");
    $("#ai-state").textContent = a.generation_model ? a.generation_model.replace(/\.gguf.*$/i, "") : "starting…"; $("#ai-state").title = a.mode;
    // the model the admin chose in AI Settings (Gemini, OpenAI, ... or the server's own local model)
    S.serverAgent = a.generation_model ? a.generation_model.replace(/\.gguf$/i, "") : null;
    $("#agent-ai option[value=server]").textContent = S.serverAgent ? `Nexus server (${S.serverAgent})` : "Nexus server (AI not ready)";
    if (S.lai) showLocalAI(S.lai);
  } catch {}
}

// ------------------------------------------------------------------ built-in AI (llama.cpp on this PC)
function showLocalAI(st) {
  S.lai = st;
  const useServer = $("#agent-ai").value === "server";
  $("#agent-ai option[value=builtin]").textContent = st.shipped ? "Built-in (on this PC, offline)" : "Built-in (on this PC, offline; downloads ~2 GB once)";
  const txt = useServer ? (S.serverAgent || "server AI")
    : st.ready ? "ready" : st.phase === "downloading" ? `downloading ${st.progress ?? 0}%`
    : st.phase === "loading" ? "loading…" : st.phase === "error" ? "error" : "starting…";
  $("#agent-model").textContent = txt;
  $("#agent-model").className = !useServer && st.phase === "error" ? "bad" : !useServer && st.ready ? "ok" : "";
  $("#agent-model").title = st.error || st.detail || st.model;
  const downloading = !useServer && st.phase === "downloading";
  $("#lai-bar").classList.toggle("hidden", !downloading);
  $("#lai-bar i").style.width = `${st.progress || 0}%`;
  $("#lai-note").textContent = useServer ? `Agent uses the Nexus server's AI${S.serverAgent ? ` (${S.serverAgent})` : ""}, set by the admin in AI Settings.` :
    st.phase === "idle" ? "Built-in AI starts when needed." :
    st.ready ? `Built-in AI ready: ${st.model}. Works offline.` :
    downloading ? `First-run setup: downloading ${st.model} (${st.detail}) ${st.progress ?? 0}%. One time only, then fully offline.` :
    st.phase === "error" ? `Built-in AI problem: ${st.error}` : `Starting ${st.model}…`;
}
window.nexus.localai.onState(showLocalAI);
(async () => {
  const st = await window.nexus.getSettings();
  $("#agent-ai").value = st.agentAI === "builtin" ? "builtin" : "server";   // server unless this PC chose Built-in
  showLocalAI(await window.nexus.localai.state());
})();
$("#agent-ai").onchange = async () => {
  await window.nexus.setSettings({ agentAI: $("#agent-ai").value });
  if ($("#agent-ai").value === "builtin") window.nexus.localai.boot();
  showLocalAI(await window.nexus.localai.state());
};

// ------------------------------------------------------------------ realtime
function openSocket() {
  const url = S.server.replace(/^http/, "ws") + `/ws?token=${encodeURIComponent(S.token)}`;
  const ws = new WebSocket(url); S.ws = ws;
  ws.onopen = () => { $("#srv-state").textContent = "live"; $("#srv-state").className = "ok"; };
  ws.onclose = (ev) => {
    if (ev.code === 4401) { endSession(true); return; }   // server: session expired
    $("#srv-state").textContent = "reconnecting"; $("#srv-state").className = "bad"; setTimeout(openSocket, 2000); };
  ws.onmessage = (m) => {
    const e = JSON.parse(m.data);
    const mineIds = new Set(S.mine.map((i) => i.id));
    if (e.event === "idea_status" && (e.to_user === S.user.id || mineIds.has(e.idea_id))) {
      const msg = e.status === "Approved" ? "Approved! It's on the board. Open Implement to start the agent." : e.reason || `by ${e.by}`;
      window.nexus.notify(`${e.idea_id} → ${e.status}`, msg); toast(`${e.idea_id} → ${e.status}`, msg, e.status === "Approved" ? "ok" : e.status === "Rejected" ? "bad" : "hud");
    }
    if (e.event === "idea_analyzed" && e.to_user === S.user.id) toast(`AI scored ${e.idea_id}: ${e.score}/100`, `Recommendation: ${e.recommendation}`);
    if (e.event === "comment" && e.to_user === S.user.id && e.by !== S.user.name) { window.nexus.notify(`New comment on ${e.idea_id}`, `${e.by}: ${e.body}`); toast(`${e.by} commented on ${e.idea_id}`, e.body); }
    if (["idea_status", "idea_analyzed", "comment", "ticket", "milestone", "job"].includes(e.event)) debounceRefresh();
  };
  setInterval(() => ws.readyState === 1 && ws.send("ping"), 25000);
}
let rt; const debounceRefresh = () => { clearTimeout(rt); rt = setTimeout(refreshAll, 300); };
async function refreshAll() {
  try {
    S.mine = await api("/ideas?mine=true");
    S.tickets = (await api("/tickets")).filter((t) => t.assignee_id === S.user.id || t.idea.author_id === S.user.id);
    renderMine(); renderTickets(); renderBoard();
    if (S.sel) showIdea(S.sel, true);
    if (S.story) showStory(S.story, true);
  } catch (e) { console.warn(e); }
}

// ------------------------------------------------------------------ tabs
$$("nav button").forEach((b) => (b.onclick = () => {
  $$("nav button").forEach((x) => x.classList.toggle("active", x === b));
  $$(".tab").forEach((t) => t.classList.toggle("hidden", t.id !== `tab-${b.dataset.tab}`));
}));

// ------------------------------------------------------------------ capture: live duplicate check
const F = () => ({ title: $("#f-title").value.trim(), department: $("#f-dept").value.trim() || S.user?.department || "General", description: $("#f-desc").value.trim(), expected_impact: $("#f-impact").value.trim() });

// ------------------------------------------------------------------ capture: inline validation (rules come from the server)
let RULES = {
  title: { label: "Title", required: true, min: 3, max: 200 },
  department: { label: "Department", required: false, min: 0, max: 40 },
  description: { label: "Description", required: true, min: 10, max: 5000 },
  expected_impact: { label: "Expected impact", required: false, min: 0, max: 1000 },
};
const FIELD_INPUT = { title: "#f-title", department: "#f-dept", description: "#f-desc", expected_impact: "#f-impact" };
const touched = new Set(); let showAll = false;
async function loadRules() {
  try { const r = await api("/rules"); RULES = Object.fromEntries(Object.entries(r.fields).map(([k, v]) => [k, { ...v, label: k === "expected_impact" ? "Expected impact" : v.label }])); } catch {}
  for (const [f, sel] of Object.entries(FIELD_INPUT)) if (RULES[f]) $(sel).maxLength = RULES[f].max;
  validateForm();
}
function ruleError(f, v) {   // (was a second "fieldError", which hid the sign-in form's error messages)
  const r = RULES[f]; if (!r) return "";
  if (!v) return r.required ? `${r.label} is required` : "";
  if (v.length < r.min) return `${r.label} needs at least ${r.min} characters (${r.min - v.length} more)`;
  if (v.length > r.max) return `${r.label} is too long: ${v.length} of max ${r.max} characters`;
  return "";
}
function setFieldMsg(f, msg) {
  const box = document.querySelector(`.field[data-f="${f}"]`); if (!box) return;
  box.classList.toggle("invalid", !!msg); box.querySelector(".msg").textContent = msg || "";
}
function validateForm() {   // returns the fields with errors; shows them for touched fields (all after a submit attempt)
  const bad = [];
  for (const [f, sel] of Object.entries(FIELD_INPUT)) {
    const v = $(sel).value.trim(), r = RULES[f];
    const err = ruleError(f, v); if (err) bad.push(f);
    setFieldMsg(f, showAll || touched.has(f) ? err : "");
    const c = document.querySelector(`.field[data-f="${f}"] .count`);
    if (c && r) { c.textContent = v.length ? `${v.length} / ${r.max}` : ""; c.classList.toggle("near", v.length > r.max * 0.9); }
  }
  return bad;
}
function resetForm() { touched.clear(); showAll = false; validateForm(); }
for (const [f, sel] of Object.entries(FIELD_INPUT)) {
  $(sel).addEventListener("input", validateForm);
  $(sel).addEventListener("blur", () => { if ($(sel).value.trim()) touched.add(f); validateForm(); });
}
// ------------------------------------------------------------------ voice replies (spoken answers after voice input)
// Windows' own voices through the browser's speechSynthesis: free, offline, no AI tokens. Nexus only speaks
// after you used a microphone; typing stays silent. Each reply is spoken once, in order.
// The voice: Windows' own voices through a small helper in the main process (tts.js), so the Indian English
// voices Microsoft Heera and Ravi work; Chromium's speechSynthesis (default voice only) is the fallback.
const VOICE_KEY = "nexus-voice-replies", VOICE_NAME_KEY = "nexus-voice-name";
const voiceOn = () => localStorage.getItem(VOICE_KEY) !== "off";
const LANGS = { "en-IN": "English (India)", "en-US": "English (US)", "en-GB": "English (UK)", "en-AU": "English (Australia)", "hi-IN": "Hindi" };
let winVoices = [];   // [{ name, lang, gender }] from Windows; empty: use the fallback
const voiceName = () => localStorage.getItem(VOICE_NAME_KEY) || "";
async function loadVoices() {
  try { winVoices = (await window.nexus.tts.voices()) || []; } catch { winVoices = []; }
  if (!winVoices.length) { $("#voice-name").classList.add("hidden"); return; }
  if (!winVoices.some((v) => v.name === voiceName())) {   // first run: an Indian English voice, female first (Heera)
    const pick = winVoices.find((v) => v.lang === "en-IN" && v.gender === "Female") || winVoices.find((v) => v.lang === "en-IN")
      || winVoices.find((v) => v.lang.startsWith("en")) || winVoices[0];
    localStorage.setItem(VOICE_NAME_KEY, pick.name);
  }
  const sorted = [...winVoices].sort((a, b) => (b.lang === "en-IN") - (a.lang === "en-IN") || a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name));
  $("#voice-name").innerHTML = sorted.map((v) => `<option value="${esc(v.name)}" ${v.name === voiceName() ? "selected" : ""}>${esc(v.name.replace(/^Microsoft /, ""))} · ${esc(LANGS[v.lang] || v.lang)}${v.gender ? ` · ${esc(v.gender.toLowerCase())}` : ""}</option>`).join("");
  $("#voice-name").classList.toggle("hidden", !voiceOn());
}
$("#voice-name").onchange = (e) => { localStorage.setItem(VOICE_NAME_KEY, e.target.value); hush(); say(`Hello, I am ${e.target.value.replace(/^Microsoft /, "")}. I will read your results out loud.`); };
loadVoices();

const sayQ = [];
let sayBusy = false, sayAudio = null, sayGen = 0;
function fallbackSpeak(t) { const u = new SpeechSynthesisUtterance(t); u.rate = 1.05; speechSynthesis.speak(u); }
function say(text) {
  if (!voiceOn() || !text) return;
  const t = String(text).replace(/\bIDEA-0*(\d+)/g, "idea $1");
  if (!winVoices.length) return fallbackSpeak(t);
  sayQ.push(t); pumpSay();   // queued after anything still being said
}
async function pumpSay() {
  if (sayBusy) return;
  sayBusy = true;
  const gen = sayGen;
  try {
    while (sayQ.length && gen === sayGen) {
      const t = sayQ.shift();
      let wav;
      try { wav = await window.nexus.tts.synth(t, voiceName()); } catch { fallbackSpeak(t); continue; }
      if (gen !== sayGen) break;
      const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(wav), (c) => c.charCodeAt(0))], { type: "audio/wav" }));
      await new Promise((done) => {
        sayAudio = new Audio(url);
        sayAudio.onended = sayAudio.onerror = done; sayAudio.done = done;
        sayAudio.play().catch(done);
      });
      URL.revokeObjectURL(url); sayAudio = null;
    }
  } finally {
    sayBusy = false;
    if (sayQ.length) pumpSay();   // said after a hush: start again with the new sentences
  }
}
function hush() {   // before recording, so it never records itself
  sayGen++; sayQ.length = 0;
  if (sayAudio) { sayAudio.pause(); sayAudio.done?.(); }
  speechSynthesis.cancel();
}
function renderVoiceToggle() { $("#voice-replies").textContent = `${voiceOn() ? "🔊" : "🔇"} Voice replies: ${voiceOn() ? "on" : "off"}`; $("#voice-replies").classList.toggle("on", voiceOn()); }
$("#voice-replies").onclick = () => {
  localStorage.setItem(VOICE_KEY, voiceOn() ? "off" : "on");
  if (!voiceOn()) hush();
  renderVoiceToggle();
  $("#voice-name").classList.toggle("hidden", !voiceOn() || !winVoices.length);
  if (voiceOn()) say("Voice replies are on.");
};
renderVoiceToggle();
// set when a microphone filled the form: the next duplicate check and pre-score are read out once
const spoken = { dups: false, score: false };
const listen = () => { spoken.dups = spoken.score = true; };

let pt, st, scoreSeq = 0, dupSeq = 0;
const SCORE_HINT = "AI first pass after you pause typing · full evaluation after submit";
// Side panels back to their start state; answers still on their way for older text are ignored (seq).
function resetScore() {
  scoreSeq++;
  $("#ring").style.removeProperty("--v"); $("#ring").style.removeProperty("--c"); $("#ring span").textContent = "--";
  $("#vague").classList.add("hidden"); $("#score-note").textContent = SCORE_HINT;
}
function resetDups() { dupSeq++; $("#dups").innerHTML = "Start typing…"; }
function resetSide() { clearTimeout(pt); clearTimeout(st); resetScore(); resetDups(); }
["#f-title", "#f-desc", "#f-impact"].forEach((s) => $(s).addEventListener("input", (ev) => {
  if (ev.isTrusted) spoken.dups = spoken.score = false;   // the person typed: no spoken results for this change
  const f = F();
  if (!(f.title + f.description + f.expected_impact).trim()) { resetSide(); return; }   // form emptied
  if (S.resultFor && !$("#result").classList.contains("hidden")) { $("#result").classList.add("hidden"); S.resultFor = null; }   // a new idea
  clearTimeout(pt); pt = setTimeout(preview, 350);
  clearTimeout(st); st = setTimeout(aiScore, 1500);   // AI first pass once typing pauses
}));
async function preview() {
  const f = F();
  if ((f.title + f.description).length < 15) { resetDups(); return; }
  const seq = ++dupSeq;
  try {
    const r = await api("/similar/preview", { body: { ...f, exclude: S.editId?.id || "" } });
    if (seq !== dupSeq) return;   // the text changed meanwhile
    $("#dups").innerHTML = r.matches.length ? r.matches.map((m) => `<div class="dup"><b>${esc(m.id)} · ${Math.round(m.similarity * 100)}% similar</b><div>${esc(m.title)}</div><div class="tiny muted">${esc(m.status)}</div></div>`).join("") : `<span class="muted">No similar ideas found. Looks original.</span>`;
    if (spoken.dups) {
      spoken.dups = false;
      const m = r.matches[0];
      say(!m ? "No similar ideas found. It looks original."
        : `${r.matches.length === 1 ? "One similar idea already exists" : `${r.matches.length} similar ideas already exist`}. ` +
          `The closest is ${m.id}, ${Math.round(m.similarity * 100)} percent similar: ${m.title}.`);
    }
  } catch (e) { if (seq === dupSeq) $("#dups").innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
}
async function aiScore() {
  const f = F();
  if (f.description.trim().split(/\s+/).length < 6) { resetScore(); return; }
  const seq = ++scoreSeq;
  $("#score-note").textContent = "AI is scoring your draft…";
  try {
    const r = await api("/score/preview", { body: f });
    if (seq !== scoreSeq) return;   // a newer draft is being scored
    const v = r.quick_score ?? 0;
    $("#ring").style.setProperty("--v", v); $("#ring").style.setProperty("--c", tone(r.quick_score));
    $("#ring span").textContent = r.quick_score != null ? Math.round(v) : "--";
    $("#vague").classList.toggle("hidden", !r.vague);
    $("#score-note").textContent = r.tip ? `${r.tip} (${r.model})` : "AI first pass · full evaluation after submit";
    if (spoken.score) {
      spoken.score = false;
      const n = r.quick_score != null ? Math.round(v) : null;
      // coaching: the AI's own tip, read when the idea is vague or scores low (no extra AI call)
      const coach = r.tip && (r.vague || (n != null && n < 60)) ? ` ${r.vague ? "It is still a bit vague. " : "To improve it: "}${r.tip}` : "";
      say(`${n != null ? `Pre-score ${n} out of 100.` : ""}${coach}`);
    }
  } catch (e) { if (seq === scoreSeq) $("#score-note").textContent = e.message; }
}
async function submitIdea(submit) {
  const f = F();
  showAll = true;
  const bad = validateForm();
  if (bad.length) { $(FIELD_INPUT[bad[0]]).focus(); return; }
  $("#submit").disabled = true; $("#save-draft").disabled = true;
  const e = S.editId;   // set when an idea from My ideas is being edited here
  try {
    let id, job, verb;
    if (e) {   // save over the idea as a new revision (the original stays in its history)
      const r = await api(`/ideas/${e.id}`, { method: "PATCH", body: { ...f, note: "Edited in Nexus Desktop" } });
      id = e.id; job = r.job; verb = `saved as r${r.idea.revision}`;
      if (submit && e.status === "Draft") { job = (await api(`/ideas/${id}/submit`, { method: "POST" })).job; verb = `submitted as r${r.idea.revision}`; }
    } else {
      const r = await api("/ideas", { body: { ...f, submit, source: S.voice ? "voice" : "desktop" } });
      id = r.idea.id; job = r.job; verb = submit ? "submitted" : "saved as draft";
    }
    showResult(id, job, verb, e ? submit || e.status !== "Draft" : submit);
    clearCapture();   // a clean form for the next idea
  } catch (err) {
    // the server's own validation (422): put each message under its field
    const errs = err.status === 422 && Array.isArray(err.detail) ? err.detail.filter((d) => FIELD_INPUT[d.loc?.[d.loc.length - 1]]) : [];
    if (errs.length) {
      for (const d of errs) setFieldMsg(d.loc[d.loc.length - 1], d.msg.replace(/^Value error, /, ""));
      $(FIELD_INPUT[errs[0].loc[errs[0].loc.length - 1]]).focus();
    } else toast(e ? "Could not save" : "Could not submit", err.message, "bad");
  } finally { $("#submit").disabled = false; $("#save-draft").disabled = false; }
}
// The card under the side panels: the analysis of what was just sent, or "draft saved" (drafts: no AI)
function showResult(id, job, verb, submitted = false) {
  S.resultFor = id;
  $("#result").classList.remove("hidden");
  if (S.voice) say(job ? `${verb.charAt(0).toUpperCase() + verb.slice(1)}: ${id}. The AI analysis has started; I will tell you the result.`
    : submitted ? `${verb.charAt(0).toUpperCase() + verb.slice(1)}: ${id}. It will be analysed when someone clicks Analyze.` : `Saved ${id} as a draft.`);
  if (job) S.speakVerdict = S.voice ? id : null;
  if (job) {
    toast(`${id} ${verb}`, "AI analysis running…", "ok");
    $("#result").innerHTML = `<div class="hud-title">${esc(id)} · analyzing</div><div id="res-step" class="tiny muted">Queued…</div><div class="bar"><i id="res-bar" style="width:5%"></i></div>`;
    pollJob(job.id, id);
  } else if (submitted) {   // analysis is set to manual on the server: nothing queued
    toast(`${id} ${verb}`, "Not analysed yet: analysis is set to manual", "ok");
    $("#result").innerHTML = `<div class="hud-title">${esc(id)} · ${esc(verb)}</div><div class="tiny muted">Not analysed yet: an admin set analysis to manual. Analyse it from My ideas when you want AI feedback, or a reviewer will.</div>
      <button class="btn ghost" style="margin-top:10px;width:100%" id="open-detail">Open in My ideas →</button>`;
    $("#open-detail").onclick = () => openMine(id);
    refreshAll();
  } else {
    toast(`${id} ${verb}`, "Draft: not analysed yet", "ok");
    $("#result").innerHTML = `<div class="hud-title">${esc(id)} · draft saved</div><div class="tiny muted">Not analysed yet. Submit it when ready, or analyse it first from My ideas.</div>
      <button class="btn ghost" style="margin-top:10px;width:100%" id="open-detail">Open in My ideas →</button>`;
    $("#open-detail").onclick = () => openMine(id);
    refreshAll();
  }
}
function clearCapture() {
  ["#f-title", "#f-desc", "#f-impact"].forEach((s) => ($(s).value = ""));
  $("#f-dept").value = S.user?.department || "";
  S.voice = false; $("#transcript").classList.add("hidden");
  S.editId = null; setEditMode();
  resetForm(); resetSide();
}
// Edit from My ideas: back to this form with the idea filled in; duplicates and pre-score run again as you change it.
function setEditMode() {
  const e = S.editId, draft = !e || e.status === "Draft";
  $("#edit-banner").classList.toggle("hidden", !e);
  if (e) $("#edit-banner-text").textContent = `Editing ${e.id} · r${e.revision}. Saving makes r${e.revision + 1}; the original stays in its history.`;
  $("#save-draft").classList.toggle("hidden", !draft);           // a submitted idea cannot go back to draft
  $("#submit").textContent = draft ? "Submit + analyze ⏎" : "Save changes ⏎";
  $("#capture-title").textContent = e ? `Edit ${e.id}` : "Capture an idea";
}
function editInCapture(d) {
  const typed = ["#f-title", "#f-desc", "#f-impact"].some((s) => $(s).value.trim());
  if (typed && S.editId?.id !== d.id && !confirm(`Replace what is in the capture form with ${d.id}?`)) return;
  S.editId = { id: d.id, status: d.status, revision: d.revision };
  $$("nav button")[0].click();
  $("#f-title").value = d.title; $("#f-dept").value = d.department || ""; $("#f-desc").value = d.description; $("#f-impact").value = d.expected_impact || "";
  $("#transcript").classList.add("hidden"); $("#result").classList.add("hidden"); S.resultFor = null; S.voice = false;
  setEditMode(); resetForm(); resetSide();
  preview(); aiScore();   // duplicates (this idea left out) and a fresh pre-score straight away
  $("#f-title").focus();
}
$("#edit-cancel").onclick = clearCapture;
async function pollJob(jobId, ideaId) {
  for (let i = 0; i < 600; i++) {
    const j = await api(`/jobs/${jobId}`);
    // the panel shows only the latest idea (a newer one was submitted, or the next one started)
    if (S.resultFor === ideaId && $("#res-step")) { $("#res-step").textContent = j.step || j.status; $("#res-bar").style.width = `${j.progress}%`; }
    if (j.status === "done" || j.status === "failed") break;
    await new Promise((r) => setTimeout(r, 700));
  }
  const d = await api(`/ideas/${ideaId}`);
  const ev = d.evaluation;
  if (S.speakVerdict === ideaId) {   // it was submitted by voice: say how it went
    S.speakVerdict = null;
    say(ev ? `${d.id} scored ${Math.round(ev.weighted_total)} out of 100. The AI suggests: ${ev.recommendation}.` +
      (d.related.length ? ` It overlaps with ${d.related.slice(0, 2).map((r) => r.id).join(" and ")}.` : "")
      : `The analysis of ${d.id} failed. You can try again from My ideas.`);
  }
  if (S.resultFor !== ideaId) { refreshAll(); return; }
  $("#result").innerHTML = ev ? `<div class="hud-title">${esc(d.id)} · AI verdict</div>
    <div class="row gap"><div class="ring" style="--v:${ev.weighted_total};--c:${tone(ev.weighted_total)};width:70px;height:70px"><span style="width:54px;height:54px;font-size:18px">${Math.round(ev.weighted_total)}</span></div>
    <div><b style="text-transform:capitalize;color:${tone(ev.weighted_total)}">${esc(ev.recommendation)}</b><div class="tiny muted">${esc(ev.summary)}</div></div></div>
    ${d.related.length ? `<div class="tiny warn" style="margin-top:8px">Overlaps: ${d.related.map((r) => `${esc(r.id)} (${esc(r.kind)})`).join(", ")}</div>` : ""}
    <button class="btn ghost" style="margin-top:10px;width:100%" id="open-detail">Open details & suggestions →</button>` : `<span class="bad">Analysis failed. It will retry from My ideas.</span>`;
  if ($("#open-detail")) $("#open-detail").onclick = () => openMine(d.id);
  refreshAll();
}
$("#submit").onclick = () => submitIdea(true);
$("#save-draft").onclick = () => submitIdea(false);
document.addEventListener("keydown", (e) => { if (e.ctrlKey && e.key === "Enter" && !$("#tab-capture").classList.contains("hidden")) submitIdea(true); });

// ------------------------------------------------------------------ capture: voice (local Whisper on the server)
let rec, chunks = [];
$("#mic").onclick = async () => {
  if (rec && rec.state === "recording") { rec.stop(); return; }
  if (frec) { toast("Already recording", "Stop the field's microphone first", "warn"); return; }
  hush();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    rec = new MediaRecorder(stream, { mimeType: "audio/webm;codecs=opus" }); chunks = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      $("#mic").classList.remove("rec"); $("#mic-label").textContent = "Transcribing locally…";
      const fd = new FormData(); fd.append("audio", new Blob(chunks, { type: "audio/webm" }), "idea.webm"); fd.append("department", $("#f-dept").value);
      try {
        const r = await api("/speech/transcribe", { form: fd });
        $("#transcript").classList.remove("hidden"); $("#transcript").textContent = `“${r.text}”`;
        // Server AI busy or offline: structure it with this PC's built-in model, but only if it is already
        // running (never start a 2 GB download for this). Otherwise keep the transcript for the user to use.
        if (!r.idea && S.lai?.ready) {
          $("#mic-label").textContent = "Structuring on this PC…";
          try { r.idea = await window.nexus.localai.structure(r.text, $("#f-dept").value); } catch {}
        }
        if (r.idea) {
          $("#f-title").value = r.idea.title; $("#f-desc").value = r.idea.description; $("#f-impact").value = r.idea.expected_impact;
          if (r.idea.department) $("#f-dept").value = r.idea.department;
          toast("Voice captured", "Review the fields, then submit", "ok");
          say(`Got it. Title: ${r.idea.title}. I filled in the description${r.idea.expected_impact ? " and the expected impact" : ""}. Checking for similar ideas.`);
        } else {
          if (!$("#f-desc").value.trim()) $("#f-desc").value = r.text;
          toast("Voice captured", "The AI could not fill the form right now: your words are in the description. Add a title, then submit.", "warn");
          say("I heard you, but I could not fill the form right now. Your words are in the description. Please add a title.");
        }
        S.voice = true; listen(); touched.add("title"); touched.add("description"); validateForm(); preview(); aiScore();   // same checks as after typing
      } catch (e) { toast("Transcription failed", e.message, "bad"); say("Sorry, I could not make that out. Please try again."); }
      $("#mic-label").textContent = "Speak your idea";
    };
    rec.start(); $("#mic").classList.add("rec"); $("#mic-label").textContent = "Listening… click to stop";
  } catch (e) { toast("Microphone unavailable", e.message, "bad"); }
};

// ------------------------------------------------------------------ capture: dictate one field
// The mic inside Title / Description / Impact: Whisper only, the words as spoken (no AI rewriting).
// Title is replaced; Description and Impact get the words added at the end, so you can dictate in parts.
let frec = null;   // { rec, btn } while a field is recording
async function dictate(btn) {
  if (btn.classList.contains("busy")) return;
  if (frec) { const same = frec.btn === btn; frec.rec.stop(); if (same) return; return; }
  if (rec && rec.state === "recording") { toast("Already recording", "Stop “Speak your idea” first", "warn"); return; }
  const field = btn.dataset.for, el = $(FIELD_INPUT[field]);
  hush();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const r = new MediaRecorder(stream, { mimeType: "audio/webm;codecs=opus" }), parts = [];
    r.ondataavailable = (e) => parts.push(e.data);
    r.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      frec = null; btn.classList.remove("rec"); btn.classList.add("busy");
      const fd = new FormData(); fd.append("audio", new Blob(parts, { type: "audio/webm" }), "field.webm"); fd.append("structure", "false");
      try {
        let t = (await api("/speech/transcribe", { form: fd })).text.trim();
        t = t.charAt(0).toUpperCase() + t.slice(1);
        if (field === "title") el.value = t.replace(/[.!?]+$/, "").slice(0, el.maxLength);
        else el.value = ((el.value.trim() ? el.value.trimEnd() + " " : "") + t).slice(0, el.maxLength);
        S.voice = true; touched.add(field); listen();
        say(field === "title" ? `Title set: ${el.value}.` : `Added to the ${field === "description" ? "description" : "expected impact"}.`);
        el.dispatchEvent(new Event("input"));   // same checks as typing: rules, duplicates, AI pre-score
        el.focus(); el.setSelectionRange(el.value.length, el.value.length);
      } catch (e) { toast("Transcription failed", e.message, "bad"); say("Sorry, I could not make that out. Please try again."); }
      btn.classList.remove("busy");
    };
    r.start(); frec = { rec: r, btn }; btn.classList.add("rec");
  } catch (e) { toast("Microphone unavailable", e.message, "bad"); }
}
document.querySelectorAll(".fmic").forEach((b) => (b.onclick = () => dictate(b)));

// ------------------------------------------------------------------ capture: Excel
$("#excel-template").onclick = async () => {
  try {
    const r = await fetch(`${S.server}/api/import/template`, { headers: { Authorization: `Bearer ${S.token}` } });
    if (!r.ok) throw new Error(r.status === 401 ? "Please sign in again." : `Server answered ${r.status}`);
    const bytes = new Uint8Array(await r.arrayBuffer());
    let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const saved = await window.nexus.saveFile("nexus-idea-template.xlsx", btoa(bin));
    if (saved) toast("Template saved", "Fill the 'Ideas' sheet (Excel checks each cell), then use Import Excel / CSV.", "ok");
  } catch (e) { toast("Could not get the template", e.message, "bad"); }
};
$("#excel").onclick = async () => {
  const f = await window.nexus.pickFile();
  if (!f) return;
  if (f.error) return toast("Import failed", f.error, "bad");
  const bin = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
  const fd = new FormData(); fd.append("file", new Blob([bin]), f.name);
  const p = $("#import-panel"); p.classList.remove("hidden"); p.style.marginTop = "16px";
  p.innerHTML = `<div class="hud-title">${esc(f.name)}</div><div class="tiny muted" style="margin-top:6px">Checking every row, then the AI looks for duplicates of existing ideas (up to a minute)…</div><div class="bar"><i style="width:35%"></i></div>`;
  p.scrollIntoView({ behavior: "smooth", block: "nearest" });
  $("#excel").disabled = true;
  try {
    const r = await api("/import/excel", { form: fd });
    requestAnimationFrame(() => p.scrollIntoView({ behavior: "smooth", block: "nearest" }));
    p.innerHTML = `<div class="row between"><div class="hud-title">${esc(f.name)} · ${r.count} rows</div><div class="row gap"><button class="btn ghost" id="imp-cancel">Cancel</button><button class="btn" id="imp-go">Import selected</button></div></div>
      <div class="tiny ${r.valid < r.count ? "warn" : "muted"}" style="margin:6px 0">${r.valid} of ${r.count} rows can be imported${r.valid < r.count ? ". Rows with problems are unticked: fix them in the file and import it again." : "."}</div>
      <table><tr><th></th><th>Row</th><th>Title</th><th>Dept</th><th>Description</th><th>Check</th></tr>${r.rows.map((x, i) => `<tr><td><input type="checkbox" data-i="${i}" ${x.valid ? "checked" : "disabled"}></td><td class="tiny muted">${x.row}</td><td>${esc(x.title) || '<span class="muted">-</span>'}</td><td>${esc(x.department)}</td><td class="tiny muted">${esc(x.description.slice(0, 120))}</td><td class="tiny">${
        !x.valid ? `<span class="bad">${x.errors.map(esc).join("<br>")}</span>`
        : x.possible_duplicate ? `<span class="warn" title="${esc(x.possible_duplicate.explanation || "")}">≈ ${esc(x.possible_duplicate.id)} (${esc(x.possible_duplicate.band)})</span>` : '<span class="ok">original</span>'}</td></tr>`).join("")}</table>`;
    $("#imp-cancel").onclick = () => p.classList.add("hidden");
    $("#imp-go").onclick = async () => {
      const rows = $$("#import-panel input[data-i]:checked").map((c) => r.rows[+c.dataset.i]).map(({ title, department, description, expected_impact }) => ({ title, department, description, expected_impact, submit: true }));
      if (!rows.length) return toast("Nothing selected", "Tick at least one valid row.", "bad");
      try {
        const out = await api("/import/commit", { body: { rows } });
        toast(`Imported ${out.created.length} ideas`, "Each one is being scored now", "ok"); p.classList.add("hidden"); refreshAll();
      } catch (e) { toast("Import failed", e.message, "bad"); }
    };
  } catch (e) { p.classList.add("hidden"); toast("Import failed", e.message, "bad"); }
  finally { $("#excel").disabled = false; }
};

// ------------------------------------------------------------------ my ideas
const AI_STATE = { idle: "not analysed", stale: "changed · not analysed", queued: "AI queued…", running: "AI analysing…", failed: "AI failed", ready: "AI ready" };
function renderMine() {
  const pending = S.mine.filter((i) => i.status === "Needs Revision").length;
  $("#mine-badge").textContent = pending; $("#mine-badge").classList.toggle("hidden", !pending);
  $("#mine-list").innerHTML = S.mine.length ? S.mine.map((i) => `<div class="card ${S.sel === i.id ? "sel" : ""}" data-id="${i.id}">
    <div class="row between"><span class="tiny hud">${esc(i.id)}${i.ticket ? " · " + esc(i.ticket.key) : ""}</span>${chip(i.status)}</div>
    <div class="t">${esc(i.title)}</div><div class="row between tiny muted"><span>${i.score != null ? `AI ${i.score} · ${esc(i.recommendation || i.ai_status)}` : esc(AI_STATE[i.ai_status] || i.ai_status)}</span><span>r${i.revision}</span></div></div>`).join("") : `<p class="muted">No ideas yet. Capture your first one!</p>`;
  $$("#mine-list .card").forEach((c) => (c.onclick = () => showIdea(c.dataset.id)));
}
window.openMine = (id) => { $$("nav button")[1].click(); showIdea(id); };
async function showIdea(id, quiet) {
  S.sel = id; if (!quiet) renderMine();
  const d = await api(`/ideas/${id}`); const ev = d.evaluation; const sug = d.suggestions?.data;
  const canRevise = d.status === "Needs Revision" || d.status === "Draft";
  const busy = ["queued", "running"].includes(d.ai_status);
  // drafts are analysed only on request; a failed analysis can be started again too
  // drafts on request; submitted ideas when not analysed yet (manual analysis mode) or after a failure
  const canAnalyze = d.can?.analyze !== false && !busy && (d.status === "Draft" ? d.ai_status !== "ready" : ["idle", "stale", "failed"].includes(d.ai_status));
  const aiNote = busy ? "AI analysis in progress…" : d.ai_status === "failed" ? "The AI analysis failed."
    : !ev ? (d.status === "Draft" ? "Not analysed yet. Drafts are analysed when you submit them, or now if you want feedback first."
      : d.ai_status === "idle" ? "Not analysed yet: analysis is set to manual. Click Analyze with AI when you want feedback." : "Waiting for the AI analysis…")
    : d.ai_status === "stale" ? "Changed since this analysis." : "";
  const analyzeBtn = canAnalyze ? `<button class="btn ghost" style="margin-top:8px" id="analyze">${ev ? "Analyze again with AI" : "Analyze with AI"}</button>` : "";
  $("#mine-detail").innerHTML = `
    <div class="row between gap wrap"><div class="grow"><div class="tiny hud">${esc(d.id)} · r${d.revision} · ${esc(d.department)}</div><h2 style="margin:4px 0;color:var(--head)">${esc(d.title)}</h2></div>
      <div class="row gap">${d.can?.edit ? `<button class="btn ghost sm" id="edit-idea">✎ Edit</button>` : ""}${chip(d.status)}</div></div>
    <p class="prose">${esc(d.description)}</p><p class="tiny"><span class="muted">Impact:</span> ${esc(d.expected_impact)}</p>
    ${ev ? `<div class="hud-title" style="margin-top:14px">AI evaluation · ${Math.round(ev.weighted_total)}/100 · ${esc(ev.recommendation)}</div>
      ${ev.scores.map((s) => `<div class="crit"><div class="row between"><b>${esc(s.label)}</b><span style="color:${tone(s.score * 10)}">${s.score}/10</span></div><div class="bar"><i style="width:${s.score * 10}%;background:${tone(s.score * 10)}"></i></div><div class="tiny muted" style="margin-top:4px">${esc(s.rationale)}</div></div>`).join("")}${aiNote ? `<p class="tiny muted">${aiNote}</p>` : ""}${analyzeBtn}` : `<p class="muted">${aiNote}</p>${analyzeBtn}`}
    ${sug ? `<div class="hud-title" style="margin-top:14px">Improvement suggestions</div>
      <div class="tiny"><b>MVP:</b> ${sug.mvp_scope.map(esc).join(" · ")}</div>
      <div class="tiny" style="margin-top:4px"><b>Metrics:</b> ${sug.success_metrics.map((m) => esc(`${m.metric}: ${m.baseline} → ${m.target} ${m.unit} (${m.period})`)).join(" · ")}</div>
      ${canRevise ? `<button class="btn ghost" style="margin-top:8px" id="apply-sug">Apply suggestions as a new revision</button>` : ""}` : ""}
    ${d.related.length ? `<div class="hud-title" style="margin-top:14px">Overlaps</div>${d.related.map((r) => `<div class="tiny"><span class="warn">${esc(r.id)} (${esc(r.kind)})</span> ${esc(r.explanation)}</div>`).join("")}` : ""}
    <div class="hud-title" style="margin-top:14px">Discussion</div>
    ${d.comments.map((c) => `<div class="comment ${c.kind}"><div class="tiny muted">${esc(c.author?.name || "")}${c.kind === "agent" ? "'s agent" : ""} · ${esc(c.author?.role || "")}</div>${esc(c.body)}</div>`).join("") || '<p class="tiny muted">No comments yet.</p>'}
    <div class="row gap" style="margin-top:8px"><input id="reply" placeholder="Reply to reviewers…" style="margin:0"><button class="btn" id="send-reply">Send</button></div>
    ${canRevise ? `<button class="btn ok" style="margin-top:12px;width:100%" id="resubmit">${d.status === "Draft" ? "Submit for review" : "Resubmit for review"}</button>` : ""}`;
  $("#send-reply").onclick = async () => { const b = $("#reply").value.trim(); if (!b) return; await api(`/ideas/${id}/comments`, { body: { body: b } }); showIdea(id, true); };
  if ($("#edit-idea")) $("#edit-idea").onclick = () => editInCapture(d);
  if ($("#analyze")) $("#analyze").onclick = async () => {
    try { await api(`/ideas/${id}/analyze`, { method: "POST" }); toast(`Analysing ${id}`, "The result appears here when it is ready", "hud"); refreshAll(); }
    catch (e) { toast("Cannot analyse", e.message, "bad"); }
  };
  if ($("#resubmit")) $("#resubmit").onclick = async () => { try { await api(`/ideas/${id}/submit`, { method: "POST" }); toast(`${id} resubmitted`, "", "ok"); refreshAll(); } catch (e) { toast("Cannot submit", e.message, "bad"); } };
  if ($("#apply-sug")) $("#apply-sug").onclick = async () => {
    await api(`/ideas/${id}/apply-suggestions`, { body: { title: sug.suggested_title, description: `${sug.refined_description}\n\nMVP: ${sug.mvp_scope.join("; ")}.`, expected_impact: sug.refined_expected_impact } });
    toast("Revision saved", d.status === "Draft" ? "Original preserved · analyse it again when ready" : "Original preserved · re-scoring", "ok"); refreshAll();
  };
}

// ------------------------------------------------------------------ implement (agent)
function renderTickets() {
  if (S.ticket) S.ticket = S.tickets.find((t) => t.id === S.ticket.id) || S.ticket;   // keep the selection on fresh data
  if (!S.ticket && S.tickets.length === 1) { S.ticket = S.tickets[0]; setTimeout(() => selectTicket(S.ticket.id)); }   // only one: select it
  const open = S.tickets.filter((t) => ["New", "Active"].includes(t.state)).length;
  $("#agent-badge").textContent = open; $("#agent-badge").classList.toggle("hidden", !open);
  $("#tickets").innerHTML = S.tickets.length ? S.tickets.map((t) => `<div class="card ${S.ticket?.id === t.id ? "sel" : ""}" data-id="${t.id}">
    <div class="row between"><span class="tiny hud">${esc(t.key)}</span>${chip(t.state)}</div><div class="t">${esc(t.idea.title)}</div>
    <div class="row between tiny muted"><span>${t.progress}% · ${t.milestones} milestones</span><span class="${t.agent_state === "running" ? "hud" : t.agent_state === "done" ? "ok" : ""}">agent: ${esc(t.agent_state)}</span></div></div>`).join("")
    : `<p class="muted">Nothing assigned yet. When an admin approves your idea it appears here instantly.</p>`;
  $$("#tickets .card").forEach((c) => (c.onclick = () => selectTicket(+c.dataset.id)));
}
function selectTicket(id) {
  S.ticket = S.tickets.find((t) => t.id === id); renderTickets();
  const ws = S.workspace[id] || S.ticket.repo_path || "";
  S.workspace[id] = ws;
  $("#agent-title").textContent = `${S.ticket.key} · ${S.ticket.idea.title}`;
  $("#agent-ws").textContent = ws ? `Workspace: ${ws}` : "Choose a workspace folder to begin";
  $("#agent-folder").disabled = false; $("#agent-start").disabled = !ws || S.running[id];
  $("#agent-stop").classList.toggle("hidden", !S.running[id]);
  renderPrompt();
}
// the prompt box: instructions before a run, a message during it, a follow-up request after it
const hasEarlierWork = (t) => !!(S.ran[t.id] || t.repo_path || ["done", "failed"].includes(t.agent_state));
function renderPrompt() {
  const t = S.ticket, ws = t && (S.workspace[t.id] || t.repo_path);
  $("#agent-msg").disabled = $("#agent-send").disabled = !t;
  $("#agent-msg").placeholder = !t ? "Select a ticket first"
    : S.running[t.id] ? "Message the agent: it reads it at its next step (e.g. fix the failing test first)"
    : hasEarlierWork(t) && ws ? "Ask for a follow-up in the same folder (e.g. add CSV export) and press Enter"
    : "Optional: instructions for the agent before you start (e.g. use Flask, only build the API)";
  const pending = t && S.instr[t.id];
  $("#agent-instr").classList.toggle("hidden", !pending);
  if (pending) $("#agent-instr").innerHTML = `Instructions for the next start: <span class="hud">${esc(pending)}</span> <a href="#" id="instr-clear">clear</a>`;
  if (pending) $("#instr-clear").onclick = (e) => { e.preventDefault(); delete S.instr[t.id]; renderPrompt(); };
}
async function sendToAgent() {
  const t = S.ticket, text = $("#agent-msg").value.trim();
  if (!t || !text) return;
  const ws = S.workspace[t.id] || t.repo_path;
  if (S.running[t.id]) {
    const r = await window.nexus.agent.say(t.id, text);
    if (!r.ok) return toast("Agent", r.error, "bad");
    log("you", `you: ${text}`);
  } else if (hasEarlierWork(t) && ws) {
    S.workspace[t.id] = ws;
    const r = await window.nexus.agent.start({ server: S.server, token: S.token, ticketId: t.id, ideaId: t.idea.id, workspace: ws,
      autoRun: $("#autorun").checked, resolveOnFinish: true, instruction: text, followUp: true });
    if (!r.ok) return toast("Agent", r.error, "bad");
    log("you", `you (follow-up): ${text}`);
    S.running[t.id] = true; S.ran[t.id] = true; selectTicket(t.id);
  } else {
    S.instr[t.id] = S.instr[t.id] ? `${S.instr[t.id]}; ${text}` : text;
    log("you", `you (for the next start): ${text}`);
    if (!ws) toast("Instructions saved", "Choose a workspace folder, then press Start agent.", "hud");
  }
  $("#agent-msg").value = "";
  renderPrompt();
}
$("#agent-send").onclick = sendToAgent;
$("#agent-msg").onkeydown = (e) => { if (e.key === "Enter") sendToAgent(); };
$("#agent-folder").onclick = async () => {
  const p = await window.nexus.pickFolder(); if (!p || !S.ticket) return;
  S.workspace[S.ticket.id] = p; selectTicket(S.ticket.id);
};
$("#agent-start").onclick = async () => {
  const t = S.ticket; if (!t) return;
  $("#console").innerHTML = ""; $("#plan").classList.add("hidden");
  const instruction = S.instr[t.id] || "";
  const r = await window.nexus.agent.start({ server: S.server, token: S.token, ticketId: t.id, ideaId: t.idea.id, workspace: S.workspace[t.id], autoRun: $("#autorun").checked, resolveOnFinish: true, instruction });
  if (!r.ok) return toast("Agent", r.error, "bad");
  if (instruction) log("you", `you: ${instruction}`);
  delete S.instr[t.id];
  S.running[t.id] = true; S.ran[t.id] = true; selectTicket(t.id);
};
$("#agent-stop").onclick = () => S.ticket && window.nexus.agent.stop(S.ticket.id);

const log = (cls, text) => { const c = $("#console"); const d = document.createElement("div"); d.className = `l ${cls}`; d.textContent = text; c.append(d); c.scrollTop = c.scrollHeight; return d; };
window.nexus.agent.onEvent((e) => {
  if (S.ticket?.id !== e.ticketId) { if (e.type === "done") toast("Agent finished", e.text || "", "ok"); return; }
  switch (e.type) {
    case "status": log(e.state === "failed" ? "err" : "act", `● ${e.text}`); if (["idle", "failed", "done"].includes(e.state)) { S.running[e.ticketId] = false; selectTicket(e.ticketId); } break;
    case "phase": log("act", `▸ ${e.text}…`); break;
    case "heard": log("you", `   ✓ the agent read your message: ${e.text}`); break;
    case "plan": $("#plan").classList.remove("hidden"); $("#plan").innerHTML = `<b>Plan</b> · <span class="tiny muted">${esc(e.model || "")}</span><div class="tiny" style="margin:4px 0">${esc(e.plan.summary)} <span class="muted">(${esc(e.plan.stack)})</span></div>${(e.plan.milestones || []).map((m) => `<div class="m" data-t="${esc(m)}">○ ${esc(m)}</div>`).join("")}`; break;
    case "step": log("think", `[${e.step}] ${e.thought || ""}`); log("act", `   → ${e.action} ${e.args}`); break;
    case "observation": log("obs", e.text.split("\n").slice(0, 12).join("\n")); break;
    case "file": log("file", `   ✎ wrote ${e.path} (${e.bytes} bytes)`); break;
    case "run": log("act", `   $ ${e.command}`); break;
    case "stdout": log("out", e.text.trimEnd()); break;
    case "milestone": log("ms", `   ◆ milestone "${e.title}" → ${e.status}`); $$("#plan .m").forEach((m) => { if (m.dataset.t === e.title) { m.className = `m ${e.status}`; m.textContent = `${e.status === "done" ? "●" : "◐"} ${e.title}`; } }); break;
    case "warn": log("err", `! ${e.text}`); break;
    case "error": log("err", `✖ ${e.text}`); S.running[e.ticketId] = false; selectTicket(e.ticketId); break;
    case "approval": {
      const d = log("approve", ""); d.innerHTML = `Agent wants to run: <code>${esc(e.command)}</code> <button class="btn ok" style="padding:3px 10px">Allow</button> <button class="btn danger" style="padding:3px 10px">Deny</button>`;
      const [ok, no] = d.querySelectorAll("button");
      ok.onclick = () => { window.nexus.agent.approve(e.ticketId, e.id, true); d.innerHTML = `✔ allowed: <code>${esc(e.command)}</code>`; };
      no.onclick = () => { window.nexus.agent.approve(e.ticketId, e.id, false); d.innerHTML = `✖ denied: <code>${esc(e.command)}</code>`; };
      window.nexus.notify("Agent needs approval", e.command); break;
    }
    case "done":
      log("file", `✔ MVP complete. ${e.text || ""}\nHow to run: ${e.how_to_run || "see README.md"}`);
      S.running[e.ticketId] = false; selectTicket(e.ticketId);
      window.nexus.notify("Implementation complete", `${S.ticket.key} moved to Resolved`); window.nexus.openFolder(S.workspace[e.ticketId]); break;
  }
});

boot();

// ------------------------------------------------------------------ my board (user stories + tasks)
const COLS = [["New", "Approved, not started"], ["Active", "In progress"], ["Resolved", "Implemented, measuring impact"], ["Closed", "Impact verified"]];
const TASK = { todo: ["○", "To do"], doing: ["◐", "Doing"], done: ["●", "Done"] };
const NEXT_TASK = { todo: "doing", doing: "done", done: "todo" };
function renderBoard() {
  const open = S.tickets.filter((t) => ["New", "Active"].includes(t.state)).length;
  $("#board-badge").textContent = open; $("#board-badge").classList.toggle("hidden", !open);
  $("#board-cols").innerHTML = COLS.map(([st, hint]) => {
    const items = S.tickets.filter((t) => t.state === st);
    return `<div class="board-col"><div class="row between col-head"><div><b>${st}</b><div class="tiny muted">${hint}</div></div><span class="chip">${items.length}</span></div>
      ${items.map((t) => `<div class="card story ${S.story === t.id ? "sel" : ""}" data-id="${t.id}"><div class="row between"><span class="tiny hud">${esc(t.key)}</span><span class="tiny muted">user story</span></div>
        <div class="t">${esc(t.idea.title)}</div>
        <div class="bar"><i style="width:${t.progress}%"></i></div><div class="tiny muted" style="margin-top:4px">${t.tasks_done ?? 0}/${t.milestones} tasks done</div></div>`).join("")
      || `<div class="tiny muted empty-col">Nothing here</div>`}</div>`;
  }).join("");
  if (!S.tickets.length) $("#board-cols").insertAdjacentHTML("afterbegin", `<p class="muted" style="grid-column:1/-1">No approved ideas yet. When an admin approves one of your ideas, it appears here with its tasks.</p>`);
  $$("#board-cols .story").forEach((c) => (c.onclick = () => showStory(+c.dataset.id)));
}
function clearStory() {
  S.story = null;
  $("#story-head").innerHTML = `<p class="muted">Select a story.</p>`; $("#story-tasks").innerHTML = "";
  $("#story-add").classList.add("hidden"); $("#story-note").classList.add("hidden");
}
async function showStory(id, quiet) {
  const t = S.tickets.find((x) => x.id === id);
  if (!t) return clearStory();
  if (S.story !== id) { S.story = id; renderBoard(); }
  if (!quiet) $("#story-tasks").innerHTML = `<p class="muted tiny">Loading…</p>`;
  let d;
  try { d = await api(`/ideas/${t.idea.id}`); } catch (e) { return toast("Could not load the story", e.message, "bad"); }
  if (S.story !== id) return;
  const can = d.can?.execute === true, tasks = d.milestones || [], done = tasks.filter((m) => m.status === "done").length;
  $("#story-head").innerHTML = `<div class="tiny hud">${esc(t.key)} · user story · ${esc(t.state)}</div><h2 style="margin:4px 0;color:var(--head)">${esc(t.idea.title)}</h2>
    <div class="row between tiny muted"><span>${done}/${tasks.length} tasks done</span><a href="#" id="story-open" class="hud">Open idea →</a></div>
    <div class="bar" style="margin:6px 0 12px"><i style="width:${tasks.length ? Math.round((done / tasks.length) * 100) : 0}%"></i></div>`;
  $("#story-open").onclick = (e) => { e.preventDefault(); window.openMine(t.idea.id); };
  const dis = can ? "" : "disabled";
  $("#story-tasks").innerHTML = tasks.map((m) => `<div class="task ${esc(m.status)}" data-id="${m.id}">
      <button class="tstat" title="${(TASK[m.status] || TASK.todo)[1]}. Click for ${TASK[NEXT_TASK[m.status] || "doing"][1]}" ${dis}>${(TASK[m.status] || TASK.todo)[0]}</button>
      <div class="grow"><input class="ttitle" value="${esc(m.title)}" maxlength="200" ${dis} />
        <div class="row gap tiny muted"><select class="tsel" ${dis}>${Object.entries(TASK).map(([k, v]) => `<option value="${k}" ${k === m.status ? "selected" : ""}>${v[1]}</option>`).join("")}</select>
          <label class="row gap">due <input type="date" class="tdue" value="${esc(m.due_date || "")}" ${dis} /></label>${m.owner ? `<span>${esc(m.owner.name)}</span>` : ""}</div></div>
      ${can ? `<button class="tdel" title="Delete task">✕</button>` : ""}</div>`).join("") || `<p class="muted tiny">No tasks yet.</p>`;
  $("#story-add").classList.toggle("hidden", !can); $("#story-note").classList.toggle("hidden", !can);
  const patch = async (mid, body) => {
    try { await api(`/milestones/${mid}`, { method: "PATCH", body }); } catch (e) { toast("Could not update the task", e.message, "bad"); }
    refreshAll();
  };
  $$("#story-tasks .task").forEach((row) => {
    const mid = +row.dataset.id, m = tasks.find((x) => x.id === mid);
    row.querySelector(".tstat").onclick = () => patch(mid, { status: NEXT_TASK[m.status] || "doing" });
    row.querySelector(".tsel").onchange = (e) => patch(mid, { status: e.target.value });
    row.querySelector(".tdue").onchange = (e) => patch(mid, { due_date: e.target.value });
    const ti = row.querySelector(".ttitle");
    ti.onkeydown = (e) => { if (e.key === "Enter") ti.blur(); };
    ti.onblur = () => { const v = ti.value.trim(); if (v && v !== m.title) patch(mid, { title: v }); else ti.value = m.title; };
    const del = row.querySelector(".tdel");
    if (del) del.onclick = async () => {
      if (!confirm(`Delete the task "${m.title}"?`)) return;
      try { await api(`/milestones/${mid}`, { method: "DELETE" }); } catch (e) { toast("Could not delete the task", e.message, "bad"); }
      refreshAll();
    };
  });
}
async function addTask() {
  const t = S.tickets.find((x) => x.id === S.story), title = $("#task-new").value.trim();
  if (!t || !title) return;
  try { await api(`/ideas/${t.idea.id}/milestones`, { body: { title } }); $("#task-new").value = ""; }
  catch (e) { toast("Could not add the task", e.message, "bad"); }
  refreshAll();
}
$("#task-add").onclick = addTask;
$("#task-new").onkeydown = (e) => { if (e.key === "Enter") addTask(); };
