// Nexus implementation agent (runs in the Electron main process).
// Plan -> act loop with a small, sandboxed tool set. The LLM is, by default, the Nexus server's AI via
// /api/agent/chat (whatever provider the admin set in AI Settings, e.g. Gemini; the API key stays on the
// server) or, if the user picks "Built-in", this PC's llama.cpp + Qwen2.5-Coder-3B (see localai.js).
// Every reply is schema-constrained JSON.
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const crypto = require("crypto");

const MAX_STEPS = 40;
const REPEAT_WARN = 2;     // same action + args this many times in a row: tell the model to change course
const REPEAT_STOP = 4;     // ...this many times: stop instead of burning the remaining steps
const STALL_WARN = 5;      // this many actions in a row without any file in the workspace changing: warn
const STALL_STOP = 10;     // ...this many: stop (e.g. rewriting the same broken file and re-running the same test)
const TOOLS = ["list_files", "read_file", "write_file", "run", "milestone", "log", "finish"];
const PLAN_SCHEMA = {
  type: "object", required: ["summary", "stack", "milestones"],
  properties: {
    summary: { type: "string", maxLength: 300 },
    stack: { type: "string", maxLength: 120 },
    milestones: { type: "array", minItems: 3, maxItems: 6, items: { type: "string", maxLength: 90 } },
  },
};
const STEP_SCHEMA = {
  type: "object", required: ["thought", "action", "args"],
  properties: { thought: { type: "string", maxLength: 300 }, action: { type: "string", enum: TOOLS }, args: { type: "object" } },
};
const MAX_OBS = 6000;
const MAX_CTX_CHARS = 36000;   // ~10k tokens: fits the built-in model's 16k context with room to reply
const DENY = [
  /\brm\s+-rf\s+[\/~]/i, /\bformat\s+[a-z]:/i, /\bdel\s+\/[sq].*[a-z]:\\/i, /\brd\s+\/s\s+[a-z]:\\/i,
  /\bshutdown\b/i, /\breg\s+(add|delete)\b/i, /\bcurl\b.*\|\s*(sh|bash|iex)/i, /\binvoke-expression\b/i,
  /\bset-executionpolicy\b/i, /\bgit\s+push\b.*--force/i, /\bmkfs\b/i, /:\(\)\s*\{/,
];

const SYSTEM = `You are the Nexus implementation agent on the employee's Windows PC. You turn an APPROVED
innovation idea into a working MVP inside ONE workspace folder. Work in small verified steps.
Reply with exactly ONE JSON object per turn, no prose:
{"thought": "<1-2 sentences>", "action": "<tool>", "args": {...}}
Tools:
- list_files {"path": "."}                      list a folder (relative to workspace)
- read_file {"path": "src/app.py"}              read a text file
- write_file {"path": "...", "content": "..."}  create/overwrite a file (full content)
- run {"command": "python -m unittest -v"}      run a shell command in the workspace (Windows; may need user approval)
- milestone {"index": 0, "status": "doing|done"} update a plan milestone on the Nexus board
- log {"text": "..."}                           post a progress note to the idea's discussion
- finish {"summary": "...", "how_to_run": "..."} stop when the MVP works and tests pass
Rules: stay inside the workspace; prefer Python standard library or the stack in the plan; write a README.md
and at least one automated test; run the tests before finish; never use secrets or real customer data
(use fictional sample data); keep files small and readable. Start writing code in your first actions.
Write tests with Python's built-in unittest (tests/test_*.py, with an empty tests/__init__.py) and run them with
"python -m unittest discover -s tests -v", so nothing needs installing. In Python code, never put a line break inside
a quoted string; use "\\n" escapes, triple quotes, or build the expected value with code instead. Never install packages unless the plan requires one.
"milestone" is only bookkeeping: mark one "done" right after you have built and checked it, never repeat it.`;

class Agent {
  constructor({ server, token, ticketId, ideaId, workspace, autoRun = false, resolveOnFinish = true, emit, llm = null,
                instruction = "", followUp = false }) {
    Object.assign(this, { server: server.replace(/\/$/, ""), token, ticketId, ideaId, workspace: path.resolve(workspace), autoRun, resolveOnFinish, emit, llm });
    this.instruction = String(instruction || "").trim().slice(0, 2000);   // typed in the prompt box before Start
    this.followUp = !!followUp && !!this.instruction;                    // a request after an earlier run, same folder
    this.inbox = [];                                                     // messages typed while the agent runs
    this.running = false;
    this.stopped = false;
    this.approvals = new Map();
    this.milestones = [];
  }

  async api(p, method = "GET", body) {
    const r = await fetch(`${this.server}/api${p}`, {
      method, headers: { Authorization: `Bearer ${this.token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 401) {   // the sign-in session ended: stop cleanly instead of looping on errors
      this.stopped = true;
      throw new Error("Your session expired, so the agent stopped. The files so far are in the workspace. Sign in again and start the agent again.");
    }
    if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${await r.text()}`);
    return r.json();
  }
  ev(type, data = {}) { this.emit({ type, at: Date.now(), ...data }); }
  stop() { this.stopped = true; for (const [, r] of this.approvals) r(false); this.approvals.clear(); }
  /** A message from the prompt box while the agent runs: read at its next step. */
  say(text) {
    const t = String(text || "").trim().slice(0, 2000);
    if (!t) return;
    this.inbox.push(t);
    this.note(`Instruction from the user: ${t}`).catch(() => {});
  }
  resolveApproval(id, ok) { const r = this.approvals.get(id); if (r) { this.approvals.delete(id); r(ok); } }

  safePath(p) {
    const full = path.resolve(this.workspace, p || ".");
    if (full !== this.workspace && !full.startsWith(this.workspace + path.sep)) throw new Error(`Path escapes workspace: ${p}`);
    return full;
  }

  async chat(messages, schema) {
    const r = this.llm ? await this.llm(messages, schema) : await this.api("/agent/chat", "POST", { messages, json_mode: true, json_schema: schema });
    this.model = `${r.provider}:${r.model}`;
    return r.content;
  }

  parse(text) {
    const s = text.indexOf("{"), e = text.lastIndexOf("}");
    if (s < 0 || e < s) throw new Error("no JSON object in model reply");
    return JSON.parse(text.slice(s, e + 1));
  }

  async run() {
    this.running = true;
    fs.mkdirSync(this.workspace, { recursive: true });
    const idea = await this.api(`/ideas/${this.ideaId}`);
    this.ev("status", { text: `Starting on ${idea.id} "${idea.title}"`, state: "running" });
    await this.api(`/tickets/${this.ticketId}`, "PATCH", { agent_state: "running", repo_path: this.workspace, ...(idea.ticket?.state === "New" ? { state: "Active" } : {}) });
    await this.note(`Agent started in ${this.workspace}`);

    const brief = [
      `IDEA ${idea.id}: ${idea.title}`, `Department: ${idea.department}`, `Description: ${idea.description}`,
      `Expected impact: ${idea.expected_impact}`,
      idea.suggestions?.data?.mvp_scope ? `Approved MVP scope: ${idea.suggestions.data.mvp_scope.join("; ")}` : "",
      idea.suggestions?.data?.success_metrics ? `Success metrics: ${idea.suggestions.data.success_metrics.map((m) => `${m.metric} ${m.baseline}->${m.target} ${m.unit}`).join("; ")}` : "",
      idea.evaluation?.boardroom?.approval_conditions?.length ? `Approval conditions: ${idea.evaluation.boardroom.approval_conditions.join("; ")}` : "",
      this.instruction && !this.followUp ? `INSTRUCTIONS FROM THE USER (follow these; they override the defaults): ${this.instruction}` : "",
    ].filter(Boolean).join("\n");
    if (this.instruction) await this.note(`${this.followUp ? "Follow-up request" : "Instructions"} from the user: ${this.instruction}`).catch(() => {});

    if (this.followUp) return this.act(brief, idea, { summary: `Follow-up: ${this.instruction}`, stack: "as in the workspace", milestones: [] });

    // ---- 1. plan -> milestones on the board
    this.ev("phase", { text: "Planning MVP" });
    let plan;
    try {
      plan = this.parse(await this.chat([
        { role: "system", content: "You are a senior engineer planning a small, working MVP that an AI coding agent will build " +
          "on one PC in under an hour. Reply with one JSON object only." },
        { role: "user", content: `${brief}\n\nReturn {"summary", "stack", "milestones"}. Rules for milestones: 3 to 6, in build order, ` +
          "each one a concrete deliverable the agent can create and check inside one folder: a file, a module, a CLI command, " +
          "sample data, tests, a README (e.g. \"CLI that parses test results into a JSON report\", \"unittest tests for the parser\"). " +
          "No process or meeting steps such as defining scope, researching tools, deploying, monitoring or evaluating. " +
          "If the idea is broad, pick the smallest useful slice. Prefer Python standard library." },
      ], PLAN_SCHEMA));
    } catch (e) {
      // no canned plan: the AI must plan it
      await this.api(`/tickets/${this.ticketId}`, "PATCH", { agent_state: "failed" }).catch(() => {});
      await this.note(`Agent stopped: AI could not plan this idea (${e.message})`).catch(() => {});
      throw new Error(`AI could not plan this idea: ${e.message}`);
    }
    if (!Array.isArray(plan.milestones) || !plan.milestones.length) throw new Error("AI returned a plan without milestones; try again.");
    const existing = idea.milestones || [];
    if (existing.length) {
      this.milestones = existing;   // the story already has tasks (from the AI steps, edited by people): build those
    } else {
      for (const title of plan.milestones.slice(0, 6)) {
        const m = await this.api(`/ideas/${idea.id}/milestones`, "POST", { title: String(title).slice(0, 190) });
        this.milestones.push(m);
      }
    }
    plan.milestones = this.milestones.map((m) => m.title);   // the model, the board and the screen see the same list
    this.ev("plan", { plan, model: this.model });
    await this.note(`Plan (${this.model}): ${plan.summary}\nStack: ${plan.stack}\nMilestones: ${this.milestones.map((m, i) => `${i}. ${m.title}`).join(" | ")}`);
    return this.act(brief, idea, plan);
  }

  /** The act loop. A follow-up skips planning: it works on the files already in the folder. */
  async act(brief, idea, plan) {
    if (this.followUp) {
      this.milestones = idea.milestones || [];
      plan.milestones = this.milestones.map((m) => m.title);
      this.ev("phase", { text: `Follow-up: ${this.instruction}` });
    }
    // ---- 2. act loop
    const start = this.followUp
      ? `${brief}\n\nFOLLOW-UP REQUEST FROM THE USER: ${this.instruction}\nThe workspace already has earlier work for this idea ` +
        `(currently: ${this.listing(".")}). Read the files you need first, do ONLY what is asked, keep the existing tests passing, ` +
        `run them, then call finish with a short summary of what you changed.\n` +
        (this.milestones.length ? `Story tasks (index: title): ${this.milestones.map((m, i) => `${i}: ${m.title}`).join("; ")}\n` : "") +
        `Workspace: ${this.workspace}\nBegin.`
      : `${brief}\n\nPLAN: ${JSON.stringify(plan)}\nMilestones (index: title): ${this.milestones.map((m, i) => `${i}: ${m.title}`).join("; ")}\nWorkspace: ${this.workspace} (currently: ${this.listing(".")})\nBegin.`;
    const msgs = [{ role: "system", content: SYSTEM }, { role: "user", content: start }];
    let finished = null, badJson = 0, stuck = null, lastSig = "", repeats = 0, stall = 0;
    let print = this.fingerprint(), lastRunOk = false;
    for (let step = 1; step <= MAX_STEPS && !this.stopped; step++) {
      // messages typed while running: kept in the brief (so they survive context trimming) and shown now
      while (this.inbox.length) {
        const t = this.inbox.shift();
        msgs[1].content += `\nINSTRUCTION FROM THE USER (sent during the run, takes priority over the plan): ${t}`;
        const say = `INSTRUCTION FROM THE USER (just sent, takes priority over the plan): ${t}\nAdjust what you do next accordingly.`;
        const last = msgs[msgs.length - 1];
        if (last.role === "user") last.content += `\n\n${say}`; else msgs.push({ role: "user", content: say });
        stall = 0; repeats = 0;
        this.ev("heard", { text: t });
      }
      let reply, act;
      try {
        reply = await this.chat(this.trim(msgs), STEP_SCHEMA);
        act = this.parse(reply);
        badJson = 0;
      } catch (e) {
        if (++badJson >= 3) throw new Error(`Model failed to produce valid actions: ${e.message}`);
        msgs.push({ role: "user", content: `Invalid reply (${e.message}). Respond with ONE JSON object: {"thought","action","args"}.` });
        continue;
      }
      msgs.push({ role: "assistant", content: JSON.stringify(act) });
      this.ev("step", { step, thought: act.thought, action: act.action, args: summarize(act.args) });
      const sig = `${act.action}:${JSON.stringify(act.args || {})}`;
      repeats = sig === lastSig ? repeats + 1 : 1;
      lastSig = sig;
      if (repeats >= REPEAT_STOP) { stuck = `it repeated the same action (${act.action} ${summarize(act.args)}) ${REPEAT_STOP} times`; break; }
      let obs;
      try { obs = await this.tool(act.action, act.args || {}); }
      catch (e) { obs = `ERROR: ${e.message}`; }
      if (act.action === "finish") { finished = act.args || {}; break; }
      obs = String(obs);
      const now = this.fingerprint();
      stall = now === print ? stall + 1 : 0;
      print = now;
      if (act.action === "run") lastRunOk = obs.startsWith("exit code 0");   // did the most recent command (tests) pass?
      const passing = lastRunOk;
      if (stall >= STALL_STOP) { stuck = `${STALL_STOP} actions in a row changed no files`; break; }
      if (passing && obs.startsWith("NO CHANGE"))
        obs = `NO CHANGE: ${act.args?.path} already has this content. The last test run PASSED. ` +
          'If the MVP is complete, call finish now: {"action": "finish", "args": {"summary": "...", "how_to_run": "..."}}. ' +
          "Otherwise build the next missing milestone.";
      else if (stall >= STALL_WARN) obs += `\nNOTE: your last ${stall} actions changed no files, so the result cannot change. ` +
        (passing ? "The tests pass: call finish now if the MVP is complete."
                 : "Read the error above carefully, then write a DIFFERENT, corrected version of the file it points to.");
      if (repeats >= REPEAT_WARN) obs += `\nNOTE: you have now sent this exact action ${repeats} times. It will not change the result. ` +
        "Do something different: write or fix the next file of the MVP, run its tests, or finish if everything works.";
      if (obs.length > MAX_OBS) obs = obs.slice(0, MAX_OBS / 2) + "\n...[truncated]...\n" + obs.slice(-MAX_OBS / 2);
      this.ev("observation", { step, text: obs.slice(0, 1500) });
      msgs.push({ role: "user", content: `OBSERVATION:\n${obs}` });
    }

    // ---- 3. wrap up
    if (this.stopped) {
      await this.api(`/tickets/${this.ticketId}`, "PATCH", { agent_state: "idle" });
      await this.note("Agent stopped by the user.");
      this.ev("status", { text: "Stopped", state: "idle" });
    } else if (finished && this.followUp) {
      // a follow-up changes what was asked; it does not tick off tasks or move the story by itself
      await this.api(`/tickets/${this.ticketId}`, "PATCH", { agent_state: "done" });
      await this.note(`Follow-up done: ${this.instruction}\n${finished.summary || ""}\nHow to run: ${finished.how_to_run || "see README.md"}`);
      this.ev("done", { text: finished.summary, how_to_run: finished.how_to_run, state: "done", followUp: true });
    } else if (finished) {
      for (const m of this.milestones) if (m.status !== "done") await this.api(`/milestones/${m.id}`, "PATCH", { status: "done" }).catch(() => {});
      await this.api(`/tickets/${this.ticketId}`, "PATCH", { agent_state: "done", ...(this.resolveOnFinish ? { state: "Resolved" } : {}) });
      await this.note(`MVP complete.\n${finished.summary || ""}\nHow to run: ${finished.how_to_run || "see README.md"}`);
      this.ev("done", { text: finished.summary, how_to_run: finished.how_to_run, state: "done" });
    } else if (stuck && lastRunOk) {
      // it built something whose tests pass but never said "finish": hand it over for review instead of failing
      await this.api(`/tickets/${this.ticketId}`, "PATCH", { agent_state: "done" });
      await this.note(`Agent stopped after its tests passed (it did not call finish). Files: ${this.listing(".")}. ` +
        `Workspace: ${this.workspace}. Review the result, then move the ticket to Resolved.`);
      this.ev("status", { text: "Tests pass. The agent stopped without a summary: review the files in the workspace, then resolve the ticket.", state: "done" });
    } else if (stuck) {
      await this.api(`/tickets/${this.ticketId}`, "PATCH", { agent_state: "failed" });
      await this.note(`Agent stopped because it was not making progress: ${stuck}. Work so far is in ${this.workspace}.`);
      this.ev("status", { text: `Stopped, not making progress: ${stuck}. Files so far are in the workspace. Start the agent again, or switch the agent model to the server's.`, state: "failed" });
    } else {
      await this.api(`/tickets/${this.ticketId}`, "PATCH", { agent_state: "failed" });
      await this.note(`Agent used all ${MAX_STEPS} steps without finishing. Work so far is in ${this.workspace}.`);
      this.ev("status", { text: `Step limit reached: the agent used all ${MAX_STEPS} actions without finishing. Files so far are in the workspace; start it again to continue.`, state: "failed" });
    }
    this.running = false;
  }

  trim(msgs) { // system + brief + as many recent turns as fit the context budget
    const head = [msgs[0], msgs[1]];
    let budget = MAX_CTX_CHARS - head.reduce((n, m) => n + m.content.length, 0);
    const tail = [];
    for (let i = msgs.length - 1; i >= 2; i--) {
      budget -= msgs[i].content.length;
      if (budget < 0 && tail.length >= 2) break;
      tail.unshift(msgs[i]);
    }
    if (tail.length && tail[0].role === "user" && msgs.length > 2 + tail.length) tail.shift(); // start on an assistant turn
    return [...head, ...tail];
  }

  listing(p) {
    const out = [];
    const walk = (d, depth) => {
      for (const n of fs.readdirSync(d, { withFileTypes: true })) {
        if ([".git", "node_modules", "__pycache__", ".venv", "venv"].includes(n.name)) continue;
        const rel = path.relative(this.workspace, path.join(d, n.name));
        out.push(n.isDirectory() ? rel + "/" : rel);
        if (n.isDirectory() && depth < 3 && out.length < 200) walk(path.join(d, n.name), depth + 1);
      }
    };
    walk(this.safePath(p), 0);
    return out.length ? out.join(", ") : "(empty)";
  }

  fingerprint() {   // cheap "did anything in the workspace change?" check: paths, sizes and modified times
    const h = crypto.createHash("md5");
    const walk = (d, depth) => {
      let entries = [];
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const n of entries) {
        if ([".git", "node_modules", "__pycache__", ".venv", "venv", ".pytest_cache"].includes(n.name)) continue;
        const p = path.join(d, n.name);
        if (n.isDirectory()) { if (depth < 6) walk(p, depth + 1); }
        else { try { const st = fs.statSync(p); h.update(`${p}|${st.size}|${st.mtimeMs}\n`); } catch {} }
      }
    };
    walk(this.workspace, 0);
    return h.digest("hex");
  }

  async note(text) { try { await this.api(`/ideas/${this.ideaId}/agent-log`, "POST", { text }); } catch {} }

  async tool(action, a) {
    switch (action) {
      case "list_files": return this.listing(a.path || ".");
      case "read_file": {
        const p = this.safePath(a.path);
        return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : `ERROR: ${a.path} does not exist`;
      }
      case "write_file": {
        const p = this.safePath(a.path);
        if (fs.existsSync(p) && fs.readFileSync(p, "utf8") === String(a.content ?? ""))
          return `NO CHANGE: ${a.path} already has exactly this content, so any error in it is still there. Fix the code, then write it.`;
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, String(a.content ?? ""), "utf8");
        this.ev("file", { path: a.path, bytes: Buffer.byteLength(String(a.content ?? "")) });
        return `wrote ${a.path} (${String(a.content ?? "").split("\n").length} lines)`;
      }
      case "run": return this.runCmd(String(a.command || ""));
      case "milestone": {
        const m = this.milestones[a.index];
        if (!m) return `ERROR: no milestone ${a.index}. Valid indexes: ${this.milestones.map((x, i) => `${i} = ${x.title}`).join("; ")}`;
        const status = ["todo", "doing", "done"].includes(a.status) ? a.status : "done";
        const r = await this.api(`/milestones/${m.id}`, "PATCH", { status });
        m.status = r.status;
        this.ev("milestone", { title: m.title, status });
        return `milestone "${m.title}" -> ${status}`;
      }
      case "log": await this.note(String(a.text || "").slice(0, 1500)); return "logged";
      case "finish": return "finishing";
      default: return `ERROR: unknown action ${action}. Use one of list_files, read_file, write_file, run, milestone, log, finish.`;
    }
  }

  async runCmd(cmd) {
    if (!cmd.trim()) return "ERROR: empty command";
    if (DENY.some((r) => r.test(cmd))) return "ERROR: command blocked by Nexus safety policy";
    if (!this.autoRun) {
      const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      this.ev("approval", { id, command: cmd });
      const ok = await new Promise((res) => this.approvals.set(id, res));
      if (!ok) return "User declined this command. Choose another approach or ask via log.";
    }
    this.ev("run", { command: cmd });
    return new Promise((resolve) => {
      const child = spawn(cmd, { cwd: this.workspace, shell: true, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
      let out = "";
      const add = (d) => { out += d.toString(); if (out.length > 60000) out = out.slice(-60000); this.ev("stdout", { text: d.toString() }); };
      child.stdout.on("data", add); child.stderr.on("data", add);
      const t = setTimeout(() => { child.kill(); out += "\n[killed after 180s timeout]"; }, 180000);
      child.on("close", (code) => { clearTimeout(t); resolve(`exit code ${code}\n${out}`); });
      child.on("error", (e) => { clearTimeout(t); resolve(`ERROR: ${e.message}`); });
    });
  }
}

function summarize(args) {
  if (!args) return "";
  const a = { ...args };
  if (typeof a.content === "string") a.content = `<${a.content.length} chars>`;
  return JSON.stringify(a).slice(0, 300);
}

module.exports = { Agent };
