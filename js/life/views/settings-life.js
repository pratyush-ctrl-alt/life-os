// The Life OS cards in Settings: look, weekly check-in, notifications, data export, start fresh.
// Everything here is editable; nothing is fixed in code.

import { h } from '../../util.js';
import { nav, field, segmented, switchRow, toast } from '../../components.js';
import * as life from '../store.js';
import { getTheme, setTheme } from '../../theme.js';
import { WEEKDAYS_LONG, fmtDay } from '../dates.js';
import { confirmBox } from '../ui.js';

function saveSettings(patch) {
  const cur = life.get('settings') ?? { id: 'settings', kind: 'settings' };
  const next = { ...cur, id: 'settings', kind: 'settings' };
  for (const [k, v] of Object.entries(patch)) next[k] = typeof v === 'object' && v ? { ...(cur[k] ?? {}), ...v } : v;
  life.save(next);
}

const daySelect = (value) => {
  const s = h('select', {}, WEEKDAYS_LONG.map((d, i) => h('option', { value: i }, d)));
  s.value = String(value);
  return s;
};

export function createLifeSettings() {
  const el = h('div', { class: 'settings-stack life' });
  const pushMsg = h('div', { class: 'sync-box', role: 'status' });

  function render() {
    const s = life.settings();

    // Appearance
    const theme = segmented([{ value: 'system', label: 'Phone' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }], getTheme(), (v) => setTheme(v), 'Theme');
    const look = h('div', { class: 'card' }, h('h2', { class: 'card-title' }, 'Appearance'), theme, h('p', { class: 'hint' }, 'Light is the warm paper look; dark is graphite. "Phone" follows the phone’s setting.'));

    // Weekly check-in
    const ciDay = daySelect(s.checkin.day);
    const ciTime = h('input', { type: 'time', value: s.checkin.time });
    const ciFollow = h('input', { type: 'time', value: s.checkin.followup ?? '' });
    const checkin = h('div', { class: 'card' }, h('h2', { class: 'card-title' }, 'Weekly check-in'),
      h('p', { class: 'hint' }, 'From this moment until it is done, Home shows the check-in card first, and a notification is sent.'),
      h('div', { class: 'grid2' }, field('Day', ciDay), field('Time', ciTime)),
      field('Second reminder the same day (optional)', ciFollow),
      h('button', { class: 'btn primary', type: 'button', onclick: () => { saveSettings({ checkin: { day: Number(ciDay.value), time: ciTime.value || '10:00', followup: ciFollow.value || '' } }); toast('Saved'); } }, 'Save'));

    // Notifications
    const pc = switchRow('Weekly check-in reminder', s.push.checkin, (v) => saveSettings({ push: { checkin: v } }));
    const pt = switchRow('Task reminders (times are set on each task)', s.push.tasks, (v) => saveSettings({ push: { tasks: v } }));
    const pp = switchRow('Mid-week pace nudge when a target is behind', s.push.pace, (v) => saveSettings({ push: { pace: v } }));
    const paceDay = daySelect(s.push.pace_day);
    const paceTime = h('input', { type: 'time', value: s.push.pace_time });
    const notif = h('div', { class: 'card' }, h('h2', { class: 'card-title' }, 'Notifications'),
      h('p', { class: 'hint' }, 'iPhone: iOS 16.4 or later, and the app must be opened from its Home Screen icon (Share, Add to Home Screen). Tap the button below on each device.'),
      h('div', { class: 'row-btns' },
        h('button', { class: 'btn primary', type: 'button', onclick: enablePush }, 'Turn on for this device'),
        h('button', { class: 'btn', type: 'button', onclick: testPush }, 'Send test')),
      pushMsg, pc.el, pt.el, pp.el,
      h('div', { class: 'grid2' }, field('Pace nudge day', paceDay), field('Time', paceTime)),
      h('button', { class: 'btn', type: 'button', onclick: () => { saveSettings({ push: { pace_day: Number(paceDay.value), pace_time: paceTime.value || '19:00' } }); toast('Saved'); } }, 'Save nudge time'),
      h('p', { class: 'hint' }, 'Web push on iPhone can stop silently. The list below shows what was last delivered; keep a calendar alarm as a backup for the Sunday check-in.'));

    // Data
    const data = h('div', { class: 'card' }, h('h2', { class: 'card-title' }, 'Life OS data'),
      life.schemaMissing() ? h('p', { class: 'warn-text' }, 'The database needs the Life OS tables: run supabase/life-schema.sql in the Supabase SQL Editor (SETUP.md, Part A).') : null,
      h('p', { class: 'hint' }, 'Everything you set up and log, as one JSON file. Worth saving at the end of each season.'),
      h('div', { class: 'row-btns' },
        h('button', { class: 'btn', type: 'button', onclick: exportJson }, 'Download JSON'),
        life.isDemo() ? h('button', { class: 'btn', type: 'button', onclick: () => life.resetDemo().then(() => toast('Demo data reset')) }, 'Reset demo') : null));

    // Start fresh
    const freshMsg = h('div', { role: 'status' });
    const fresh = h('div', { class: 'card' }, h('h2', { class: 'card-title' }, 'Start fresh'),
      h('p', { class: 'hint' }, 'Clears every season, goal, task, log, check-in and note, so you can set up from an empty app. These settings and everything in Food stay. Your phone may ask you to save a backup file first.'),
      h('button', { class: 'btn danger-outline', type: 'button', onclick: () => freshMsg.replaceChildren(confirmBox(`Clear all ${life.all().filter((r) => r.kind !== 'settings').length} Life OS records${life.isDemo() ? ' in Demo mode' : ''}?`, 'Clear everything', async () => {
        freshMsg.replaceChildren(h('p', { class: 'hint' }, 'Clearing…'));
        try {
          if (!life.isDemo()) { await life.sync(); exportJson(); }
          await life.startFresh();
          toast('Cleared. Add your new season.');
          nav.go('season');
        } catch (e) { freshMsg.replaceChildren(h('p', { class: 'warn-text' }, `Nothing was cleared. ${e.message}`)); }
      }, () => freshMsg.replaceChildren())) }, 'Start fresh'), freshMsg);

    el.replaceChildren(h('h2', { class: 'section-title' }, 'Life OS'), look, checkin, notif, data, fresh, h('h2', { class: 'section-title' }, 'Food'));
    loadPushState();
  }

  async function loadPushState() {
    if (life.isDemo()) { pushMsg.replaceChildren(h('p', { class: 'hint' }, 'Connect your database to use notifications.')); return; }
    try {
      const st = await life.pushState();
      const last = st.log?.[0];
      pushMsg.replaceChildren(
        h('p', { class: 'small' }, `${st.devices.length} device${st.devices.length === 1 ? '' : 's'} on.`, last ? ` Last sent: "${last.title}" ${new Date(last.sent_at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}${last.sent ? '' : ` (not delivered${last.error ? `: ${last.error}` : ''})`}.` : ' Nothing sent yet.'),
        ...st.devices.filter((d) => d.last_error).map((d) => h('p', { class: 'warn-text' }, `${d.device || 'A device'}: ${d.last_error}`)));
    } catch (e) { pushMsg.replaceChildren(h('p', { class: 'hint' }, e.code === 'no_schema' ? 'Run supabase/life-schema.sql first.' : e.message)); }
  }

  async function enablePush() {
    try {
      if (life.isDemo()) throw new Error('Connect your database first.');
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error(/iPhone|iPad/.test(navigator.userAgent) ? 'Open the app from its Home Screen icon (iOS 16.4 or later), then try again.' : 'This browser does not support notifications.');
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') throw new Error('Notifications are blocked. Allow them in the phone’s Settings for this app.');
      const reg = await navigator.serviceWorker.register('sw.js');
      await navigator.serviceWorker.ready;
      const { token } = (await import('../../store.js')).getConn();
      const r = await fetch('/api/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, action: 'key' }) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok || !body.publicKey) throw new Error(body.error || `The server did not answer (${r.status}).`);
      let sub = await reg.pushManager.getSubscription();
      if (sub && !sameKey(sub, body.publicKey)) { await sub.unsubscribe(); sub = null; }
      sub = sub ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64(body.publicKey) });
      await life.pushSubscribe(sub.toJSON(), deviceName());
      toast('Notifications are on for this device');
      loadPushState();
    } catch (e) {
      pushMsg.replaceChildren(h('p', { class: 'warn-text' }, e.message));
    }
  }

  async function testPush() {
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      if (!sub) throw new Error('Turn notifications on for this device first.');
      const { token } = (await import('../../store.js')).getConn();
      const r = await fetch('/api/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, action: 'test', endpoint: sub.endpoint }) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || `Failed (${r.status})`);
      toast('Test sent. It should arrive in a few seconds.');
      setTimeout(loadPushState, 1500);
    } catch (e) {
      pushMsg.replaceChildren(h('p', { class: 'warn-text' }, e.message));
    }
  }

  function exportJson() {
    const blob = new Blob([JSON.stringify({ format: 'life-os-records', exported_at: new Date().toISOString(), records: life.all() }, null, 2)], { type: 'application/json' });
    const a = h('a', { href: URL.createObjectURL(blob), download: `life-os_${fmtDay(new Date().toISOString().slice(0, 10)).replace(/\s/g, '-')}.json` });
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  return { el, render };
}

function fromB64(s) {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
function sameKey(sub, pub) {
  try {
    const k = new Uint8Array(sub.options.applicationServerKey);
    const p = fromB64(pub);
    return k.length === p.length && k.every((v, i) => v === p[i]);
  } catch { return true; }
}
function deviceName() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  if (/Mac/.test(ua)) return 'Mac';
  return 'Browser';
}
