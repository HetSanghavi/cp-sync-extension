# CP Sync

Chrome extension that pushes your accepted solutions from Codeforces, LeetCode, CodeChef, AtCoder and CSES to a GitHub repo. It can also add AI revision notes to each solution if you give it an API key.

## Setup

1. Create a public GitHub repo for your solutions, e.g. `dsa-solutions`. CP Sync writes its `README.md`, so don't use a repo that has other stuff in it.
2. Create a [fine-grained token](https://github.com/settings/personal-access-tokens/new) with access to only that repo and **Contents: Read and write**.
3. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and select this folder.
4. Enter the repo and token in the settings page and click **Save**.

Now solve something. When it gets accepted you'll see a small popup on the page with a link to the commit. If a push fails, you can retry it from the extension's popup.

## Repo structure

```
README.md
Solutions/
  Codeforces/1850A - To My Critics.cpp
  Codeforces/1850A - To My Critics.cpp.md   (AI notes)
  LeetCode/0001 - Two Sum.py
Platforms/
  Codeforces/By Rating/0800.md
  Codeforces/By Topic/Greedy.md
  ...
All Problems/
  By Platform/
  By Topic/
.cp-sync/problems.json
```

The lists are tables with the problem link, rating, topics, your solution and the date. Topics with different names on different sites (`dp`, `Dynamic Programming`) go to the same list. Submitting the same code again doesn't create a commit, and solutions in different languages are kept separately.

AtCoder has no tags, so its problems are listed under `Untagged`. Its ratings are the estimates from [AtCoder Problems](https://kenkoooo.com/atcoder/). CSES has no ratings.

## Contests

Solutions from a running contest are not pushed until it's over:

| Platform   | Pushed                                                                    |
| ---------- | ------------------------------------------------------------------------- |
| Codeforces | 2 h after the end, 13 h for Educational, Div. 3 and Div. 4 (open hacking) |
| LeetCode   | 15 min after the end                                                      |
| CodeChef   | 15 min after the end                                                      |
| AtCoder    | 15 min after the end                                                      |

If the end time can't be found, it waits 24 hours (3 hours for LeetCode). The popup shows what is waiting.

## Importing old solutions

Open the site while signed in, click the CP Sync icon and then **Import from ...**. Keep the tab open until it's done. It takes your latest accepted solution in each language and skips problems that are already in the repo, so you can stop and continue later.

The import is slow on purpose (2-3 seconds per request) and stops if the site starts blocking requests. In that case wait about 30 minutes and run it again.

## AI notes

With an API key, every new solution gets a note next to it with:

- your approach and its time and space complexity
- how you probably got to the solution
- things to remember for revision

To set it up, go to section 4 in the settings, choose a provider, paste your key and click **Test AI notes**. Without a key the solutions are pushed without notes.

| Provider       | Price                                                                         |
| -------------- | ----------------------------------------------------------------------------- |
| NVIDIA         | free                                                                          |
| OpenRouter     | models ending in `:free` are free (50 requests a day)                         |
| TokenRouter    | has a free DeepSeek model                                                     |
| Groq           | free plan with low limits                                                     |
| Google Gemini  | free plan with low limits, your code may be used to improve Google's products |
| DeepSeek       | paid                                                                          |
| OpenAI         | paid, needs API credit (separate from ChatGPT)                                |
| Other provider | any OpenAI-compatible API, enter its base URL                                 |

A model has 28 seconds to answer. If it's too slow, choose a smaller one with **Show models**.

The complexity in the notes can be wrong, so check it. In a test on 300 Codeforces problems (800-2200) the default NVIDIA model got 288 right and 5 wrong, and 7 had no usable answer. The prompt was tuned on the same problems, so it may do a bit worse on others. The other models haven't been tested like this.

For solutions that are already in the repo, open **AI notes for past problems** in the popup. CodeChef is skipped by default because its rules don't allow AI-generated solutions.

### Using a server

`backend/` is a small server that can make the AI requests instead of the extension, for example if you don't want to keep the key in the browser. You don't need it otherwise.

```
cd backend
cp .env.example .env    # add your Groq key
npm install
npm start
```

Then choose **My own CP Sync server** as the provider. If you host it online, also set `CP_SYNC_SECRET` and enter the same value in the settings.

## Privacy

The GitHub token and the AI key are saved in your browser (not encrypted). The token is only sent to GitHub and the key only to the provider you chose. With AI notes on, your code and the problem's name and link are sent to that provider too.

## Development

There is no build step. Node 20+ is needed for the tests and the server.

```
npm test
npm install       # only for Prettier
npm run format
```

- `src/background.js`: service worker
- `src/lib/`: GitHub commits, repo layout, AI providers
- `src/content/`: one script per site
- `popup/`, `options/`, `notes/`: extension pages
- `backend/`: optional AI server. `prompt.js` and `markdown.js` are also used by the extension.
