import React, { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../supabaseClient';
import { useExchange } from '../../hooks/useExchange';

export interface AppReleaseRow {
    id: number;
    version_name: string;
    version_code: number;
    min_native_version_code: number;
    bundle_url: string;
    sha256: string;
    size_bytes: number;
    file_count: number;
    slot: 'blue' | 'green';
    channel: 'staged' | 'public' | 'archived';
    release_notes: string;
    published_by: string | null;
    created_at: string;
    published_at: string | null;
}

function formatKb(bytes: number): string {
    return `${(Math.max(0, bytes) / 1024).toFixed(1)} KB`;
}

function shortSha(sha: string): string {
    if (!sha || sha.length < 16) return sha || '—';
    return `${sha.slice(0, 8)}…${sha.slice(-6)}`;
}

function formatTrDate(iso: string | null): string {
    if (!iso) return '—';
    try {
        return new Date(iso).toLocaleString('tr-TR', {
            timeZone: 'Europe/Istanbul',
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
        });
    } catch {
        return iso;
    }
}

const slotBadgeStyle = (slot: 'blue' | 'green'): React.CSSProperties => ({
    display: 'inline-flex',
    alignItems: 'center',
    padding: '2px 8px',
    borderRadius: '6px',
    fontSize: '11px',
    fontWeight: 800,
    letterSpacing: '0.6px',
    textTransform: 'uppercase',
    color: slot === 'blue' ? '#60A5FA' : '#4ADE80',
    background: slot === 'blue' ? 'rgba(96, 165, 250, 0.14)' : 'rgba(74, 222, 128, 0.14)',
    border: slot === 'blue' ? '1px solid rgba(96, 165, 250, 0.35)' : '1px solid rgba(74, 222, 128, 0.35)',
});

/**
 * Yalnızca strict 'Admin' rolünün görebildiği Blue-Green Hibrit Web OTA kontrol kartı.
 * - 'staged' sürümler yalnızca Admin'e düşer.
 * - "Kullanıcılara Gönder" promote_app_release RPC'sini çağırır.
 * - "Eskiye Dön" rollback_app_release RPC'si ile önceki sağlam 'archived' sürüme tek tıkla döner.
 */
const WebOtaReleaseCard: React.FC = () => {
    const { currentUser } = useExchange();
    const [rows, setRows] = useState<AppReleaseRow[]>([]);
    const [loading, setLoading] = useState(true);
    const [busyId, setBusyId] = useState<number | null>(null);
    const [errorMsg, setErrorMsg] = useState<string | null>(null);
    const [statusMsg, setStatusMsg] = useState<string | null>(null);
    const actionInFlightRef = React.useRef(false);
    const mountedRef = React.useRef(true);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const isStrictAdmin = currentUser?.role === 'Admin';

    const fetchReleases = useCallback(async () => {
        if (!isStrictAdmin) return;
        if (mountedRef.current) {
            setLoading(true);
            setErrorMsg(null);
        }
        try {
            const { data, error } = await supabase
                .from('app_releases')
                .select('*')
                .order('created_at', { ascending: false })
                .limit(20);
            if (!mountedRef.current) return;
            if (error) {
                setErrorMsg(`Sürüm listesi alınamadı: ${error.message}`);
            } else if (Array.isArray(data)) {
                setRows(data as AppReleaseRow[]);
            }
        } catch (err) {
            if (mountedRef.current) {
                setErrorMsg(err instanceof Error ? err.message : 'Bağlantı hatası');
            }
        } finally {
            if (mountedRef.current) {
                setLoading(false);
            }
        }
    }, [isStrictAdmin]);

    useEffect(() => {
        if (!isStrictAdmin) return;
        void fetchReleases();

        // SQL çalıştırıldığı anda "Kullanıcılara Gönder" butonunun F5 gerektirmeden anında belirmesi için Realtime aboneliği
        const channel = supabase
            .channel('admin-app-releases-watch')
            .on(
                'postgres_changes',
                { event: '*', schema: 'public', table: 'app_releases' },
                () => {
                    void fetchReleases();
                }
            )
            .subscribe();

        return () => {
            void supabase.removeChannel(channel);
        };
    }, [isStrictAdmin, fetchReleases]);

    if (!isStrictAdmin) return null;

    const publicRow = rows.find((r) => r.channel === 'public') ?? null;
    const stagedRows = rows.filter((r) => r.channel === 'staged');
    const archivedRows = rows
        .filter((r) => r.channel === 'archived' && Boolean(r.published_at))
        .sort((a, b) => Date.parse(b.published_at || b.created_at) - Date.parse(a.published_at || a.created_at));

    const handlePromote = async (row: AppReleaseRow) => {
        if (actionInFlightRef.current) return;
        if (!window.confirm(`v${row.version_name} (${row.slot.toUpperCase()}) sürümünü tüm Yönetici, Üye ve TV cihazlarına göndermek istiyor musunuz?`)) {
            return;
        }
        actionInFlightRef.current = true;
        setBusyId(row.id);
        setErrorMsg(null);
        setStatusMsg(null);
        try {
            const { error } = await supabase.rpc('promote_app_release', { p_release_id: row.id });
            if (!mountedRef.current) return;
            if (error) {
                setErrorMsg(`Yayınlama başarısız: ${error.message}`);
            } else {
                setStatusMsg(`v${row.version_name} (${row.slot.toUpperCase()}) genel yayına alındı. Paneller ve TV'ler güvenle güncellenecek.`);
                await fetchReleases();
            }
        } catch (err) {
            if (mountedRef.current) {
                setErrorMsg(err instanceof Error ? err.message : 'Yayınlama hatası');
            }
        } finally {
            actionInFlightRef.current = false;
            if (mountedRef.current) {
                setBusyId(null);
            }
        }
    };

    const handleRollback = async (target: AppReleaseRow) => {
        if (actionInFlightRef.current) return;
        if (!window.confirm(`Mevcut canlı sürüm arşivlenip v${target.version_name} (${target.slot.toUpperCase()}) sürümüne geri dönülsün mü?`)) {
            return;
        }
        actionInFlightRef.current = true;
        setBusyId(target.id);
        setErrorMsg(null);
        setStatusMsg(null);
        try {
            const { error } = await supabase.rpc('rollback_app_release', { p_target_release_id: target.id });
            if (!mountedRef.current) return;
            if (error) {
                setErrorMsg(`Geri dönüş başarısız: ${error.message}`);
            } else {
                setStatusMsg(`v${target.version_name} (${target.slot.toUpperCase()}) sürümüne geri dönüldü.`);
                await fetchReleases();
            }
        } catch (err) {
            if (mountedRef.current) {
                setErrorMsg(err instanceof Error ? err.message : 'Geri dönüş hatası');
            }
        } finally {
            actionInFlightRef.current = false;
            if (mountedRef.current) {
                setBusyId(null);
            }
        }
    };

    return (
        <section
            data-testid="web-ota-release-card"
            style={{
                background: 'linear-gradient(145deg, rgba(18, 25, 46, 0.96), rgba(11, 16, 30, 0.98))',
                border: '1px solid rgba(212, 167, 49, 0.34)',
                borderRadius: '16px',
                padding: '20px 22px',
                marginBottom: '22px',
                display: 'flex',
                flexDirection: 'column',
                gap: '14px',
            }}
        >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                <div>
                    <h3 style={{ margin: 0, color: '#F5D56E', fontSize: '16px', fontWeight: 800, letterSpacing: '0.4px' }}>
                        🚀 Blue-Green Hibrit Web OTA Dağıtım Kontrolü
                    </h3>
                    <div style={{ color: '#94A3B8', fontSize: '12px', marginTop: '3px' }}>
                        Yalnızca <strong style={{ color: '#F5D56E' }}>Admin</strong> görebilir · Çalışan istemci: <code>v{__APP_VERSION__}</code>
                    </div>
                </div>
                <button
                    type="button"
                    onClick={() => void fetchReleases()}
                    disabled={loading || busyId !== null}
                    style={{
                        background: 'rgba(212, 167, 49, 0.12)',
                        border: '1px solid rgba(212, 167, 49, 0.35)',
                        color: '#F5D56E',
                        borderRadius: '8px',
                        padding: '6px 12px',
                        fontSize: '12px',
                        fontWeight: 700,
                        cursor: 'pointer',
                    }}
                >
                    {loading ? 'Yükleniyor…' : '↻ Yenile'}
                </button>
            </div>

            {errorMsg && (
                <div style={{ padding: '10px 12px', borderRadius: '10px', background: 'rgba(239, 68, 68, 0.14)', border: '1px solid rgba(239, 68, 68, 0.4)', color: '#FCA5A5', fontSize: '12.5px' }}>
                    {errorMsg}
                </div>
            )}
            {statusMsg && (
                <div style={{ padding: '10px 12px', borderRadius: '10px', background: 'rgba(34, 197, 94, 0.14)', border: '1px solid rgba(34, 197, 94, 0.4)', color: '#86EFAC', fontSize: '12.5px' }}>
                    {statusMsg}
                </div>
            )}

            {/* Aktif Genel (Public) Sürüm */}
            <div style={{ padding: '12px 14px', borderRadius: '12px', background: 'rgba(15, 23, 42, 0.85)', border: '1px solid rgba(74, 222, 128, 0.25)' }}>
                <div style={{ fontSize: '11px', fontWeight: 800, color: '#4ADE80', letterSpacing: '0.8px', marginBottom: '6px' }}>
                    CANLI YAYIN (PUBLIC — TÜM YÖNETİCİ / ÜYE / TV)
                </div>
                {publicRow ? (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <strong style={{ color: '#F8FAFC', fontSize: '15px' }}>v{publicRow.version_name}</strong>
                            <span style={slotBadgeStyle(publicRow.slot)}>{publicRow.slot}</span>
                            <span style={{ color: '#94A3B8', fontSize: '12px' }}>
                                {formatKb(publicRow.size_bytes)} · minNative: {publicRow.min_native_version_code} · <code>{shortSha(publicRow.sha256)}</code>
                            </span>
                        </div>
                        <span style={{ color: '#94A3B8', fontSize: '11.5px' }}>{formatTrDate(publicRow.published_at)}</span>
                    </div>
                ) : (
                    <div style={{ color: '#94A3B8', fontSize: '12.5px' }}>Henüz aktif public sürüm kaydı yok.</div>
                )}
                {publicRow?.release_notes && (
                    <div style={{ color: '#CBD5E1', fontSize: '12px', marginTop: '6px' }}>{publicRow.release_notes}</div>
                )}
            </div>

            {/* Aday (Staged) Sürümler — Yalnızca Admin Görür */}
            {stagedRows.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <div style={{ fontSize: '11px', fontWeight: 800, color: '#F5D56E', letterSpacing: '0.8px' }}>
                        ADAY SÜRÜMLER (STAGED — SADECE ADMIN GÖRÜR)
                    </div>
                    {stagedRows.map((row) => (
                        <div
                            key={row.id}
                            style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: '12px',
                                flexWrap: 'wrap',
                                padding: '12px 14px',
                                borderRadius: '12px',
                                background: 'rgba(212, 167, 49, 0.08)',
                                border: '1px solid rgba(212, 167, 49, 0.35)',
                            }}
                        >
                            <div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                    <strong style={{ color: '#F5D56E', fontSize: '14.5px' }}>v{row.version_name}</strong>
                                    <span style={slotBadgeStyle(row.slot)}>{row.slot}</span>
                                    <span style={{ color: '#CBD5E1', fontSize: '12px' }}>
                                        {formatKb(row.size_bytes)} · minNative: {row.min_native_version_code} · <code>{shortSha(row.sha256)}</code>
                                    </span>
                                </div>
                                {row.release_notes && (
                                    <div style={{ color: '#94A3B8', fontSize: '12px', marginTop: '4px' }}>{row.release_notes}</div>
                                )}
                            </div>
                            <button
                                type="button"
                                disabled={busyId !== null}
                                onClick={() => void handlePromote(row)}
                                style={{
                                    background: 'linear-gradient(135deg, #D4A731, #B8860B)',
                                    border: 'none',
                                    color: '#0A0E1A',
                                    borderRadius: '8px',
                                    padding: '8px 14px',
                                    fontSize: '12.5px',
                                    fontWeight: 800,
                                    cursor: busyId !== null ? 'wait' : 'pointer',
                                }}
                            >
                                {busyId === row.id ? 'Gönderiliyor…' : 'Kullanıcılara Gönder'}
                            </button>
                        </div>
                    ))}
                </div>
            )}

            {/* Önceki Sağlam (Archived) Sürümler — Tek Tıkla Rollback */}
            {archivedRows.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <div style={{ fontSize: '11px', fontWeight: 800, color: '#94A3B8', letterSpacing: '0.8px' }}>
                        ÖNCEKİ SAĞLAM SÜRÜMLER (GERİ DÖNÜŞ / ROLLBACK)
                    </div>
                    {archivedRows.slice(0, 3).map((row) => (
                        <div
                            key={row.id}
                            style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: '12px',
                                flexWrap: 'wrap',
                                padding: '9px 12px',
                                borderRadius: '10px',
                                background: 'rgba(15, 23, 42, 0.55)',
                                border: '1px solid rgba(148, 163, 184, 0.18)',
                            }}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                <span style={{ color: '#E2E8F0', fontWeight: 700, fontSize: '13px' }}>v{row.version_name}</span>
                                <span style={slotBadgeStyle(row.slot)}>{row.slot}</span>
                                <span style={{ color: '#94A3B8', fontSize: '11.5px' }}>{formatTrDate(row.published_at || row.created_at)}</span>
                            </div>
                            <button
                                type="button"
                                disabled={busyId !== null}
                                onClick={() => void handleRollback(row)}
                                style={{
                                    background: 'rgba(248, 113, 113, 0.12)',
                                    border: '1px solid rgba(248, 113, 113, 0.35)',
                                    color: '#FCA5A5',
                                    borderRadius: '7px',
                                    padding: '5px 11px',
                                    fontSize: '12px',
                                    fontWeight: 700,
                                    cursor: busyId !== null ? 'wait' : 'pointer',
                                }}
                            >
                                {busyId === row.id ? 'Dönülüyor…' : 'Eskiye Dön'}
                            </button>
                        </div>
                    ))}
                </div>
            )}
        </section>
    );
};

export const StagedReleaseBadge: React.FC<{ onOpen: () => void }> = ({ onOpen }) => {
    const { currentUser } = useExchange();
    const isStrictAdmin = currentUser?.role === 'Admin';
    const [stagedVersion, setStagedVersion] = useState<string | null>(null);

    useEffect(() => {
        if (!isStrictAdmin) return;
        let active = true;
        const checkStaged = async () => {
            try {
                const { data, error } = await supabase
                    .from('app_releases')
                    .select('version_name')
                    .eq('channel', 'staged')
                    .order('created_at', { ascending: false })
                    .limit(1)
                    .maybeSingle();
                if (!active || error) return;
                setStagedVersion(data?.version_name ? String(data.version_name).trim() : null);
            } catch {
                // geçici ağ hatasında sessizce bekle
            }
        };
        void checkStaged();

        const channel = supabase
            .channel('admin-staged-badge-watch')
            .on(
                'postgres_changes',
                { event: '*', schema: 'public', table: 'app_releases' },
                () => {
                    void checkStaged();
                }
            )
            .subscribe();

        return () => {
            active = false;
            void supabase.removeChannel(channel);
        };
    }, [isStrictAdmin]);

    if (!isStrictAdmin || !stagedVersion) return null;

    return (
        <div
            role="status"
            style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '12px',
                flexWrap: 'wrap',
                padding: '10px 16px',
                marginBottom: '16px',
                borderRadius: '12px',
                background: 'rgba(212, 167, 49, 0.14)',
                border: '1px solid rgba(212, 167, 49, 0.45)',
                color: '#F5D56E',
                fontSize: '13px',
                fontWeight: 700,
            }}
        >
            <span>🚀 Onay bekleyen sürüm hazır: <strong>v{stagedVersion}</strong></span>
            <button
                type="button"
                onClick={onOpen}
                style={{
                    background: 'linear-gradient(135deg, #D4A731, #B8860B)',
                    border: 'none',
                    color: '#0A0E1A',
                    borderRadius: '8px',
                    padding: '6px 13px',
                    fontSize: '12px',
                    fontWeight: 800,
                    cursor: 'pointer',
                }}
            >
                Onay Ekranını Aç →
            </button>
        </div>
    );
};

export default WebOtaReleaseCard;
