# How Nexus works

This document explains what each part of Nexus is, what runs where, and how every main flow moves
through the system. Everything described here is in this repository and is free and open source.

---

## 1. The three parts

```
 ┌──────────────────────────┐        ┌───────────────────────────┐
 │  Desktop app (Electron)  │        │  Web portal (Next.js)     │
 │  employees' PCs          │        │  browser, port 3000       │
 │  - capture (voice/Excel/ │        │  - dashboards, review,    │
 │    text)                 │        │    Kanban, graph, twin,   │
 │  - my ideas              │        │    execution & impact     │
 │  - coding agent          │        │                           │
 │  - optional built-in AI  │        │                           │
 └────────────┬─────────────┘        └─────────────┬─────────────┘
              │  HTTP /api/*  +  WebSocket /ws      │  (same API)
              └──────────────────┬──────────────────┘
                                 ▼
             ┌────────────────────────────────────────┐
             │  Nexus server (FastAPI), port 8000      │
             │  - database (SQLite: nexus.db)          │
             │  - workflow, roles, tickets, dashboard  │
             │  - AI job queue + live updates          │
             │  - speech-to-text (faster-whisper)      │
             └───────────────┬────────────────────────┘
                             │ starts and supervises
             ┌───────────────┴────────────────────────┐
             ▼                                        ▼
   llama-server, port 8091                  llama-server, port 8092
   Qwen3-4B-Instruct (judging,              all-MiniLM-L6-v2
   writing, structuring)                    (embeddings for duplicates)
```

| Part | Who uses it | Code | Needs the server? |
|---|---|---|---|
| **Server** | nobody directly, it is the shared brain and database | `server/app/` | it *is* the server |
| **Web portal** | reviewers, admins, and employees who want the big picture | `web/` | yes |
| **Desktop app** | employees submitting ideas and building approved ones | `desktop/` | yes, except the coding agent's AI and voice fallback |

**Why the server is required.** Ideas, scores, comments, statuses, tickets and users live in one
shared database on the server. The desktop app and the web portal are both just screens onto that
data, so each person sees the same idea, the same score and the same ticket. Without the server there
is nothing to log into and nowhere to save an idea.

---

## 2. Why the desktop app asks for a host

The desktop app runs on each employee's PC, but the server runs on **one** machine for the whole
company. The login screen therefore has a **Server** box:

* Default: `http://localhost:8000`, right when the server runs on the same PC.
* For a rollout, `scripts\build-desktop.ps1 -Server http://<server>:8000` builds the app with the
  company address pre-filled (`resources\server.json`). Employees can still change it.

What happens on start (`desktop/renderer/app.js`, `boot()` and `connect()`):

1. Read saved settings (server address, token, user, last email) from `%APPDATA%\Nexus Desktop\settings.json`;
   on first start the address comes from the pre-filled default.
2. If a token is saved, call `GET /api/me`. If it works, go straight in (no login screen); if the person
   still has a temporary password, the "choose your password" screen opens instead.
3. Otherwise check the server address (live socket and `GET /api/auth/policy`) and show the email and
   password form. If this fails you see *"Cannot reach http://localhost:8000"*, which means the server
   is not running or the address is wrong.
4. **Sign in** calls `POST /api/auth/login`; the returned token is saved for next time. The password is
   never saved.

Accounts are created by an admin in the web portal (**Users & Access**); see section 7a.

---

## 3. AI: what models, where they run

Nexus uses **only AI models** for judgements. Python code never scores an idea by keywords or rules.
Python only does arithmetic (the weighted total, ROI maths) and enforces the workflow.

| Model | Size | Runs in | Used for |
|---|---|---|---|
| **Qwen3-4B-Instruct-2507** (Q4_K_M GGUF) | 2.5 GB | server, `llama-server` port 8091 | evaluation, quick score while typing, suggestions, duplicate judgement, fusion, structuring voice text, twin assumptions, Ask AI |
| **all-MiniLM-L6-v2** (Q8_0 GGUF) | 25 MB | server, `llama-server` port 8092 | turning each idea into a vector to find similar ideas |
| **Whisper small.en** (faster-whisper, CTranslate2 int8) | 465 MB | inside the server process | speech-to-text |
| **Qwen2.5-Coder-3B-Instruct** (Q4_K_M GGUF) | 2.1 GB | desktop app, `llama-server` port 18091 | the coding agent; voice structuring when the server AI is busy |

**Where each AI lives (each part is self-contained).** `llama-server.exe` comes from llama.cpp (MIT licence).

| Part | Folder | Contents | How it gets there |
|---|---|---|---|
| Server | `server/runtime/` | `llama/` (llama-server), `models/` (Qwen3-4B, MiniLM, `whisper-small.en/`), `logs/`, `manifest.json` | `setup.ps1` (or the API's first start) downloads each file once and checks its SHA-256 (`server/app/runtime.py`) |
| Desktop | `desktop/runtime/` → inside the app | `llama/` (llama-server + the DLLs it needs), `models/` (Qwen2.5-Coder-3B), `manifest.json` | `npm run dist:offline` runs `fetch-ai.js` and packs the folder into the app. The standard build (`npm run dist`) ships only `manifest.json`; picking *Built-in* downloads the rest once into `%APPDATA%\Nexus Desktop\runtime` |

The server starts its two model processes itself and restarts them if they crash; the desktop app starts
its model when it opens and stops it when it closes. Nothing else needs installing.

**No keys, no cloud, no `.env` (by default).** Every model is open source and runs on your machines.
There are no settings to fill in; the only secret (the server key) is generated on first start and kept
in `server/.secret`. It signs login tokens and encrypts saved API keys.

### Choosing a provider (AI Settings)

The web portal's **AI Settings** page (admin only, `web/app/settings/page.tsx`) sets each of the server's
three AI services on its own:

| Service | Used for | Providers offered |
|---|---|---|
| **Text model** | evaluation, duplicate judgement, suggestions, fusion, voice structuring, twin assumptions, Ask AI, server-side agent | built-in, OpenAI, Gemini, Groq, OpenRouter (incl. Claude), Mistral, DeepSeek, Ollama, any OpenAI-compatible |
| **Embeddings** | duplicate search | built-in, OpenAI, Gemini, Mistral, Ollama, any OpenAI-compatible |
| **Speech-to-text** | voice ideas | built-in Whisper, OpenAI, Gemini, Groq, any OpenAI-compatible |

For each service: pick the provider (the address fills in), paste the API key, **Test connection** (it
lists the provider's models and makes one small request), choose the model, **Save**. The change applies
at once, with no restart.

* **Keys.** Stored in the database (`settings` table) encrypted with the server key; the page only ever
  sees the last 4 characters. A saved key is reused only for the same provider and address, never sent
  to a different provider. If `.secret` is replaced, saved keys can no longer be read and the page asks
  for them again.
* **One adapter.** Every provider is spoken to in the OpenAI API format (`server/app/ai.py`): `/chat/completions`,
  `/embeddings`, `/audio/transcriptions` (Gemini: the recording goes to the chat model). The answer schemas
  are sent as structured output; a provider that refuses a schema gets plain JSON mode with the schema in
  the prompt, and Pydantic checks the answer either way. Rate limits (429) and passing errors are retried.
* **Built-in models only when used.** `runtime.py` downloads and starts only the built-in models that a
  service is set to. The bundled llama.cpp is a Windows build, so on any other OS (e.g. Render, Linux)
  and on a server started with `NEXUS_RUNTIME=off` the built-in models stay off (`runtime.runtime_switch`):
  nothing is downloaded, the built-in option is greyed out, AI Settings shows a red notice while a service
  still points at it, and AI errors tell the admin to choose a provider there.
* **Cloud hosting** (README, "Hosting on Render"): `NEXUS_SECRET` replaces `server/.secret` (hosts whose
  disk is wiped on each deploy), `render/start.sh` restores SQLite from a Litestream backup in an S3-compatible bucket and streams every change back to it, and email can go
  through an HTTPS API (`NEXUS_MAIL_API=brevo|resend`, `mailer._send_api`) where SMTP ports are blocked.
* **Duplicate thresholds** (0.40 / 0.45 / 0.60 in `ai.py`) were tuned for MiniLM. Another embedding model
  may need different values; check with `test_live_ai.py`. Changing the embedding model re-embeds each
  idea the next time it is checked.
* **Privacy.** A service set to a provider sends idea text (or voice recordings) to that provider.
* The desktop app follows these settings too: its coding agent uses the server's text model by default
  (`/api/agent/chat`), so the API key never leaves the server. Its own built-in model is optional (section 6).

**Accurate answers.** Every AI call asks for JSON that matches a fixed schema, and llama.cpp
*forces* the output to match it (grammar-constrained decoding). So the AI cannot return a missing
field or a score of 140. Temperature is 0 with a fixed seed for repeatable results, and a malformed
answer gets one repair retry.

**When AI is unavailable** (still downloading or crashed): AI requests return **503** with the reason
instead of an invented result, and a failed analysis is marked failed with the reason. Every 60 seconds,
once the AI is ready again, ideas whose analysis failed are queued again automatically. Only one
analysis per idea waits in the queue at a time.

---

## 4. Speech-to-text, step by step

```
Desktop app                          Server                                  Desktop app
───────────                          ──────                                  ───────────
1. "Speak your idea" →
   microphone recorded by the
   browser engine (MediaRecorder),
   format webm/opus
2. Stop → POST /api/speech/transcribe ─►
   (audio file + department)          3. save to a temp file
                                      4. decode with PyAV → 16 kHz mono
                                      5. Whisper small.en (CPU, int8, beam 5)
                                         - VAD skips silence
                                         - returns the plain transcript
                                      6. Qwen3-4B turns the transcript into
                                         {title, department, description,
                                          expected_impact}
                                      7. reply {text, idea, ai_error} ─────►  8. fill the form fields
                                                                              9. if idea is empty (server
                                                                                 AI busy/offline): the
                                                                                 built-in 3B model fills
                                                                                 the form if it is already
                                                                                 running on this PC; else
                                                                                 the transcript goes into
                                                                                 the description
                                                                             10. you review, edit, submit
```

* **One field at a time:** the 🎤 inside Title, Description and Expected impact sends the recording with
  `structure=false`: only speech-to-text, no text model, so it is quick and uses no AI quota. Title is
  replaced; Description and Impact get the words added at the end. Duplicates and pre-score then update as after typing.
* Code: server `server/app/main.py` (`/api/speech/transcribe`, `_decode_audio`); desktop
  `desktop/renderer/app.js` (record button) and `desktop/localai.js` (`structure`).
* The audio never leaves your network: Whisper runs inside the Nexus server and the temp file is
  deleted straight after.
* Why small.en: tested on this laptop against base.en, distil-small.en and large-v3-turbo. small.en
  was word-perfect on the test clip in about 3 s for 12 s of speech; base.en misheard a word;
  large-v3-turbo was equally correct but 10x slower (25 s).
* Nothing is submitted automatically. Voice only fills the form.

---

## 5. Idea lifecycle (the main flow)

```
 Draft ──submit──► Submitted ──► Under Review ──► Approved ──► In Progress ──► Implemented
                        │              │  │                  (ticket New)   (ticket Active) (ticket Resolved)
                        │              │  ├──► Needs Revision ──resubmit──► Submitted
                        │              │  ├──► Parked ──────────────────► Under Review
                        └──────────────┴──└──► Rejected (final)
```

**Who can do what** (`server/app/services.py`, `transition`):

| Move | employee | reviewer | admin |
|---|---|---|---|
| Submit / resubmit | own ideas only | ✓ | ✓ |
| Under Review, Needs Revision, Parked | – | ✓ | ✓ |
| Approved, Rejected | – | – | ✓ |
| In Progress, Implemented | if author or ticket assignee | ✓ | ✓ |
| Close a ticket | – | – | ✓ |
| Edit an idea's text (new revision), before approval/rejection | own ideas only | – | ✓ |
| Re-run analysis, confirm/dismiss overlap links | own ideas only | ✓ | ✓ |
| Save an idea's ROI (digital twin) | – | – | ✓ |
| Milestones, impact numbers, agent notes on an approved idea | if author or ticket assignee | ✓ | ✓ |
| Ask AI about the portfolio | – | ✓ | ✓ |
| AI Settings (providers, API keys) | – | – | ✓ |

**Sessions.** The token is a JWT (HS256, signed with `server/.secret`) with the user id, role, issue and
expiry times, issuer/audience and a `ver` number; the signature covers every claim, so none can be
changed. `ver` must equal the user's `token_version`, which goes up when the password is changed or
reset, the role or email changes or the account is disabled: that ends every older session at once.
A session lasts **1 hour** by default,
set with `start.ps1 -SessionHours N` or `install-server.cmd -SessionHours N` (environment variable
`NEXUS_SESSION_HOURS`). After that every request gets **401 "Session expired"** and the live socket is
closed (code 4401). The web portal and desktop app also sign out on their own at the exact expiry time,
even when idle, and show "Your session ended. Please sign in again." A running coding agent stops
cleanly; its files stay in the workspace.

### 7a. Accounts, passwords and user management (`server/app/auth.py`, `mailer.py`)

* **Adding people.** Only an admin can (`POST /api/admin/users`: name, email, role, department, title).
  Nexus makes a random 14-character temporary password (no look-alike characters), stores only its
  bcrypt hash, and emails it (`mailer.py`). No SMTP server set: the email goes to `server/outbox/*.eml`
  and the admin is shown the password once. SMTP error: the same, with the reason in plain words (for
  example "use a Gmail App Password"). Settings come from environment variables or the git-ignored
  `server/mail.env` (template: `server/mail.env.example`), read on every email. Admins check them
  with **Send test email** (`POST /api/admin/email-test`, recorded in the audit log).
* **First sign-in.** A user with a temporary password gets a token, but every endpoint except `/api/me`
  and `/api/auth/change-password` answers **403** with header `X-Nexus-Password-Change: required`, and
  the live socket sends nothing. Web and desktop then show the "choose your password" screen.
* **Password rules** (`auth.password_problems`, mirrored in `web/lib/password.ts` and the desktop for live
  ticks): 10–128 characters, upper and lower case, a number, a symbol, not the email name or name, and
  different from the current one. Hash: bcrypt (12 rounds) of base64(SHA-256(password)), so long
  passwords are not cut at bcrypt's 72 bytes.
* **Wrong passwords.** The message never says whether the email exists, and an unknown email takes as
  long as a wrong password. 5 wrong passwords lock the account for 15 minutes (**423**); the last two
  attempts say how many are left. Admins can unlock or reset.
* **Admin actions** (`/api/admin/...`): edit name, email, role, department, title; disable/enable; reset
  password (new temporary password emailed, forced change, sessions ended, lock cleared); unlock. An
  admin cannot remove their own admin role or disable themselves, and the last active admin cannot be
  demoted or disabled.
* **Audit log** (`audit_log` table, `GET /api/admin/audit`): sign-ins, failed and blocked sign-ins,
  lockouts, password changes and resets, user creation and edits, with actor, time and IP. It is only
  shown to admins and never sent over the live socket.
* **Seeded people** (the 9 test accounts) are listed in `server/demo-users.json` with their shared password
  (`Adtech@2026`; `NEXUS_DEMO_PASSWORD` overrides it). Nexus creates them only when the database is empty,
  with no forced password change (`seed.load_demo_users`, `seed.ensure_credentials`). A mistake in the file
  (bad JSON, unknown role, repeated email, no admin, weak password) stops the server with a message saying
  what to fix. Editing the file does not change an existing database; use Users & Access for that. Only people added by an admin get a temporary
  password. Existing databases are upgraded in place on start (`models._upgrade` adds the new columns).

Every rule is checked by the server (`main.py` `permissions` / `require`, `services.py` `transition`): a
forbidden call gets **403**, a missing or forged token **401**. `GET /api/ideas/{id}` returns the caller's
rights as `can` (`edit`, `analyze`, `link`, `execute`, `twin`), and the web portal hides what is not allowed.
Sign-in is email + password (section 7a; no SSO yet); the token is signed with `server/.secret`.

Needs Revision, Parked and Rejected require a written reason, which is posted to the idea's discussion.
**Approving** an idea creates a Kanban ticket `NX-1xx` assigned to the author, with priority from the AI score.

### What happens when an idea is submitted

1. Desktop/web → `POST /api/ideas` (or `/submit` for a draft). The server saves it and returns **202**
   at once with a job id; the AI work happens in the background.
   **Drafts are not analysed automatically** (saving or editing a draft uses no AI time or tokens). They are
   analysed when submitted, or earlier on request: **Analyze with AI** in the desktop's My ideas, **Analyze**
   on the web idea page (`POST /api/ideas/{id}/analyze`). A draft's failed analysis is not retried on its own.
2. **Worker** (`services.py`, `run_analyze`) picks the job:
   1. **Embedding**: MiniLM turns the idea into a vector.
   2. **Duplicate search**: compare with every other idea's vector (cosine similarity); the 5 closest
      with similarity ≥ 0.40 are candidates.
   3. **Duplicate judgement**: Qwen3-4B reads the idea and the top 4 candidates and labels each
      *duplicate, complementary, shared problem, dependency, conflict* or *unrelated*, with the shared
      points and a reason. Unrelated pairs are dropped; the rest become links in the Galaxy.
   4. **Evaluation**: Qwen3-4B lists the facts stated and the missing information first, then scores
      5 criteria 0–10 with a reason each, plus a summary, recommendation, confidence and a
      "boardroom" view (supporters, skeptics, risks, questions).
      Vague ideas are flagged *needs more detail*, and the rubric tells the model to score them low.
   5. **Weighted total** (Python arithmetic, `ai.py` `CRITERIA`): business impact 30 %, technical
      feasibility 25 %, cost efficiency 20 %, strategic alignment 15 %, risk manageability 10 %,
      giving 0–100.
   6. **Suggestions**: Qwen3-4B proposes a better title, description and impact.

   The analysis does **not** set the ROI (digital twin): an admin enters those numbers on the Digital
   Twin page. Its **Ask AI** button can propose a first guess, only when clicked, and nothing is
   stored until the admin saves.
3. Each finished step is pushed over the **WebSocket** so the desktop and web update live.
4. A reviewer/admin opens it in the **Review Queue**, reads the AI view, and decides.

### While typing (before submitting)

* **Inline checks.** Every idea form (desktop capture, web New idea, Idea Studio edit, fusion draft)
  shows the error under the field (e.g. "Title needs at least 3 characters (2 more)"), a live character
  count and a red `*` on required fields. The limits come from `GET /api/rules`, which reads the same
  `intake.FIELDS` the API validates with, so the apps and the server cannot disagree. If the server still
  rejects a value (422), its message is shown under that field. Edits, fusions, milestones, metrics,
  decisions and Ask-AI questions have length limits too.

* 0.35 s after you stop typing, the desktop calls `POST /api/similar/preview` (up to 4 ideas with
  similarity ≥ 0.45, embeddings only, under a second). 1.5 s after you stop, it calls
  `POST /api/score/preview` (AI first-pass score, vagueness and a tip).

### Excel import

**Template.** Desktop app → Capture idea → **Download template**, or web portal → Ideas →
**Import Excel** → **Download template**. Both get the same file from the same server code
(`intake.build_template`): it is **generated on each request, not stored anywhere**, so it always has the
current rules and the current department list. Desktop: `GET /api/import/template` with the token header,
saved through a Save dialog. Web: a form post to `POST /api/import/template` (token in the body, not the
address), which the browser saves as a normal download. It is built from the same rules the server checks (`server/app/intake.py`), so Excel enforces them while you
type: length limits on each column, a department dropdown (a new department is allowed after a warning),
a hint when a cell is selected, cells formatted as text (no number or date conversion), and a locked header
row. A "How to fill" sheet explains each column with an example.

| Field | Required | Length | Accepted header names |
|---|---|---|---|
| Title | yes | 3-200 | Title, Idea Title, Idea, Idea Name, Name, Subject |
| Description | yes | 10-5000 | Description, Idea Description, Details, Problem, Summary, Proposal |
| Department | no (empty = yours) | up to 40 | Department, Dept, Team, Function, Business Unit |
| Expected impact | no | up to 1000 | Expected Impact, Impact, Benefit, Expected Benefit, Outcome, Value |

**Any spreadsheet works**, not only the template: `.xlsx` / `.xlsm` or `.csv` (comma, semicolon or tab;
UTF-8 or Windows encoding), header row anywhere in the first 10 rows, any column order, header names not
case-sensitive (a trailing `*` is ignored), other columns ignored. The first visible sheet with Title and
Description columns is used.

**Checks** (each row gets its spreadsheet row number and every problem in words): required fields,
minimum and maximum lengths, the same idea twice in one file. Cells are tidied: whole numbers lose `.0`,
dates become `YYYY-MM-DD`, extra spaces and invisible control characters are removed. Empty rows are
skipped. **Whole-file errors** with a clear message: empty file, over 5 MB, over 50 ideas, old `.xls`,
password-protected or damaged workbook, no Title/Description header, no rows below the header.

`POST /api/import/excel` returns the checked rows; valid ones also get the duplicate check against
existing ideas: top 3 by embedding search, then AI judgement while a **20-second budget** lasts
(`IMPORT_AI_SECONDS` in `main.py`; the model on a CPU needs about 20 s per row). Rows after that, or if
the AI fails, are flagged only when the embedding similarity is high; the full analysis after import
checks every idea anyway. The check runs in a worker thread, so the rest of the API stays responsive.
Expect up to a minute. The web upload accepts drag and drop and checks file type and size before
sending. The preview shows problems in red and only valid rows can be ticked. `POST /api/import/commit` (up to 50 rows) creates the ticked ideas, and
each goes through the normal AI analysis.

---

## 6. The desktop app

Electron app (`desktop/`). Two builds, both a zip: unzip it anywhere and run `Nexus Desktop.exe`, no install:

| Build | Command | File | AI |
|---|---|---|---|
| **Standard** (default) | `npm run dist` | `desktop/dist/Nexus-Desktop-1.0.0-win-x64.zip`, ~150 MB | the Nexus server's AI (AI Settings); *Built-in* downloads ~2 GB once if picked |
| **Offline** | `npm run dist:offline` | `desktop/dist/Nexus-Desktop-1.0.0-win-x64-offline.zip`, ~2.3 GB | llama.cpp + Qwen2.5-Coder-3B inside; *Built-in* works with no download |

The offline build is a zip rather than a setup.exe because Windows installers (NSIS) cannot hold the 2 GB model. Only one copy runs at a time: opening it again brings the open window to the front.

| Tab | What it does | Server calls |
|---|---|---|
| **Capture idea** | type, speak or import Excel; live duplicates + AI pre-score; save draft or submit | `/ideas`, `/similar/preview`, `/score/preview`, `/speech/transcribe`, `/import/*` |
| **My ideas** | your ideas, status, score, AI suggestions; apply suggestions as a new revision; **Edit** (opens Capture idea filled in, with duplicates and pre-score; saving makes a new revision); **Analyze with AI** for drafts; submit / resubmit | `/ideas?mine`, `/ideas/{id}`, `/apply-suggestions`, `/submit` |
| **Implement** | for your **approved** ideas: the coding agent builds an MVP on your PC | `/tickets`, `/milestones`, `/agent-log`, `/ideas/{id}/decision` |

The sidebar shows **Server AI** (the server's text model, e.g. `gemini-3.8-flash`) and **Agent AI** (the
model the coding agent uses: the server's, or this PC's 3B model and its download/loading progress).

### The coding agent (`desktop/agent.js`)

1. You pick an approved idea and a workspace folder.
2. The agent asks the model for a plan, which becomes milestones on the idea's ticket.
3. Loop: the model replies with one JSON action at a time:
   `list_files`, `read_file`, `write_file`, `run` (shell command), `milestone`, `log`, `finish`.
4. The app runs the action **inside the workspace folder only**. Each shell command shows
   **Allow / Deny** buttons first (unless you turned on auto-run), and dangerous ones (format disk,
   force-push, change execution policy...) are always blocked.
5. The result goes back to the model. Progress notes go to the idea's discussion; milestones move on
   the Kanban board. Starting the agent moves the ticket from New to Active (idea: In Progress).
6. `finish` marks all milestones done, posts a summary and how to run it, and moves the ticket to
   Resolved (idea: Implemented). An admin closes the ticket after checking.
   The agent has 40 actions (steps). If it uses them all without `finish`, it stops with
   **Step limit reached**; the files so far stay in the workspace and you can start it again.
   If it sends the exact same action twice in a row it is told to change course; after 4 it stops.
   If 5 actions in a row change no file in the workspace it is warned; after 10 it stops.
   When it stops this way but its last test run passed, the ticket is marked done for you to review
   (not moved to Resolved); otherwise it is marked failed, and the files so far stay in the folder.
   Every plan and action is forced into a fixed JSON schema (3-6 buildable milestones; only the
   7 known tools), so the board, the screen and the agent always agree on the milestone list.

**Which model** (Implement tab, *Agent model*). *Nexus server* (default): `/api/agent/chat`, i.e. the text
model the admin chose on **AI Settings** (Gemini, OpenAI, Claude via OpenRouter, ... or the server's own
Qwen3-4B). API keys stay on the server; nothing is downloaded on the PC. *Built-in*: Qwen2.5-Coder-3B on
this PC, private, works offline; it starts only when picked (the standard build downloads it once, ~2 GB).
The choice is saved per PC in `%APPDATA%\Nexus Desktop\settings.json` (`agentAI`).

---

## 7. The web portal

Next.js app (`web/`) at http://localhost:3000. It is the **management and visibility** side: where
ideas are reviewed, decided and tracked across the company. It talks to the same API; the browser
reaches it through the web app's `/api` proxy (`web/next.config.ts`; its timeout is raised to 5 minutes
because AI steps can take longer than the default 30 s).

| Page | Roles | Purpose |
|---|---|---|
| **Command Center** (`/`) | all | dashboard: counts by status, average scores, departments, pipeline, live activity |
| **Idea Explorer** (`/ideas`) | all | search and filter every idea; idea page with AI evaluation, boardroom view, history, comments, similar ideas |
| **Review Queue** (`/review`) | reviewer, admin | ideas waiting for a decision, sorted by AI score, with decision buttons and reasons |
| **Galaxy + Fusion** (`/galaxy`) | all | graph of how ideas relate (duplicate, complementary, shared problem, dependency, conflict, fusion); confirm or dismiss links; ask AI to **fuse** related ideas into a new draft linked to its sources |
| **Digital Twin** (`/simulation`) | all | ROI per idea: hours saved, cost, payback. Anyone can try numbers; only an admin saves them to the idea. "Ask AI" proposes a first guess on request |
| **Boards** (`/board`) | all | Kanban of tickets: New → Active → Resolved → Closed |
| **Execution + Impact** (`/execution`) | all | milestones and real measured impact after delivery |
| **Ask AI** (on dashboard) | reviewer, admin | questions about the portfolio, answered from the database |
| **AI Settings** (`/settings`) | admin | the provider, model and API key of each AI service (section 3) |

---

## 8. All server endpoints

All are under `http://<server>:8000`: 54 HTTP endpoints plus the socket. Everything except health,
AI status, rules, password policy and login needs `Authorization: Bearer <token>`; the socket takes the same token as
`/ws?token=<token>`.

**System and login**

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | is the server up |
| GET | `/api/ai/status` | which models are loaded, download progress, ready or not |
| POST | `/api/auth/login` | email + password, returns a JWT, its expiry and `must_change_password` |
| POST | `/api/auth/change-password` | current + new password; returns a new token, ends other sessions |
| GET | `/api/auth/policy` | password rules, lockout and session length |
| GET | `/api/me` | the signed-in user and session expiry (works before the first password change) |
| GET | `/api/users` | active people, for assignee pickers |

**User administration (admin only)**

| Method | Path | Purpose |
|---|---|---|
| GET / POST | `/api/admin/users` | list everyone with status / add a person (temporary password emailed) |
| PATCH | `/api/admin/users/{id}` | name, email, role, department, title, active |
| POST | `/api/admin/users/{id}/reset-password` | new temporary password, forced change, sessions ended |
| POST | `/api/admin/users/{id}/unlock` | clear a lockout |
| GET | `/api/admin/audit` | security audit log |
| GET | `/api/admin/email-status` | is an email server set up (host, sender; never the password) |
| POST | `/api/admin/email-test` | send a test email to check the settings |
| WS | `/ws` | live updates (AI progress, status changes, comments, tickets) |

**Ideas**

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/ideas` | list and filter ideas |
| POST | `/api/ideas` | create (draft or submit); returns 202 + job (job is null for a draft: drafts are analysed on request) |
| GET | `/api/ideas/{id}` | full detail: evaluation, suggestions, history, comments, ticket |
| PATCH | `/api/ideas/{id}` | edit; a submitted idea gets a new revision |
| POST | `/api/ideas/{id}/submit` | submit or resubmit |
| POST | `/api/ideas/{id}/analyze` | run or re-run the AI analysis (a draft's only way to be analysed before submit) |
| POST | `/api/ideas/{id}/apply-suggestions` | accept AI suggestions as a new revision |
| POST | `/api/ideas/{id}/comments` | add a comment |
| POST | `/api/ideas/{id}/decision` | change status (role rules in section 5) |
| GET | `/api/jobs/{job}` | state of a background AI job |

**Duplicates and fusion**

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/ideas/{id}/similar` | similar ideas with AI-judged relation |
| POST | `/api/similar/preview` | possible duplicates while typing |
| POST | `/api/score/preview` | AI first-pass score while typing |
| GET | `/api/graph` | all ideas and relations for the galaxy view |
| POST | `/api/relationships/{rid}` | confirm or dismiss a relation |
| POST | `/api/fusions` | AI drafts one idea combining several |
| POST | `/api/fusions/commit` | save the fused idea |

**Execution, impact and twin**

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/tickets` | Kanban tickets |
| PATCH | `/api/tickets/{id}` | move or assign a ticket (also moves the idea's status) |
| POST | `/api/ideas/{id}/milestones` | add a milestone |
| PATCH / DELETE | `/api/milestones/{id}` | update or remove a milestone |
| PUT | `/api/ideas/{id}/impact` | record measured impact |
| POST | `/api/twin/compute` | calculate ROI from assumptions |
| PUT | `/api/ideas/{id}/twin` | save assumptions (admin only) |
| POST | `/api/ideas/{id}/twin/suggest` | AI proposes assumptions (Ask AI; not saved) |

**Dashboard and AI**

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/dashboard` | numbers for the Command Center |
| POST | `/api/ask` | Ask AI about the portfolio (reviewer/admin) |
| GET | `/api/admin/ai-settings` | each AI service's provider and model, the presets (admin; keys never returned) |
| PUT | `/api/admin/ai-settings` | save the provider, model and API key of one or more services (admin) |
| POST | `/api/admin/ai-settings/test` | try settings before saving: list models, one small request (admin) |

**Capture helpers and desktop**

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/rules` | field limits for inline checks (no sign-in needed) |
| GET / POST | `/api/import/template` | Excel template (desktop: header token / web: form token) |
| POST | `/api/import/excel` | upload a sheet, get a preview with duplicates |
| POST | `/api/import/commit` | create the selected rows |
| POST | `/api/speech/transcribe` | audio to text to form fields |
| POST | `/api/agent/chat` | server-side model for the coding agent |
| POST | `/api/ideas/{id}/agent-log` | agent posts progress to the idea |

Interactive API docs: http://localhost:8000/docs

---

## 9. Server code map

| File | Contents |
|---|---|
| `server/app/main.py` | all endpoints, login token, speech-to-text, startup/shutdown |
| `server/app/services.py` | workflow rules, tickets, AI job worker and retry loop, dashboard numbers |
| `server/app/ai.py` | every AI call: prompts, JSON schemas, calls to the chosen model (built-in or provider), embeddings, speech on a provider |
| `server/app/aiconfig.py` | AI Settings: provider presets, each service's choice, saving with encrypted keys |
| `server/app/security.py` | the server key (`.secret`): signs login tokens, encrypts API keys |
| `server/app/runtime.py` | downloads, checks and runs the `llama-server` processes the AI Settings use |
| `server/app/models.py` | database tables |
| `server/app/hub.py` | WebSocket broadcast |
| `server/app/seed.py` | the 9 demo users (6 employees, 2 reviewers, 1 admin) and 8 sample ideas |

---

## 10. Running it

| What | Command | Where it runs |
|---|---|---|
| First-time setup | `scripts\setup.ps1` | installs Python/Node packages, downloads llama.cpp and models (~3 GB) |
| Everything on this PC | `scripts\start.ps1` | API :8000, web :3000, AI :8091/:8092, and the desktop app (`-NoDesktop` to skip it) |
| Desktop app | `desktop\dist\Nexus-Desktop-1.0.0-win-x64.zip` (or `-offline.zip`): unzip, run `Nexus Desktop.exe` | each employee's PC; point **Server** at the API |

**Deploying** (details in the README): `scripts\package-server.ps1` builds `deploy\nexus-server\`, a
self-contained server (own Python, packages, Node.js, web build, llama.cpp and models; nothing to install, no
internet). On the server, `install-server.cmd` (as Administrator) registers it to start at boot and restart
itself, and opens the firewall. `scripts\build-desktop.ps1 -Server http://<server>:8000` (add `-Offline` for the 2.3 GB
build) builds the employee zip with that address pre-filled (`desktop\server.json` → `resources\server.json`).

Ports: **8000** API · **3000** web · **8091** chat model · **8092** embedding model · **18091** desktop's
built-in model (only when picked).

**Speed on a CPU-only laptop** (measured, i7-1355U): speech-to-text ~3 s, duplicate search under 1 s,
a full evaluation 60-90 s (the 4B model writes ~11 tokens/s on this CPU). AI jobs run one at a time.
The Iris Xe graphics (Vulkan) read prompts 3.6x faster but write answers slower, so the CPU build is
kept. A server with an NVIDIA GPU runs the same models about 10x faster with llama.cpp's CUDA build.
