'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const ENV_PATH = path.join(ROOT_DIR, 'ingestion', '.env');
const PM2_CMD = process.platform === 'win32'
    ? (fs.existsSync('C:\\Users\\Administrator\\AppData\\Roaming\\npm\\pm2.cmd')
        ? 'C:\\Users\\Administrator\\AppData\\Roaming\\npm\\pm2.cmd'
        : 'pm2.cmd')
    : 'pm2';
const INGESTION_HEALTH_URL = 'http://127.0.0.1:9090/health';
const LIVE_QUOTES_URL = 'https://kurmatik.net/api/live-quotes';
const LIVE_WEB_MANIFEST_URL = 'https://kurmatik.net/indir/web-latest.json';
const INGESTION_ERR_LOG = path.join(process.env.USERPROFILE || 'C:\\Users\\Administrator', '.pm2', 'logs', 'kurmatik-ingestion-error-1.log');
const BG_SYNC_ERR_LOG = path.join(process.env.USERPROFILE || 'C:\\Users\\Administrator', '.pm2', 'logs', 'kurmatik-bg-sync-error.log');
const SHIFT_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const LOG_WATCH_INTERVAL_MS = 15 * 1000;
const ALERT_NAG_INTERVAL_MS = 2 * 60 * 1000;
const ALERT_MAX_FAST_NAGS = 4;
const ALERT_REPEAT_COOLDOWN_MS = 30 * 60 * 1000;
const LONG_POLL_TIMEOUT_SEC = 25;
const ALLOWED_RESTART_TARGETS = Object.freeze({
    ingestion: 'kurmatik-ingestion',
    'bg-sync': 'kurmatik-bg-sync',
});

function loadDotEnv(filePath) {
    const out = {};
    if (!fs.existsSync(filePath)) return out;
    const raw = fs.readFileSync(filePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq <= 0) continue;
        const key = trimmed.slice(0, eq).trim();
        let val = trimmed.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
        }
        out[key] = val;
    }
    return out;
}

const envFile = loadDotEnv(ENV_PATH);
const getEnv = (name, fallback = '') => (process.env[name] || envFile[name] || fallback).trim();

const BOT_TOKEN = getEnv('TELEGRAM_BOT_TOKEN');
const ADMIN_CHAT_ID = getEnv('TELEGRAM_ADMIN_CHAT_ID');
const SUPABASE_URL = getEnv('SUPABASE_URL', 'https://sptmzqontngwkdqyhvdg.supabase.co').replace(/\/+$/, '');
const SUPABASE_SECRET_KEY = getEnv('SUPABASE_SECRET_KEY');
const SHIFT_START_HOUR = Number.parseInt(getEnv('TELEGRAM_SHIFT_START_HOUR', '7'), 10);
const SHIFT_END_HOUR = Number.parseInt(getEnv('TELEGRAM_SHIFT_END_HOUR', '19'), 10);

function redact(text) {
    let s = String(text ?? '');
    if (BOT_TOKEN) s = s.split(BOT_TOKEN).join('[TOKEN_GIZLI]');
    if (SUPABASE_SECRET_KEY) s = s.split(SUPABASE_SECRET_KEY).join('[KEY_GIZLI]');
    s = s.replace(/sb_secret_[A-Za-z0-9_-]+/g, '[KEY_GIZLI]');
    s = s.replace(/hapi_[A-Za-z0-9_-]+/g, '[API_KEY_GIZLI]');
    s = s.replace(/\b\d{8,12}:[A-Za-z0-9_-]{30,}\b/g, '[TOKEN_GIZLI]');
    s = s.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [GIZLI]');
    return s;
}

function log(level, msg) {
    console.log(`[${new Date().toISOString()}] [${level}] [tg-bot] ${redact(msg)}`);
}

function getIstanbulNow() {
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Istanbul',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
    }).formatToParts(new Date());
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    const hour = Number(map.hour === '24' ? '0' : map.hour);
    return {
        dateKey: `${map.year}-${map.month}-${map.day}`,
        dateTr: `${map.day}.${map.month}.${map.year}`,
        timeTr: `${String(hour).padStart(2, '0')}:${map.minute}:${map.second}`,
        hour,
        minute: Number(map.minute),
    };
}

function isInShift(hour) {
    return hour >= SHIFT_START_HOUR && hour < SHIFT_END_HOUR;
}

function toTSI(iso) {
    const ms = Date.parse(iso || '');
    if (!Number.isFinite(ms)) return '—';
    return new Date(ms + 3 * 3600_000).toISOString().replace('T', ' ').slice(5, 19);
}

async function fetchJson(url, options = {}, timeoutMs = 10_000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const res = await fetch(url, { ...options, signal: ctrl.signal });
        const text = await res.text();
        let data = null;
        try { data = JSON.parse(text); } catch { data = text; }
        return { ok: res.ok, status: res.status, data };
    } finally {
        clearTimeout(timer);
    }
}

function runExec(file, args, timeoutMs = 15_000) {
    return new Promise((resolve) => {
        execFile(file, args, { timeout: timeoutMs, windowsHide: true, shell: process.platform === 'win32' && file.endsWith('.cmd') }, (err, stdout, stderr) => {
            resolve({ ok: !err, err, stdout: String(stdout || ''), stderr: String(stderr || '') });
        });
    });
}

async function sendTelegram(text, chatId = ADMIN_CHAT_ID) {
    if (!BOT_TOKEN || !chatId) return false;
    const safeText = redact(text).slice(0, 3900);
    try {
        const res = await fetchJson(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_id: chatId,
                text: safeText,
                disable_web_page_preview: true,
            }),
        }, 12_000);
        if (!res.ok) {
            log('WARN', `Telegram mesaj hatası (HTTP ${res.status}): ${JSON.stringify(res.data).slice(0, 200)}`);
            return false;
        }
        return true;
    } catch (err) {
        log('WARN', `Telegram bağlantı hatası: ${err.message}`);
        return false;
    }
}

async function readPm2Kurmatik() {
    const res = await runExec(PM2_CMD, ['jlist'], 10_000);
    if (!res.ok) return { ok: false, list: [] };
    try {
        const parsed = JSON.parse(res.stdout);
        const list = (Array.isArray(parsed) ? parsed : [])
            .filter((p) => p.name === 'kurmatik-ingestion' || p.name === 'kurmatik-bg-sync')
            .map((p) => ({
                name: p.name,
                status: p.pm2_env?.status || 'unknown',
                rssMb: Math.round(((p.monit?.memory || 0) / (1024 * 1024)) * 10) / 10,
                restarts: p.pm2_env?.restart_time || 0,
                uptimeMin: p.pm2_env?.pm_uptime ? Math.round((Date.now() - p.pm2_env.pm_uptime) / 60_000) : 0,
            }));
        return { ok: true, list };
    } catch {
        return { ok: false, list: [] };
    }
}

async function readDiskFreeGb() {
    if (process.platform !== 'win32') return null;
    const res = await runExec('powershell.exe', ['-NoProfile', '-Command', '[math]::Round((Get-PSDrive C).Free / 1GB, 2)'], 10_000);
    if (!res.ok) return null;
    const n = Number(res.stdout.trim().replace(',', '.'));
    return Number.isFinite(n) ? n : null;
}

async function readBackupStatus() {
    if (process.platform !== 'win32') return 'Desteklenmiyor';
    const res = await runExec('powershell.exe', [
        '-NoProfile',
        '-Command',
        "$i=Get-ScheduledTaskInfo -TaskName 'Kurmatik_GeceYedegi' -ErrorAction SilentlyContinue; if($i){ \"{0}|{1}|{2}\" -f $i.LastRunTime.ToString('dd.MM.yyyy HH:mm'), $i.LastTaskResult, $i.NextRunTime.ToString('dd.MM.yyyy HH:mm') } else { 'YOK' }",
    ], 10_000);
    if (!res.ok || !res.stdout.trim() || res.stdout.trim() === 'YOK') return 'Gece yedeği görevi bulunamadı';
    const [last, code, next] = res.stdout.trim().split('|');
    const okTxt = code === '0' ? 'BAŞARILI ✅' : `HATA (kod=${code}) 🚨`;
    return `Son: ${last} (${okTxt})\nSonraki: ${next}`;
}

async function supabaseGet(endpoint) {
    if (!SUPABASE_SECRET_KEY) return { ok: false, data: null };
    return fetchJson(`${SUPABASE_URL}/rest/v1/${endpoint}`, {
        headers: {
            apikey: SUPABASE_SECRET_KEY,
            Authorization: `Bearer ${SUPABASE_SECRET_KEY}`,
        },
    }, 10_000);
}

function readTailLines(filePath, count = 8) {
    if (!fs.existsSync(filePath)) return [];
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/).filter(Boolean);
    return lines.slice(-count).map((l) => redact(l).slice(0, 180));
}

async function collectHealthSnapshot() {
    const [healthRes, webRes, quotesRes, pm2, diskGb, lrRes, upRes] = await Promise.all([
        fetchJson(INGESTION_HEALTH_URL, {}, 6_000).catch(() => ({ ok: false, data: null })),
        fetchJson(`${LIVE_WEB_MANIFEST_URL}?t=${Date.now()}`, {}, 8_000).catch(() => ({ ok: false, data: null })),
        fetchJson(LIVE_QUOTES_URL, {}, 8_000).catch(() => ({ ok: false, data: null })),
        readPm2Kurmatik(),
        readDiskFreeGb(),
        supabaseGet('live_rates?select=symbol,bid,ask,is_stale,updated_at&symbol=in.(HAS,ONS)').catch(() => ({ ok: false, data: null })),
        supabaseGet('user_presence?select=member_name,is_online,last_seen,device_info&order=last_seen.desc').catch(() => ({ ok: false, data: null })),
    ]);

    const issues = [];
    const health = healthRes.ok && healthRes.data && typeof healthRes.data === 'object' ? healthRes.data : null;
    if (!health || !health.ok) {
        issues.push({ key: 'ingestion_health', text: 'Fiyat motoru (/health) yanıt vermiyor veya sağlıksız!' });
    } else if (health.symbolsFresh < 2) {
        issues.push({ key: 'ingestion_stale', text: `Taze fiyat sayısı düşük: ${health.symbolsFresh}/2` });
    } else if (typeof health.lastQuoteAgoMs === 'number' && health.lastQuoteAgoMs > 120_000) {
        issues.push({ key: 'ingestion_frozen', text: `Fiyat akışı dondu (${Math.round(health.lastQuoteAgoMs / 1000)} sn)!` });
    }

    if (!webRes.ok || !webRes.data?.versionName) {
        issues.push({ key: 'web_manifest', text: 'kurmatik.net canlı manifest (web-latest.json) açılamıyor!' });
    }

    if (pm2.ok) {
        for (const needed of ['kurmatik-ingestion', 'kurmatik-bg-sync']) {
            const p = pm2.list.find((x) => x.name === needed);
            if (!p || p.status !== 'online') {
                issues.push({ key: `pm2_${needed}`, text: `Servis kapalı: ${needed} (${p ? p.status : 'yok'})` });
            }
        }
    }

    if (diskGb !== null && diskGb < 10) {
        issues.push({ key: 'disk_low', text: `Disk C: alanı azaldı (${diskGb} GB boş)!` });
    }

    const lrRows = lrRes.ok && Array.isArray(lrRes.data) ? lrRes.data : [];
    const staleLr = lrRows.filter((r) => r.is_stale || (Date.now() - Date.parse(r.updated_at || '')) > 5 * 60_000);
    if (!lrRes.ok || lrRows.length < 2) {
        issues.push({ key: 'supa_live_rates', text: 'Supabase live_rates okunamadı veya eksik!' });
    } else if (staleLr.length > 0) {
        issues.push({ key: 'supa_live_stale', text: `Supabase live_rates bayat: ${staleLr.map((r) => r.symbol).join(', ')}` });
    }

    const presenceRows = upRes.ok && Array.isArray(upRes.data) ? upRes.data : [];
    const tvRows = presenceRows.filter((p) => /Android TV/i.test(p.device_info || ''));
    const pcRows = presenceRows.filter((p) => /Windows PC Kiosk/i.test(p.device_info || ''));
    const recentCutoffMs = Date.now() - 2 * 3600_000;
    for (const tv of tvRows) {
        const seenMs = Date.parse(tv.last_seen || '');
        if (!Number.isFinite(seenMs) || seenMs < recentCutoffMs) continue;
        const dev = tv.device_info || '';
        const kMatch = dev.match(/Kurtarma:(\d+)/i);
        if (kMatch && Number(kMatch[1]) > 0) {
            issues.push({ key: `tv_kurtarma_${tv.member_name}`, text: `TV kurtarmaya düştü: ${tv.member_name} (Kurtarma:${kMatch[1]})` });
        }
        const rMatch = dev.match(/RAM\s+(\d+)\/(\d+)MB/i);
        if (rMatch) {
            const used = Number(rMatch[1]);
            const total = Number(rMatch[2]);
            if (total > 0 && used / total >= 0.8) {
                issues.push({ key: `tv_ram_${tv.member_name}`, text: `TV RAM yüksek: ${tv.member_name} (${used}/${total} MB - %${Math.round((used / total) * 100)})` });
            }
        }
    }

    return {
        health,
        webVersion: webRes.ok && webRes.data?.versionName ? `v${webRes.data.versionName} (${webRes.data.slot})` : 'ERR',
        quotes: quotesRes.ok && Array.isArray(quotesRes.data?.quotes) ? quotesRes.data.quotes : [],
        pm2,
        diskGb,
        lrRows,
        tvRows,
        pcRows,
        onlineTotal: presenceRows.filter((p) => p.is_online).length,
        issues,
    };
}

function formatStatusReport(snap, title = 'Kurmatik Anlık Durum') {
    const tr = getIstanbulNow();
    const lines = [
        `${snap.issues.length === 0 ? '✅' : '🚨'} ${title} (${tr.dateTr} ${tr.timeTr})`,
        `• Canlı Web: ${snap.webVersion}`,
        `• Fiyat motoru: ${snap.health?.ok ? `OK (${snap.health.symbolsFresh}/2 taze, ${snap.health.rssMb} MB)` : 'SORUNLU ❌'}`,
        `• Disk C: ${snap.diskGb !== null ? `${snap.diskGb} GB boş` : '—'}`,
        `• Çevrimiçi: ${snap.onlineTotal} cihaz (${snap.tvRows.filter((t) => t.is_online).length} TV canlı / ${snap.tvRows.length} TV kayıtlı, ${snap.pcRows.length} PC)`,
    ];
    for (const q of snap.quotes) {
        lines.push(`• ${q.symbol}: ${q.bid} / ${q.ask}${q.is_stale ? ' (BAYAT)' : ''}`);
    }
    if (snap.pm2.ok && snap.pm2.list.length > 0) {
        lines.push(`• Servisler: ${snap.pm2.list.map((p) => `${p.name}=${p.status}(${p.rssMb}MB)`).join(', ')}`);
    }
    if (snap.issues.length > 0) {
        lines.push('', '⚠️ Sorunlar:');
        for (const iss of snap.issues) lines.push(`- ${iss.text}`);
    } else {
        lines.push('', 'Sorun yok. Dükkan sağlam.');
    }
    return lines.join('\n');
}

function formatTvReport(snap) {
    if (snap.tvRows.length === 0) return 'TV kaydı bulunamadı.';
    const lines = [`📺 TV Filosu (${snap.tvRows.length} TV, ${snap.tvRows.filter((t) => t.is_online).length} şu an açık)`];
    for (const tv of snap.tvRows.slice(0, 20)) {
        const dev = tv.device_info || '';
        const apk = (dev.match(/v\d+\.\d+\.\d+/) || ['?'])[0];
        const ram = (dev.match(/RAM\s+\d+\/\d+MB/i) || ['RAM ?'])[0];
        const kurt = (dev.match(/Kurtarma:\d+/i) || ['Kurtarma:?'])[0];
        const flag = tv.is_online ? '🟢' : '⚪';
        lines.push(`${flag} ${tv.member_name} | ${apk} | ${ram} | ${kurt} | ${toTSI(tv.last_seen)}`);
    }
    return lines.join('\n');
}

function formatPriceReport(snap) {
    const lines = ['💰 Anlık Fiyat & Tazelik'];
    if (snap.quotes.length === 0) lines.push('Yerel API: yanıt yok ❌');
    for (const q of snap.quotes) {
        lines.push(`Yerel ${q.symbol}: ${q.bid} / ${q.ask} (${q.source}, ${q.is_stale ? 'BAYAT' : 'taze'})`);
    }
    lines.push('');
    if (snap.lrRows.length === 0) lines.push('Supabase live_rates: yanıt yok ❌');
    for (const r of snap.lrRows) {
        lines.push(`DB ${r.symbol}: ${r.bid} / ${r.ask} (${r.is_stale ? 'BAYAT' : 'taze'}, ${toTSI(r.updated_at)})`);
    }
    return lines.join('\n');
}

const activeAlerts = new Map();
const logOffsets = new Map();
let lastMorningSentDate = '';
let lastEveningSentDate = '';
let alertsTodayCount = 0;
let alertsTodayDate = '';

function resetDailyAlertCounter(tr) {
    if (alertsTodayDate !== tr.dateKey) {
        alertsTodayDate = tr.dateKey;
        alertsTodayCount = 0;
    }
}

function initLogOffsets() {
    for (const filePath of [INGESTION_ERR_LOG, BG_SYNC_ERR_LOG]) {
        try {
            logOffsets.set(filePath, fs.existsSync(filePath) ? fs.statSync(filePath).size : 0);
        } catch {
            logOffsets.set(filePath, 0);
        }
    }
}

function acknowledgeActiveAlerts() {
    let ackedCount = 0;
    for (const [key, entry] of Array.from(activeAlerts.entries())) {
        if (!entry.acked) {
            entry.acked = true;
            ackedCount += 1;
        }
        if (entry.transient) {
            activeAlerts.delete(key);
        }
    }
    return ackedCount;
}

async function raiseAlert(key, text, { transient = false } = {}) {
    const tr = getIstanbulNow();
    resetDailyAlertCounter(tr);
    if (!isInShift(tr.hour)) return;
    const now = Date.now();
    const prev = activeAlerts.get(key);
    if (!prev) {
        activeAlerts.set(key, {
            since: now,
            lastSentAt: now,
            sentCount: 1,
            acked: false,
            transient,
            text,
        });
        alertsTodayCount += 1;
        await sendTelegram(`🚨 UYARI [1/${ALERT_MAX_FAST_NAGS}] (${tr.timeTr})\n${text}\n\nSusturmak için /tamam yaz • Durum: /durum`);
    } else if (prev.text !== text) {
        prev.text = text;
        prev.acked = false;
        prev.sentCount = 1;
        prev.lastSentAt = now;
        alertsTodayCount += 1;
        await sendTelegram(`🚨 YENİ UYARI [1/${ALERT_MAX_FAST_NAGS}] (${tr.timeTr})\n${text}\n\nSusturmak için /tamam yaz • Durum: /durum`);
    }
}

async function processAlertNags() {
    const tr = getIstanbulNow();
    if (!isInShift(tr.hour)) return;
    const now = Date.now();
    for (const [key, entry] of Array.from(activeAlerts.entries())) {
        if (entry.acked) {
            if (entry.transient) activeAlerts.delete(key);
            continue;
        }
        if (entry.sentCount < ALERT_MAX_FAST_NAGS) {
            if (now - entry.lastSentAt >= ALERT_NAG_INTERVAL_MS) {
                entry.sentCount += 1;
                entry.lastSentAt = now;
                await sendTelegram(`🔔 HATIRLATMA [${entry.sentCount}/${ALERT_MAX_FAST_NAGS}] (${tr.timeTr})\n${entry.text}\n\nGördüysen /tamam yaz.`);
            }
        } else if (entry.transient) {
            activeAlerts.delete(key);
        } else if (now - entry.lastSentAt >= ALERT_REPEAT_COOLDOWN_MS) {
            entry.sentCount += 1;
            entry.lastSentAt = now;
            await sendTelegram(`🚨 DEVAM EDİYOR (${tr.timeTr})\n${entry.text}\n\nSusturmak için /tamam yaz • Kontrol: /durum`);
        }
    }
}

async function checkErrorLogFiles() {
    const sources = [
        { label: 'ingestion', filePath: INGESTION_ERR_LOG },
        { label: 'bg-sync', filePath: BG_SYNC_ERR_LOG },
    ];
    for (const { label, filePath } of sources) {
        try {
            if (!fs.existsSync(filePath)) continue;
            const stat = fs.statSync(filePath);
            let prevOffset = logOffsets.get(filePath) ?? stat.size;
            if (stat.size < prevOffset) prevOffset = 0; // logrotate reset
            if (stat.size === prevOffset) continue;
            const readLen = Math.min(stat.size - prevOffset, 16 * 1024);
            const startPos = stat.size - readLen;
            const fd = fs.openSync(filePath, 'r');
            const buf = Buffer.alloc(readLen);
            try {
                fs.readSync(fd, buf, 0, readLen, startPos);
            } finally {
                fs.closeSync(fd);
            }
            logOffsets.set(filePath, stat.size);
            const lines = buf.toString('utf8')
                .split(/\r?\n/)
                .map((l) => l.trim())
                .filter((l) => l && !l.includes('[DEP0190]') && /ERROR|FATAL|CRITICAL|WARN|Exception|HATA/i.test(l));
            if (lines.length === 0) continue;
            const tail = lines.slice(-3).map((l) => redact(l).slice(0, 220)).join('\n');
            await raiseAlert(`log_${label}`, `Yeni hata logu [${label}] (${lines.length} satır):\n${tail}`, { transient: true });
        } catch (err) {
            log('WARN', `Log okuma hatası (${label}): ${err.message}`);
        }
    }
}

async function runWatchdogTick() {
    const tr = getIstanbulNow();
    resetDailyAlertCounter(tr);

    const snap = await collectHealthSnapshot();
    const currentKeys = new Set(snap.issues.map((i) => i.key));

    // Sabah 07:00 mesai başlangıç özeti (günde 1 kez)
    if (tr.hour === SHIFT_START_HOUR && tr.minute < 15 && lastMorningSentDate !== tr.dateKey) {
        lastMorningSentDate = tr.dateKey;
        await sendTelegram(formatStatusReport(snap, '🌅 Günaydın — 07:00 Mesai Başladı'));
    }

    // Akşam 19:00 mesai bitiş özeti (günde 1 kez)
    if (tr.hour === SHIFT_END_HOUR && tr.minute < 15 && lastEveningSentDate !== tr.dateKey) {
        lastEveningSentDate = tr.dateKey;
        await sendTelegram(formatStatusReport(snap, `🌙 Gün Sonu — 19:00 Mesai Bitti (Bugün ${alertsTodayCount} uyarı)`));
    }

    // Sadece 07:00-19:00 mesaisinde otomatik alarm gönder
    if (!isInShift(tr.hour)) return;

    for (const iss of snap.issues) {
        await raiseAlert(iss.key, iss.text, { transient: false });
    }

    for (const [key, prev] of Array.from(activeAlerts.entries())) {
        if (prev.transient) continue;
        if (!currentKeys.has(key)) {
            activeAlerts.delete(key);
            await sendTelegram(`✅ Düzeldi (${tr.timeTr})\n${prev.text}`);
        }
    }
}

async function handleCommand(rawText, chatId) {
    const text = String(rawText || '').trim();
    const [cmdRaw, argRaw = ''] = text.split(/\s+/);
    const cmd = cmdRaw.toLowerCase().split('@')[0];
    const arg = argRaw.toLowerCase();
    const ackedCount = acknowledgeActiveAlerts();

    if (cmd === '/tamam' || cmd === '/ok' || cmd === '/goruldu' || cmd === '/sustur') {
        await sendTelegram(
            ackedCount > 0
                ? `👍 ${ackedCount} aktif alarm susturuldu. Sorun sürerse 30 dk sonra tek hatırlatma gelir.`
                : '👍 Şu an aktif bekleyen alarm yok.',
            chatId
        );
        return;
    }

    if (cmd === '/start' || cmd === '/yardim' || cmd === '/help') {
        await sendTelegram([
            '🤖 Kurmatik Admin Bekçi Botu',
            `Mesai: TR ${String(SHIFT_START_HOUR).padStart(2, '0')}:00 – ${String(SHIFT_END_HOUR).padStart(2, '0')}:00`,
            '• Hata logları: 15 sn içinde anlık bildirim',
            `• Tekrar uyarı: sen yazana kadar 2 dk arayla ${ALERT_MAX_FAST_NAGS} kez`,
            '',
            'Komutlar:',
            '/durum — Site, fiyat motoru, disk, sürüm',
            '/tvler — TV listesi, RAM, Kurtarma',
            '/fiyat — Anlık HAS / ONS ve DB tazelik',
            '/log — Son hata / uyarı satırları',
            '/yedek — Son gece yedeği durumu',
            '/tamam — Çalan alarmı sustur',
            '/yenidenbaslat ingestion — Fiyat motorunu yenile',
            '/yenidenbaslat bg-sync — Yayın bekçisini yenile',
        ].join('\n'), chatId);
        return;
    }

    if (cmd === '/durum') {
        const snap = await collectHealthSnapshot();
        await sendTelegram(formatStatusReport(snap), chatId);
        return;
    }

    if (cmd === '/tvler') {
        const snap = await collectHealthSnapshot();
        await sendTelegram(formatTvReport(snap), chatId);
        return;
    }

    if (cmd === '/fiyat') {
        const snap = await collectHealthSnapshot();
        await sendTelegram(formatPriceReport(snap), chatId);
        return;
    }

    if (cmd === '/yedek') {
        const txt = await readBackupStatus();
        await sendTelegram(`💾 Gece Yedeği\n${txt}`, chatId);
        return;
    }

    if (cmd === '/log') {
        const ing = readTailLines(INGESTION_ERR_LOG, 6);
        const bg = readTailLines(BG_SYNC_ERR_LOG, 4);
        const out = [
            '📋 Son Hata / Uyarı Logları',
            '',
            '[ingestion]',
            ...(ing.length ? ing : ['(boş)']),
            '',
            '[bg-sync]',
            ...(bg.length ? bg : ['(boş)']),
        ];
        await sendTelegram(out.join('\n'), chatId);
        return;
    }

    if (cmd === '/yenidenbaslat') {
        const target = ALLOWED_RESTART_TARGETS[arg];
        if (!target) {
            await sendTelegram('Kullanım:\n/yenidenbaslat ingestion\n/yenidenbaslat bg-sync', chatId);
            return;
        }
        await sendTelegram(`⏳ Yeniden başlatılıyor: ${target}...`, chatId);
        const res = await runExec(PM2_CMD, ['restart', target], 20_000);
        if (res.ok) {
            await sendTelegram(`✅ ${target} yeniden başlatıldı.`, chatId);
        } else {
            await sendTelegram(`❌ ${target} yeniden başlatılamadı: ${redact(res.stderr || res.err?.message || 'hata').slice(0, 200)}`, chatId);
        }
        return;
    }

    await sendTelegram('Bilinmeyen komut. Liste için /yardim yaz.', chatId);
}

let stopping = false;
let pollOffset = 0;

async function pollLoop() {
    while (!stopping) {
        try {
            const url = `https://api.telegram.org/bot${BOT_TOKEN}/getUpdates?timeout=${LONG_POLL_TIMEOUT_SEC}&offset=${pollOffset}&allowed_updates=${encodeURIComponent('["message"]')}`;
            const res = await fetchJson(url, {}, (LONG_POLL_TIMEOUT_SEC + 10) * 1000);
            if (!res.ok) {
                log('WARN', `getUpdates HTTP ${res.status}`);
                await new Promise((r) => setTimeout(r, 5_000));
                continue;
            }
            const updates = Array.isArray(res.data?.result) ? res.data.result : [];
            for (const upd of updates) {
                if (typeof upd.update_id === 'number') {
                    pollOffset = upd.update_id + 1;
                }
                const msg = upd.message;
                if (!msg || !msg.text) continue;
                const chatId = String(msg.chat?.id ?? '');
                const fromId = String(msg.from?.id ?? '');
                const chatType = msg.chat?.type;
                if (chatType !== 'private' || chatId !== ADMIN_CHAT_ID || fromId !== ADMIN_CHAT_ID) {
                    log('WARN', 'Yetkisiz Telegram mesajı yoksayıldı.');
                    continue;
                }
                await handleCommand(msg.text, chatId);
            }
        } catch (err) {
            if (!stopping) {
                log('WARN', `Polling hatası: ${err.message}`);
                await new Promise((r) => setTimeout(r, 5_000));
            }
        }
    }
}

async function main() {
    if (!BOT_TOKEN || !ADMIN_CHAT_ID) {
        log('INFO', 'TELEGRAM_BOT_TOKEN veya TELEGRAM_ADMIN_CHAT_ID tanımlı değil (ingestion/.env). Bekçi bekleme modunda; ayarlanınca yeniden başlatın.');
        setInterval(() => {}, 3600_000);
        return;
    }

    initLogOffsets();
    log('INFO', `Kurmatik Admin Telegram Botu başladı (Mesai: TR ${SHIFT_START_HOUR}:00-${SHIFT_END_HOUR}:00, 15 sn hata logu, 2 dk x ${ALERT_MAX_FAST_NAGS} tekrar uyarı).`);
    await sendTelegram(`🤖 Bekçi bot güncellendi!\n• Hata logları 15 sn içinde anlık düşer\n• Sen /tamam veya başka komut yazana kadar 2 dk arayla ${ALERT_MAX_FAST_NAGS} kez uyarır.`);

    setInterval(() => {
        runWatchdogTick().catch((err) => log('WARN', `Watchdog hatası: ${err.message}`));
    }, SHIFT_CHECK_INTERVAL_MS);

    setInterval(() => {
        checkErrorLogFiles()
            .then(() => processAlertNags())
            .catch((err) => log('WARN', `Log bekçisi hatası: ${err.message}`));
    }, LOG_WATCH_INTERVAL_MS);

    runWatchdogTick().catch((err) => log('WARN', `İlk watchdog kontrolü hatası: ${err.message}`));
    await pollLoop();
}

process.on('SIGINT', () => { stopping = true; process.exit(0); });
process.on('SIGTERM', () => { stopping = true; process.exit(0); });

main().catch((err) => {
    log('ERROR', `Başlatma hatası: ${err.message}`);
    process.exit(1);
});
