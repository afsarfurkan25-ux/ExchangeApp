import http from 'node:http';
import { pool } from './db.js';
import { createWsHub } from './wsHub.js';
import { handleAuthRoute } from './authRoutes.js';
import { handleQueryRoute, handleRpcRoute } from './dataRoutes.js';

const HOST = process.env.API_HOST || '127.0.0.1';
const PORT = Number(process.env.API_PORT || 4100);
const MAX_BODY_BYTES = 1024 * 1024; // 1 MB istek gövde sınırı (DoS koruması)
const startedAt = Date.now();

const ALLOWED_ORIGINS = new Set([
    'https://kurmatik.net',
    'https://www.kurmatik.net',
    'https://localhost',
    'http://localhost',
    'capacitor://localhost',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
]);

function applyCorsHeaders(req, res) {
    const origin = req.headers.origin;
    if (origin && (ALLOWED_ORIGINS.has(origin) || origin.startsWith('http://localhost:') || origin === 'null')) {
        // origin === 'null' yalnızca Electron file:// protokolü için gereklidir
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
    } else if (!origin) {
        res.setHeader('Access-Control-Allow-Origin', 'https://kurmatik.net');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Ingestion-Token');
    res.setHeader('Access-Control-Max-Age', '86400');
}

function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
            resolve({});
            return;
        }
        const chunks = [];
        let total = 0;
        req.on('data', (chunk) => {
            total += chunk.length;
            if (total > MAX_BODY_BYTES) {
                req.destroy();
                reject(new Error('PAYLOAD_TOO_LARGE'));
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            if (chunks.length === 0) {
                resolve({});
                return;
            }
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            } catch {
                reject(new Error('INVALID_JSON'));
            }
        });
        req.on('error', reject);
    });
}

let wsHub = null;

const server = http.createServer(async (req, res) => {
    applyCorsHeaders(req, res);

    if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
    }

    let pathname = '/';
    try {
        pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    } catch {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Malformed URL' }));
        return;
    }

    if (req.method === 'GET' && (pathname === '/api/healthz' || pathname === '/healthz')) {
        try {
            await pool.query('SELECT 1');
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({
                ok: true,
                service: 'kurmatik-api',
                db: 'kurmatik_db',
                uptimeSec: Math.round((Date.now() - startedAt) / 1000),
                wsClients: wsHub ? wsHub.clientCount() : 0,
                rssMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1)),
            }));
        } catch (err) {
            res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, error: err.message }));
        }
        return;
    }

    let body;
    try {
        body = await readJsonBody(req);
    } catch (err) {
        const code = err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
        res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ data: null, error: { message: err.message } }));
        return;
    }

    if (pathname.startsWith('/api/auth/')) {
        const handled = await handleAuthRoute(req, res, pathname, body);
        if (handled) return;
    }

    if (req.method === 'POST' && pathname === '/api/query') {
        await handleQueryRoute(req, res, body, wsHub);
        return;
    }

    if (req.method === 'POST' && pathname === '/api/rpc') {
        await handleRpcRoute(req, res, body, wsHub);
        return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Not found' }));
});

wsHub = createWsHub(server);

// 15 dakikada bir yetim oturum ve 90 günlük log temizliğini doğrudan yerel DB üzerinde çalıştır
const maintenanceTimer = setInterval(() => {
    pool.query('SELECT public.cleanup_stale_sessions_and_logs()').catch((err) => {
        console.warn('[kurmatik-api] Bakım temizliği uyarısı:', err.message);
    });
}, 15 * 60 * 1000);

server.listen(PORT, HOST, () => {
    console.log(`[kurmatik-api] İzole yerel sunucu aktif: http://${HOST}:${PORT} (WebSocket: ws://${HOST}:${PORT}/ws)`);
});

async function shutdown(signal) {
    console.log(`[kurmatik-api] ${signal} alındı, temiz kapatılıyor...`);
    clearInterval(maintenanceTimer);
    if (wsHub) wsHub.close();
    server.close(async () => {
        await pool.end().catch(() => {});
        process.exit(0);
    });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
