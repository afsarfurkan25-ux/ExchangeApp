import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(__dirname, '..', '.env');

if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath });
}

const { Pool } = pg;

// PostgreSQL NUMERIC (OID 1700) değerlerini JavaScript Number/String uyumuna uygun tut
export const pool = new Pool({
    host: process.env.KURMATIK_DB_HOST || '127.0.0.1',
    port: Number(process.env.KURMATIK_DB_PORT || 5432),
    database: process.env.KURMATIK_DB_NAME || 'kurmatik_db',
    user: process.env.KURMATIK_DB_USER || 'kurmatik_app',
    password: process.env.KURMATIK_DB_PASSWORD || '',
    max: 15,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
});

pool.on('error', (err) => {
    console.error('[kurmatik-api] PostgreSQL havuz hatası:', err.message);
});

export function getJwtSecret() {
    return process.env.KURMATIK_JWT_SECRET || '';
}

export function getIngestionToken() {
    return process.env.KURMATIK_INGESTION_TOKEN || '';
}

/**
 * Doğrulanmış JWT üzerindeki kullanıcının veritabanında hâlâ mevcut ve 'Aktif' olduğunu teyit eder.
 * Silinmiş veya 'Pasif' yapılmış üyelerin eski JWT ile işlem yapmasını anında engeller.
 */
export async function resolveActiveActor(authHeader, ingestionHeader, remoteAddress) {
    const ingToken = getIngestionToken();
    const isLoopback = remoteAddress === '127.0.0.1' || remoteAddress === '::1' || remoteAddress === '::ffff:127.0.0.1';
    if (isLoopback && ingToken && ingestionHeader && ingestionHeader === ingToken) {
        return { role: 'service_role', id: 'system-ingestion', username: 'ingestion', isManager: true, isStrictAdmin: true, isService: true };
    }

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return { role: 'anon', id: null, username: null, isManager: false, isStrictAdmin: false, isService: false };
    }

    const token = authHeader.slice('Bearer '.length).trim();
    const secret = getJwtSecret();
    const { verifyJwt } = await import('./jwt.js');
    const claims = verifyJwt(token, secret);
    if (!claims || !claims.sub) {
        return { role: 'anon', id: null, username: null, isManager: false, isStrictAdmin: false, isService: false };
    }

    const { rows } = await pool.query(
        'SELECT id, name, username, role, status, shop_name, email FROM public.members WHERE id = $1 LIMIT 1',
        [String(claims.sub)]
    );
    const member = rows[0];
    if (!member || member.status !== 'Aktif') {
        return { role: 'anon', id: null, username: null, isManager: false, isStrictAdmin: false, isService: false };
    }

    return {
        role: member.role, // 'Admin' | 'Yönetici' | 'Üye'
        id: String(member.id),
        name: member.name,
        username: member.username,
        email: member.email,
        shop_name: member.shop_name,
        isManager: member.role === 'Admin' || member.role === 'Yönetici',
        isStrictAdmin: member.role === 'Admin',
        isService: false,
    };
}
