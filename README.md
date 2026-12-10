# InnovateX-IdeaLoop-AI · Nexus

Transform a basic employee idea submission process into an intelligent, AI-powered innovation management platform.

Takes an employee idea from capture to measured impact: **capture → AI evaluation → duplicate detection → improve or fuse → human review → approval → implementation → impact**.

* **Local by default, any provider if you want.** Out of the box all AI runs on your own machines with open models: no API key, no cloud service, no `.env`, no internet needed once set up. An admin can switch each AI service (text model, embeddings, speech-to-text) to any OpenAI-compatible provider with an API key (OpenAI, Gemini, Groq, OpenRouter, Mistral, DeepSeek, Ollama...) on the web portal's **AI Settings** page.
* **AI makes every judgement.** Scores, duplicates, suggestions and fusion come from models; there is no rule engine and no hardcoded fallback. Python only does arithmetic and enforces the workflow.
* **Humans decide.** The AI is advisory; only an admin can approve or reject.
* Runs on one Windows laptop (16 GB RAM, CPU only).

Full flow, endpoints and rules: [docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md).

## Parts

| Folder | What it is | Stack |
|---|---|---|
| `server/` | API, database, workflow, AI job queue, live updates, speech-to-text. Its AI is in `server/runtime/` | Python, FastAPI, SQLAlchemy + SQLite, llama.cpp, faster-whisper |
| `web/` | Web portal for reviewers and admins: Command Center, Idea Explorer (with Excel import and template download), Review Queue, Galaxy + Fusion, Digital Twin, Boards, Execution + Impact, AI Settings (admin) | Next.js 16, React 19, Tailwind 4, TanStack Query, Recharts, Cytoscape.js |
| `desktop/` | Windows app for employees: capture ideas by text, voice or Excel (template download in the app); follow their status; build approved ideas with the coding agent. Its AI is in `desktop/runtime/` and ships inside the app | Electron 38, plain JS, llama.cpp |
| `scripts/` | Install, run and deploy (below) | PowerShell |
| `docs/` | `HOW-IT-WORKS.md` | |

## AI models

| Model | Size | Runs in | Used for |
|---|---|---|---|
| Qwen3-4B-Instruct-2507 (Q4_K_M) | 2.5 GB | server, port 8091 | evaluation, quick score, duplicate judgement, suggestions, fusion, structuring voice text, ROI assumptions, Ask AI |
| all-MiniLM-L6-v2 (Q8_0) | 25 MB | server, port 8092 | embeddings for duplicate search |
| Whisper small.en (faster-whisper, int8) | 465 MB | inside the server process | speech-to-text |
| Qwen2.5-Coder-3B-Instruct (Q4_K_M) | 2.1 GB | desktop app, port 18091 (optional) | coding agent if *Built-in* is picked; voice structuring when the server AI is busy and it is running |

These are the defaults. On **AI Settings** an admin can give each server AI service (text model, embeddings, speech-to-text) its own provider instead: pick a preset or any OpenAI-compatible address, paste an API key, **Test connection** (it lists the provider's models), **Save**. A service set to a provider sends idea text, or voice recordings, to that provider. The built-in models are then not downloaded or started for that service. Claude is available through OpenRouter.

Licences: Qwen3-4B, MiniLM and Whisper are Apache-2.0 or MIT. **Qwen2.5-Coder-3B is under the Qwen Research licence (not OSI open source; commercial use needs Alibaba's permission).** The GGUF models run on [llama.cpp](https://github.com/ggml-org/llama.cpp) (MIT) and Whisper on faster-whisper (MIT). Every file is checked against the SHA-256 in its folder's `manifest.json`. The AI ports listen on `127.0.0.1` only.

## Run on one PC

Needs Python 3.12+ and Node.js 20.9+ (22 LTS recommended). Keep the project in a short path such as `C:\nexus`.

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\setup.ps1   # once: packages, web build, server AI (~3 GB download)
powershell -ExecutionPolicy Bypass -File .\scripts\start.ps1   # each time: API :8000, web :3000, server AI, desktop app
```

* `start.ps1 -NoDesktop` starts only the server side; `-Lan` lets other PCs connect.
* Web portal: http://localhost:3000. API docs: http://localhost:8000/docs.
* Sign-in is by email and password. The 9 demo people (6 employees, 2 reviewers, 1 admin) sign in with the password **`Adtech@2026`**, for example admin `nisha@nexus.demo`. They are not asked to change it. The test users and their password are listed in [`server/demo-users.json`](server/demo-users.json), which Nexus reads when it creates a new database; set `NEXUS_DEMO_PASSWORD` to override the password; anyone who reads this README knows the default, so change it for a real rollout.
* Admins add people in the web portal under **Users & Access**: name, email, role (Employee, Reviewer or Admin). Nexus emails them a random temporary password; see [Accounts and sign-in](#accounts-and-sign-in).
* A sign-in lasts 1 hour, then web and desktop ask to sign in again. Change it with `start.ps1 -SessionHours 8`.
* The key that signs session tokens (JWT) is created on first start in `server/.secret`. It also encrypts the API keys saved on AI Settings, so back it up together with the database (`server/nexus.db`).
* `-ExecutionPolicy Bypass` is needed on PCs that only allow signed scripts.

## Accounts and sign-in

* **No self sign-up.** An admin adds each person (web portal, **Users & Access → Add user**) with a role: **Employee** (submits and builds ideas), **Reviewer** (review queue) or **Admin** (final approval and user management).
* **Temporary password by email.** For each person an admin adds, Nexus makes a random 14-character password and emails it with the portal address. At the first sign-in the person must choose their own password before anything else works. (The 9 seeded demo people use the shared demo password instead.)
* **Password rules:** 10–128 characters with an uppercase letter, a lowercase letter, a number and a symbol, and not containing their name or email name. Stored as bcrypt hashes; never stored or logged in plain text.
* **Lockout:** 5 wrong passwords lock the account for 15 minutes. An admin can unlock it or reset the password (a new temporary password is emailed, and every session of that person ends).
* **Sessions** are signed JWTs (HS256). Changing or resetting a password, changing a role or disabling an account ends that person's sessions at once.
* **Audit log:** sign-ins, failures, lockouts, new users, edits and resets are recorded with time and IP (Users & Access → Audit log).
* **Email server.** Without one, emails are saved as `.eml` files in `server/outbox/` and the admin sees the temporary password once, to hand over in person. To send real email, copy [`server/mail.env.example`](server/mail.env.example) to `server/mail.env` and fill it in. That file is git-ignored, so the password stays on the server; changes work without a restart. Then use **Users & Access → Send test email**. Environment variables with the same names override the file.
  * **Gmail (free):** turn on 2-Step Verification for the Google account, create an App Password at https://myaccount.google.com/apppasswords, and put those 16 letters after `NEXUS_SMTP_PASSWORD=`. Your normal Gmail password does not work. Gmail allows about 500 emails a day.
  * **Open source, for testing:** [Mailpit](https://github.com/axllent/mailpit) (MIT) catches every email and shows it in a browser at http://localhost:8025; nothing reaches real inboxes. Delivering to real inboxes from your own open-source mail server (Postfix and so on) needs your own domain with DNS records (SPF, DKIM), or the emails land in spam.

The settings:

| Variable | Example | |
|---|---|---|
| `NEXUS_SMTP_HOST` | `smtp.office365.com` | turns email on |
| `NEXUS_SMTP_PORT` | `587` | 587 for STARTTLS (default), 465 for SSL |
| `NEXUS_SMTP_SECURITY` | `starttls` | `starttls`, `ssl` or `none` |
| `NEXUS_SMTP_USER` / `NEXUS_SMTP_PASSWORD` | | sign-in for the mail server, if it needs one |
| `NEXUS_SMTP_FROM` | `Nexus <nexus@company.com>` | sender |
| `NEXUS_APP_URL` | `http://nexus-server:3000` | portal link put in the email |

## Deploy (server hosted, desktop app handed out)

**1. Build the server package** on a PC with internet, after setup:
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\package-server.ps1 -Zip
```
Creates `deploy\nexus-server\` (3.3 GB) and a zip of it. It contains its own Python, Python packages, Node.js, the built web portal, llama.cpp and the server models, so the target server needs nothing installed and no internet.

**2. Install on the server:** copy the folder there, then right-click `install-server.cmd` → **Run as administrator**. It:
* registers two scheduled tasks, "Nexus API" and "Nexus Web", that start at boot as SYSTEM (no login needed) and restart Nexus if it stops;
* opens inbound TCP 8000 and 3000 in Windows Firewall for domain and private networks;
* starts Nexus and waits until the API, AI and web portal answer.

Options: `-LocalOnly` (this machine only, no firewall rules), `-Uninstall` (removes the tasks and rules; keeps `server\nexus.db` and `server\.secret`, which you should back up).

**3. Build the desktop app** with the server's address pre-filled:
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build-desktop.ps1 -Server http://<server-name>:8000
```
Creates `desktop\dist\Nexus-Desktop-1.0.0-win-x64.zip` (~150 MB). Employees unzip it anywhere and run `Nexus Desktop.exe`: no install, no admin rights. Its coding agent and voice use the server's AI, as set on **AI Settings** (e.g. Gemini); API keys stay on the server. If someone picks *Built-in* as the agent model, that PC downloads the 2 GB local model once.

Add `-Offline` for `Nexus-Desktop-1.0.0-win-x64-offline.zip` (2.3 GB) with llama.cpp and the model inside, for PCs that must run the agent with no server AI and no download. It is a zip because the Windows installer format (NSIS) cannot hold the 2 GB model.

| Script | Run on | Purpose |
|---|---|---|
| `setup.ps1` | dev PC, once | Python venv + packages, web install + build, desktop install, server AI download |
| `start.ps1` | dev PC | run everything |
| `package-server.ps1` | dev PC | build the offline server package (`deploy\` is build output; edit `scripts\`) |
| `install-server.cmd` / `.ps1` | server, as admin | auto-start, restart, firewall |
| `build-desktop.ps1` | dev PC | build the employee zip |

## Hosting on Render (or another Linux cloud host)

Render's disk is wiped on every deploy, restart and free-tier spin-down (persistent disks are paid only).
Nexus keeps SQLite and adds **[Litestream](https://litestream.io)** (open source, Apache-2.0): it streams
every database change to an S3-compatible bucket within about a second, and on each start the server
restores the database from it. Users, passwords, ideas, boards and AI Settings survive restarts. Windows
installs are unchanged and do not use any of this.

**Render settings for the API service** (Root Directory `server`):

| Setting | Value |
|---|---|
| Build command | `bash render/build.sh` (installs the packages and Litestream 0.5.20, checked against its SHA-256) |
| Start command | `bash render/start.sh` |

**Environment variables:**

| Variable | Why |
|---|---|
| `NEXUS_BACKUP_BUCKET`, `NEXUS_BACKUP_ENDPOINT`, `NEXUS_BACKUP_KEY_ID`, `NEXUS_BACKUP_SECRET` (and `NEXUS_BACKUP_REGION`, default `auto`) | The bucket for the database backup. Free options: Cloudflare R2 (10 GB free; endpoint `https://<account-id>.r2.cloudflarestorage.com`, region `auto`) or Backblaze B2 (10 GB free; endpoint `https://s3.<region>.backblazeb2.com`, region e.g. `us-west-004`). Create a private bucket and a key that can read and write it. Without these the server still starts, but warns that data is lost on every restart. |
| `NEXUS_SECRET` (optional) | Signs sign-in tokens and encrypts saved AI API keys. With a backup bucket, `render/start.sh` creates one on the first start and keeps it in the bucket (`nexus/SECRET`), so nothing needs setting. Without a bucket and without this, everyone is signed out on each restart. |
| `NEXUS_MAIL_API=brevo`, `NEXUS_MAIL_API_KEY`, `NEXUS_MAIL_FROM` | Render's free tier blocks email ports 25, 465 and 587, so Gmail SMTP cannot connect. Brevo (free, 300 emails a day) sends over HTTPS; verify the sender address in Brevo first. Without it, admins see each temporary password once instead. |
| `NEXUS_APP_URL=https://<your-web>.onrender.com` | The sign-in link in welcome and reset emails. |

Then, as admin in the web portal, open **AI Settings** and choose a provider (e.g. Google Gemini) for text,
embeddings and speech. The built-in local AI runs only on the Windows server package; on Linux it switches
itself off and AI Settings shows a red notice until every service uses a provider. Desktop apps can still use
their **Built-in** agent model.

How the backup behaves (`render/start.sh`, `render/backup.py`):
* Each start writes to its own folder in the bucket (`nexus/<time>-<instance>/`), because Render runs the old
  and the new instance side by side during a deploy and Litestream must have only one writer per folder.
  `nexus/CURRENT` names the folder of the instance that last became healthy; the next start restores from it.
  Folders unused for 7 days are deleted (the 3 newest are always kept).
* If the bucket is set but cannot be read, or a restore fails its integrity check, the server does **not**
  start (so it never runs with an empty database by mistake). On a deploy, Render then keeps the old version.
* Changes made in the last second before Render kills an instance, or on the old instance during the minute a
  deploy overlaps, can be lost.

The free tier also sleeps after 15 minutes idle; the first request then takes about a minute (it includes
the restore).

## Tests

```powershell
server\.venv\Scripts\python -m pytest -q server\tests
```
The workflow tests use a test-only AI stand-in (`server/tests/fake_ai.py`) and run in seconds. Set `$env:NEXUS_LIVE_AI="1"` to also run `test_live_ai.py` against the real models (ranking, vague-idea detection, the staging duplicate cluster, no false match).

## Demo walkthrough

1. **Desktop, as Meera (employee).** Type an idea about booking the staging environment: similar ideas (IDEA-001/002/003) and a quick AI score appear before you submit. Or click **Speak your idea**, or **Download template**, fill a few rows in Excel and **Import Excel / CSV** (every row is checked and duplicates are flagged before anything is saved).
2. **Web, as Nisha (admin) → Command Center.** New ideas appear in the live activity stream while the AI jobs run.
3. **An idea's page.** Five criterion scores with reasons, the weighted total, recommendation, confidence, flags and the AI Boardroom (supporters, skeptics, risks, questions).
4. **IDEA-008 "App Idea".** Flagged as vague; accept the AI suggestions as a new revision (the original stays in history).
5. **Galaxy.** The staging ideas are linked; select several and **Fuse** them into one new idea that credits its sources.
6. **Review.** A reviewer can request a revision (reason required) but gets **403** on approve; only the admin can approve or reject.
7. **Approval.** Creates ticket `NX-1xx` on **Boards**, and the author's desktop app shows a Windows notification.
8. **Desktop → Implement.** Pick a folder and **Start agent**: it plans milestones on the ticket, writes code and tests, asks before each command, and moves the ticket to Resolved when it finishes.
9. **Execution + Impact / Digital Twin.** Planned vs. realized impact per metric; the twin's modeled ROI is kept separate from realized numbers.

## Known limits

* **Security:** HTTP only (no HTTPS): put Nexus behind an HTTPS reverse proxy before wider use. Sign-in is Nexus's own email + password; there is no company SSO (Entra ID / LDAP) or two-factor sign-in yet, and no self-service "forgot password" (an admin resets it).
* **Platform:** the scripts are Windows-only; there is no Linux or Docker setup.
* **Speed on CPU** (i7-1355U): speech-to-text ≈3 s for 12 s of audio, duplicate search under 1 s, a full evaluation 60–90 s (the 4B model writes ≈11 tokens/s). AI jobs run one at a time. An NVIDIA GPU with llama.cpp's CUDA build is roughly 10× faster.
* **Coding agent:** builds small MVPs in a chosen folder, not changes to large codebases. With a 3B model it sometimes stops without finishing; the files stay and it can be restarted.
