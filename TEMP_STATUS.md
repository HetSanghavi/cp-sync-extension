# Status: what's fixed and what's left (temporary)

_Last updated: 12 Dec 2026. Delete this file once everything below is done._

This version is the published extension plus a friend's **AI notes** feature (a small AI server in `backend/` that
writes revision notes with OpenRouter's free models), with the problems found in a review fixed. The numbers (#1–#17)
are from that review.

## Fixed

### Must-fix

- **#2 Only the extension can use the AI server.** `backend/guard.js` refuses web pages and anything without the
  extension's `X-CP-Sync-Client` header. The server listens only on this computer (`127.0.0.1`). A copy put on the
  public internet refuses everything until `CP_SYNC_SECRET` is set. `ALLOWED_EXTENSION_ID` can limit it to one extension.
- **#3 Resubmitting identical code** no longer asks the AI again or creates a commit. Notes are only written for new code.

### Should-fix

- **#4 Time limits:** at most 45 s per AI model and 50 s per note (the extension waits 60 s). On OpenRouter's rate
  limit it stops instead of trying more models, which would only use up the shared daily quota.
- **#5 Notes per language:** a C++ and a Python solution each get their own notes; the lists show `cpp notes` and
  `py notes`. Links written by the older version still work.
- **#6 Notes can't break:** backticks in your code can no longer end a note's code block early.
- **#7 Settings and feedback:** settings section **4. AI notes** has an on/off switch (off by default), the server
  address, a server secret, and a **Test AI server** button. The toast and popup say _"AI notes added."_ or
  _"AI notes skipped: …"_ with the reason.
- **#8 CodeChef is skipped by default,** because its rules ban AI-generated solutions.
- **#9 Notes now match what was asked for:** a "How you thought about it" section, the optimal solution if yours
  isn't optimal, or a slower solution that still gets AC if it is. All AI code is labelled "not tested by a judge".

### Cleanup

- **#10** The README documents AI notes: setup, daily limits, safety and privacy.
- **#11** Extension code, tests, README and settings are formatted with Prettier.
- **#12** Notes are saved next to the solution they belong to (`Solutions/Codeforces/4A - Watermelon.cpp.md`), so the
  repo keeps its three folders.
- **#13** No hard-coded backup AI model names; `OPENROUTER_FALLBACK_MODELS` in `backend/.env` is optional.
- **#14** Settings and README say that, with AI notes on, your code goes to OpenRouter's free models.

### Folder switch (#15–#17)

Done by copying the fixed files into this folder (`Documents/My Extension`), which stays the extension folder and the
git repo, so Chrome keeps the same extension and your settings. `backend/.env` and `backend/node_modules` were **not**
copied.

### Added

- **AI notes for past problems:** popup → _AI notes for past problems → Open_. Writes notes for solutions already in
  the repo, reading the code from GitHub (the coding sites are never contacted). Saves every 5 notes; stopping or
  closing the tab keeps what's done.
- **Daily AI budget:** a _Daily AI limit_ setting (default 50 = OpenRouter free; 1,000 after buying $10 of credit
  once). The past-problems page keeps 10 for problems you solve that day. The count resets at midnight UTC.
- **Tests:** 37, up from 14; `npm test` runs them with no network, GitHub account or AI key.

## Left to do

1. **Replace the shared OpenRouter key (#1).** The old key went out over Telegram. Whoever owns it: delete it at
   [openrouter.ai/settings/keys](https://openrouter.ai/settings/keys) and create a new one. Then in `backend/`, copy
   `.env.example` to `.env` and put the new key after `OPENROUTER_API_KEY=`. Never share or commit `.env`.
2. **Install and start the AI server here:** `cd backend`, `npm install` (once), `npm start`.
3. **Reload the extension** in `chrome://extensions` (the manifest changed). Settings are kept.
4. **Test for real.** Nothing below has been tried with real accounts yet:
   - [ ] a live Accepted on Codeforces, LeetCode, CodeChef, AtCoder and CSES
   - [ ] importing past solutions on each platform
   - [ ] a solution from a running contest being held, then pushed after the contest ends
   - [ ] AI notes with the real server and key, the **Test AI server** button, and the past-problems page
5. **Delete the Telegram copy** (`Desktop/TELEGRAM/cp-sync-extension-main`) once everything works. Its
   `backend/.env` still holds the old key.

### Optional ideas (not done)

- A safeguard for hard problems (about 1900+ on Codeforces, LeetCode Hard): ideas only and no AI code, or a warning
  when the AI isn't confident.
- More free AI services (Groq, Gemini). This was added and then rolled back on request.
- Grouping several problems into one AI request. Not recommended: it lowers note quality.
- Adding a license (for example MIT). The repo has none, so others can read the code but not reuse it.
