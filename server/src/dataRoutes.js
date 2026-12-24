import { pool, resolveActiveActor } from './db.js';
import { extractClientIp } from './authRoutes.js';

/**
 * Her tablo için kesin sütun beyaz listesi (SQL Identifier Injection %100 imkansız).
 */
const TABLE_SCHEMAS = {
    settings: {
        pk: ['id'],
        cols: new Set([
            'id', 'shop_name', 'scrolling_text', 'info_panel_text', 'is_api_mode',
            'margin', 'margin_sell', 'margin_type', 'display_font_size', 'qr_url', 'updated_at',
        ]),
    },
    rates: {
        pk: ['id'],
        cols: new Set([
            'id', 'name', 'buy', 'sell', 'type', 'change', 'is_visible', 'is_stale',
            'live_symbol', 'is_manual', 'margin_type', 'margin_buy', 'margin_sell',
            'source', 'auto_updated_at', 'order_index', 'updated_at',
        ]),
    },
    ticker_items: {
        pk: ['id'],
        cols: new Set([
            'id', 'name', 'value', 'change', 'is_up', 'is_visible', 'live_symbol', 'order_index', 'updated_at',
        ]),
    },
    live_rates: {
        pk: ['symbol'],
        cols: new Set([
            'symbol', 'bid', 'ask', 'prev_close', 'change_pct', 'category',
            'source', 'upstream_symbol', 'is_stale', 'fetched_at', 'updated_at',
        ]),
    },
    members: {
        pk: ['id'],
        cols: new Set([
            'id', 'name', 'username', 'password', 'role', 'status', 'shop_name', 'email', 'created_at',
        ]),
        // Parola hash sütunu hiçbir SELECT sorgusunda dışarıya döndürülmez!
        readableCols: [
            'id', 'name', 'username', 'role', 'status', 'shop_name', 'email', 'created_at',
        ],
    },
    member_settings: {
        pk: ['member_id'],
        cols: new Set([
            'member_id', 'shop_name', 'scrolling_text', 'qr_url', 'display_font_size',
            'margin_type', 'margin_buy', 'margin_sell', 'rate_overrides', 'updated_at',
        ]),
    },
    history_logs: {
        pk: ['id'],
        cols: new Set([
            'id', 'item_name', 'item_type', 'old_buy', 'old_sell', 'new_buy', 'new_sell',
            'user_name', 'user_role', 'item_group', 'source', 'batch_id', 'created_at',
        ]),
    },
    user_sessions: {
        pk: ['id'],
        cols: new Set([
            'id', 'member_id', 'login_time', 'logout_time', 'ip_address', 'device_info', 'is_active',
        ]),
    },
    user_presence: {
        pk: ['member_id'],
        cols: new Set([
            'member_id', 'member_name', 'member_role', 'is_online', 'last_seen', 'login_time', 'device_info',
        ]),
    },
    activities: {
        pk: ['id'],
        cols: new Set([
            'id', 'member_id', 'user_name', 'type', 'icon', 'text_content', 'created_at',
        ]),
    },
    announcements: {
        pk: ['id'],
        cols: new Set([
            'id', 'title', 'message', 'type', 'target_group', 'options', 'created_by', 'created_at',
        ]),
    },
    user_notifications: {
        pk: ['id'],
        cols: new Set([
            'id', 'user_id', 'announcement_id', 'is_read', 'created_at',
        ]),
    },
};

function assertValidCol(schema, col) {
    if (typeof col !== 'string' || !schema.cols.has(col)) {
        throw new Error(`Geçersiz sütun adı: ${String(col)}`);
    }
    return `"${col}"`;
}

function buildSelectList(table, schema, rawSelect, tableAlias = '') {
    const prefix = tableAlias ? `${tableAlias}.` : '';

    if (table === 'members') {
        const requested = (!rawSelect || rawSelect.trim() === '*')
            ? schema.readableCols
            : rawSelect.split(',').map((s) => s.trim()).filter((c) => c && c !== 'password' && schema.cols.has(c));
        const safeCols = requested.length > 0 ? requested : ['id'];
        return safeCols.map((c) => `${prefix}"${c}"`).join(', ');
    }

    if (!rawSelect || rawSelect.trim() === '*') {
        return `${prefix}*`;
    }

    const cols = rawSelect
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s && !s.includes('('));
    if (cols.length === 0) return `${prefix}*`;
    return cols.map((c) => `${prefix}${assertValidCol(schema, c)}`).join(', ');
}

function buildWhereClause(schema, filters, forcedFilters, params, tableAlias = '') {
    const prefix = tableAlias ? `${tableAlias}.` : '';
    const allFilters = [...(Array.isArray(filters) ? filters : []), ...forcedFilters];
    if (allFilters.length === 0) return '';

    const clauses = [];
    for (const f of allFilters) {
        if (!f || typeof f !== 'object') continue;
        if (f.op === 'eq') {
            const colSql = `${prefix}${assertValidCol(schema, f.col)}`;
            if (f.val === null) {
                clauses.push(`${colSql} IS NULL`);
            } else {
                params.push(f.val);
                clauses.push(`${colSql} = $${params.length}`);
            }
        } else if (f.op === 'neq') {
            const colSql = `${prefix}${assertValidCol(schema, f.col)}`;
            if (f.val === null) {
                clauses.push(`${colSql} IS NOT NULL`);
            } else {
                params.push(f.val);
                clauses.push(`${colSql} <> $${params.length}`);
            }
        } else if (f.op === 'in') {
            const colSql = `${prefix}${assertValidCol(schema, f.col)}`;
            const arr = Array.isArray(f.val) ? f.val : [];
            if (arr.length === 0) {
                clauses.push('FALSE');
            } else {
                params.push(arr);
                clauses.push(`${colSql} = ANY($${params.length})`);
            }
        } else if (f.op === 'or' && typeof f.expr === 'string') {
            // Ör: "target_group.eq.Tüm Üyeler,target_group.eq.Standart Üye"
            const subParts = f.expr.split(',').map((s) => s.trim()).filter(Boolean);
            const orClauses = [];
            for (const sp of subParts) {
                const m = sp.match(/^([a-z_]+)\.eq\.(.+)$/);
                if (m && schema.cols.has(m[1])) {
                    params.push(m[2]);
                    orClauses.push(`${prefix}"${m[1]}" = $${params.length}`);
                }
            }
            if (orClauses.length > 0) {
                clauses.push(`(${orClauses.join(' OR ')})`);
            }
        }
    }

    return clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
}

/**
 * Satır Düzeyi Güvenlik (RLS Muadili) Politikası:
 * İstemcinin rolüne göre erişimi doğrular veya zorunlu sahip filtresi (forcedFilters) enjekte eder.
 */
function authorizeAndConstrain(actor, table, action, rowsOrPatch) {
    const forcedFilters = [];
    const isAuthed = Boolean(actor.id && actor.role !== 'anon' && actor.role !== 'pending_registration');

    // 0. Kayıt ön-yetki jetonu yalnızca kendi ID'si ve role='Üye' ile tek bir members INSERT yapabilir
    if (actor.role === 'pending_registration') {
        if (table === 'members' && action === 'insert') {
            const arr = Array.isArray(rowsOrPatch) ? rowsOrPatch : [rowsOrPatch];
            if (arr.length === 1 && String(arr[0]?.id) === actor.id && (arr[0]?.role ?? 'Üye') === 'Üye') {
                return { allowed: true, forcedFilters };
            }
        }
        return { allowed: false, code: '42501', message: 'Kayıt jetonu bu işlem için yetkili değil.' };
    }

    // 1. Genel Vitrin Tabloları: settings, rates, ticker_items
    if (table === 'settings' || table === 'rates' || table === 'ticker_items') {
        if (action === 'select') return { allowed: true, forcedFilters };
        if (actor.isManager || actor.isService) return { allowed: true, forcedFilters };
        return { allowed: false, code: '42501', message: 'Bu işlem için Admin veya Yönetici yetkisi gereklidir.' };
    }

    // 2. Canlı Piyasa Kotaları: live_rates (Herkes okur, yalnızca Ingestion yazar)
    if (table === 'live_rates') {
        if (action === 'select') return { allowed: true, forcedFilters };
        if (actor.isService || actor.isStrictAdmin) return { allowed: true, forcedFilters };
        return { allowed: false, code: '42501', message: 'live_rates yalnızca veri motoru tarafından güncellenebilir.' };
    }

    // 3. Duyurular: announcements
    if (table === 'announcements') {
        if (action === 'select') {
            if (!isAuthed) {
                forcedFilters.push({ op: 'eq', col: 'target_group', val: 'Tüm Vitrinler (TV)' });
            }
            return { allowed: true, forcedFilters };
        }
        if (actor.isManager) return { allowed: true, forcedFilters };
        return { allowed: false, code: '42501', message: 'Duyuru yönetimi için Admin veya Yönetici yetkisi gereklidir.' };
    }

    // 4. Üyeler: members
    if (table === 'members') {
        if (!isAuthed) {
            return { allowed: true, forcedFilters: [{ op: 'in', col: 'id', val: [] }] }; // anon -> []
        }
        if (action === 'select') {
            if (!actor.isManager) {
                forcedFilters.push({ op: 'eq', col: 'id', val: actor.id });
            }
            return { allowed: true, forcedFilters };
        }
        if (action === 'insert') {
            if (actor.isManager) {
                const arr = Array.isArray(rowsOrPatch) ? rowsOrPatch : [rowsOrPatch];
                if (!actor.isStrictAdmin && arr.some((r) => r?.role === 'Admin')) {
                    return { allowed: false, code: '42501', message: 'Admin rolü yalnızca tam yetkili Admin tarafından atanabilir.' };
                }
                return { allowed: true, forcedFilters };
            }
            return { allowed: false, code: '42501', message: 'Üye ekleme yetkiniz bulunmuyor.' };
        }
        if (action === 'update') {
            if (actor.isManager) {
                if (!actor.isStrictAdmin && rowsOrPatch?.role === 'Admin') {
                    return { allowed: false, code: '42501', message: 'Admin rolü yalnızca tam yetkili Admin tarafından atanabilir.' };
                }
                if (!actor.isStrictAdmin) {
                    forcedFilters.push({ op: 'neq', col: 'role', val: 'Admin' });
                }
                return { allowed: true, forcedFilters };
            }
            // Standart Üye yalnızca kendi satırındaki zararsız profil alanlarını güncelleyebilir (rol/durum/kullanıcı adı değiştiremez!)
            if (rowsOrPatch && ('role' in rowsOrPatch || 'status' in rowsOrPatch || 'username' in rowsOrPatch || 'id' in rowsOrPatch)) {
                return { allowed: false, code: '42501', message: 'Rol, durum veya kullanıcı adı yalnızca yönetici tarafından değiştirilebilir.' };
            }
            forcedFilters.push({ op: 'eq', col: 'id', val: actor.id });
            return { allowed: true, forcedFilters };
        }
        if (action === 'delete') {
            if (!actor.isManager) {
                return { allowed: false, code: '42501', message: 'Üye silme yetkiniz bulunmuyor.' };
            }
            forcedFilters.push({ op: 'neq', col: 'username', val: 'admin' });
            forcedFilters.push({ op: 'neq', col: 'id', val: actor.id });
            if (!actor.isStrictAdmin) {
                forcedFilters.push({ op: 'neq', col: 'role', val: 'Admin' });
            }
            return { allowed: true, forcedFilters };
        }
    }

    // 5. Kiracı İzole Tablolar: member_settings, user_sessions, user_presence, activities
    if (table === 'member_settings' || table === 'user_sessions' || table === 'user_presence' || table === 'activities') {
        if (!isAuthed) {
            if (action === 'select') return { allowed: true, forcedFilters: [{ op: 'in', col: 'member_id', val: [] }] };
            return { allowed: false, code: '42501', message: 'Oturum açmanız gerekiyor.' };
        }
        if (action === 'delete' && !actor.isManager) {
            return { allowed: false, code: '42501', message: 'Silme yetkisi yalnızca yöneticidedir.' };
        }
        if (!actor.isManager) {
            forcedFilters.push({ op: 'eq', col: 'member_id', val: actor.id });
            if ((action === 'insert' || action === 'upsert') && rowsOrPatch) {
                const arr = Array.isArray(rowsOrPatch) ? rowsOrPatch : [rowsOrPatch];
                for (const r of arr) {
                    if (r && typeof r === 'object') r.member_id = actor.id;
                }
            }
        }
        return { allowed: true, forcedFilters };
    }

    // 6. Kullanıcı Bildirim Okuma Durumu: user_notifications
    if (table === 'user_notifications') {
        if (!isAuthed) {
            if (action === 'select') return { allowed: true, forcedFilters: [{ op: 'in', col: 'user_id', val: [] }] };
            return { allowed: false, code: '42501', message: 'Oturum açmanız gerekiyor.' };
        }
        if (!actor.isManager) {
            forcedFilters.push({ op: 'eq', col: 'user_id', val: actor.id });
            if ((action === 'insert' || action === 'upsert') && rowsOrPatch) {
                const arr = Array.isArray(rowsOrPatch) ? rowsOrPatch : [rowsOrPatch];
                for (const r of arr) {
                    if (r && typeof r === 'object') r.user_id = actor.id;
                }
            }
        }
        return { allowed: true, forcedFilters };
    }

    // 7. Fiyat Değişim Geçmişi: history_logs
    if (table === 'history_logs') {
        if (!isAuthed) {
            if (action === 'select') return { allowed: true, forcedFilters: [{ op: 'in', col: 'id', val: [] }] };
            return { allowed: false, code: '42501', message: 'Oturum açmanız gerekiyor.' };
        }
        if (action === 'select') return { allowed: true, forcedFilters };
        if (actor.isManager) return { allowed: true, forcedFilters };
        return { allowed: false, code: '42501', message: 'Fiyat geçmişi yalnızca yönetici tarafından değiştirilebilir.' };
    }

    return { allowed: false, code: '42501', message: 'Bilinmeyen tablo veya yetkisiz işlem.' };
}

function stripPasswordFromRows(table, rows) {
    if (table !== 'members' || !Array.isArray(rows)) return rows;
    return rows.map(({ password: _pw, ...rest }) => rest);
}

export async function handleQueryRoute(req, res, body, wsHub) {
    const table = typeof body?.table === 'string' ? body.table.trim() : '';
    const action = typeof body?.action === 'string' ? body.action.trim() : 'select';
    const schema = TABLE_SCHEMAS[table];

    if (!schema) {
        return sendJson(res, 400, { data: null, error: { code: '42P01', message: `Geçersiz tablo: ${table}` } });
    }

    const actor = await resolveActiveActor(req.headers.authorization, req.headers['x-ingestion-token'], req.socket?.remoteAddress);
    const authz = authorizeAndConstrain(actor, table, action, body?.values);
    if (!authz.allowed) {
        return sendJson(res, 403, { data: null, error: { code: authz.code, message: authz.message } });
    }

    try {
        // ─── SELECT ──────────────────────────────────────────────────────────
        if (action === 'select') {
            const params = [];
            const rawSelect = typeof body?.select === 'string' ? body.select : '*';
            const wantsMemberJoin = table === 'user_sessions' && rawSelect.includes('members(');

            let sql;
            if (wantsMemberJoin) {
                const whereSql = buildWhereClause(schema, body?.filters, authz.forcedFilters, params, 's');
                sql = `SELECT s.*, CASE WHEN m.id IS NOT NULL THEN jsonb_build_object('name', m.name, 'role', m.role) ELSE NULL END AS members
                       FROM public."user_sessions" s
                       LEFT JOIN public."members" m ON m.id = s.member_id${whereSql}`;
            } else {
                const colsSql = buildSelectList(table, schema, rawSelect);
                const whereSql = buildWhereClause(schema, body?.filters, authz.forcedFilters, params);
                sql = `SELECT ${colsSql} FROM public."${table}"${whereSql}`;
            }

            if (body?.order && typeof body.order.col === 'string' && schema.cols.has(body.order.col)) {
                const dir = body.order.ascending === false ? 'DESC' : 'ASC';
                const alias = wantsMemberJoin ? 's.' : '';
                sql += ` ORDER BY ${alias}"${body.order.col}" ${dir}`;
            }

            if (typeof body?.limit === 'number' && Number.isFinite(body.limit) && body.limit > 0) {
                params.push(Math.min(1000, Math.floor(body.limit)));
                sql += ` LIMIT $${params.length}`;
            }

            const { rows } = await pool.query(sql, params);
            const cleanRows = stripPasswordFromRows(table, rows);

            if (body?.singleMode === 'single') {
                if (cleanRows.length === 0) {
                    return sendJson(res, 406, { data: null, error: { code: 'PGRST116', message: 'Satır bulunamadı.' } });
                }
                return sendJson(res, 200, { data: cleanRows[0], error: null });
            }
            if (body?.singleMode === 'maybeSingle') {
                return sendJson(res, 200, { data: cleanRows[0] ?? null, error: null });
            }
            return sendJson(res, 200, { data: cleanRows, error: null });
        }

        // ─── INSERT & UPSERT ─────────────────────────────────────────────────
        if (action === 'insert' || action === 'upsert') {
            const rawItems = Array.isArray(body?.values) ? body.values : (body?.values ? [body.values] : []);
            if (rawItems.length === 0) {
                return sendJson(res, 200, { data: [], error: null });
            }

            const colSet = new Set();
            for (const item of rawItems) {
                if (item && typeof item === 'object') {
                    for (const k of Object.keys(item)) {
                        if (schema.cols.has(k) && item[k] !== undefined) colSet.add(k);
                    }
                }
            }
            const cols = Array.from(colSet);
            if (cols.length === 0) {
                return sendJson(res, 400, { data: null, error: { message: 'Eklenecek geçerli sütun bulunamadı.' } });
            }

            const params = [];
            const valueGroups = [];
            for (const item of rawItems) {
                const placeholders = [];
                for (const c of cols) {
                    const v = item[c] === undefined ? null : item[c];
                    const paramVal = (v !== null && typeof v === 'object' && !(v instanceof Date)) ? JSON.stringify(v) : v;
                    params.push(paramVal);
                    placeholders.push(`$${params.length}`);
                }
                valueGroups.push(`(${placeholders.join(', ')})`);
            }

            const quotedCols = cols.map((c) => `"${c}"`).join(', ');
            let sql = `INSERT INTO public."${table}" (${quotedCols}) VALUES ${valueGroups.join(', ')}`;

            if (action === 'upsert') {
                const rawConflict = typeof body?.onConflict === 'string' && body.onConflict.trim()
                    ? body.onConflict.split(',').map((s) => s.trim()).filter((c) => schema.cols.has(c))
                    : schema.pk;
                const conflictCols = rawConflict.length > 0 ? rawConflict : schema.pk;
                const quotedConflict = conflictCols.map((c) => `"${c}"`).join(', ');
                const updateCols = cols.filter((c) => !conflictCols.includes(c));
                if (updateCols.length > 0) {
                    const setPairs = updateCols.map((c) => `"${c}" = EXCLUDED."${c}"`).join(', ');
                    sql += ` ON CONFLICT (${quotedConflict}) DO UPDATE SET ${setPairs}`;
                } else {
                    sql += ` ON CONFLICT (${quotedConflict}) DO NOTHING`;
                }
            }

            sql += ' RETURNING *';
            const { rows } = await pool.query(sql, params);
            const cleanRows = stripPasswordFromRows(table, rows);

            const evtType = action === 'insert' ? 'INSERT' : 'UPDATE';
            for (const r of cleanRows) {
                wsHub.emitTableChange(table, evtType, r, null);
            }

            if (body?.singleMode === 'single') {
                return sendJson(res, 200, { data: cleanRows[0] ?? null, error: cleanRows[0] ? null : { code: 'PGRST116', message: 'Kayıt dönmedi.' } });
            }
            if (body?.singleMode === 'maybeSingle') {
                return sendJson(res, 200, { data: cleanRows[0] ?? null, error: null });
            }
            return sendJson(res, 200, { data: body?.returning ? cleanRows : cleanRows, error: null });
        }

        // ─── UPDATE ──────────────────────────────────────────────────────────
        if (action === 'update') {
            const patch = (body?.values && typeof body.values === 'object' && !Array.isArray(body.values)) ? body.values : {};
            const cols = Object.keys(patch).filter((c) => schema.cols.has(c) && patch[c] !== undefined);
            if (cols.length === 0) {
                return sendJson(res, 200, { data: [], error: null });
            }

            const params = [];
            const setClauses = cols.map((c) => {
                const v = patch[c];
                const paramVal = (v !== null && typeof v === 'object' && !(v instanceof Date)) ? JSON.stringify(v) : v;
                params.push(paramVal);
                return `"${c}" = $${params.length}`;
            });

            const whereSql = buildWhereClause(schema, body?.filters, authz.forcedFilters, params);
            if (!whereSql) {
                return sendJson(res, 400, { data: null, error: { message: 'Filtresiz toplu UPDATE engellendi.' } });
            }

            const sql = `UPDATE public."${table}" SET ${setClauses.join(', ')}${whereSql} RETURNING *`;
            const { rows } = await pool.query(sql, params);
            const cleanRows = stripPasswordFromRows(table, rows);

            for (const r of cleanRows) {
                wsHub.emitTableChange(table, 'UPDATE', r, null);
            }

            if (body?.singleMode === 'single' || body?.singleMode === 'maybeSingle') {
                return sendJson(res, 200, { data: cleanRows[0] ?? null, error: null });
            }
            return sendJson(res, 200, { data: cleanRows, error: null });
        }

        // ─── DELETE ──────────────────────────────────────────────────────────
        if (action === 'delete') {
            const params = [];
            const whereSql = buildWhereClause(schema, body?.filters, authz.forcedFilters, params);
            if (!whereSql) {
                return sendJson(res, 400, { data: null, error: { message: 'Filtresiz toplu DELETE engellendi.' } });
            }

            const sql = `DELETE FROM public."${table}"${whereSql} RETURNING *`;
            const { rows } = await pool.query(sql, params);
            const cleanRows = stripPasswordFromRows(table, rows);

            for (const r of cleanRows) {
                wsHub.emitTableChange(table, 'DELETE', null, r);
            }

            return sendJson(res, 200, { data: cleanRows, error: null });
        }

        return sendJson(res, 400, { data: null, error: { message: `Bilinmeyen işlem: ${action}` } });
    } catch (err) {
        return sendJson(res, 400, {
            data: null,
            error: { code: err?.code || '40000', message: err?.message || 'Veritabanı sorgu hatası' },
        });
    }
}

export async function handleRpcRoute(req, res, body, wsHub) {
    const fn = typeof body?.fn === 'string' ? body.fn.trim() : '';
    const args = (body?.args && typeof body.args === 'object') ? body.args : {};
    const actor = await resolveActiveActor(req.headers.authorization, req.headers['x-ingestion-token'], req.socket?.remoteAddress);
    const clientIp = extractClientIp(req);

    try {
        // 1. verify_member_credentials
        if (fn === 'verify_member_credentials') {
            const rawId = String(args.p_identifier || '').trim();
            const pw = String(args.p_password || '');
            const cleanId = rawId.toLowerCase().endsWith('@kurmatik.local')
                ? rawId.slice(0, -'@kurmatik.local'.length)
                : rawId;
            const { rows } = await pool.query(
                'SELECT * FROM public.verify_member_credentials_local($1, $2, $3)',
                [cleanId, pw, clientIp]
            );
            return sendJson(res, 200, { data: rows, error: null });
        }

        // 2. sync_auth_user_credentials (Yerel mimaride public.members tek kaynaktır)
        if (fn === 'sync_auth_user_credentials') {
            if (!actor.id || actor.role === 'anon' || actor.role === 'pending_registration') {
                return sendJson(res, 401, { data: null, error: { message: 'Yetkisiz işlem: Oturum doğrulanamadı.' } });
            }
            const targetId = String(args.p_member_id || '').trim();
            const plainPw = typeof args.p_plain_password === 'string' ? args.p_plain_password.trim() : '';

            if (!actor.isManager && actor.id !== targetId) {
                return sendJson(res, 403, { data: null, error: { message: 'Yetkisiz işlem.' } });
            }

            const { rows: targetRows } = await pool.query(
                'SELECT id, role FROM public.members WHERE id = $1 LIMIT 1',
                [targetId]
            );
            const target = targetRows[0];
            if (!target) {
                return sendJson(res, 200, { data: false, error: null });
            }
            if (target.role === 'Admin' && actor.id !== target.id && !actor.isStrictAdmin) {
                return sendJson(res, 403, { data: null, error: { message: 'Admin hesabı yalnızca tam yetkili Admin tarafından güncellenebilir.' } });
            }

            if (plainPw) {
                await pool.query(
                    "UPDATE public.members SET password = crypt($1, gen_salt('bf', 10)) WHERE id = $2",
                    [plainPw, targetId]
                );
                if (actor.id !== targetId) {
                    await pool.query(
                        'UPDATE public.user_sessions SET is_active = false, logout_time = coalesce(logout_time, now()) WHERE member_id = $1 AND is_active = true',
                        [targetId]
                    );
                }
            }
            return sendJson(res, 200, { data: true, error: null });
        }

        // 3. delete_members_sync
        if (fn === 'delete_members_sync') {
            if (!actor.isManager) {
                return sendJson(res, 403, { data: null, error: { message: 'Üye silmek için Admin veya Yönetici oturumu gereklidir.' } });
            }
            const ids = Array.isArray(args.p_member_ids) ? args.p_member_ids.map(String) : [];
            if (ids.length === 0) {
                return sendJson(res, 200, { data: 0, error: null });
            }

            const { rows: checkRows } = await pool.query(
                'SELECT id, username, role FROM public.members WHERE id = ANY($1)',
                [ids]
            );
            const forbidden = checkRows.some(
                (m) => m.username.toLowerCase() === 'admin' || m.id === actor.id || (m.role === 'Admin' && !actor.isStrictAdmin)
            );
            if (forbidden) {
                return sendJson(res, 403, { data: null, error: { message: 'Güvenlik Koruması: Kök Admin hesabı veya kendi aktif oturumunuz silinemez.' } });
            }

            const { rows: deletedRows, rowCount } = await pool.query(
                `DELETE FROM public.members
                 WHERE id = ANY($1)
                   AND lower(username) <> 'admin'
                   AND id <> $2
                   AND ($3::boolean OR role <> 'Admin')
                 RETURNING id, username, email`,
                [ids, actor.id, actor.isStrictAdmin]
            );

            for (const del of deletedRows) {
                await pool.query(
                    'DELETE FROM public.auth_rate_limits WHERE split_part(identifier_key, \'|\', 1) IN (lower($1), lower(coalesce($2, \'\')))',
                    [del.username, del.email || '']
                ).catch(() => {});
                wsHub.emitTableChange('members', 'DELETE', null, { id: del.id });
            }

            if (deletedRows.length > 0) {
                wsHub.emitSystemBroadcast('data-update', {
                    type: 'members-deleted',
                    deletedIds: deletedRows.map((d) => String(d.id)),
                });
            }

            return sendJson(res, 200, { data: rowCount ?? deletedRows.length, error: null });
        }

        // 4. cleanup_stale_sessions_and_logs
        if (fn === 'cleanup_stale_sessions_and_logs') {
            if (!actor.isService && !actor.isStrictAdmin) {
                return sendJson(res, 403, { data: null, error: { message: 'Yalnızca sistem servisi çağırabilir.' } });
            }
            await pool.query('SELECT public.cleanup_stale_sessions_and_logs()');
            return sendJson(res, 200, { data: null, error: null });
        }

        return sendJson(res, 404, { data: null, error: { code: 'PGRST202', message: `Bilinmeyen RPC fonksiyonu: ${fn}` } });
    } catch (err) {
        return sendJson(res, 400, {
            data: null,
            error: { code: err?.code || '40000', message: err?.message || 'RPC hatası' },
        });
    }
}

function sendJson(res, status, payload) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
    return true;
}
