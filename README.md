# CP Sync

A Chrome extension that pushes your **accepted** solutions from **Codeforces, LeetCode, CodeChef, AtCoder and CSES** to a public GitHub repo, automatically, the moment the verdict comes in.

## What the GitHub repo looks like

```
README.md                         stats + recently solved
Solutions/
  Codeforces/1850A - To My Critics.cpp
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
- **Platforms** and **All Problems** hold lists (Markdown tables) with the problem name + link, plus difficulty, topics, a link to your solution and the date solved.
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

## Privacy

- The token is stored in this browser only (`chrome.storage.local`) and is sent only to `api.github.com`.
- Your code is read from the platform pages you are already signed in to, and goes straight to your repo. Nothing else is sent anywhere.

## Development

No build step: Chrome loads the files as they are. Node 20+ is only needed for the tests and formatting.

```
npm test               # all tests; no network or GitHub account needed
npm install            # once, to get Prettier for the next two
npm run format         # format everything with Prettier
npm run format:check   # check formatting without changing files
```

- `src/background.js` service worker: queue, retries, history, and holding solutions until their contest ends
- `src/lib/` repo layout (`layout.js`), GitHub client, commit logic, import planning (`importplan.js`), contest hold (`hold.js`), language and topic mapping
- `src/content/` one script per platform; `common.js` has the shared helpers and the import runner; `hook.js` runs in the page to see LeetCode/CodeChef submit requests
- `test/` `sync.test.mjs` (layout, commits, import planning), `import-runner.test.mjs` (the import runner), `contest-hold.test.mjs` (holding and releasing contest solutions against a fake GitHub)
- Folder names (`Solutions`, `Platforms`, `All Problems`) are set in `ROOT` at the top of `src/lib/layout.js`
