import { WebSocketServer, WebSocket } from 'ws';
import { verifyJwt } from './jwt.js';
import { getJwtSecret } from './db.js';

export function createWsHub(httpServer) {
    const wss = new WebSocketServer({ server: httpServer, path: '/ws' });
    const clients = new Set();

    wss.on('connection', (ws, req) => {
        ws.isAlive = true;
        ws.actorRole = 'anon';
        ws.actorId = null;

        try {
            const url = new URL(req.url || '/ws', 'http://127.0.0.1');
            const token = url.searchParams.get('token');
            if (token) {
                const claims = verifyJwt(token, getJwtSecret());
                if (claims?.sub) {
                    ws.actorId = String(claims.sub);
                    ws.actorRole = String(claims.role || 'Üye');
                }
            }
        } catch {
            // ignore malformed token query
        }

        clients.add(ws);

        ws.on('pong', () => {
            ws.isAlive = true;
        });

        ws.on('message', (raw) => {
            try {
                const msg = JSON.parse(String(raw));
                if (msg?.type === 'auth' && typeof msg.token === 'string') {
                    const claims = verifyJwt(msg.token, getJwtSecret());
                    if (claims?.sub) {
                        ws.actorId = String(claims.sub);
                        ws.actorRole = String(claims.role || 'Üye');
                    } else {
                        ws.actorId = null;
                        ws.actorRole = 'anon';
                    }
                    return;
                }

                // İstemci broadcast mesajları (yalnızca Admin / Yönetici yetkili oturumlardan kabul edilir)
                if (msg?.type === 'broadcast' && (ws.actorRole === 'Admin' || ws.actorRole === 'Yönetici')) {
                    const out = JSON.stringify({
                        type: 'broadcast',
                        channel: String(msg.channel || 'exchange-core'),
                        event: String(msg.event || 'data-update'),
                        payload: msg.payload ?? {},
                    });
                    for (const c of clients) {
                        if (c.readyState === WebSocket.OPEN) {
                            c.send(out);
                        }
                    }
                }
            } catch {
                // ignore malformed frames
            }
        });

        ws.on('close', () => {
            clients.delete(ws);
        });

        ws.on('error', () => {
            clients.delete(ws);
        });
    });

    // 25 sn kalp atışı: kopmuş TV / Wi-Fi zombi soketlerini temizle
    const pingTimer = setInterval(() => {
        for (const ws of clients) {
            if (!ws.isAlive) {
                clients.delete(ws);
                try { ws.terminate(); } catch { /* ignore */ }
                continue;
            }
            ws.isAlive = false;
            try { ws.ping(); } catch { /* ignore */ }
        }
    }, 25_000);

    function emitTableChange(table, eventType, newRow = null, oldRow = null) {
        if (clients.size === 0) return;

        // Hassas tablolarda parola hash alanı veya izole kiracı verisi sızmaması için filtre uygula
        const safeNew = sanitizeWsRow(table, newRow);
        const safeOld = sanitizeWsRow(table, oldRow);

        const frame = JSON.stringify({
            type: 'postgres_changes',
            schema: 'public',
            table,
            eventType,
            new: safeNew,
            old: safeOld,
        });

        const isPublicBroadcastTable =
            table === 'settings' ||
            table === 'rates' ||
            table === 'ticker_items' ||
            table === 'live_rates' ||
            table === 'announcements';

        for (const ws of clients) {
            if (ws.readyState !== WebSocket.OPEN) continue;
            if (isPublicBroadcastTable) {
                // Giriş yapmamış vitrinlere yalnızca 'Tüm Vitrinler (TV)' duyurularını gönder
                if (
                    table === 'announcements' &&
                    eventType === 'INSERT' &&
                    ws.actorRole === 'anon' &&
                    safeNew?.target_group !== 'Tüm Vitrinler (TV)'
                ) {
                    continue;
                }
                ws.send(frame);
            } else if (ws.actorRole === 'Admin' || ws.actorRole === 'Yönetici') {
                ws.send(frame);
            } else if (ws.actorId) {
                const ownerId = safeNew?.member_id ?? safeNew?.user_id ?? safeNew?.id ?? safeOld?.member_id ?? safeOld?.id;
                if (ownerId && String(ownerId) === ws.actorId) {
                    ws.send(frame);
                }
            }
        }
    }

    function emitSystemBroadcast(event, payload, channel = 'exchange-core') {
        if (clients.size === 0) return;
        const frame = JSON.stringify({ type: 'broadcast', channel, event, payload });
        for (const ws of clients) {
            if (ws.readyState === WebSocket.OPEN) {
                ws.send(frame);
            }
        }
    }

    function sanitizeWsRow(table, row) {
        if (!row || typeof row !== 'object') return row;
        if (table === 'members') {
            const { password: _pw, ...rest } = row;
            return rest;
        }
        return row;
    }

    return {
        emitTableChange,
        emitSystemBroadcast,
        clientCount: () => clients.size,
        close: () => {
            clearInterval(pingTimer);
            wss.close();
        },
    };
}
