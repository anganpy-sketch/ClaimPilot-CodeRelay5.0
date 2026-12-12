# ClaimPilot

**An expense investigation workspace that checks evidence before a manager decides.**

Employees submit receipt photos or PDFs. ClaimPilot validates the declaration, extracts receipt facts, checks policy and related claims, and prepares a review packet. A TrueForge coordinator consults a policy specialist and asks for human approval before preparing a clarification. Employees answer through their own portal. Managers retain the final decision.

All included people, receipts and histories are synthetic. This prototype records decisions and in-app questions. It does not transfer money or send email.

![Finance review workspace](docs/images/manager-overview.jpg)

## Contents

- [Quick start](#quick-start)
- [Get your own free-tier Gemini key](#get-your-own-free-tier-gemini-key)
- [Connect Gemini and TrueForge](#connect-gemini-and-trueforge)
- [Demo video](#demo-video)
- [Demo accounts](#demo-accounts)
- [Screenshot walkthrough](#screenshot-walkthrough)
- [Judge walkthrough](#judge-walkthrough)
- [Portals and features](#portals-and-features)
- [Scoring and employee history](#scoring-and-employee-history)
- [Failure drills](#failure-drills)
- [Architecture and tools](#architecture-and-tools)
- [Data, backup and restart](#data-backup-and-restart)
- [Configuration](#configuration)
- [Tests](#tests)
- [Troubleshooting](#troubleshooting)
- [Prototype boundaries](#prototype-boundaries)

## Demo video

[▶ Watch the 1:56 ClaimPilot demo](docs/videos/claimpilot-demo.mp4)

The recording shows the live approval flow and final review report.

## Quick start

### Requirements

| Requirement | Details |
| --- | --- |
| Node.js | Version 24 or newer. Install from [nodejs.org](https://nodejs.org/) and reopen your terminal. |
| Browser | A recent Chrome or Edge. |
| Internet | Needed for Gemini requests and the first TrueForge package download. |
| Gemini key | Needed for uploaded receipt analysis and live TrueForge runs. Seeded cases also work without a key. |
| Available ports | ClaimPilot: `4310`. TrueForge: `8790`. Keep these defaults for the integrated demonstration. |

The application uses Node's built-in modules. **No `npm install`, build step or separate database installation is needed for ClaimPilot.** TrueForge downloads separately through its launcher.

### Windows: open the workspace

1. Clone [this repository](https://github.com/anganpy-sketch/ClaimPilot-CodeRelay5.0) or download and extract its source ZIP. Open the folder containing `package.json` and `Start-ClaimPilot.cmd`.
2. Copy `.env.example` to `.env`. If `.env` already exists, edit it instead of overwriting it.
3. To enable live AI, enter your own `GEMINI_API_KEY` in `.env`. Keep the supplied model and other defaults initially. Never share the completed file.
4. Double-click **Start-ClaimPilot.cmd**. Keep the window open.
5. Open **http://127.0.0.1:4310/** and choose a demo account.

On first launch, ClaimPilot creates `data/claimpilot.sqlite`, seeds the synthetic examples, and generates a private MCP token if one is missing. Subsequent launches reuse the database.

**Without a key:** you can investigate seeded cases with labelled fixture evidence, review scores, test approvals and run failure drills. A newly uploaded file is saved, but its analysis waits for configuration. The app never substitutes invented receipt fields.

### Terminal alternative

Open a terminal **inside the project folder**:

```powershell
node --version
Copy-Item .env.example .env
# Skip the copy if .env already exists. Edit .env privately.
npm start
```

For development with backend restart on changes:

```powershell
npm run dev
```

On macOS or Linux, use `cp .env.example .env` for the copy, then the same npm commands. The `.cmd` launchers are Windows-specific. The complete integrated flow has been exercised on Windows.

## Get your own free-tier Gemini key

**Bring your own key. No API key or private service token is included in this repository.**

1. Open [Google AI Studio API keys](https://aistudio.google.com/apikey) and sign in with your Google account.
2. Create an API key in your own project, or use the project/key AI Studio creates for a new account. If needed, import your Google Cloud project first.
3. Use a project eligible for the Gemini API free tier. Complete project verification if Google requests it. Check [current model pricing](https://ai.google.dev/gemini-api/docs/pricing) and your project's [usage and limits](https://aistudio.google.com/usage). Free-tier model access and quotas vary; this guide does not require enabling paid billing.
4. From the project folder, copy `.env.example` to `.env` only if `.env` does not already exist. Open `.env` in your local text editor and set:

```dotenv
GEMINI_API_KEY=PASTE_YOUR_OWN_KEY_HERE
GEMINI_MODEL=gemini-3.1-flash-lite
AGENT_TOOL_TOKEN=
```

Keep the remaining defaults from `.env.example`. Leave `AGENT_TOOL_TOKEN` empty for first launch; ClaimPilot generates it automatically. **Do not paste your real key into source code, screenshots, issues or GitHub.** `.env` and runtime databases are ignored by Git.

5. Start or restart ClaimPilot. Sign in as **Farah Khan** and open **account menu > Connections**. Receipt interpretation should show **Configured**.
6. For a real API test, sign in as **Mira**, choose **New expense > Try a synthetic receipt photo**, check the declaration, and submit it. Open the saved claim and inspect its extracted receipt facts. Seeded fixture cases alone do not test the key.
7. For the live agent test, complete the TrueForge setup below, open **CP-1004** as Farah, run a review, approve the proposed tool call in TrueForge, and inspect the final report.

If a request returns `429`, wait for the project's quota to recover and check AI Studio limits before retrying. A `404` can mean the configured model is unavailable to your project. Connections can list available receipt models; the TrueForge manifest has its own model setting, so changing only the receipt model does not update the agent. Do not enable paid billing merely to follow this walkthrough. Use synthetic receipts when testing.

See Google's [API key guide](https://ai.google.dev/gemini-api/docs/api-key) for account/project setup.

## Connect Gemini and TrueForge

Start ClaimPilot first and keep it running.

1. Add your Gemini key to `.env` locally. The receipt model defaults to `gemini-3.1-flash-lite`.
2. Restart ClaimPilot after changing environment values. In the sign-in screen choose **Farah Khan**. Open the account menu at the top right, then **Connections**. Receipt interpretation should show **Configured**.
3. Double-click **Start-TrueForge.cmd** in a second window. The launcher downloads the official pinned `@truefoundry/trueforge@0.189.0` package using npm. Accept its download prompt and wait for the listening message.
4. Open **http://127.0.0.1:8790/** to confirm TrueForge is available.
5. Double-click **Setup-TrueForge.cmd**, or run `npm run setup:trueforge` in a third terminal. This registers the model provider, authenticated MCP connector and `claimpilot-reviewer` agent.
6. Return to ClaimPilot's **Connections** page and choose **Recheck connections**. TrueForge should show **Connected**.

The setup uses a localhost model relay. Your real Gemini key stays in ClaimPilot's environment. TrueForge authenticates to the relay using the private MCP token. Keep `.env` and both databases private.

The TrueForge agent is configured for Gemini Flash-Lite. Changing the receipt model in Connections does not change the separate TrueForge agent model. Leave the defaults for the documented walkthrough.

### macOS/Linux TrueForge launcher equivalent

In a second terminal, from the project folder:

```bash
HOST=127.0.0.1 PORT=8790 SQLITE_PATH="$PWD/data/trueforge.sqlite" \
SENTRY_ENABLED=false \
OUTBOUND_URL_ALLOWED_HOSTS='["127.0.0.1","generativelanguage.googleapis.com"]' \
npx @truefoundry/trueforge@0.189.0 --port 8790
```

After both services are available, run `npm run setup:trueforge` in another terminal. This command is provided for reproducibility; the Windows launcher is the tested route.

### Two distinct approval checkpoints

1. **TrueForge tool approval:** the agent pauses before `prepare_clarification`. **Approve once** allows it to create a pending draft in ClaimPilot.
2. **ClaimPilot manager approval:** **Approve & send question** sends that pending question to the employee's in-app task inbox.

A separate manager action records an approval or rejection of the expense, with evidence verification and a reason. TrueForge has no claim-decision or payment tool.

![TrueForge tool approval](docs/images/trueforge-approval.jpg)

## Demo accounts

Password for every synthetic account: **`RelayDemo!2026`**.

| Email | Role | Team / use |
| --- | --- | --- |
| `mira@claimpilot.demo` | Employee | Studio, receipt submissions and verified history |
| `dev@claimpilot.demo` | Employee | Studio, shared invoice and amount mismatch |
| `farah@claimpilot.demo` | Manager | Studio finance review |
| `leon@claimpilot.demo` | Manager | Studio alternate reviewer, including Farah's own claims |
| `arjun@claimpilot.demo` | Employee | Field, separate team access test |
| `saira@claimpilot.demo` | Manager | Field team review |

Employees see their own claims. Managers see their authorised team. The backend blocks self-approval and cross-team claim access. Switch accounts using **account menu > Sign out**.

## Screenshot walkthrough

Follow these screens in order. Use the demo accounts above and switch accounts through the menu beside your initials. The screenshots use synthetic records. A fresh installation seeds the synthetic example set described below. Local databases are not included in the repository.

### Step 1: upload an expense as an employee

Sign in as **Mira** or **Dev**, then choose **New expense** in the top navigation. Use **Choose File** for a receipt photo/PDF, or **Try a synthetic receipt photo** to load the included example. File types: JPEG, PNG, WebP or PDF, up to 8 MB.

![Employee receipt upload controls](docs/images/employee-upload.jpg)

Enter the merchant, requested amount, category, expense date and business purpose. Associate a trip when applicable. Tick the shared-expense box if your request covers part of a shared bill, then choose **Submit for review** at the bottom. With Gemini configured, the saved claim runs receipt extraction. Without a key, it waits for configuration.

![Expense declaration fields](docs/images/expense-details.jpg)

### Step 2: open the manager's queue

Sign out, choose **Farah Khan**, and open **Claims**. Search by employee, merchant or claim ID. Choose the row arrow or **Open case file** in Review next. A fresh installation includes the hotel pair, North Cafe mismatch, taxi example and verified historical claims. Upload the River Cafe photo using Step 1.

![Curated claim register with employee names and scores](docs/images/claim-register.jpg)

### Step 3: compare the amounts and findings

Open **CP-1004 / North Cafe**. If necessary choose **Start investigation** and wait for completion. Compare the declaration and receipt total at the top, then read **What needs attention**. Its normal score is **45/100: 20 over-limit points + 25 mismatch points**. A score organises human review and does not establish fraud.

![Claim amounts and blue review-score gauge](docs/images/claim-review.jpg)

### Step 4: inspect the original receipt

Choose **Receipt & evidence** or **View original**. The original photo/PDF remains available beside the extracted facts. The example below is an uploaded synthetic photo processed by Gemini. On a fresh installation, create your own photo claim using Step 1.

![Original receipt photo in the evidence view](docs/images/receipt-evidence.jpg)

### Step 5: run TrueForge and approve its tool call

Complete the connection setup above first. On an open extracted claim choose **Run TrueForge review**, then **Open agent session**. Inspect the proposed clarification arguments. At the checkpoint, choose **Approve once** to allow `prepare_clarification` to create a pending draft. Read the resulting report. This approval alone does not send the question.

![TrueForge pauses for explicit tool approval](docs/images/trueforge-approval.jpg)

### Step 6: approve sending the employee question

Return to the claim in ClaimPilot and choose **Refresh**. In **Review & decision**, read the exact proposed question and choose **Approve & send question**. The employee now receives an in-app task. This is a separate approval from TrueForge's tool checkpoint.

![Manager checks the pending clarification before sending](docs/images/clarification-approval.jpg)

### Step 7: reply from the employee portal

Sign out and sign in as the employee named on the claim. Open that claim and scroll to **Questions & replies**. Enter a useful answer under **Your reply**, then choose **Send reply & resume investigation**. Include who paid and what the request covers. The screenshot below uses Dev's shared-hotel case, CP-1002, which already has an open question.

![Employee question, reply field and resume button](docs/images/employee-reply.jpg)

### Step 8: record the manager's decision

Sign back in as **Farah**, reopen the claim and refresh it. Review the reply and remaining findings, choose an **Evidence verification** outcome, write a **Decision rationale**, and choose **Approve claim** or **Reject**. If the case revision changed, refresh and review again before deciding. The report and Activity log retain the outcome. No payment is initiated.

![Evidence verification, rationale and final decision controls](docs/images/manager-decision.jpg)

For recovery behaviour, use **account menu > Failure lab**. Choose an open seeded claim and run one labelled drill. Return to its **Activity log** to inspect the retry or the blocked stale decision.


## Judge walkthrough

The steps below work on a fresh seeded database. The sample claim IDs are stable. New uploads receive new IDs. A completed decision cannot be reopened through the UI, so use another open example for repeat tests.

### 1. Inspect a claim and its score

1. Sign in as **Farah** and open **CP-1004 / Dev Mehta / North Cafe**.
2. Choose **Start investigation** if no packet exists. Wait for the saved investigation to finish.
3. Compare **INR 1,500 declared** with **INR 1,200 receipt total**. The meals limit is **INR 1,000**.
4. Read the two findings: **20 points** for exceeding the limit and **25 points** for the amount mismatch. The normal review score is **45/100**.
5. Open **Receipt & evidence** to inspect the original synthetic PDF and extracted fixture fields.

![Claim reconciliation and risk score](docs/images/claim-review.jpg)

### 2. Run the live TrueForge agent

1. Keep CP-1004 open and choose **Run TrueForge review**.
2. Choose **Open agent session**. The agent discovers the MCP tools, reads claim evidence and allocations, and consults `policy_specialist`.
3. At `prepare_clarification`, inspect the proposed arguments and choose **Approve once**.
4. Read the final report: checked evidence, findings, unresolved questions and next human action.
5. Return to ClaimPilot and refresh. The proposed question remains pending until a manager chooses **Approve & send question**.

A typical run involves at least five workflow steps. Timing depends on the provider, available quota and how long a human leaves approval paused. No fixed runtime or accuracy benchmark is claimed.

### 3. Clarify and resume

1. As Farah, approve sending a question for CP-1004.
2. Sign out and sign in as **Dev**. Open the claim, read the question and submit a reply.
3. The investigation resumes with the reply retained. Sign back in as Farah and refresh the claim.
4. Review the remaining findings. Select an evidence verification outcome, write a rationale and choose **Approve claim** or **Reject**.

The server checks the latest claim revision before committing. An employee answer does not silently clear a policy violation. Repeated unresolved questions return to manager review rather than being sent again automatically.

### 4. Test receipt photo upload

1. Sign in as **Mira**, choose **New expense**, then **Try a synthetic receipt photo**.
2. The form loads a fictional INR 650 River Cafe PNG. You can also choose a JPEG, PNG, WebP or PDF up to 8 MB.
3. Check the declaration and business purpose, then submit. With Gemini configured, this follows the real extraction path.
4. Open the created claim to compare the original photo with the extracted fields. Missing fields remain unresolved.

The bundled photo is dated **11 December 2026**. Its declaration must match the evidence. Once that date is outside the 30-day submission window, the late-submission finding also applies. Upload a current synthetic receipt when testing a different period.

### 5. Inspect shared invoices and history

- **CP-1001 and CP-1002** reference the same hotel invoice H-108. Requested amounts are INR 12,000 and INR 6,000. Their relationship requires allocation evidence. An overlap flag alone does not prove fraud.
- **CP-1003** is a separate INR 2,400 taxi claim and a useful recovery-drill case.
- Open **People** as Farah for employee history. A fresh database gives Mira four verified historical examples. Later review decisions can change her history, independently of a current claim's score.

## Portals and features

| Employee portal | Manager workspace |
| --- | --- |
| Upload receipts and declare an expense | Search the team claim register and prioritise review |
| Track own claim status and findings | Inspect employee identity, original evidence and reconciliation |
| Answer approved clarification questions | Approve a clarification before it reaches an employee |
| Correct an amount or withdraw an open claim | Record verification, decision and rationale |
| View own completed verification history | Inspect team history and confirm case facts with a source |
| Download the claim report | Run a TrueForge review, inspect its report and export the packet |

Top navigation opens Claims, New expense, People (managers) and Policy. The account menu contains profile/history, Connections, Failure lab (managers) and Sign out. Tables scroll within their own area on small screens. The mobile case page keeps the current risk assessment before the long review notes.

## Scoring and employee history

The backend calculates review priority from named findings. Each finding code counts once, and the total caps at 100. AI cannot choose arbitrary score weights or remove findings based on employee history.

| Finding | Points | Meaning |
| --- | ---: | --- |
| Category limit exceeded | 20 | The request exceeds its configured category limit |
| Submission window exceeded | 10 | Expense older than 30 days |
| Amount mismatch | 25 | The declaration does not reconcile with receipt evidence |
| Unreadable receipt | 15 | Evidence needs verification |
| Possible shared invoice overlap | 30 | Related requests need allocation checks |
| Currency mismatch | 20 | Receipt currency differs from the INR declaration |

Configured limits: **Meals INR 1,000; Travel INR 5,000; Accommodation INR 15,000; Supplies INR 3,000**. See `server/domain.ts` and the Policy screen.

Review score is **priority, not a fraud probability**. The UI separates policy points from verification flags.

Verified claim rate is `verified compliant / (verified compliant + confirmed violation + corrected)`, rounded to a whole percent. Pending claims, unverified outcomes and explicitly approved exceptions are excluded from this denominator. No completed history displays a dash. Fewer than five completed verifications displays a limited-history caveat. An approval and verified compliance are distinct outcomes.

### Checks that stop before AI

The server rejects invalid amounts, future or invalid dates, unsupported categories/currency, insufficient business purpose, empty/oversized receipts and mismatched file signatures. It checks roles, team scope and CSRF on writes. Invalid submissions create no analysis job and make no receipt-model call. A valid over-limit claim remains reviewable with a finding.

## Failure drills

As Farah, open **account menu > Failure lab**. Choose an open seeded claim that belongs to another employee. These labelled drills preserve original receipt bytes and record audit events.

| Drill | Response | What to inspect |
| --- | --- | --- |
| Unreadable receipt | Keep receipt fields unresolved and prepare a clarification for approval | Verification finding, original evidence and pending question |
| One tool timeout | Retain completed evidence, save the checkpoint and retry within a three-attempt limit | Retry status, then Activity log showing retry and completion |
| Stale approval | Advance the evidence revision while retaining the old decision preview | A stale decision fails until the reviewer refreshes |

Run a normal investigation afterwards to clear an unreadable-evidence drill. Claims that have aged beyond 30 days may also have a late-submission finding. The timeout drill is a controlled failure injection, not a claim that the external provider failed.

## Architecture and tools

```mermaid
flowchart TD
    E[Employee and manager browser portals] --> A[Node.js API and deterministic policy]
    A --> D[(SQLite cases, receipts and durable jobs)]
    A --> G[Gemini receipt extraction]
    A --> T[TrueForge HTTP API and chat UI]
    T --> P[Policy specialist sub-agent]
    T --> M[Authenticated ClaimPilot MCP server]
    M --> D
    T --> R[Authenticated local model relay]
    R --> G
```

| Layer | Actual implementation |
| --- | --- |
| Interface | HTML, CSS and JavaScript modules, local IBM Plex Sans fonts, SVG risk gauge |
| Application | TypeScript executed by Node.js 24, native HTTP server |
| Database | Node `node:sqlite`, SQLite WAL, receipt BLOBs, persistent jobs and revisions |
| Receipt model | Gemini 3.1 Flash-Lite via REST, with structured-output validation |
| Agent runtime | TrueForge 0.189.0 via HTTP API, with its own chat UI |
| Specialist | Dynamic `policy_specialist`, which returns policy interpretation |
| Tool transport | One authenticated HTTP MCP server exposing four bounded tools |
| Case memory | Source-backed facts and reviewer identity stored in application SQLite |
| Reports | In-app evidence packet, TrueForge report and downloadable text export |

### Four MCP tools

| Tool | Job |
| --- | --- |
| `get_claim_evidence` | Read the claim, receipt facts, employee history, replies and relevant related claims |
| `get_expense_policy` | Retrieve the versioned policy and scoring rules |
| `get_trip_allocations` | Retrieve trip allocation records and confirmed case facts |
| `prepare_clarification` | Prepare a revision-bound pending approval, after TrueForge human tool approval |

### TrueForge capabilities demonstrated

- **Tool Approval:** pause before preparing a clarification. A second application approval governs sending it.
- **Sub-Agents:** the coordinator consults `policy_specialist` and incorporates its result.
- **Context Engineering:** MCP tools load through deferred discovery. Context compaction is enabled, but a compaction event is not required or claimed in the short demo.
- **MCP Tools & Skills:** four custom MCP tools connect the agent to claims, policy and trip/case data. No runtime custom Skill is required.

The built-in TrueForge memory provider and sandbox are disabled. Application case facts persist through SQLite and are available through MCP. They are not a demonstration of the separate built-in memory capability.

### Project structure

```text
public/                  Browser UI, local fonts and synthetic receipt photo
server/main.ts           Configuration and local server startup
server/app.ts            Routes, sessions, role checks, MCP and model relay
server/domain.ts         Validation, versioned policy and score weights
server/db.ts             SQLite schema, synthetic seeds and verification history
server/ai.ts             Gemini extraction and bounded tool selection
server/investigator.ts   Durable investigation, retries and reply/resume
server/trueforge.ts      TrueForge session and report integration
integration/agent.json   Saved reviewer manifest and tool-approval configuration
integration/setup-trueforge.ts  Provider, MCP and agent setup
scripts/backup.ts        Consistent SQLite backup and integrity check
test/                    Integration checks using an isolated in-process server
docs/images/             Screenshots for this guide
```

## Data, backup and restart

| File/folder | Purpose |
| --- | --- |
| `.env` | Private local configuration and generated MCP token |
| `data/claimpilot.sqlite` | Users, claims, receipts, tasks, approvals, jobs, facts and audit trail |
| `data/trueforge.sqlite` | TrueForge provider/connector settings, sessions and agent data |
| `data/backups/` | Integrity-checked application database snapshots |

Refreshing a page, restarting either process or rerunning setup does not reset the databases. Close server windows with **Ctrl+C**. Run a backup from the project folder:

```powershell
npm run backup
```

To move the complete installation, stop both services and copy `.env` plus the entire `data` folder privately. SQLite may have companion `-wal` and `-shm` files while a service is running. Do not copy only the main database from a live service.

To restore an application backup, stop ClaimPilot first, preserve the current `data` directory as a separate safety copy, then restore the chosen snapshot as `data/claimpilot.sqlite`. Keep any companion files with the safety copy and do not mix them with the restored snapshot. Start the app and inspect a known claim. The application backup does not include TrueForge's separate database.

For a completely fresh demonstration, extract the source into a **new folder** and start it there. Keep the current working copy intact. Source packages exclude `.env`, databases, logs and downloaded tooling.

## Configuration

| Variable | Default / use |
| --- | --- |
| `GEMINI_API_KEY` | Your private key, empty by default |
| `GEMINI_MODEL` | `gemini-3.1-flash-lite` for uploaded receipt analysis |
| `AGENT_TOOL_TOKEN` | Generated on first app launch if absent or shorter than 32 characters |
| `PORT`, `HOST` | ClaimPilot `4310`, `127.0.0.1` |
| `SEED_DEMO` | `true`; keep enabled for the provided accounts and judge walkthrough |

TrueForge's launcher configures its separate port, database path and allowed outbound hosts. Integration URLs currently expect the default localhost ports. Do not change them independently.

Rerunning setup reuses an existing reviewer and connector. Editing `integration/agent.json` does not automatically replace a reviewer already saved inside TrueForge. Update that agent explicitly in TrueForge when developing a different manifest. If you rotate the private token, update the existing connector/provider too.

### Optional Docker files

`Dockerfile` and `compose.yaml` provide an application-only container with a named data volume and a localhost-published port. They are **not the tested full TrueForge deployment**. The integrated demonstration uses two native localhost services; its loopback URLs require adaptation for containers. Docker is not required to reproduce the documented prototype.

## Tests

```powershell
npm test
```

The 15 integration tests cover ownership and team scope, authenticated receipt access, CSRF, validation before AI, upload idempotency, score/history separation, approval gates, employee reply/resume, stale revisions, retry recovery, immutable audit records, MCP access and model/relay validation. They use an isolated in-process transport and do not consume Gemini quota.

Live Gemini extraction, TrueForge approval/report and browser walkthroughs are separate manual checks. An automated pass does not establish provider availability or production readiness.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| `node` or `npx` not recognised | Install Node.js 24+, reopen the terminal and run `node --version` |
| Page cannot be reached | Keep its server window open. Use `http://127.0.0.1:4310/` for ClaimPilot and `http://127.0.0.1:8790/` for TrueForge |
| Port already in use | Check whether the corresponding server is already running. Reuse it or stop that specific instance before relaunching |
| Changed files are not visible | Refresh the browser. `npm run dev` watches backend files; environment changes require a restart |
| Receipt waits for configuration | Add the key to `.env`, restart, then run the investigation again |
| Gemini returns 404, 429 or quota errors | Check the key's project, model access and quota. Connections can list available receipt models. Saved evidence remains available |
| TrueForge says Not connected | Start both services, wait for TrueForge to listen, run setup and recheck Connections. Status may take up to 15 seconds to refresh |
| Tool approved but employee has no question | Approve sending the pending question in ClaimPilot. TrueForge approval alone does not send it |
| Decision blocked after evidence changes | Refresh the claim and review its new revision before deciding |
| Login expired | Sign in again. Demo sessions last eight hours |
| A sample is already closed | Use another open case or a fresh source extraction. Do not delete a database containing work you want to keep |
| An extra late-submission finding appears | The example has aged past the policy's 30-day window. The backend applies the current date |

## Prototype boundaries

- Local demonstration with synthetic accounts. No public registration, SSO or production access management.
- INR declarations, the configured categories and the example policy only.
- No payment execution, email delivery or bank-statement verification.
- Overlap detection produces a verification flag. It cannot establish who actually paid without additional evidence.
- Related-claim investigation is bounded to 200 relevant team claims.
- Audit hashes and SQLite triggers protect ordinary application history. They do not prevent an administrator rewriting the entire database.
- The MCP token grants access to the demonstration's Studio team evidence. Treat it as a private service credential.
- Gemini free-tier availability depends on the account, model and remaining quota. No paid key is required by the prototype itself and no unlimited-free guarantee is made.

## References

- [Code Relay 5.0](https://unstop.com/hackathons/code-relay-50-indian-institute-of-technology-iit-bhubaneswar-1810370)
- [Official Agentic AI & Automation guidelines](https://d8it4huxumps7.cloudfront.net/uploads/attachements/files/14e9ee7d-55a5-44fb-a335-11563409d61a.pdf)
- [TrueForge source](https://github.com/truefoundry/trueforge) and [quickstart](https://trueforge.dev/quickstart)
- [Gemini API documentation](https://ai.google.dev/gemini-api/docs)

The track's Prototype tier asks for the official-template pitch deck PDF (at most 10 slides, 10 MB), official one-page Agent Card PDF, a demo video of at most three minutes showing a live approval and final report, and a GitHub repository. The source can run locally using the steps above.


