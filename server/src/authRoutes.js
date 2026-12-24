import crypto from 'node:crypto';
import { pool, getJwtSecret, resolveActiveActor } from './db.js';
import { signJwt } from './jwt.js';

export function extractClientIp(req) {
    const remote = req.socket?.remoteAddress || 'unknown';
    const isLoopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    if (isLoopback) {
        const xReal = req.headers['x-real-ip'];
        if (typeof xReal === 'string' && xReal.trim()) return xReal.trim();
        const xFwd = req.headers['x-forwarded-for'];
        if (typeof xFwd === 'string' && xFwd.trim()) return xFwd.split(',')[0].trim();
    }
    return remote;
}

function normalizeLookupIdentifier(raw) {
    const clean = String(raw || '').trim();
    if (!clean) return '';
    // '@kurmatik.local' sentetik e-postalarını gerçek kullanıcı adına çevir
    if (clean.toLowerCase().endsWith('@kurmatik.local')) {
        return clean.slice(0, -'@kurmatik.local'.length);
    }
    return clean;
}

function buildAuthUserObject(member) {
    const email = (member.email && String(member.email).trim())
        ? String(member.email).trim()
        : `${member.username}@kurmatik.local`;
    return {
        id: String(member.id),
        email,
        role: 'authenticated',
        user_metadata: {
            name: member.name,
            username: member.username,
            role: member.role,
            shop_name: member.shop_name ?? '',
        },
    };
}

export async function handleAuthRoute(req, res, pathname, body) {
    const clientIp = extractClientIp(req);
    const jwtSecret = getJwtSecret();

    // 1. POST /api/auth/login (signInWithPassword ve doğrudan kullanıcı adı girişi)
    if (req.method === 'POST' && pathname === '/api/auth/login') {
        const rawId = body?.identifier || body?.email || '';
        const password = typeof body?.password === 'string' ? body.password : '';
        const cleanId = normalizeLookupIdentifier(rawId);

        if (!cleanId || !password) {
            return sendJson(res, 400, { data: { user: null, session: null }, error: { message: 'Kullanıcı adı ve şifre zorunludur.' } });
        }

        try {
            const { rows } = await pool.query(
                'SELECT * FROM public.verify_member_credentials_local($1, $2, $3)',
                [cleanId, password, clientIp]
            );
            const matched = rows[0];
            if (!matched) {
                return sendJson(res, 401, {
                    data: { user: null, session: null },
                    error: { message: 'Invalid login credentials' },
                });
            }
            if (matched.status === 'Pasif') {
                return sendJson(res, 403, {
                    data: { user: null, session: null },
                    error: { message: 'Hesabınız pasif durumdadır. Yöneticinizle iletişime geçin.' },
                });
            }

            const userObj = buildAuthUserObject(matched);
            const accessToken = signJwt(
                { sub: String(matched.id), role: matched.role, username: matched.username, email: userObj.email },
                jwtSecret
            );

            return sendJson(res, 200, {
                data: {
                    user: userObj,
                    session: {
                        access_token: accessToken,
                        token_type: 'bearer',
                        user: userObj,
                    },
                    member: matched,
                },
                error: null,
            });
        } catch (err) {
            const msg = String(err?.message || '');
            if (msg.includes('TOO_MANY_ATTEMPTS')) {
                return sendJson(res, 429, {
                    data: { user: null, session: null },
                    error: { message: msg },
                });
            }
            console.error('[kurmatik-api] Login hatası:', msg);
            return sendJson(res, 500, {
                data: { user: null, session: null },
                error: { message: 'Kimlik doğrulama sırasında sunucu hatası oluştu.' },
            });
        }
    }

    // 2. POST /api/auth/signup (Register.tsx ve MemberManagement.tsx 2 aşamalı kayıt ön-yetkilendirmesi)
    if (req.method === 'POST' && pathname === '/api/auth/signup') {
        const rawEmail = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
        const password = typeof body?.password === 'string' ? body.password : '';
        const meta = (body?.options?.data && typeof body.options.data === 'object') ? body.options.data : {};
        const cleanUsername = typeof meta.username === 'string' ? meta.username.trim() : normalizeLookupIdentifier(rawEmail);

        if (!rawEmail || !password || password.length < 6) {
            return sendJson(res, 400, {
                data: { user: null, session: null },
                error: { message: 'Geçerli e-posta ve şifre gereklidir.' },
            });
        }

        try {
            const { rows: existing } = await pool.query(
                `SELECT id, name, username, role, status, shop_name, email
                 FROM public.members
                 WHERE lower(email) = lower($1) OR lower(username) = lower($2)
                 LIMIT 1`,
                [rawEmail, cleanUsername]
            );

            if (existing.length > 0) {
                // Mevcut üye şifresi eşleşiyorsa (ör. eski oturum kurtarma) JWT ver, aksi halde already_exists döndür
                const { rows: verified } = await pool.query(
                    'SELECT * FROM public.verify_member_credentials_local($1, $2, $3)',
                    [existing[0].username, password, clientIp]
                ).catch(() => ({ rows: [] }));

                if (verified[0] && verified[0].status === 'Aktif') {
                    const userObj = buildAuthUserObject(verified[0]);
                    const accessToken = signJwt(
                        { sub: String(verified[0].id), role: verified[0].role, username: verified[0].username, email: userObj.email },
                        jwtSecret
                    );
                    return sendJson(res, 200, {
                        data: { user: userObj, session: { access_token: accessToken, token_type: 'bearer', user: userObj } },
                        error: null,
                    });
                }

                return sendJson(res, 409, {
                    data: { user: null, session: null },
                    error: { code: 'user_already_exists', message: 'User already registered' },
                });
            }

            const newId = crypto.randomUUID();
            const userObj = {
                id: newId,
                email: rawEmail,
                role: 'authenticated',
                user_metadata: meta,
            };
            // 5 dakikalık kayıt ekleme yetki jetonu (yalnızca kendi UUID'si ve role='Üye' ile tek INSERT yapabilir)
            const regToken = signJwt(
                { sub: newId, scope: 'registration_insert', email: rawEmail },
                jwtSecret,
                300
            );

            return sendJson(res, 200, {
                data: {
                    user: userObj,
                    session: {
                        access_token: regToken,
                        token_type: 'bearer',
                        user: userObj,
                    },
                },
                error: null,
            });
        } catch (err) {
            console.error('[kurmatik-api] Signup hatası:', err.message);
            return sendJson(res, 500, {
                data: { user: null, session: null },
                error: { message: 'Kayıt ön doğrulaması başarısız oldu.' },
            });
        }
    }

    // 3. GET /api/auth/session (F5 yenilemesinde aktif JWT + canlı veritabanı doğrulaması)
    if (req.method === 'GET' && pathname === '/api/auth/session') {
        const actor = await resolveActiveActor(req.headers.authorization, req.headers['x-ingestion-token'], req.socket?.remoteAddress);
        if (!actor.id || actor.role === 'anon' || actor.role === 'pending_registration') {
            return sendJson(res, 200, { data: { session: null, user: null }, error: null });
        }

        const userObj = buildAuthUserObject(actor);
        const rawToken = req.headers.authorization.slice('Bearer '.length).trim();
        return sendJson(res, 200, {
            data: {
                user: userObj,
                session: {
                    access_token: rawToken,
                    token_type: 'bearer',
                    user: userObj,
                },
                member: {
                    id: actor.id,
                    name: actor.name,
                    username: actor.username,
                    role: actor.role,
                    status: 'Aktif',
                    shop_name: actor.shop_name,
                    email: actor.email,
                },
            },
            error: null,
        });
    }

    // 4. POST /api/auth/update-user (Kullanıcının kendi şifresini güncellemesi)
    if (req.method === 'POST' && pathname === '/api/auth/update-user') {
        const actor = await resolveActiveActor(req.headers.authorization, req.headers['x-ingestion-token'], req.socket?.remoteAddress);
        if (!actor.id || actor.role === 'anon' || actor.role === 'pending_registration') {
            return sendJson(res, 401, { data: { user: null }, error: { message: 'Oturum doğrulanamadı.' } });
        }
        const newPw = typeof body?.password === 'string' ? body.password.trim() : '';
        if (newPw.length < 6) {
            return sendJson(res, 400, { data: { user: null }, error: { message: 'Şifre en az 6 karakter olmalıdır.' } });
        }

        await pool.query(
            "UPDATE public.members SET password = crypt($1, gen_salt('bf', 10)) WHERE id = $2",
            [newPw, actor.id]
        );
        return sendJson(res, 200, { data: { user: buildAuthUserObject(actor) }, error: null });
    }

    return false;
}

function sendJson(res, status, payload) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
    return true;
}
