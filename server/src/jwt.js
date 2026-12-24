import crypto from 'node:crypto';

function base64UrlEncode(buf) {
    return Buffer.from(buf)
        .toString('base64')
        .replace(/=/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_');
}

function base64UrlDecode(str) {
    const padded = str.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    return Buffer.from(padded + '='.repeat(padLen), 'base64');
}

export function signJwt(payload, secret, expiresInSeconds = 30 * 24 * 3600) {
    if (!secret || secret.length < 32) {
        throw new Error('JWT_SECRET en az 32 karakter olmalıdır.');
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const header = { alg: 'HS256', typ: 'JWT' };
    const fullPayload = {
        ...payload,
        iat: nowSec,
        exp: nowSec + expiresInSeconds,
    };
    const encodedHeader = base64UrlEncode(JSON.stringify(header));
    const encodedPayload = base64UrlEncode(JSON.stringify(fullPayload));
    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const sig = crypto.createHmac('sha256', secret).update(signingInput).digest();
    return `${signingInput}.${base64UrlEncode(sig)}`;
}

export function verifyJwt(token, secret) {
    if (!token || typeof token !== 'string' || !secret) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [encodedHeader, encodedPayload, encodedSig] = parts;

    try {
        const header = JSON.parse(base64UrlDecode(encodedHeader).toString('utf8'));
        if (header.alg !== 'HS256') return null;

        const signingInput = `${encodedHeader}.${encodedPayload}`;
        const expectedSig = crypto.createHmac('sha256', secret).update(signingInput).digest();
        const actualSig = base64UrlDecode(encodedSig);
        if (expectedSig.length !== actualSig.length || !crypto.timingSafeEqual(expectedSig, actualSig)) {
            return null;
        }

        const payload = JSON.parse(base64UrlDecode(encodedPayload).toString('utf8'));
        const nowSec = Math.floor(Date.now() / 1000);
        if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
            return null;
        }
        return payload;
    } catch {
        return null;
    }
}
