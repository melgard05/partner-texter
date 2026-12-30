# Partner Texter

Kelly Melgard's (he/him) app for Steve's Sanitation: pairs crew members each day and texts them their partner, truck and route through a Zapier webhook. Dispatchers are Kelly and Casey. Live at https://melgard05.github.io/partner-texter/ (GitHub Pages from `main`).

## Layout
- `index.html` is the whole app: HTML, CSS and JS in one file. Firebase (Realtime Database, project `daily-assignments`, path `partnerTexter`) is embedded inline because Kelly's work firewall blocks every CDN. Never add external `<script>` or stylesheet links.
- `sw.js`, `manifest.json`, icons: the PWA shell. Leave them alone unless a request is about them.
- `tests/smoke.js`: headless-browser test. Firebase is blocked in tests; the test injects sample data.

## Release checklist (every change)
1. Make the change in `index.html`. Saved data shape changes go through `migrateState()` with the next `s._v` number; never drop existing data.
2. Bump `const BUILD` — format `vYYYY.MM.DD-N` (date in America/Chicago; N = build number of that day, starting at 1).
3. Add an entry at the TOP of `CHANGELOG` with the same build string, today's date, plain-language `items` (written for dispatchers, no code terms) and `req: [...]` listing any change-request ids it completes. A request id in `req` is what marks it "Done" in the app.
4. If a request can't be built, add `REQUEST_NOTES['<id>'] = '<short question or reason>'` instead (still bump BUILD and add a CHANGELOG entry saying the note was added).
5. Add checks for the new behavior to `tests/smoke.js`, then run `TZ=America/Chicago node tests/smoke.js` from the repo root. It must print "All checks passed". Also open the changed screen in Playwright and look at a screenshot.
6. Commit to `main` and push. Pages publishes in a minute or two; the app's update banner tells open sessions to refresh, and the What's New popup shows the CHANGELOG entry.

## Don't change without Kelly saying so explicitly
Firebase config, Zapier webhook URLs, dispatcher names/phones, email recipients, the default message template, or anything that deletes saved people, pairings or history.

## Behavior notes
- Work days are Mon–Fri. Pairs tab target day: before 7 AM = today, from 7 AM = next work day; weekends roll to Monday (`getTargetWorkDate`). Sends/email/history use the next work day (`getNextWorkDate`).
- Max 2 people per route. Biweekly routes use anchor Mondays (`state.routeAnchors`); run days in `state.routeDays`.
- Change requests: saved under `partnerTexter/changeRequests`, emailed to kelly@stevessanitation.com with subject `Partner Texter request (<id>): …`. A scheduled task reads them and sends Kelly a plan; nothing is built until Kelly says go (with the request id) in his Partner Texter chat. Then follow the release checklist above and list the id in that build's CHANGELOG `req`.
- What's New popup: shows every CHANGELOG entry newer than the build the device last saw (`localStorage` key in `WHATS_NEW_KEY`); with no record, the last 7 days.
- Change Log: a date heading (`── Tue, Dec 29 ──`, actual Central-time day) goes above the first new note each day, typed or via ⏱ Timestamp (`getChangeLogHeading`, `addHeadingIfStartingNote`). Appending to an older note's line doesn't add one.
- Scratch Pad (Pairs tab, `state.scratchPad`): smart matcher, no outside AI service (an API key can't live in a public page). `parseScratchPad` splits lines on ` - `, `&`, `,`, `/`, `and`, `with`; names → crew (`matchCrew`: first name, nicknames, last initial, Jr/Sr), else route, else truck, else note. "RO"/"roll off" = Roll Off. Review window (`openScratchReview`) must be confirmed; Apply replaces all pairs and pairData — anyone not in the notes is unpaired (Kelly's choice). Never sends texts.
- Remembered matches (`state.scratchAliases`, key = `aliasKey(text)`): checked before the matcher's own guessing. The review window shows a ticked "🧠 Remember" box when a pick answers a question or corrects a suggestion; Apply saves them. 🧠 Matching screen adds/removes them. Stale ones (person/route deleted) are ignored.
- Available riders (`state.riderDays`, keys `mon`..`fri` → person ids; word keys so Firebase never turns it into an array) repeat weekly. Routes to cover (`state.coverRoutes`, `YYYY-MM-DD` → `[{route, note}]`) are per date. Both show under the Scratch Pad for `getTargetRouteDay()` with ✓ when already on a card; the review window lists ones the notes left out.
- Rider priority (`state.riderPriority`, `mon`..`fri` → ordered person ids; seasons removed in data v8, request raceoo4). Shown first under the Scratch Pad for the target weekday with ✓ when the driver has a real partner (alone doesn't count); the review window warns about priority drivers without a rider.
- Every-other-week riders: `state.riderBiweekly` = `{ mon: { p<id>: 'YYYY-MM-DD' Monday } }`; `riderOnWeek` checks week parity; `getRidersForDow(dow, date)` drops off-week riders when given a date.
- Review window: a line with only one crew name (no partner, route, truck, note or alone word) comes up with Skip ticked. A trailing "alone"/"solo" with no dash is split off.
- Scratch Pad full screen: focusing/tapping `#scratch-pad` adds `.scratch-full` to `#scratch-box` (`enterScratchFull`); ⤡ Done, Esc (when no popup is open) or applying pairs calls `exitScratchFull`. Popups sit above it (z-index 9999 vs 9000).
- Scratch Pad ✕ Clear (request rad171g) refills the pad with the target day's available riders, one `Name - ` per line (asks first if there were notes). Name-only lines are pre-skipped in review until a driver is typed after the dash.
- Repeating routes to cover: `state.coverRecurring` = `{ c<time>: { route, note?, dow, every: 1|2, anchor: Monday } }`. `getCoverRoutes(iso)` = one-time (`getOneTimeCover`) plus repeating ones that land on that date, deduped by route.
- Temporary riders (request rakgy94): `state.riderTemp` = `{ t<time>: { id, from, to } }` (YYYY-MM-DD, inclusive). `getRidersForDow(dow, date)` adds anyone whose range covers the date; edited in the ⏳ section of the Available riders screen.
