// Bot pemantau Telegram untuk tahu gak?. Dijalankan di setiap detak workflow "Pengingat streak + bot"
// (cron-job.org tiap 15 menit, jadwal GitHub sebagai cadangan). Tidak butuh server berbayar.
//
// Secret yang dibutuhkan: TELEGRAM_BOT_TOKEN (dari @BotFather), TELEGRAM_CHAT_ID (dari @userinfobot),
// FIREBASE_SERVICE_ACCOUNT. GITHUB_TOKEN dari Actions dipakai untuk membaca status workflow.
// Log Actions di repo publik bisa dilihat siapa saja: skrip ini hanya mencetak JUMLAH, tidak pernah nama pemain.
import { readFile, readdir } from 'node:fs/promises';
import {
  buildStats, bankSummary, answer, parseCommand, pendingAlerts, reportDue, reportText,
  newPlayers, newPlayersText, wibDay,
} from './monitor-lib.mjs';

const SITES = [
  { name: 'tahu-gak.web.app', url: 'https://tahu-gak.web.app/' },
  { name: 'GitHub Pages', url: 'https://yunkixr.github.io/tahu-gak/' },
];

export async function run({ db, fetch, env, now = Date.now(), bankDir = '../../js/data/bank', reminderFile = 'reminder-result.json', log = console.log }) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const owner = String(env.TELEGRAM_CHAT_ID || '').trim();
  if (!token || !owner) { log('Secret TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID belum diisi, bot dilewati.'); return { skipped: true }; }

  const tg = async (method, body) => {
    const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (!j.ok) throw new Error(`Telegram ${method}: ${j.error_code || r.status} ${j.description || ''}`.trim());
    return j.result;
  };
  const send = (text) => tg('sendMessage', { chat_id: owner, text, parse_mode: 'HTML', disable_web_page_preview: true });

  // ── Status yang disimpan antar detak ──
  const stateRef = db.doc('monitor/bot');
  const snap = await stateRef.get();
  const state = snap.exists ? snap.data() : {};
  state.alerts ||= {};
  state.seenRuns ||= [];

  // ── Hasil langkah pengingat di detak ini ──
  let reminder = {};
  try { reminder = JSON.parse(await readFile(reminderFile, 'utf8')); } catch { reminder = { error: env.REMINDER_OUTCOME && env.REMINDER_OUTCOME !== 'success' ? 'langkah pengingat gagal' : undefined }; }
  if (env.REMINDER_OUTCOME && env.REMINDER_OUTCOME !== 'success' && !reminder.error) reminder.error = 'langkah pengingat gagal';
  const today = wibDay(now);
  if (state.daily?.day !== today) state.daily = { day: today, sent: 0, failed: 0, ticks: 0 };
  state.daily.sent += reminder.sent || 0;
  state.daily.failed += reminder.failed || 0;
  state.daily.ticks += 1;
  state.lastTickAt = now;

  // ── Data Firestore ──
  const [playersSnap, pushSnap, progressSnap] = await Promise.all([
    db.collection('players').get(), db.collection('push').get(), db.collectionGroup('data').get(),
  ]);
  const players = playersSnap.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: d.createTime ? d.createTime.toMillis() : null }));
  const push = pushSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

  let bankFiles = [];
  try {
    const names = (await readdir(bankDir)).filter((n) => n.endsWith('.js'));
    bankFiles = await Promise.all(names.map((n) => readFile(`${bankDir}/${n}`, 'utf8')));
  } catch { /* checkout tanpa bank soal */ }
  const s = buildStats({ players, push, progressCount: progressSnap.size, bank: bankSummary(bankFiles), now });

  // ── Kesehatan: situs, deploy, update soal, detak ──
  const sites = await Promise.all(SITES.map(async (site) => {
    const t0 = Date.now();
    try {
      const r = await fetch(site.url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(15000) });
      return { ...site, ok: r.ok, status: r.status, ms: Date.now() - t0 };
    } catch (e) { return { ...site, ok: false, error: e.name === 'TimeoutError' ? 'timeout' : 'tidak terjangkau' }; }
  }));
  const gh = async (path) => {
    if (!env.GITHUB_TOKEN || !env.GITHUB_REPOSITORY) return null;
    try {
      const r = await fetch(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/${path}`, {
        headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json' },
      });
      return r.ok ? r.json() : null;
    } catch { return null; }
  };
  const [hostRuns, tickRuns, commits] = await Promise.all([
    gh('actions/workflows/hosting.yml/runs?per_page=1'),
    gh('actions/workflows/streak-reminder.yml/runs?per_page=30&event=workflow_dispatch'),
    gh('commits?per_page=40'),
  ]);
  const hr = hostRuns?.workflow_runs?.[0];
  const deploy = hr ? { id: hr.id, conclusion: hr.conclusion, at: Date.parse(hr.created_at), url: hr.html_url } : null;
  const ownRun = Number(env.GITHUB_RUN_ID || 0);
  const dispatched = (tickRuns?.workflow_runs || []).filter((r) => r.id !== ownRun).map((r) => Date.parse(r.created_at));
  if (env.GITHUB_EVENT_NAME === 'workflow_dispatch') dispatched.push(now);
  const lastDispatchAt = dispatched.length ? Math.max(...dispatched) : (state.lastDispatchAt || null);
  if (env.GITHUB_EVENT_NAME === 'workflow_dispatch') state.lastDispatchAt = now;
  const batchCommit = (commits || []).find((c) => /^Soal baru rilis \d{4}-\d{2}-\d{2}/.test(c.commit?.message || ''));
  const lastBatch = batchCommit ? { since: batchCommit.commit.message.match(/\d{4}-\d{2}-\d{2}/)[0], at: Date.parse(batchCommit.commit.committer?.date || batchCommit.commit.author?.date) } : null;
  const h = { sites, deploy, lastBatch, reminder, daily: state.daily, lastTickAt: now, lastDispatchAt };

  const outbox = [];
  // ── Perintah dari pemilik ──
  // Kalau bot dipakai bersama (mis. Stella yang diatur bot builder lewat webhook), Telegram menolak getUpdates
  // dengan 409. Di mode itu bot ini cuma MENGIRIM laporan & peringatan, tidak pernah membaca pesan,
  // supaya tidak merebut pesan dari pengelola bot yang asli.
  let updates = [];
  if (env.TELEGRAM_SEND_ONLY === 'true') state.sendOnly = true;
  if (!state.sendOnly) {
    try { updates = await tg('getUpdates', { offset: (state.offset || 0) + 1, timeout: 0, allowed_updates: ['message'] }); } catch (e) {
      if (/\b409\b/.test(e.message)) { state.sendOnly = true; log('Bot dipakai bersama (webhook aktif): mode kirim saja.'); }
      else log(`getUpdates gagal: ${e.message.replace(token, '***')}`);
    }
  }
  let handled = 0;
  for (const u of updates) {
    state.offset = Math.max(state.offset || 0, u.update_id);
    const msg = u.message;
    if (!msg || String(msg.chat?.id) !== owner) continue; // bot pribadi: abaikan orang lain
    const cmd = parseCommand(msg.text);
    if (!cmd) continue;
    outbox.push(answer(cmd, s, h, now));
    handled++;
  }

  // ── Sapaan pertama ──
  if (!state.greeted) {
    outbox.unshift(state.sendOnly
      ? `Pemantau <b>tahu gak?</b> sudah tersambung ke bot ini.\n\nKamu bakal dapat laporan harian sekitar jam 21.00 WIB, kabar pemain baru, dan peringatan kalau ada masalah. Perintah seperti /status tidak dibalas dari sini karena bot ini diatur layanan lain.`
      : `Bot pemantau <b>tahu gak?</b> sudah tersambung.\n\n${answer('help', s, h, now)}`);
    state.greeted = true;
    state.lastPlayerCreatedAt = Math.max(0, ...players.map((p) => p.createdAt || 0)); // jangan banjiri dengan pemain lama
  }

  // ── Peringatan ──
  const alerts = pendingAlerts(s, h, state, now);
  for (const a of alerts) {
    outbox.push(a.text);
    state.alerts[a.key] = now;
    if (a.runId) state.seenRuns = [...state.seenRuns, a.runId].slice(-20);
  }
  // Situs pulih: hapus kunci supaya kalau mati lagi langsung diperingatkan.
  for (const site of sites) if (site.ok && state.alerts[`site:${site.name}`]) { delete state.alerts[`site:${site.name}`]; outbox.push(`${site.name} sudah bisa dibuka lagi.`); }

  // ── Pemain baru ──
  const fresh = newPlayers(players, state);
  if (fresh.length) {
    outbox.push(newPlayersText(fresh));
    state.lastPlayerCreatedAt = fresh[fresh.length - 1].createdAt;
  }

  // ── Laporan harian ──
  if (reportDue(state, now)) { outbox.push(reportText(s, h, now)); state.lastReportDay = today; }

  let sent = 0;
  for (const text of outbox) {
    try { await send(text); sent++; } catch (e) { log(`Kirim pesan gagal: ${e.message.replace(token, '***')}`); }
  }
  await stateRef.set(state);
  log(`Bot: ${handled} perintah dibalas, ${alerts.length} peringatan, ${fresh.length} pemain baru, ${sent}/${outbox.length} pesan terkirim.`);
  return { handled, alerts: alerts.length, fresh: fresh.length, sent, outbox };
}

// Dijalankan langsung oleh workflow.
if (import.meta.url === `file://${process.argv[1]}`) {
  const { default: admin } = await import('firebase-admin');
  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
  await run({ db: admin.firestore(), fetch: globalThis.fetch, env: process.env });
}
