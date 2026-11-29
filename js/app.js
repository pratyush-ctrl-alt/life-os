import { h, svgEl } from './util.js';
import * as store from './store.js';
import * as life from './life/store.js';
import { nav } from './components.js';
import { applyTheme, watchSystemTheme } from './theme.js';
// Food (the calorie tracker's screens, unchanged)
import { createTodayView } from './views/today.js';
import { createLogView } from './views/log.js';
import { createItemsView } from './views/items.js';
import { createTrendsView } from './views/trends.js';
import { createSettingsView } from './views/settings.js';
// Life OS
import { createHomeView } from './life/views/home.js';
import { createQuickLogView } from './life/views/quicklog.js';
import { createInsightsView } from './life/views/insights.js';
import { createSeasonView } from './life/views/season.js';
import { createLifeSettings } from './life/views/settings-life.js';
import { openCheckin } from './life/sheets.js';
import { checkinDue } from './life/engine.js';
import { istParts } from './life/dates.js';

// Tab bar: Home · Food · (+) Log · Trends · Season. Settings opens from Season.
const TABS = [
  ['home', 'Home', ['M4 11.5 12 4.5l8 7', 'M6 10v9.5h4.5V15h3v4.5H18V10']],
  ['food', 'Food', ['M7 3.5v7a2.5 2.5 0 0 0 5 0v-7', 'M9.5 3.5V21', 'M16.5 21V3.5c-2 1.2-3 3.4-3 6.5 0 2 1 3 3 3']],
  ['quick', 'Log', ['M12 5v14', 'M5 12h14']],
  ['insights', 'Trends', ['M4 18l5-6 4 3 7-9', 'M4 21h16']],
  ['season', 'Season', ['M5 5h14v15H5z', 'M5 9.5h14', 'M9 3v4', 'M15 3v4', 'M8.5 13.5h3', 'M8.5 16.5h6']],
];
// Which tab lights up for each screen, and the Food sub-navigation.
const GROUP = { home: 'home', quick: 'quick', insights: 'insights', season: 'season', settings: 'season', today: 'food', log: 'food', trends: 'food', items: 'food' };
const FOOD_TABS = [['today', 'Diary'], ['log', 'Add'], ['trends', 'Trends'], ['items', 'My Items']];

applyTheme();
watchSystemTheme();
// Load saved connection + caches first: views read the stores while they are being built.
store.init();
life.init();

const views = {
  home: createHomeView(),
  quick: createQuickLogView(),
  insights: createInsightsView(),
  season: createSeasonView(),
  today: createTodayView(),
  log: createLogView(),
  items: createItemsView(),
  trends: createTrendsView(),
  settings: createSettingsView(),
};
views.today.title = 'Diary';
views.trends.title = 'Food trends';

// Life OS cards sit in Settings right after the database connection (which collapses once connected).
const lifeSettings = createLifeSettings();
views.settings.el.insertBefore(lifeSettings.el, views.settings.el.children[2] ?? null);
const settingsUpdate = views.settings.update;
views.settings.update = () => { settingsUpdate?.(); lifeSettings.render(); };
const settingsShow = views.settings.onShow;
views.settings.onShow = () => { settingsShow?.(); lifeSettings.render(); };

const main = document.getElementById('main');
const tabbar = document.getElementById('tabbar');
const navbar = document.getElementById('navbar');
const navTitle = document.getElementById('nav-title');
const chip = document.getElementById('sync-chip');
const banner = document.getElementById('demo-banner');
const subnav = document.getElementById('subnav');

function icon(paths) {
  const svg = svgEl('svg', { viewBox: '0 0 24 24', class: 'tab-icon', 'aria-hidden': 'true' });
  for (const d of paths) svg.append(svgEl('path', { d }));
  return svg;
}

let current = 'home';
function go(tab, opts) {
  if (tab === 'food') tab = 'today';
  if (tab === 'checkin') { go('home'); const due = checkinDue(life.context(), istParts()); if (due) openCheckin(due.ws); return; }
  if (!views[tab]) return;
  current = tab;
  for (const [id, v] of Object.entries(views)) v.el.hidden = id !== tab;
  const group = GROUP[tab];
  tabbar.querySelectorAll('button').forEach((b) => b.setAttribute('aria-current', b.dataset.tab === group ? 'page' : 'false'));
  subnav.hidden = group !== 'food';
  subnav.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === tab)));
  navTitle.textContent = views[tab].title ?? '';
  views[tab].onShow?.(opts);
  window.scrollTo(0, 0);
  navbar.classList.remove('scrolled');
  try { history.replaceState(null, '', `#${tab}`); } catch { /* ignore */ }
}
nav.go = go;

const WORST = ['problem', 'offline', 'syncing', 'waiting', 'saved'];
function renderChrome() {
  const a = store.syncStatus();
  const b = life.syncStatus();
  const st = a.kind === 'demo' ? a : WORST.indexOf(b.kind) < WORST.indexOf(a.kind) ? b : a;
  chip.textContent = st.text;
  chip.dataset.kind = st.kind;
  banner.hidden = st.kind !== 'demo';
}

function renderAll() {
  renderChrome();
  for (const v of Object.values(views)) v.update?.();
}
function renderLife() {
  renderChrome();
  for (const id of ['home', 'quick', 'insights', 'season']) if (id === current || !views[id].el.hidden) views[id].update?.();
  if (current === 'settings') lifeSettings.render();
}

// ---- boot --------------------------------------------------------------------------
TABS.forEach(([id, label, paths]) => tabbar.append(id === 'quick'
  ? h('button', { type: 'button', class: 'tab tab-add', dataset: { tab: id }, 'aria-label': 'Log', onclick: () => go(id) }, h('span', { class: 'add-disc' }, icon(paths)))
  : h('button', { type: 'button', class: 'tab', dataset: { tab: id }, onclick: () => go(id) }, h('span', { class: 'tab-dot' }), icon(paths), h('span', {}, label))));
subnav.append(h('div', { class: 'seg subnav-seg', role: 'tablist', 'aria-label': 'Food' }, FOOD_TABS.map(([id, label]) => h('button', { type: 'button', class: 'seg-btn', dataset: { v: id }, onclick: () => go(id) }, label))));
Object.values(views).forEach((v) => { v.el.hidden = true; main.append(v.el); });

store.subscribe((kind) => { if (kind === 'sync') { renderChrome(); views.settings.renderSync(); } else renderAll(); });
life.subscribe((kind) => { if (kind === 'sync') renderChrome(); else renderLife(); });
chip.addEventListener('click', () => { if (!store.isDemo()) { store.sync(); life.sync(); } else go('settings'); });
banner.querySelector('button').addEventListener('click', () => go('settings'));

// The large title collapses into the bar once you scroll, like iOS.
window.addEventListener('scroll', () => navbar.classList.toggle('scrolled', window.scrollY > 44), { passive: true });

// Retry triggers: open, focus / visible, back online, and a timer while something is waiting.
const retry = () => { if (!document.hidden) { store.sync(); life.sync(); } };
document.addEventListener('visibilitychange', () => { if (!document.hidden) { renderAll(); retry(); } });
window.addEventListener('focus', retry);
window.addEventListener('online', retry);
setInterval(() => {
  if (store.isDemo()) return;
  if (store.syncStatus().pending) store.sync();
  if (life.syncStatus().pending) life.flush();
}, 30000);

// Notification taps open the matching screen.
window.addEventListener('hashchange', () => { const t = location.hash.slice(1); if (t && t !== current) go(t); });
navigator.serviceWorker?.addEventListener?.('message', (e) => { if (e.data?.type === 'open') { const t = new URL(e.data.url).hash.slice(1); if (t) go(t); } });
if ('serviceWorker' in navigator && window.Notification?.permission === 'granted') navigator.serviceWorker.register('sw.js').catch(() => {});

const start = location.hash.slice(1);
go(views[start] || start === 'checkin' || start === 'food' ? start : 'home');
renderAll();
