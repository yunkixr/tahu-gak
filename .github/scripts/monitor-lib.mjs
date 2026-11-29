// Logika murni bot pemantau Telegram (tanpa jaringan/Firestore) supaya bisa dites.
// Semua waktu laporan memakai WIB (UTC+7), zona waktu pemilik app.

const H = 3600 * 1000;
export const WIB = 7 * H;
export const wibDay = (ms) => new Date(ms + WIB).toISOString().slice(0, 10);
export const wibHour = (ms) => new Date(ms + WIB).getUTCHours();
export const wibTime = (ms) => new Date(ms + WIB).toISOString().slice(11, 16);
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 24 * H).toISOString().slice(0, 10);

/** Escape untuk parse_mode HTML Telegram. Nama pemain adalah masukan pengguna, jadi wajib di-escape. */
export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function ago(ms, now) {
  if (!ms) return 'belum pernah';
  const m = Math.round((now - ms) / 60000);
  if (m < 1) return 'barusan';
  if (m < 60) return `${m} menit lalu`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} jam lalu`;
  return `${Math.round(h / 24)} hari lalu`;
}

const who = (p) => `${esc(p.nickname || 'Pemain')}${p.username ? ` (@${esc(p.username)})` : ''}`;

/** Ringkas isi bank soal dari teks berkas js/data/bank/*.js (+100 soal awal). */
export function bankSummary(files) {
  let total = 100;
  let latest = null;
  for (const text of files) {
    for (const line of text.split('\n')) {
      if (!/^\s*\[\d,/.test(line)) continue;
      total += 1;
      const m = line.match(/'(\d{4}-\d{2}-\d{2})'\],?\s*$/);
      if (m && (!latest || m[1] > latest)) latest = m[1];
    }
  }
  return { total, latest };
}

/**
 * @param {{ players: object[], push: object[], progressCount: number, bank: {total:number, latest:string|null}, now: number }} d
 * players: { id, nickname, username, streak, totalXp, dailyDate, updatedAt, ranked, createdAt }
 */
export function buildStats({ players, push, progressCount, bank, now }) {
  const today = wibDay(now);
  const named = players.filter((p) => typeof p.nickname === 'string' && p.nickname.trim());
  const byStreak = [...named].filter((p) => (p.streak || 0) > 0).sort((a, b) => (b.streak || 0) - (a.streak || 0) || (b.totalXp || 0) - (a.totalXp || 0));
  const byXp = [...named].filter((p) => (p.totalXp || 0) > 0).sort((a, b) => (b.totalXp || 0) - (a.totalXp || 0));
  const activePush = push.filter((p) => p.enabled && p.sub);
  return {
    today,
    total: named.length,
    newToday: named.filter((p) => p.createdAt && wibDay(p.createdAt) === today).length,
    new7: named.filter((p) => p.createdAt && now - p.createdAt < 7 * 24 * H).length,
    active24: named.filter((p) => p.updatedAt && now - p.updatedAt < 24 * H).length,
    playedToday: named.filter((p) => p.dailyDate === today).length,
    withUsername: named.filter((p) => p.username).length,
    ranked: named.filter((p) => p.ranked).length,
    progressCount,
    topStreak: byStreak.slice(0, 5),
    topXp: byXp.slice(0, 5),
    pushActive: activePush.length,
    pushNotifiedToday: activePush.filter((p) => p.lastNotified === today).length,
    bank,
  };
}

export function statsText(s) {
  const lines = [
    `<b>Statistik tahu gak?</b> (${s.today})`,
    `Pemain: <b>${s.total}</b> (baru hari ini ${s.newToday}, 7 hari terakhir ${s.new7})`,
    `Aktif 24 jam terakhir: ${s.active24}, main tantangan hari ini: ${s.playedToday}`,
    `Punya username: ${s.withUsername}, ikut Leaderboard: ${s.ranked}`,
    `Bank soal: ${s.bank.total} soal${s.bank.latest ? ` (rilis terbaru ${s.bank.latest})` : ''}`,
  ];
  return lines.join('\n');
}

export function topText(s) {
  const out = ['<b>Streak teratas</b>'];
  if (!s.topStreak.length) out.push('Belum ada yang punya streak.');
  s.topStreak.forEach((p, i) => out.push(`${i + 1}. ${who(p)}: ${p.streak} hari`));
  out.push('', '<b>XP teratas</b>');
  if (!s.topXp.length) out.push('Belum ada XP.');
  s.topXp.forEach((p, i) => out.push(`${i + 1}. ${who(p)}: ${p.totalXp} XP`));
  return out.join('\n');
}

/** h: hasil cek kesehatan (lihat monitor.mjs). */
export function notifText(s, h, now) {
  const r = h.reminder || {};
  const out = [
    '<b>Notifikasi streak</b>',
    `HP terdaftar: <b>${s.pushActive}</b>, sudah diingatkan hari ini: ${s.pushNotifiedToday}`,
    `Terkirim hari ini: ${h.daily?.sent ?? 0}, gagal hari ini: ${h.daily?.failed ?? 0}`,
    `Server terakhir berdetak: ${ago(h.lastTickAt, now)}`,
    `Pemicu cron-job.org terakhir: ${ago(h.lastDispatchAt, now)}`,
  ];
  if (r.error) out.push(`Langkah pengingat terakhir error: ${esc(r.error)}`);
  if (!s.pushActive) out.push('', 'Belum ada HP yang terdaftar. Buka app, lalu Profil → Notifikasi streak → nyalakan.');
  if (!h.lastDispatchAt || now - h.lastDispatchAt > 2 * H) out.push('', 'cron-job.org belum jalan, jadi pengingat cuma ikut jadwal GitHub yang sering molor.');
  return out.join('\n');
}

const okTxt = (ok) => (ok ? 'OK' : 'BERMASALAH');

export function statusText(h, now) {
  const out = ['<b>Kesehatan server</b>'];
  for (const site of h.sites || []) {
    out.push(`${esc(site.name)}: ${okTxt(site.ok)}${site.status ? ` (HTTP ${site.status}, ${site.ms} ms)` : site.error ? ` (${esc(site.error)})` : ''}`);
  }
  if (h.deploy) out.push(`Deploy situs terakhir: ${h.deploy.conclusion === 'success' ? 'berhasil' : h.deploy.conclusion ? `GAGAL (${esc(h.deploy.conclusion)})` : 'sedang jalan'}, ${ago(h.deploy.at, now)}`);
  if (h.lastBatch) out.push(`Update soal terakhir: rilis ${h.lastBatch.since}, di-push ${ago(h.lastBatch.at, now)}`);
  out.push(`Pengingat streak: ${h.reminder?.error ? 'ERROR' : 'jalan'}, berdetak ${ago(h.lastTickAt, now)}`);
  out.push(`Pemicu cron-job.org: ${h.lastDispatchAt && now - h.lastDispatchAt < 2 * H ? 'aktif' : 'belum aktif'} (terakhir ${ago(h.lastDispatchAt, now)})`);
  return out.join('\n');
}

export const HELP = [
  '<b>Bot pemantau tahu gak?</b>',
  '/status - kesehatan situs, deploy, update soal, pengingat',
  '/stats - jumlah pemain, yang aktif, bank soal',
  '/top - streak dan XP teratas',
  '/notif - notifikasi streak',
  '/laporan - laporan lengkap sekarang',
  '',
  'Laporan harian otomatis tiap malam sekitar jam 21.00 WIB. Peringatan dikirim begitu ada masalah.',
  'Bot membalas saat server berdetak: paling lama sekitar 15 menit kalau cron-job.org sudah dipasang.',
].join('\n');

export function parseCommand(text) {
  const m = String(text || '').trim().match(/^\/([a-z_]+)(?:@\w+)?/i);
  return m ? m[1].toLowerCase() : null;
}

/** Balasan untuk satu perintah. */
export function answer(cmd, s, h, now) {
  switch (cmd) {
    case 'start': case 'help': case 'bantuan': return HELP;
    case 'status': return statusText(h, now);
    case 'stats': case 'statistik': return statsText(s);
    case 'top': return topText(s);
    case 'notif': case 'notifikasi': return notifText(s, h, now);
    case 'laporan': case 'report': return reportText(s, h, now);
    default: return `Perintah tidak dikenal.\n\n${HELP}`;
  }
}

export function reportText(s, h, now) {
  return [`<b>Laporan harian</b>`, '', statsText(s), '', notifText(s, h, now), '', statusText(h, now), '', topText(s)].join('\n');
}

/**
 * Peringatan yang perlu dikirim. Tiap peringatan punya kunci; kunci yang sama tidak dikirim ulang sebelum
 * jedanya lewat (state.alerts[key] = waktu terakhir).
 * @returns {{key:string, text:string, every:number}[]}
 */
export function pendingAlerts(s, h, state, now) {
  const out = [];
  const add = (key, text, every = 6 * H) => {
    const last = state.alerts?.[key] || 0;
    if (now - last >= every) out.push({ key, text, every });
  };
  for (const site of h.sites || []) if (!site.ok) add(`site:${site.name}`, `<b>Peringatan:</b> ${esc(site.name)} tidak bisa dibuka${site.status ? ` (HTTP ${site.status})` : site.error ? ` (${esc(site.error)})` : ''}.`, 2 * H);
  if (h.deploy && h.deploy.conclusion && h.deploy.conclusion !== 'success' && h.deploy.conclusion !== 'cancelled' && !(state.seenRuns || []).includes(h.deploy.id)) {
    out.push({ key: `deploy:${h.deploy.id}`, text: `<b>Peringatan:</b> deploy situs gagal (${esc(h.deploy.conclusion)}). ${h.deploy.url ? `<a href="${esc(h.deploy.url)}">Lihat log</a>` : ''}`, every: Infinity, runId: h.deploy.id });
  }
  const tomorrow = addDays(wibDay(now), 1);
  if (wibHour(now) >= 12 && s.bank.latest && s.bank.latest < tomorrow) add(`batch:${tomorrow}`, `<b>Peringatan:</b> soal untuk ${tomorrow} belum masuk (rilis terbaru ${s.bank.latest}). Biasanya diunggah jam 10.37 WIB.`, 24 * H);
  if (h.reminder?.error) add('reminder:error', `<b>Peringatan:</b> pengingat streak error: ${esc(h.reminder.error)}`, 6 * H);
  if ((h.reminder?.failed || 0) > 0) add('reminder:failed', `<b>Peringatan:</b> ${h.reminder.failed} notifikasi gagal terkirim di detak terakhir.`, 6 * H);
  return out;
}

/** Pemain baru sejak pengecekan terakhir (untuk kabar "ada pemain baru"). */
export function newPlayers(players, state) {
  const since = state.lastPlayerCreatedAt || 0;
  return players.filter((p) => p.createdAt && p.createdAt > since && typeof p.nickname === 'string' && p.nickname.trim())
    .sort((a, b) => a.createdAt - b.createdAt);
}

export function newPlayersText(list) {
  if (!list.length) return null;
  const names = list.slice(0, 10).map(who).join(', ');
  return `<b>Pemain baru (${list.length}):</b> ${names}${list.length > 10 ? `, dan ${list.length - 10} lainnya` : ''}`;
}

/** Laporan harian dikirim sekali per hari pada detak pertama setelah jam 21.00 WIB. */
export const reportDue = (state, now) => wibHour(now) >= 21 && state.lastReportDay !== wibDay(now);
