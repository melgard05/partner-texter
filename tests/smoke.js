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
  check(shownBuilds.length >= 2, `popup shows today's earlier builds too (${shownBuilds.join(', ')})`);
  await page.evaluate(() => closeWhatsNew());
  await page.evaluate(() => maybeShowWhatsNew());
  check(!(await page.isVisible('#whats-new-modal')), 'popup does not reappear after it was closed');

  if (process.env.SCREENSHOT) await page.screenshot({ path: process.env.SCREENSHOT, fullPage: false });

  check(pageErrors.length === 0, 'no JavaScript errors' + (pageErrors.length ? ': ' + pageErrors.join(' | ') : ''));
  await browser.close();

  if (failures.length) { console.log(`\nFAILED: ${failures.length} check(s)`); process.exit(1); }
  console.log('\nAll checks passed');
})().catch(e => { console.error(e); process.exit(1); });
