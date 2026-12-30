// Partner Texter smoke test — run before every push:
//   node tests/smoke.js            (from the repo root)
// Loads index.html in headless Chromium with Firebase blocked, injects sample
// data, and exercises the main screens. Exits non-zero on any failure.
const path = require('path');
const { chromium } = require('playwright');

const FILE = 'file://' + path.resolve(__dirname, '..', 'index.html');
const failures = [];
const check = (ok, msg) => { if (!ok) failures.push(msg); console.log((ok ? '  ✓ ' : '  ✗ ') + msg); };

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  // Firebase can't be reached from the test box; block it so nothing hangs.
  await page.route(/firebaseio\.com|googleapis\.com|gstatic\.com/, r => r.abort());
  await page.goto(FILE);
  await page.waitForFunction(() => typeof migrateState === 'function');

  console.log('Build and changelog');
  const meta = await page.evaluate(() => ({ build: BUILD, top: CHANGELOG[0] && CHANGELOG[0].build, items: CHANGELOG[0] && CHANGELOG[0].items.length }));
  check(meta.build === meta.top, `CHANGELOG[0].build (${meta.top}) matches BUILD (${meta.build})`);
  check(meta.items > 0, 'top changelog entry has at least one item');

  console.log('Work-day logic');
  const dates = await page.evaluate(() => {
    const t = (s) => toISODate(getTargetWorkDate(new Date(s)));
    const n = (s) => toISODate(getNextWorkDate(new Date(s)));
    const w = (s) => toISODate(getCurrentWeekMonday(new Date(s)));
    return {
      thu2pm: t('2026-12-03T14:00:00'), fri6am: t('2026-12-04T06:30:00'), fri8am: t('2026-12-04T08:00:00'),
      sat: t('2026-12-05T10:00:00'), sun5am: t('2026-12-06T05:00:00'), mon4am: t('2026-12-07T04:00:00'),
      nextFromFri: n('2026-12-04T15:00:00'), nextFromThu: n('2026-12-03T15:00:00'),
      weekFri8am: w('2026-12-04T08:00:00'), weekFri6am: w('2026-12-04T06:00:00'),
      label: getTargetRouteDay(new Date('2026-12-04T08:00:00')),
    };
  });
  check(dates.thu2pm === '2026-12-04', 'Thursday 2 PM → Friday');
  check(dates.fri6am === '2026-12-04', 'Friday 6:30 AM → Friday (today)');
  check(dates.fri8am === '2026-12-07', 'Friday 8 AM → Monday');
  check(dates.sat === '2026-12-07', 'Saturday → Monday');
  check(dates.sun5am === '2026-12-07', 'Sunday 5 AM → Monday');
  check(dates.mon4am === '2026-12-07', 'Monday 4 AM → Monday (today)');
  check(dates.nextFromFri === '2026-12-07', 'Next work day after Friday is Monday');
  check(dates.nextFromThu === '2026-12-04', 'Next work day after Thursday is Friday');
  check(dates.weekFri8am === '2026-12-07', 'Friday 8 AM uses next week for biweekly routes');
  check(dates.weekFri6am === '2026-11-30', 'Friday 6 AM uses this week for biweekly routes');
  check(dates.label.label === 'Monday' && dates.label.when === 'next work day', 'Friday 8 AM label reads "Monday\'s (next work day)"');

  console.log('Screens with sample data');
  await page.evaluate(() => {
    localStorage.removeItem(WHATS_NEW_KEY);
    const s = JSON.parse(JSON.stringify(BAKED_IN.state));
    s.people = [
      { id: 1, name: 'Alice Test', phone: '+12185550001', route: '' },
      { id: 2, name: 'Bob Test', phone: '+12185550002', route: '' },
      { id: 3, name: 'Cara Test', phone: '+12185550003', route: '' },
    ];
    s.pairs = { 1: 2, 2: 1 };
    state = migrateState(s);
    nextId = 10;
    document.getElementById('loading-overlay').classList.add('hidden');
    renderAll();
  });
  for (const tab of ['people', 'pairs', 'template', 'send', 'broadcast', 'history', 'settings']) {
    await page.evaluate(t => switchTab(t, document.querySelector(`.tab-btn[onclick*="'${t}'"]`)), tab);
    const visible = await page.isVisible('#tab-' + tab);
    check(visible, `tab "${tab}" opens`);
  }

  await page.evaluate(() => switchTab('pairs', document.querySelector('.tab-btn[onclick*="pairs"]')));
  check(await page.locator('.pair-card').count() === 3, 'Pairs tab shows a card per person');
  await page.evaluate(() => openPartnerPicker(3));
  const pickerHeader = await page.textContent('#partner-picker-modal');
  check(pickerHeader.includes('Cara Test'), 'partner picker shows the person\'s name in its header');
  // Tap real buttons in the list, the way a dispatcher does.
  await page.click('#partner-picker-modal button[data-pick-value="1"]');
  check(await page.evaluate(() => state.pairs[3] === 1 && state.pairs[1] === 3), 'tapping a name in the list pairs them');
  check(!(await page.isVisible('#partner-picker-modal')), 'list closes after tapping a name');
  check(await page.evaluate(() => state.pairs[2] === undefined), 'the person\'s old partner is left unpaired');
  await page.evaluate(() => openPartnerPicker(3));
  await page.click('#partner-picker-modal button[data-pick-value="' + await page.evaluate(() => ALONE) + '"]');
  check(await page.evaluate(() => state.pairs[3] === ALONE), 'tapping Alone sets them alone');
  await page.evaluate(() => openPartnerPicker(3));
  await page.click('#partner-picker-modal button[data-pick-value=""]');
  check(await page.evaluate(() => !state.pairs[3]), 'tapping unpaired clears the pair');
  await page.evaluate(() => { state.pairs = { 1: 2, 2: 1 }; renderPairs(); });
  await page.click('.pair-card button[onclick^="openPartnerPicker(3)"]');
  check(await page.isVisible('#partner-picker-modal'), 'tapping the partner button on a card opens the list');
  await page.click('#partner-picker-modal button[data-pick-value="2"]');
  check(await page.evaluate(() => state.pairs[3] === 2 && state.pairs[2] === 3 && !state.pairs[1]), 'picking someone already paired moves them and frees their old partner');

  console.log('Reset pairings and the change log');
  const resetCase = async (log, answers) => page.evaluate(({ log, answers }) => {
    state.pairs = { 1: 2, 2: 1 }; state.changeLog = log; renderPairs();
    const asked = []; const realConfirm = window.confirm;
    window.confirm = (msg) => { asked.push(msg); return answers.shift(); };
    resetPairings();
    window.confirm = realConfirm;
    return { asked: asked.length, pairsLeft: Object.keys(state.pairs).length, log: state.changeLog,
             box: document.getElementById('change-log').value };
  }, { log, answers });
  let r = await resetCase('7:15 AM — Shawn called in', [true, true]);
  check(r.asked === 2 && r.pairsLeft === 0 && r.log === '' && r.box === '', 'reset with notes: OK on the second question clears pairs and the change log');
  r = await resetCase('7:15 AM — Shawn called in', [true, false]);
  check(r.asked === 2 && r.pairsLeft === 0 && r.log === '7:15 AM — Shawn called in', 'reset with notes: Cancel on the second question keeps the change log');
  r = await resetCase('   ', [true]);
  check(r.asked === 1 && r.pairsLeft === 0, 'reset with an empty change log asks only once');
  r = await resetCase('notes', [false]);
  check(r.asked === 1 && r.pairsLeft === 2 && r.log === 'notes', 'cancelling the reset changes nothing');

  console.log('Change log date headings');
  const H = await page.evaluate(() => getChangeLogHeading());
  check(await page.evaluate(() => getChangeLogHeading(new Date('2026-12-29T18:00:00-06:00'))) === '── Tue, Dec 29 ──', 'heading reads like "── Tue, Dec 29 ──"');
  check(await page.evaluate(() => getChangeLogHeading(new Date('2026-12-30T03:30:00Z'))) === '── Tue, Dec 29 ──', 'heading uses Central time (9:30 PM Tuesday is still Tuesday)');
  const setLog = (text) => page.evaluate((text) => {
    state.changeLog = text; const ta = document.getElementById('change-log');
    ta.value = text; ta.focus(); ta.setSelectionRange(text.length, text.length); changeLogPrev = text;
  }, text);
  const logValue = () => page.evaluate(() => document.getElementById('change-log').value);

  await setLog('');
  await page.keyboard.type('Shawn called in');
  check(await logValue() === H + '\nShawn called in', 'typing the first note of the day adds the date above it');
  await page.keyboard.press('Enter'); await page.keyboard.type('Travis covered');
  check(await logValue() === H + '\nShawn called in\nTravis covered', 'a second note the same day does not add another date');
  check(await page.evaluate(() => state.changeLog) === H + '\nShawn called in\nTravis covered', 'the change log with its date is saved');

  await setLog('4:30 PM — old note');
  await page.keyboard.press('Enter'); await page.keyboard.type('new note');
  check(await logValue() === '4:30 PM — old note\n' + H + '\nnew note', 'new note below an older one: date goes between them, old note untouched');

  await setLog('4:30 PM — old note');
  await page.keyboard.type(' (fixed)');
  check(await logValue() === '4:30 PM — old note (fixed)', 'adding words to the end of an older note does not add a date');

  await setLog('── Mon, Dec 28 ──\nold');
  await page.evaluate(() => addChangeLogTimestamp());
  const ts1 = await logValue();
  check(ts1.startsWith('── Mon, Dec 28 ──\nold\n' + H + '\n') && / — $/.test(ts1), 'Timestamp on a new day adds the date above the time');
  await page.keyboard.type('note'); await page.evaluate(() => addChangeLogTimestamp());
  const ts2 = await logValue();
  check(ts2.split('\n').filter(l => l === H).length === 1, 'a second Timestamp the same day adds only the time');

  await setLog('7:00 AM — x');
  await page.keyboard.press('Backspace');
  check(await logValue() === '7:00 AM — ', 'deleting text never adds a date');
  await page.evaluate(() => { state.changeLog = ''; document.getElementById('change-log').value = ''; changeLogPrev = ''; });

  console.log('Scratch Pad');
  await page.evaluate(() => {
    const names = ['Travis Murphy','Jeff Nelson','Robert Smith','Dave Olson','Troy Hanson','Austin Berg','Blake Moen',
      'Lucy Field','Jason Lee','Joe Kantrud','James Jr Peterson','Ryan Kopp','Weston Hall','Tony Wick','Jake Sauer',
      'Shawn Lafountain','James Sr Peterson','Zed Extra'];
    state.people = names.map((n, i) => ({ id: 100 + i, name: n, phone: '+1218555' + String(1000 + i), route: '' }));
    state.pairs = { 116: 117, 117: 116 }; state.pairData = { 116: { truck: 'Old', route: 'Old', note: 'old' } };
    if (!state.routes.includes('Becker Rec N SL')) state.routes.push('Becker Rec N SL');
    renderPairs();
  });
  const casey = ['Travis  - jeff n','Robert -dave','Troy - austin','Blake - Becker N route - Lucy','Jason - joe k',
                 'Jim jr - ryan','Weston - Tony','Jake - Shawn','James Sr - Roll Off'].join('\n');
  await page.fill('#scratch-pad', casey);
  check(await page.evaluate(() => state.scratchPad.startsWith('Travis')), 'scratch pad text is saved as you type');
  const parsed = await page.evaluate(() => parseScratchPad(state.scratchPad).map(r => ({
    crew: r.crew.map(c => c.matches.map(id => state.people.find(p => p.id === id).name)),
    route: r.routes && r.routes.matches, notes: r.notes })));
  const names = parsed.map(r => r.crew.map(m => m.length === 1 ? m[0] : '?' + m.join('|')).join(' + '));
  check(names[0] === 'Travis Murphy + Jeff Nelson', 'matches "jeff n" to Jeff Nelson (' + names[0] + ')');
  check(names[1] === 'Robert Smith + Dave Olson', 'matches "Robert -dave" (' + names[1] + ')');
  check(names[3] === 'Blake Moen + Lucy Field' && JSON.stringify(parsed[3].route) === '["Becker Rec N SL"]', 'Blake + Lucy on route Becker Rec N SL');
  check(names[4] === 'Jason Lee + Joe Kantrud', 'matches "joe k" to Joe Kantrud');
  check(names[5] === 'James Jr Peterson + Ryan Kopp', '"Jim jr" is James Jr, not James Sr (' + names[5] + ')');
  check(names[6] === 'Weston Hall + Tony Wick', 'Weston + Tony');
  check(names[8] === 'James Sr Peterson' && parsed[8].notes[0] === 'Roll Off', 'James Sr alone with note "Roll Off"');
  check(await page.evaluate(() => matchCrew('Jim').length) === 2, 'plain "Jim" with two Jameses asks which one');
  const ro = await page.evaluate(() => ['James Sr - RO', 'James Sr - ro', 'James Sr - roll-off'].map(l => {
    const r = parseScratchLine(l); return r.crew.length + ':' + r.notes.join('|'); }));
  check(ro.every(x => x === '1:Roll Off'), '"RO", "ro" and "roll-off" all mean Roll Off (' + ro.join(', ') + ')');

  await page.click('button[onclick="openScratchReview()"]');
  check(await page.isVisible('#scratch-modal'), 'Convert to Pairs opens the review window');
  const summary = await page.textContent('#scratch-summary');
  check(/8 pairs/.test(summary) && /1 alone/.test(summary) && /Zed Extra/.test(summary), 'review shows 8 pairs, 1 alone, and who will be unpaired');
  check(await page.evaluate(() => !state.pairs[100]), 'nothing changes before Apply');
  await page.click('#scratch-apply');
  const after = await page.evaluate(() => ({
    travis: state.pairs[100], jeff: state.pairs[101], jamesSr: state.pairs[116], zed: state.pairs[117],
    blakeRoute: state.pairData[106] && state.pairData[106].route, lucyRoute: state.pairData[107] && state.pairData[107].route,
    srNote: state.pairData[116] && state.pairData[116].note, zedData: state.pairData[117], cards: document.querySelectorAll('.pair-card').length,
  }));
  check(after.travis === 101 && after.jeff === 100, 'Apply pairs Travis with Jeff');
  check(after.blakeRoute === 'Becker Rec N SL' && after.lucyRoute === 'Becker Rec N SL', 'Apply puts Blake and Lucy on Becker Rec N SL');
  check(after.jamesSr === (await page.evaluate(() => ALONE)) && after.srNote === 'Roll Off', 'Apply sets James Sr alone with note Roll Off');
  check(!after.zed && !after.zedData, 'Apply leaves people not in the notes unpaired with no old route or note');
  check(!(await page.isVisible('#scratch-modal')), 'review window closes after Apply');

  await page.fill('#scratch-pad', 'Travis - Jeff\nJeff - Robert');
  await page.click('button[onclick="openScratchReview()"]');
  check(await page.isDisabled('#scratch-apply') && /line 1 and line 2/.test(await page.textContent('#scratch-summary')), 'someone on two lines blocks Apply with a clear message');
  await page.evaluate(() => closeScratchReview());
  await page.fill('#scratch-pad', 'Wednesday 12-30-26 plan\nTravis - Jeff');
  await page.click('button[onclick="openScratchReview()"]');
  check(await page.isChecked('#scratch-modal .scratch-row[data-row="0"] [data-f="skip"]'), 'a heading line with no crew names is skipped');
  await page.evaluate(() => closeScratchReview());

  console.log('Remembered matches');
  const row0 = '#scratch-modal .scratch-row[data-row="0"]';
  await page.evaluate(() => { state.scratchAliases = {}; });
  await page.fill('#scratch-pad', 'Jim - Ryan');
  await page.click('button[onclick="openScratchReview()"]');
  check(!(await page.isVisible(row0 + ' .scratch-remember[data-for="a"]')), 'no Remember box before you answer');
  await page.selectOption(row0 + ' [data-f="a"]', '110');
  const remLbl = row0 + ' .scratch-remember[data-for="a"]';
  check(await page.isVisible(remLbl) && /Remember "Jim" = James Jr Peterson/.test(await page.textContent(remLbl)), 'answering "which Jim" offers to remember it');
  check(await page.isChecked(remLbl + ' input'), 'Remember is ticked by default');
  await page.click('#scratch-apply');
  check(await page.evaluate(() => JSON.stringify(state.scratchAliases.jim)) === '{"kind":"crew","value":110}', 'Apply saves "jim" = James Jr');
  check(/Remembered 1 match/.test(await page.textContent('#scratch-status')), 'status says the match was remembered');
  const again = await page.evaluate(() => { const r = parseScratchLine('Jim - Ryan'); return { m: r.crew[0].matches, rem: !!r.crew[0].remembered }; });
  check(JSON.stringify(again.m) === '[110]' && again.rem, 'next time "Jim" goes straight to James Jr');
  await page.click('button[onclick="openScratchReview()"]');
  check(/Remembered: "Jim"/.test(await page.textContent(row0)), 'review window shows it used a remembered match');
  await page.evaluate(() => closeScratchReview());

  await page.fill('#scratch-pad', 'Jake - Shawn');
  await page.click('button[onclick="openScratchReview()"]');
  await page.selectOption(row0 + ' [data-f="b"]', '117');
  check(await page.isVisible(row0 + ' .scratch-remember[data-for="b"]'), 'correcting a match also offers Remember');
  await page.uncheck(row0 + ' .scratch-remember[data-for="b"] input');
  await page.click('#scratch-apply');
  check(await page.evaluate(() => !state.scratchAliases.shawn && state.pairs[114] === 117), 'unticking Remember applies the fix once without remembering it');

  await page.click('button[onclick="openScratchMatching()"]');
  check(await page.isVisible('#scratch-matching-modal') && /jim/.test(await page.textContent('#scratch-matching-modal')), 'Matching screen lists remembered matches');
  await page.fill('#alias-text', 'BN');
  await page.selectOption('#alias-kind', 'route');
  await page.selectOption('#alias-target', 'Becker Rec N SL');
  await page.click('#scratch-matching-modal button[onclick="addScratchAlias()"]');
  check(await page.evaluate(() => JSON.stringify(state.scratchAliases.bn)) === '{"kind":"route","value":"Becker Rec N SL"}', 'adding "BN" = Becker Rec N SL on the Matching screen saves it');
  const bn = await page.evaluate(() => { const r = parseScratchLine('Blake - BN - Lucy'); return { route: r.routes && r.routes.matches, crew: r.crew.length }; });
  check(JSON.stringify(bn.route) === '["Becker Rec N SL"]' && bn.crew === 2, '"Blake - BN - Lucy" now reads BN as the route');
  await page.evaluate(() => { window._c = window.confirm; window.confirm = () => true; });
  await page.click('#scratch-matching-modal button[data-key="bn"]');
  await page.evaluate(() => { window.confirm = window._c; });
  check(await page.evaluate(() => !state.scratchAliases.bn), 'removing a match on the Matching screen forgets it');
  check(/\(1\)/.test(await page.textContent('#scratch-alias-count')), 'Matching button shows how many are remembered');
  await page.evaluate(() => closeScratchMatching());
  const stale = await page.evaluate(() => { state.scratchAliases.ghost = { kind: 'crew', value: 99999 }; const r = parseScratchLine('ghost'); return r.crew.length; });
  check(stale === 0, 'a remembered match to someone no longer on the crew is ignored');
  await page.evaluate(() => { delete state.scratchAliases.ghost; });

  console.log('Riders and routes to cover');
  const tgt = await page.evaluate(() => { const t = getTargetRouteDay(); return { dow: t.dow, iso: toISODate(t.date), label: t.label }; });
  await page.evaluate(() => { state.riderDays = {}; state.coverRoutes = {}; renderScratchPlan(); });
  check(/None set for/.test(await page.textContent('#plan-riders')), 'riders line says none set at first');
  await page.click('#scratch-plan button[onclick^="openRiderDays"]');
  check(await page.isVisible('#rider-days-modal'), 'Edit opens the weekly riders screen');
  check(await page.evaluate(d => document.querySelector(`#rider-days-modal button[data-dow="${d}"]`).style.fontWeight === '700', tgt.dow), 'it opens on the day being paired');
  await page.check('#rider-days-modal .rider-cb[value="103"]');
  await page.check('#rider-days-modal .rider-cb[value="117"]');
  const key = await page.evaluate(d => RIDER_DAY_KEYS[d], tgt.dow);
  check(await page.evaluate(k => JSON.stringify(state.riderDays[k].slice().sort()), key) === '[103,117]', 'ticking crew saves them for that weekday');
  const otherDow = tgt.dow === 1 ? 2 : 1;
  await page.click(`#rider-days-modal button[data-dow="${otherDow}"]`);
  check(await page.evaluate(() => document.querySelectorAll('#rider-days-modal .rider-cb:checked').length) === 0, 'other days are separate');
  await page.evaluate(() => { window._c = window.confirm; window.confirm = () => true; });
  await page.click(`#rider-days-modal button[data-dow="${tgt.dow}"]`);
  await page.click('#rider-days-modal button[onclick^="copyRiderDay"]');
  check(await page.evaluate(() => [1,2,3,4,5].every(d => (state.riderDays[RIDER_DAY_KEYS[d]] || []).length === 2)), 'copy to all days fills every weekday');
  await page.evaluate(() => { window.confirm = window._c; });
  await page.click('#rider-days-modal button[onclick^="closePlanModal"]');
  const ridersTxt = await page.textContent('#plan-riders');
  check(/Dave Olson/.test(ridersTxt) && /Zed Extra/.test(ridersTxt), 'Scratch Pad lists the available riders');
  check(await page.evaluate(() => { const next = new Date(getTargetRouteDay().date); next.setDate(next.getDate() + 7); return getRidersForDow(next.getDay()).length === 2; }), 'the list repeats the next week');

  await page.click('#scratch-plan button[onclick^="openCoverRoutes"]');
  check(await page.inputValue('#cover-date') === tgt.iso, 'routes-to-cover opens on the day being paired');
  await page.selectOption('#cover-route', 'Becker Rec N SL');
  await page.fill('#cover-note', 'Jake on vacation');
  await page.click('#cover-routes-modal button[onclick^="addCoverRoute"]');
  check(await page.evaluate(i => JSON.stringify(state.coverRoutes[i]), tgt.iso) === '[{"route":"Becker Rec N SL","note":"Jake on vacation"}]', 'adding a route to cover saves it with its note');
  await page.fill('#cover-date', '2027-01-15');
  await page.dispatchEvent('#cover-date', 'change');
  check(/No routes to cover/.test(await page.textContent('#cover-routes-modal')), 'another date has its own list');
  await page.click('#cover-routes-modal button[onclick^="closePlanModal"]');
  check(/Becker Rec N SL — Jake on vacation/.test(await page.textContent('#plan-cover')), 'Scratch Pad lists the routes to cover');

  await page.fill('#scratch-pad', 'Travis - Jeff');
  await page.click('button[onclick="openScratchReview()"]');
  const sumTxt = await page.textContent('#scratch-summary');
  check(/riders not in your notes: Dave Olson, Zed Extra/.test(sumTxt), 'review points out available riders left out of the notes');
  check(/Routes to cover with no one on them: Becker Rec N SL/.test(sumTxt), 'review points out uncovered routes');
  await page.evaluate(() => closeScratchReview());
  await page.evaluate(() => { state.pairs = { 103: 117 }; state.pairData = { 103: { route: 'Becker Rec N SL' } }; renderScratchPlan(); });
  check((await page.$$eval('#plan-riders span', els => els.filter(e => e.textContent.startsWith('✓')).length)) === 2, 'riders already on a card get a check mark');
  check((await page.textContent('#plan-cover')).startsWith('✓'), 'a covered route gets a check mark');
  await page.evaluate(() => { window._c = window.confirm; window.confirm = () => true; });
  await page.evaluate(i => openCoverRoutes(i), tgt.iso);
  await page.click('#cover-routes-modal button[onclick^="removeCoverRoute"]');
  await page.evaluate(() => { window.confirm = window._c; });
  check(await page.evaluate(i => !state.coverRoutes[i], tgt.iso), 'removing a route to cover works');
  await page.evaluate(() => { closePlanModal('cover-routes-modal'); state.pairs = {}; state.pairData = {}; state.riderDays = {}; renderScratchPlan(); });

  console.log('Weekday rider priority (raceoo4)');
  const mig = await page.evaluate(() => {
    const m = migrateState({ _v: 7, people: [], routes: [], trucks: [], pairs: {}, riderPriority: { winter: [104, 100], summer: [106] }, seasonStarts: { winter: '12-01' } });
    return { p: JSON.stringify(m.riderPriority), s: 'seasonStarts' in m, v: m._v };
  });
  check(mig.p === '{"mon":[104,100],"tue":[104,100],"wed":[104,100],"thu":[104,100],"fri":[104,100]}' && !mig.s && mig.v >= 8, 'seasons become weekday lists copied from Winter; season lists and dates removed');
  const tdow = await page.evaluate(() => { state.riderPriority = {}; renderScratchPlan(); return getTargetRouteDay().dow; });
  await page.click('#scratch-plan button[onclick^="openRiderPriority"]');
  check(await page.evaluate(d => document.querySelector(`#rider-priority-modal button[data-dow="${d}"]`).style.fontWeight === '700', tdow), 'priority screen opens on the day being paired');
  for (const id of ['100', '106', '104']) { await page.selectOption('#prio-add', id); await page.click('#rider-priority-modal button[onclick^="addPriority"]'); }
  const pkey = await page.evaluate(d => RIDER_DAY_KEYS[d], tdow);
  check(await page.evaluate(k => JSON.stringify(state.riderPriority[k]), pkey) === '[100,106,104]', 'drivers are added in order for that weekday');
  await page.click('#rider-priority-modal .prio-row[data-id="104"] button[title="Move up"]');
  check(await page.evaluate(k => JSON.stringify(state.riderPriority[k]), pkey) === '[100,104,106]', 'moving a driver up changes the order');
  const odow = tdow === 1 ? 2 : 1;
  await page.click(`#rider-priority-modal button[data-dow="${odow}"]`);
  check(await page.evaluate(() => document.querySelectorAll('#rider-priority-modal .prio-row').length) === 0, 'each weekday has its own list');
  check(!(await page.$('#season-month')), 'no season dates anymore');
  await page.click('#rider-priority-modal button[onclick^="closePlanModal"]');
  const prTxt = await page.textContent('#plan-priority');
  check(/1\. Travis Murphy/.test(prTxt) && /2\. Troy Hanson/.test(prTxt) && /3\. Blake Moen/.test(prTxt), 'Scratch Pad shows the ranked list for the day');
  await page.evaluate(() => { state.pairs = { 100: 101, 104: ALONE }; renderScratchPlan(); });
  const prChips = await page.$$eval('#plan-priority span', els => els.map(e => e.textContent));
  check(prChips[0].startsWith('✓') && !prChips[1].startsWith('✓'), 'drivers with a rider get a check; riding alone does not count');
  await page.fill('#scratch-pad', 'Travis - Jeff\nTroy alone');
  await page.click('button[onclick="openScratchReview()"]');
  check(/Priority drivers without a rider: 2\. Troy Hanson, 3\. Blake Moen/.test(await page.textContent('#scratch-summary')), 'review warns about priority drivers left without a rider');
  await page.evaluate(() => closeScratchReview());

  console.log('Name-only lines skipped (raceoo4)');
  await page.fill('#scratch-pad', 'Travis - Jeff\nBlake\nJames Sr - Roll Off\nTroy alone');
  await page.click('button[onclick="openScratchReview()"]');
  const skips = await page.$$eval('#scratch-modal .scratch-row [data-f="skip"]', els => els.map(e => e.checked));
  check(JSON.stringify(skips) === '[false,true,false,false]', 'a line with only a name comes up Skipped; Roll Off and "alone" lines do not');
  check(/Only a name on this line/.test(await page.textContent('#scratch-modal .scratch-row[data-row="1"]')), 'the skipped line says why');
  await page.evaluate(() => { closeScratchReview(); state.pairs = {}; state.riderPriority = {}; renderScratchPlan(); });

  console.log('Every-other-week riders (raceoo4)');
  const tinfo = await page.evaluate(() => { state.riderDays = {}; state.riderBiweekly = {}; const t = getTargetRouteDay(); return { dow: t.dow, mon: toISODate(mondayOf(t.date)) }; });
  await page.evaluate(d => openRiderDays(d), tinfo.dow);
  await page.check('#rider-days-modal .rider-cb[value="106"]');
  await page.check('#rider-days-modal .rider-cb[value="103"]');
  await page.selectOption('#rider-days-modal .rider-freq[data-id="106"] .rider-every', '2');
  const rkey = await page.evaluate(d => RIDER_DAY_KEYS[d], tinfo.dow);
  check(await page.evaluate(k => state.riderBiweekly[k].p106, rkey) === tinfo.mon, 'every other week starts from this week\'s Monday');
  check(/✓ rides/.test(await page.textContent('#rider-days-modal .rider-freq[data-id="106"]')), 'shows whether they ride the week being paired');
  const nextMon = await page.evaluate(m => { const d = parseLocalDate(m); d.setDate(d.getDate() + 9); return toISODate(d); }, tinfo.mon);
  await page.fill('#rider-days-modal .rider-freq[data-id="106"] .rider-anchor', nextMon);
  await page.dispatchEvent('#rider-days-modal .rider-freq[data-id="106"] .rider-anchor', 'change');
  const expMon = await page.evaluate(m => { const d = parseLocalDate(m); d.setDate(d.getDate() + 7); return toISODate(d); }, tinfo.mon);
  check(await page.evaluate(k => state.riderBiweekly[k].p106, rkey) === expMon, 'a picked date is moved to that week\'s Monday');
  check(/✗ off/.test(await page.textContent('#rider-days-modal .rider-freq[data-id="106"]')), 'now shows as an off week');
  await page.click('#rider-days-modal button[onclick^="closePlanModal"]');
  let rt = await page.textContent('#plan-riders');
  check(/Dave Olson/.test(rt) && !/Blake Moen/.test(rt), 'off-week rider is left out of the day\'s list');
  const parity = await page.evaluate(d => { const t = new Date(getTargetRouteDay().date); const w = [0,7,14,21].map(n => { const x = new Date(t); x.setDate(x.getDate() + n); return getRidersForDow(d, x).some(p => p.id === 106); }); return JSON.stringify(w); }, tinfo.dow);
  check(parity === '[false,true,false,true]', 'every-other-week rider alternates weeks');
  await page.evaluate(d => openRiderDays(d), tinfo.dow);
  await page.selectOption('#rider-days-modal .rider-freq[data-id="106"] .rider-every', '1');
  check(await page.evaluate(k => !state.riderBiweekly[k].p106, rkey), 'switching back to every week clears the Monday');
  await page.selectOption('#rider-days-modal .rider-freq[data-id="106"] .rider-every', '2');
  await page.uncheck('#rider-days-modal .rider-cb[value="106"]');
  check(await page.evaluate(k => !state.riderBiweekly[k].p106, rkey), 'unticking a rider clears their every-other setting');
  await page.evaluate(() => { closePlanModal('rider-days-modal'); state.riderDays = {}; state.riderBiweekly = {}; renderScratchPlan(); });

  console.log('Scratch Pad full screen');
  await page.evaluate(() => exitScratchFull());
  check(!(await page.isVisible('.scratch-exit-full')), 'Done button hidden in normal view');
  await page.click('#scratch-pad');
  const full = await page.evaluate(() => { const b = document.getElementById('scratch-box').getBoundingClientRect(); return b.width >= window.innerWidth - 2 && b.height >= window.innerHeight - 2; });
  check(full, 'tapping the Scratch Pad opens it full screen');
  check(await page.isVisible('.scratch-exit-full'), 'Done button shows in full screen');
  await page.click('.scratch-exit-full');
  check(await page.evaluate(() => !document.getElementById('scratch-box').classList.contains('scratch-full')), 'Done goes back to normal');
  await page.click('#scratch-pad');
  await page.keyboard.press('Escape');
  check(await page.evaluate(() => !document.getElementById('scratch-box').classList.contains('scratch-full')), 'Esc goes back to normal');
  await page.click('#scratch-pad');
  await page.fill('#scratch-pad', 'Travis - Jeff');
  await page.click('button[onclick="openScratchReview()"]');
  check(await page.isVisible('#scratch-apply'), 'review window opens on top of full screen');
  await page.click('#scratch-apply');
  check(await page.evaluate(() => !document.getElementById('scratch-box').classList.contains('scratch-full')), 'applying pairs closes full screen');
  await page.evaluate(() => { state.pairs = {}; state.pairData = {}; });

  console.log('One-time clear of Change Log and Scratch Pad');
  const cl = await page.evaluate(() => {
    const old = migrateState({ _v: 6, people: [], routes: [], trucks: [], pairs: {}, changeLog: 'old note', scratchPad: 'Travis - Jeff' });
    const keep = migrateState({ ...JSON.parse(JSON.stringify(state)), _v: 7, changeLog: 'new note', scratchPad: 'Blake - Lucy' });
    return { a: old.changeLog, b: old.scratchPad, v: old._v, c: keep.changeLog, d: keep.scratchPad };
  });
  check(cl.a === '' && cl.b === '' && cl.v >= 7, 'older saved data gets both boxes emptied once');
  check(cl.c === 'new note' && cl.d === 'Blake - Lucy', 'notes written after the clear are kept');
  check(await page.evaluate(() => !document.getElementById('scratch-pad').placeholder && !document.getElementById('change-log').placeholder), 'no example text in either box');

  console.log('Blake Rasmussen every other Monday');
  const br = await page.evaluate(() => {
    const m = migrateState({ _v: 8, people: [{ id: 42, name: 'Blake Rasmussen' }, { id: 43, name: 'Blake Moen' }], routes: [], trucks: [], pairs: {}, riderDays: { mon: [43] } });
    const keep = state; state = m;
    const on = ['2027-01-04', '2027-01-11', '2027-01-18'].map(d => getRidersForDow(1, parseLocalDate(d)).some(p => p.id === 42));
    state = keep;
    return { days: JSON.stringify(m.riderDays.mon), anchor: m.riderBiweekly.mon.p42, on: JSON.stringify(on) };
  });
  check(br.days === '[43,42]' && br.anchor === '2027-01-04', 'Blake Rasmussen added to Mondays, every other week from Jan 4');
  check(br.on === '[true,false,true]', 'he shows Jan 4 and Jan 18, not Jan 11');

  console.log('Clear starts with available riders (rad171g)');
  const cr = await page.evaluate(() => { const t = getTargetRouteDay(); state.riderDays = { [RIDER_DAY_KEYS[t.dow]]: [103, 107] }; state.riderBiweekly = {}; return t.label; });
  await page.fill('#scratch-pad', 'old notes');
  await page.evaluate(() => onScratchInput());
  await page.evaluate(() => { state.scratchPad = 'old notes'; window._c = window.confirm; window._msg = ''; window.confirm = (m) => { window._msg = m; return true; }; });
  await page.click('#scratch-box button[onclick="clearScratchPad()"]');
  const crRes = await page.evaluate(() => { window.confirm = window._c; return { pad: document.getElementById('scratch-pad').value, st: state.scratchPad, msg: window._msg }; });
  check(crRes.pad === 'Dave Olson - \nLucy Field - ' && crRes.st === crRes.pad, 'Clear fills the pad with the day\'s available riders, one per line');
  check(new RegExp(cr + "'s 2 available riders").test(crRes.msg), 'Clear asks first when there are notes to lose');
  await page.evaluate(() => { state.scratchPad = 'Dave Olson - Travis\nLucy Field - '; });
  const rows2 = await page.evaluate(() => parseScratchPad(state.scratchPad).map(r => r.crew.length));
  check(JSON.stringify(rows2) === '[2,1]', 'adding a driver after the dash pairs them');
  await page.evaluate(() => { state.riderDays = {}; state.scratchPad = ''; document.getElementById('scratch-pad').value = ''; exitScratchFull(); });

  console.log('Repeating routes to cover (rad171g)');
  const rinfo = await page.evaluate(() => { state.coverRoutes = {}; state.coverRecurring = {}; const t = getTargetRouteDay(); return { iso: toISODate(t.date), dow: t.dow }; });
  await page.evaluate(i => openCoverRoutes(i), rinfo.iso);
  await page.selectOption('#cover-route', 'Becker Rec N SL');
  await page.selectOption('#cover-repeat', '2');
  await page.click('#cover-routes-modal button[onclick^="addCoverRoute"]');
  const rec = await page.evaluate(() => ({ list: Object.values(state.coverRecurring), oneTime: Object.keys(state.coverRoutes).length }));
  check(rec.list.length === 1 && rec.list[0].every === 2 && rec.list[0].dow === rinfo.dow && !rec.oneTime, 'a route can be added as every other week');
  const weeks = await page.evaluate(i => [0, 7, 14, 21].map(n => { const d = isoToDate(i); d.setDate(d.getDate() + n); return getCoverRoutes(toISODate(d)).length; }).join(','), rinfo.iso);
  check(weeks === '1,0,1,0', 'every-other-week route shows on alternating weeks');
  check(/every other week/.test(await page.textContent('#cover-routes-modal .cover-row')) && await page.isVisible('#cover-rec-list'), 'repeating routes are marked and listed');
  await page.selectOption('#cover-route', 'Becker Rec N SL');
  await page.evaluate(() => { window._a = window.alert; window._am = ''; window.alert = m => { window._am = m; }; });
  await page.click('#cover-routes-modal button[onclick^="addCoverRoute"]');
  await page.evaluate(() => { window.alert = window._a; });
  check(await page.evaluate(() => /already on the list/.test(window._am)), 'the same route can\'t be added twice for a day');
  const r2 = await page.evaluate(() => (state.routes || []).find(r => r !== 'Becker Rec N SL'));
  await page.selectOption('#cover-route', r2);
  await page.selectOption('#cover-repeat', '1');
  await page.click('#cover-routes-modal button[onclick^="addCoverRoute"]');
  const weekly = await page.evaluate(([i, r]) => [0, 7, 14].map(n => { const d = isoToDate(i); d.setDate(d.getDate() + n); return getCoverRoutes(toISODate(d)).some(c => c.route === r); }).join(','), [rinfo.iso, r2]);
  check(weekly === 'true,true,true', 'weekly route shows every week');
  await page.evaluate(() => { closePlanModal('cover-routes-modal'); });
  check(/Becker Rec N SL/.test(await page.textContent('#plan-cover')), 'repeating routes show on the Scratch Pad');
  await page.evaluate(() => { window._c = window.confirm; window.confirm = () => true; });
  await page.evaluate(i => openCoverRoutes(i), rinfo.iso);
  await page.click('#cover-routes-modal .cover-row button[data-rec]');
  await page.evaluate(() => { window.confirm = window._c; });
  check(await page.evaluate(() => Object.keys(state.coverRecurring).length) === 1, '✕ stops a repeating route');
  await page.evaluate(() => { closePlanModal('cover-routes-modal'); state.coverRecurring = {}; state.coverRoutes = {}; renderScratchPlan(); });

  console.log('Temporary riders (rakgy94)');
  const tr = await page.evaluate(() => { state.riderDays = {}; state.riderBiweekly = {}; state.riderTemp = {}; const t = getTargetRouteDay(); return { dow: t.dow, iso: toISODate(t.date) }; });
  await page.evaluate(d => openRiderDays(d), tr.dow);
  check(await page.isVisible('#temp-riders'), 'Available riders screen has a Temporary riders spot');
  const tRange = await page.evaluate(i => { const a = isoToDate(i); a.setDate(a.getDate() - 2); const b = isoToDate(i); b.setDate(b.getDate() + 1); return { from: toISODate(a), to: toISODate(b) }; }, tr.iso);
  await page.selectOption('#temp-person', '110');
  await page.fill('#temp-from', tRange.from);
  await page.fill('#temp-to', tRange.to);
  await page.click('#temp-riders button[onclick^="addTempRider"]');
  check(await page.evaluate(() => { const v = Object.values(state.riderTemp); return v.length === 1 && v[0].id === 110; }), 'adding a temporary rider saves them with the dates');
  check(/James Jr Peterson/.test(await page.textContent('#temp-riders .temp-row')), 'the temporary rider is listed');
  const inRange = await page.evaluate(([d, i]) => getRidersForDow(d, isoToDate(i)).some(p => p.id === 110), [tr.dow, tr.iso]);
  const tAfter = await page.evaluate(([d, i]) => { const x = isoToDate(i); x.setDate(x.getDate() + 7); return getRidersForDow(d, x).some(p => p.id === 110); }, [tr.dow, tr.iso]);
  check(inRange && !tAfter, 'temporary rider is available inside the dates and not after');
  await page.evaluate(() => closePlanModal('rider-days-modal'));
  check(/James Jr Peterson \(temp thru/.test(await page.textContent('#plan-riders')), 'Scratch Pad shows them marked temporary');
  await page.evaluate(() => { state.scratchPad = ''; document.getElementById('scratch-pad').value = ''; });
  await page.click('#scratch-box button[onclick="clearScratchPad()"]');
  check(/James Jr Peterson - /.test(await page.inputValue('#scratch-pad')), 'Clear includes temporary riders');
  await page.evaluate(() => { exitScratchFull(); state.scratchPad = ''; });
  await page.evaluate(d => openRiderDays(d), tr.dow);
  await page.selectOption('#temp-person', '103');
  await page.fill('#temp-from', tRange.to);
  await page.fill('#temp-to', tRange.from);
  await page.evaluate(() => { window._a = window.alert; window._am = ''; window.alert = m => { window._am = m; }; });
  await page.click('#temp-riders button[onclick^="addTempRider"]');
  await page.evaluate(() => { window.alert = window._a; });
  check(await page.evaluate(() => /before the first day/.test(window._am) && Object.keys(state.riderTemp).length === 1), 'last day before first day is refused');
  await page.evaluate(() => { window._c = window.confirm; window.confirm = () => true; });
  await page.click('#temp-riders .temp-row button[data-key]');
  await page.evaluate(() => { window.confirm = window._c; });
  check(await page.evaluate(() => !Object.keys(state.riderTemp).length), 'removing a temporary rider works');
  await page.evaluate(() => { closePlanModal('rider-days-modal'); state.riderTemp = {}; renderScratchPlan(); });

  console.log('Change requests');
  await page.evaluate(() => toggleChangeRequests(true));
  check(await page.isVisible('#cr-body'), 'Request a change panel opens');
  const statusWaiting = await page.evaluate(() => {
    changeRequests = { rtest01: { id: 'rtest01', text: 'Test request', by: 'Test', at: Date.now(), build: BUILD } };
    renderChangeRequests();
    return getRequestStatus(changeRequests.rtest01).kind;
  });
  check(statusWaiting === 'waiting', 'new request shows as waiting');
  const mail = await page.evaluate(() => buildChangeRequestEmail(changeRequests.rtest01));
  check(mail.to === 'kelly@stevessanitation.com' && mail.subject.startsWith('Partner Texter request (rtest01)'), 'request email is addressed and tagged with its id');

  console.log("What's new popup");
  const range = await page.evaluate(() => {
    const builds = (list) => list.map(e => e.build);
    const oldest = CHANGELOG[CHANGELOG.length - 1].build;
    return {
      fromOldest: builds(getUnseenChangelog(oldest)),
      fromCurrent: builds(getUnseenChangelog(BUILD)),
      noRecordToday: builds(getUnseenChangelog(null, new Date(CHANGELOG[0].date + 'T12:00:00'))),
      noRecordLater: builds(getUnseenChangelog(null, new Date('2030-01-01T12:00:00'))),
      expectedFromOldest: builds(CHANGELOG.filter(e => isBuildNewer(e.build, oldest))),
      lastWeek: builds(CHANGELOG.filter(e => (new Date(CHANGELOG[0].date + 'T12:00:00') - parseLocalDate(e.date)) / 86400000 <= 7)),
      current: BUILD,
    };
  });
  check(JSON.stringify(range.fromOldest) === JSON.stringify(range.expectedFromOldest), 'popup lists every build since the one the device last ran');
  check(range.fromCurrent.length === 0, 'nothing listed when already on the current build');
  check(JSON.stringify(range.noRecordToday) === JSON.stringify(range.lastWeek), 'device with no record sees the last week of changes');
  check(range.noRecordLater.length === 1 && range.noRecordLater[0] === range.current, 'with nothing recent, device with no record still sees the current build');
  await page.evaluate(() => maybeShowWhatsNew());
  check(await page.isVisible('#whats-new-modal'), 'popup appears on first load of a build');
  const shownBuilds = await page.locator('#whats-new-modal code').allTextContents();
  const expectedShown = await page.evaluate(() => getUnseenChangelog(null).map(e => e.build));
  check(JSON.stringify(shownBuilds) === JSON.stringify(expectedShown), `popup shows the last week of builds (${shownBuilds.join(', ')})`);
  await page.evaluate(() => closeWhatsNew());
  await page.evaluate(() => maybeShowWhatsNew());
  check(!(await page.isVisible('#whats-new-modal')), 'popup does not reappear after it was closed');

  if (process.env.SCREENSHOT) await page.screenshot({ path: process.env.SCREENSHOT, fullPage: false });

  check(pageErrors.length === 0, 'no JavaScript errors' + (pageErrors.length ? ': ' + pageErrors.join(' | ') : ''));
  await browser.close();

  if (failures.length) { console.log(`\nFAILED: ${failures.length} check(s)`); process.exit(1); }
  console.log('\nAll checks passed');
})().catch(e => { console.error(e); process.exit(1); });
