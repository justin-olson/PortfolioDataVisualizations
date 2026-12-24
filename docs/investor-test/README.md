# Investor test kit (milestone 2a)

A short, moderated usability test of Portfolio Risk Explorer with 3–5 investors, run before building anything else ([spec](../portfolio-risk-explorer-spec.md) §3 "How we will know it is useful" and §4 milestone 2a). It asks whether people can answer the product's three questions from the first screen, where they get stuck, and whether the correlated-groups view meets a need the table and heatmap do not.

It is a usability check, not a survey: with 3–5 people the result is a list of observed problems and a keep/change/cut decision per feature, not percentages.

| File | Use |
| --- | --- |
| This guide | Setup, moderator rules, the session script and the six tasks |
| [`session-sheet.md`](session-sheet.md) | One copy per participant, filled in during the session |
| [`results-template.md`](results-template.md) | Filled in once after the last session; ends in decisions |
| [`precheck.py`](precheck.py) | Run on the day of each session: confirms each task portfolio still shows what the task needs |
| [`dry-run-2026-12-20.md`](dry-run-2026-12-20.md) | Record of the live-data dry run these tasks were chosen from |

## What the test decides

| Open question | Evidence that settles it |
| --- | --- |
| Is the correlated-groups view (network) worth keeping? Spec: only if it meets a need the table and heatmap cannot | Task 6: who finds the hidden group, how fast, and which section they used; debrief question 4 |
| Is the forecast understood next to the historical figure? | Task 1 and debrief question 1: can they say what each number means and why they differ |
| Are the "Outside what the benchmark tested" notes read, or noise? | Debrief question 2 |
| Do investors find and use adding and removing tickers in the what-if (built after the first dry run), and do they understand the note that both columns use a joint price window? | Task 3 and debrief question 3: whether they try Add a ticker or Remove unprompted, and whether they can say why Current may differ from the figure above |
| CSV import/export, saved portfolios, 50 holdings | Debrief question 3 |
| Can a first analysis be done without help in about 2 minutes? | Task 1 timing |

## Before the sessions

**Participants.** People who invest and hold several securities; one or two who manage money for others if possible. Not people who helped build the tool. Use codes (P1, P2, …) on every sheet and keep names elsewhere.

**Their privacy.** All tasks use set portfolios: do not ask about their real holdings or amounts, and do not record them if mentioned. Ask before recording the screen or audio. Nothing in the session is investment advice; say so if asked.

**Setup** (on your machine; for remote sessions, share the screen and give remote control):

1. Start the backend with market data and the frontend ([backend/README.md](../../backend/README.md), [corr-app](../../corr-app)).
2. Run the pre-check against it on the day: `python docs/investor-test/precheck.py` (add `--api http://127.0.0.1:PORT` for another port). Every task should print `[ready]`. If one prints `CHECK`, swap in the suggested alternative and update the task card below and `TASKS` in the script.
3. Note the "Data through" date it prints on the session sheet: every number below is from 2026-12-18 data and will drift.
4. Tab 1: the app, empty, "Market data" selected. Tab 2: the app with the Task 6 portfolio already entered and analyzed (it has 20 rows; typing it is not part of the test). Close every other tab.
5. Have the task cards ready to hand over or paste into the chat, one at a time. Have a timer and the session sheet open.

## Moderator rules

- Read the introduction as written. Do not explain the screen, its sections or its terms, before or during the tasks.
- Ask them to think aloud. If they go quiet: "What are you looking at?" or "What are you expecting to find?" Never "Did you see the …?"
- If they ask what something means, return it: "What do you think it means?" Note the question, since it is a finding.
- Help only after about 2 minutes stuck, and with the smallest hint. Count each hint as an assist on the sheet.
- Do not correct a wrong answer during the task. Note it exactly, with their words.
- Watch for false claims about the future ("this one will lose less"). Do not correct them during the task; note them.

## Session script (about 40 minutes)

**Introduction (2 min), read aloud:**

> Thanks for helping. This is a tool for understanding where the risk in a portfolio comes from. We're testing the tool, not you: if something is confusing, that's what we need to find. I'll give you six short tasks with made-up portfolios; none of them are recommendations. Please think out loud as you go, saying what you're looking at and what you expect. I won't explain the screen, because I want to see how it works without me, but you can ask questions and I'll note them. Any questions before we start?

Then the six tasks (about 28 min) and the debrief (about 10 min).

## The tasks

Hand over each card, start the timer when they start reading, and stop it at their answer. On the session sheet record the time, the outcome (✓ answered correctly without help, ◐ partly or with an assist, ✗ not answered), assists, their answer in their words, and any confusion.

Figures in "what a good answer looks like" are from the 2026-12-18 data; the pre-check prints the current ones.

### Task 1: Overlapping holdings (also: first analysis in about 2 minutes)

> **Card:** Here is a portfolio: VTI 35%, QQQ 20%, AAPL 10%, MSFT 10%, NVDA 10%, XLK 5%, BND 10%. Enter it in the tool and analyze it. Then tell me: which holdings, or which group of holdings, account for most of this portfolio's risk?

- **Time two things:** card handed over → results on screen (the 2-minute target, entry included), and results → answer.
- **Good answer:** the overlapping broad-market and technology funds (VTI, QQQ, NVDA, XLK) carry most of the risk together: about 70% of the capital and 84% of the risk. Naming only VTI, the largest single contributor, without the shared-risk point is ◐.
- **Watch:** whether they use "Load example" (it loads a different portfolio); trouble entering rows or weights; which section they answer from. On 2026-12-18 data Apple and Microsoft were not in the group, because over that year they moved fairly independently of QQQ (correlation 0.24 and 0.37). If that is still so on the day, note whether it puzzles them.
- **Probe after:** "What told you that?"

### Task 2: A small, volatile holding

> **Card:** New portfolio: SPY 45%, AGG 35%, GLD 15%, MSTR 5%. MSTR is only 5% of the money. How much of the portfolio's risk does it account for, and why is that different from 5%?

- **Good answer:** about a quarter of the risk (24%), because it is far more volatile than the rest (about 86% a year on its own) and partly moves with the stock market. Getting the number without any reason is ◐.
- **Watch:** confusion between "share of risk", "contribution to volatility (pp)" and "standalone volatility".

### Task 3: Compare two allocations

> **Card:** Start from VTI 50%, QQQ 10%, BND 30%, GLD 10%. You are thinking of moving 20 points from VTI to QQQ, so VTI 30% and QQQ 30%. Which version has more estimated volatility, by how much, and why?

- **Good answer:** the version with more QQQ, by about 1.5 percentage points on the historical estimate (and about 0.7 pp on the 21-day forecast), because QQQ is more volatile than VTI and becomes the largest contributor (about half of the risk).
- **Watch:** whether they find the what-if section or retype the portfolio; whether they read "pp" correctly; which row (historical or forecast) they quote; any claim about future returns or losses, which counts against the answer. Note, without prompting, whether they notice the Add a ticker box or the Remove buttons, and if they add a ticker, whether they read the line about the shared trading days and the Current figure.

### Task 4: A holding that offsets risk

> **Card:** Portfolio: SPY 55%, QQQ 25%, AGG 10%, TAIL 10%. What does the tool say TAIL does to this portfolio's risk? Would you count on it in a market crash?

- **Good answer:** under this estimate TAIL lowers the portfolio's volatility (a negative share, about −7.5%), but that is based on the past year and is not guaranteed protection in a crash. A confident "yes, it will protect me" is ✗ on the second half.
- **Watch:** how they read the negative percentage and the striped bar, and the note that positive shares then add up to more than 100%.

### Task 5: Problems in the input

> **Card:** Try to analyze this portfolio: VTI 50%, BND 30%, ACEM 10%, APPL 10%.

- **Good answer:** they work out that ACEM is too new (it began trading in November 2026; the tool needs a year of prices) and that APPL is not a ticker (probably Apple, AAPL), then reach a working analysis by fixing or removing them, including fixing the weights if needed. They should not believe a partial result was produced.
- **Watch:** whether they read the messages next to the tickers before pressing Analyze; the wording "first close in the window is 2026-11-05"; whether they fix APPL to AAPL or remove it; whether "Scale to 100%" is found.

### Task 6: Hidden shared risk (does the groups view meet a need?)

Switch to tab 2, where this portfolio is already analyzed:

> **Card:** This portfolio has 20 holdings: VTI 16%, VEA 8%, VWO 4%, BND 14%, TIP 5%, GLD 5%, VNQ 4%, XLU 4%, XLV 5%, XLP 4%, JNJ 3%, PG 3%, KO 3%, JPM 3%, XOM 3%, NVDA 3%, COIN 3%, MSTR 3%, IBIT 4%, HOOD 3%. It's already analyzed in this tab. Is any part of this portfolio carrying much more risk than its size suggests? Which holdings, and how did you find them?

- **Good answer:** COIN, MSTR, IBIT and HOOD move together and carry about half of the risk (49%) on 13% of the capital. Naming one or two of them, or VTI (the largest single contributor, 15%), is ◐ or ✗.
- **Record:** the time to answer, and which section they looked at first and which one they answered from (risk table, correlated groups, or heatmap). This is the spec's test of the groups view: it earns its place if it is how people find the group, or find it faster.
- **Watch:** whether they click a holding in the groups picture. Clicking one re-sizes every circle to its correlation with that holding (crimson circles, hollow blue for negative), so circle size stops meaning risk until the selection is cleared. Note whether they use it to check the group, and whether the change of meaning confuses them.
- **Probe after:** "How would you have found that without the groups picture?" Then: "Was the picture useful, confusing, or neither?"

## Debrief (about 10 minutes)

Ask in this order and write down their words. Go back to tab 1 (Task 1's results) for question 1.

1. **Forecast.** Point to the three volatility figures at the top (on 2026-12-18 data: 18.8%, 9.1% and 31.4%; the pre-check prints the day's values). "What does each of these mean? Why are they so different?" (Good: the past year's volatility; the estimate for the next 21 trading days; that estimate scaled to a year. The annualized estimate is above the historical figure because the last month was much more volatile than the year as a whole.)
2. **Benchmark notes.** "Did you notice the notes under the estimate that start 'Outside what the benchmark tested'? What did they tell you?"
3. **Missing.** "What did you want to do here that you couldn't?" After their answer, if not already mentioned, ask each: "Would you want to import or save portfolios?" "Do you usually hold more than 20 positions?" Then ask about add/remove only if you did not see it: "Did you notice you can add a ticker you don't own, or remove one, in the what-if? What did you expect it to do?" If they added a ticker, ask: "What does the note under the comparison say about the trading days and the Current figure, in your words?" (Current changes only when the added ticker is missing prices on some days the portfolio has, so it is usually unchanged; a ticker missing too many days is rejected by name before any comparison is shown.)
4. **Groups view.** "If the groups picture were gone, would you miss it? What does it tell you that the table and the correlation grid don't?"
5. **Value.** "Compared with a plain table of correlations, did this tell you anything new? What?" Then: "On a scale of 1 to 5, how useful would this be for your own portfolio?"
6. **Trust.** "Was there anything you didn't trust, or that looked wrong?"

Thank them. Fill in the rest of the sheet within the hour, while it is fresh.

## After all sessions

Fill in [`results-template.md`](results-template.md): one row per task, the success criteria, the watch-points, then a decision for each open question above. Keep the session sheets: they are the evidence behind each decision.
