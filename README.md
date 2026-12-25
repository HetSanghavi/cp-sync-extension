# CP Sync

A Chrome extension that pushes your **accepted** solutions from **Codeforces, LeetCode, CodeChef, AtCoder and CSES** to a public GitHub repo, automatically, the moment the verdict comes in. Optionally, a free AI model writes a revision note for each solution (see [AI notes](#ai-notes-optional)).

## What the GitHub repo looks like

```
README.md                         stats + recently solved
Solutions/
  Codeforces/1850A - To My Critics.cpp
  Codeforces/1850A - To My Critics.cpp.md   AI notes for that solution (optional, see "AI notes")
  LeetCode/0001 - Two Sum.py
  CSES/1068 - Weird Algorithm.cpp
  ...
Platforms/
  Codeforces/
    README.md                     index with counts
    By Rating/0800.md, 1200.md, Unrated.md
    By Topic/Dynamic Programming.md, Greedy.md, ...
  LeetCode/
    By Rating/Easy.md, Medium.md, Hard.md
    By Topic/Array.md, Hash Table.md, ...
  CodeChef/   By Rating/1400-1499.md ...   By Topic/...
  AtCoder/    By Rating/1600-1999 Blue.md ...   By Topic/Untagged.md
  CSES/       By Topic/Dynamic Programming.md ...
All Problems/
  README.md
  By Platform/Codeforces.md, LeetCode.md, ...
  By Topic/Dynamic Programming.md, Graph.md, ...   (all platforms merged)
.cp-sync/problems.json            the data every list is built from
```

- **Solutions** hold the code. The first lines are a comment with the problem name and link:
  ```cpp
  // Problem: 1850A - To My Critics
  // Link: https://codeforces.com/problemset/problem/1850/A
  ```
- **Platforms** and **All Problems** hold lists (Markdown tables) with the problem name + link, plus difficulty, topics, a link to your solution (and its notes, if any) and the date solved.
- Each Accepted makes **one commit** that adds the solution and updates every list it belongs in.
- Topic names are merged across platforms (Codeforces `dp`, LeetCode `Dynamic Programming` and CSES's "Dynamic Programming" section all land in `Dynamic Programming.md`).
- Solving the same problem in another language keeps both files. Resubmitting identical code makes no commit.

## Install

1. Create a new **public** repo on GitHub for your solutions (e.g. `dsa-solutions`). It can be empty. CP Sync manages its `README.md`, so use a dedicated repo.
2. Create a token: GitHub → Settings → Developer settings → [Fine-grained tokens → Generate new token](https://github.com/settings/personal-access-tokens/new)
   - Repository access: **Only select repositories** → your solutions repo
   - Permissions → Repository permissions → **Contents: Read and write**
3. In Chrome open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and pick this folder.
4. The settings page opens. Enter `your-username/dsa-solutions`, paste the token, click **Save**. It tests the connection for you.
5. Solve a problem. When it's Accepted, a small "CP Sync" toast appears at the bottom-right of the page with a link to the commit.

The toolbar popup shows recent pushes. If a push fails (no internet, expired token), it's kept and you can **Retry** from the popup.

## How each platform is read

| Platform   | Accepted is detected by                                          | Rating                                                                                               | Topics                                                         |
| ---------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Codeforces | the public API (`user.status`) for your handle, after you submit | problem rating (800–3500)                                                                            | problem tags                                                   |
| LeetCode   | the verdict check LeetCode itself uses                           | Easy / Medium / Hard                                                                                 | topic tags                                                     |
| CodeChef   | the verdict check CodeChef itself uses                           | difficulty rating, in 100-point bands                                                                | problem tags (author names and contest codes are filtered out) |
| AtCoder    | your submission's detail page                                    | estimated difficulty from [AtCoder Problems](https://kenkoooo.com/atcoder/), in AtCoder colour bands | AtCoder has no tags → `Untagged`                               |
| CSES       | the result page you land on after submitting                     | CSES has no ratings → no `By Rating` folder                                                          | the problem-set section (e.g. "Dynamic Programming")           |

## Contests: nothing is published while a contest is running

Every platform forbids sharing solutions during a contest. So when you get Accepted in a contest that's still running, CP Sync **holds** the solution and pushes it automatically after the contest ends. The toast tells you when, and the popup lists what's waiting. If Chrome is closed at that moment, it goes out the next time Chrome starts. The same check applies to imports.

| Platform   | How it knows                                                                | Pushed after                                                                            |
| ---------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Codeforces | each contest's phase from `contest.list`                                    | 2 h after the end (system tests); 13 h for Educational / Div. 3 / Div. 4 (open hacking) |
| LeetCode   | the contest's start and length                                              | 15 min after the end                                                                    |
| CodeChef   | the contest's end time in the problem data, or the list of running contests | 15 min after the end                                                                    |
| AtCoder    | the contest page's start/end times                                          | 15 min after the end                                                                    |
| CSES       | no contests                                                                 | —                                                                                       |

When CP Sync can't tell whether a contest is still running, it waits 24 hours to be safe (3 hours for LeetCode, whose contests last 90 minutes). Practice "contests" that run for months (AtCoder's practice contest, CodeChef courses) are not held.

## Import your past solutions

New Accepted verdicts are pushed automatically. To bring in everything you solved **before** installing:

1. Open the platform in a tab and make sure you're **signed in** (e.g. `codeforces.com`).
2. Click the CP Sync icon → **Import from Codeforces**.
3. Keep that tab open. A panel at the bottom-right shows progress and has a **Stop** button.

For every problem you've solved that isn't in the repo yet, it pushes your **latest accepted solution in each language**, with the original solve date. It pushes in commits of 25 problems and skips problems already in the repo, so you can stop and re-run it any time. Repeat for each platform.

It goes slowly on purpose so the sites don't see it as heavy traffic: one request at a time, about 3 seconds apart on LeetCode and Codeforces and 2 seconds elsewhere. A few hundred problems take 15–30 minutes. If a site starts refusing requests (HTTP 429/403/503), the import stops at once and tells you to try again in about 30 minutes.

| Platform   | Where the history comes from                                                |
| ---------- | --------------------------------------------------------------------------- |
| Codeforces | the public API's list of your submissions; code from each submission page   |
| LeetCode   | your solved-problems list, then each problem's accepted submissions         |
| CodeChef   | your submission history pages; code from each solution                      |
| AtCoder    | the list of your submissions on AtCoder Problems; code from atcoder.jp      |
| CSES       | the problems marked solved on the problem list; code from your result pages |

## AI notes (optional)

With AI notes on, every new accepted solution also gets a revision note, written by a free AI model and saved right next to it (`1850A - To My Critics.cpp` → `1850A - To My Critics.cpp.md`):

- your approach and its time and space complexity
- **how you probably thought about it**, step by step (reconstructed from your code)
- key takeaways to remember when revising

The notes only explain **your own** accepted code. The AI doesn't write new code or suggest other solutions: in a test on 30 Codeforces problems (rated 800 to 1000) it described every solution's complexity correctly, but its own code was wrong or too slow about 1 time in 6, and it called slow code "optimal" 5 times out of 9. Explaining your own code is far more reliable: in a later test on 300 Codeforces problems rated 800 to 2200 it got the time and space complexity right 297 times. The 3 misses each left out a hidden cost (a log factor or a lookup table) or missed a shortcut in the code, so treat the complexity as a strong hint, not a proof.

### Setting it up

It needs the small AI server in `backend/` running on your computer (Node 20+). The server uses NVIDIA's AI API.

1. Get a free NVIDIA API key (it starts with `nvapi-`) at [build.nvidia.com](https://build.nvidia.com).
2. In `backend/`, copy `.env.example` to `.env` and put the key after `NVIDIA_API_KEY=`. **Never share or commit `.env`**; `.gitignore` keeps it out of git. The other settings in `.env`:
   - `NVIDIA_MODEL`: the AI model (default `nvidia/nemotron-3.5-super-vl-120b-a12b`).
   - `NVIDIA_ENABLE_THINKING`: `false` (the default) answers in about 4–8 seconds (great for medium/hard problems and big backfills). Set to `true` for extra reasoning before answering; if it hits the 30 s limit it automatically retries fast mode (`false`).
   - `NVIDIA_FALLBACK_MODELS` (optional): backup models, comma-separated, tried if the first one fails, for example `poolside/laguna-xs-2.1`.
3. Start the server and leave it running while you solve:
   ```
   cd backend
   npm install    # once
   npm start
   ```
   After changing `.env`, restart it: `Ctrl+C`, then `npm start`.
4. In CP Sync settings, section **4. AI notes**:
   - turn on **Write AI notes for new accepted solutions**
   - set **Daily AI limit**, for example to 500 (see [Daily limits](#daily-limits))
   - click **Test AI server**, then **Save**
5. Submit a problem, or open the popup → **AI notes for past problems**.

After each Accepted, the toast says _"AI notes added."_ or _"AI notes skipped: …"_ with the reason (for example, the server isn't running). Your solution is always pushed either way. Resubmitting identical code doesn't ask the AI again. **CodeChef is skipped by default**, because its rules ban AI-generated solutions.

### Notes for problems you solved earlier

Once AI notes are on, the popup shows **AI notes for past problems → Open**. That page writes notes for solutions already in your repo, newest first. It reads your code from GitHub, so the coding sites are never contacted. Notes are saved every 5 problems; stopping or closing the tab keeps what's done, and running it again continues.

### Daily limits

NVIDIA's free tier limits how fast you send requests (users report about 40 a minute; NVIDIA doesn't publish a fixed number, and it can vary by model), not how many you send per day. The past-problems page sends one request at a time, which stays under that.

**Daily AI limit** in settings is your own cap, counted by the extension (default 50; the count resets at midnight UTC). The past-problems page keeps up to 10 of it for problems you solve later that day, so with 50 it stops after about 40 notes. Before writing notes for a big backlog, raise it, for example to 500. The page also stops if NVIDIA says its rate limit is reached; wait a minute and run it again.

### Safety

- The server listens only on your own computer (`127.0.0.1:3000`), and only the CP Sync extension can use it; web pages and other devices are refused.
- If you ever run it on the public internet (for example on Vercel), it refuses every request until `CP_SYNC_SECRET` is set in its environment; enter the same value as **Server secret** in settings.

## Privacy

- The GitHub token is stored in this browser only (`chrome.storage.local`) and is sent only to `api.github.com`.
- Your code is read from the platform pages you are already signed in to, and goes straight to your repo.
- **With AI notes on**, your code and the problem's name and link also go to the AI server on your computer, and from there to NVIDIA's AI API. NVIDIA may log what it receives, which matters little, since your code is public on GitHub anyway. The NVIDIA key stays in `backend/.env`.

## Development

No build step: Chrome loads the files as they are. Node 20+ is only needed for the tests, formatting and the AI server.

```
npm test               # all tests; no network, GitHub account or AI key needed
npm install            # once, to get Prettier for the next two
npm run format         # format everything with Prettier
npm run format:check   # check formatting without changing files
```

- `src/background.js` service worker: queue, retries, history, holding solutions until their contest ends, and AI notes
- `src/lib/` repo layout (`layout.js`), GitHub client, commit logic, import planning (`importplan.js`), contest hold (`hold.js`), language and topic mapping
- `src/content/` one script per platform; `common.js` has the shared helpers and the import runner; `hook.js` runs in the page to see LeetCode/CodeChef submit requests
- `notes/` the "AI notes for past problems" page
- `backend/` the AI server: `server.js` (routes, NVIDIA API calls), `guard.js` (who may use it), `prompt.js` (what the AI is asked), `markdown.js` (the note format)
- `test/`
  - `sync.test.mjs`: layout, commits, import planning, AI notes in the repo
  - `import-runner.test.mjs`: the import runner
  - `contest-hold.test.mjs`: holding and releasing contest solutions against a fake GitHub
  - `ai-notes.test.mjs`, `past-notes.test.mjs`, `past-notes-page.test.mjs`: AI notes through the background worker and the past-problems page
  - `backend-guard.test.mjs`, `backend-notes.test.mjs`: the AI server's guard, prompt and note format
- Folder names (`Solutions`, `Platforms`, `All Problems`) are set in `ROOT` at the top of `src/lib/layout.js`
