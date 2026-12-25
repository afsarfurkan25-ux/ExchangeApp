import React, { useState, useEffect, useCallback } from 'react';
import { supabase } from '../../supabaseClient';
import {
    clearBlackboxDiagnostics,
    getDiagnosticsReport,
    setAndroidSafeRasterMode,
    type TvDiagnosticsReport,
} from '../../utils/tvBlackbox';

interface FleetPresenceRow {
    member_id: string;
    member_name?: string;
    member_role?: string;
    is_online: boolean;
    last_seen: string;
    device_info?: string;
}

interface TvDiagnosticsPanelProps {
    showFleetOverview?: boolean;
}

function getEventBadgeColors(type: string): { bg: string; border: string; text: string } {
    const upper = type.toUpperCase();
    if (
        upper.includes('CRASH') ||
        upper.includes('GONE') ||
        upper.includes('ZOMBIE') ||
        upper.includes('LOCK') ||
        upper.includes('ERROR')
    ) {
        return {
            bg: 'rgba(239, 68, 68, 0.14)',
            border: 'rgba(239, 68, 68, 0.36)',
            text: '#F87171',
        };
    }
    if (
        upper.includes('TRIM') ||
        upper.includes('OFFLINE') ||
        upper.includes('DROP') ||
        upper.includes('TIMEOUT') ||
        upper.includes('STALL')
    ) {
        return {
            bg: 'rgba(245, 158, 11, 0.14)',
            border: 'rgba(245, 158, 11, 0.36)',
            text: '#FBBF24',
        };
    }
    return {
        bg: 'rgba(16, 185, 129, 0.14)',
        border: 'rgba(16, 185, 129, 0.34)',
        text: '#34D399',
    };
}

export const TvDiagnosticsPanel: React.FC<TvDiagnosticsPanelProps> = ({ showFleetOverview = false }) => {
    const [report, setReport] = useState<TvDiagnosticsReport>(() => getDiagnosticsReport());
    const [fleetRows, setFleetRows] = useState<FleetPresenceRow[]>([]);
    const [copied, setCopied] = useState(false);

    const refreshDiagnostics = useCallback(() => {
        setReport(getDiagnosticsReport());
        if (showFleetOverview) {
            supabase
                .from('user_presence')
                .select('member_id, member_name, member_role, is_online, last_seen, device_info')
                .order('last_seen', { ascending: false })
                .limit(50)
                .then(({ data }) => {
                    if (Array.isArray(data)) {
                        setFleetRows(data as FleetPresenceRow[]);
                    }
                }, () => {});
        }
    }, [showFleetOverview]);

    useEffect(() => {
        if (!showFleetOverview) return;
        let cancelled = false;
        supabase
            .from('user_presence')
            .select('member_id, member_name, member_role, is_online, last_seen, device_info')
            .order('last_seen', { ascending: false })
            .limit(50)
            .then(({ data }) => {
                if (!cancelled && Array.isArray(data)) {
                    setFleetRows(data as FleetPresenceRow[]);
                }
            }, () => {});
        return () => {
            cancelled = true;
        };
    }, [showFleetOverview]);

    const handleCopyReport = async () => {
        try {
            const payload = JSON.stringify(report, null, 2);
            await navigator.clipboard?.writeText(payload);
            setCopied(true);
            setTimeout(() => setCopied(false), 2500);
        } catch {
            // clipboard unavailable on some restricted WebViews
        }
    };

    const handleClearLogs = () => {
        clearBlackboxDiagnostics();
        setReport(getDiagnosticsReport());
    };

    const handleToggleSafeRaster = () => {
        const nextSafe = !report.softwareLayerActive;
        setAndroidSafeRasterMode(nextSafe);
        setTimeout(() => {
            setReport(getDiagnosticsReport());
        }, 120);
    };

    const ramText = report.totalRamMb > 0
        ? (report.availRamMb > 0
            ? `${report.availRamMb} MB boş / ${report.totalRamMb} MB toplam`
            : `${report.totalRamMb} MB toplam`)
        : (report.jsHeapUsedMb !== undefined
            ? `JS Heap: ${report.jsHeapUsedMb} MB${report.jsHeapLimitMb ? ` / ${report.jsHeapLimitMb} MB` : ''}`
            : 'Standart Tarayıcı Havuzu');

    const pixelHealthy = report.lastPixelHealth.includes('HEALTHY')
        || report.lastPixelHealth === 'DOM_ACTIVE'
        || report.lastPixelHealth === 'WAITING_FIRST_SAMPLE';

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', color: '#E2E8F0' }}>
            {/* Üst Eylem Çubuğu */}
            <div style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                background: 'rgba(20, 28, 50, 0.85)',
                border: '1px solid rgba(212, 167, 49, 0.28)',
                borderRadius: '14px',
                padding: '16px 20px',
            }}>
                <div>
                    <div style={{ fontSize: '16px', fontWeight: 800, color: '#F5D56E', letterSpacing: '0.4px' }}>
                        🛡️ 7/24 TV &amp; Kiosk Kara Kutu Tanı Merkezi
                    </div>
                    <div style={{ fontSize: '12.5px', color: '#94A3B8', marginTop: '3px' }}>
                        Donanım RAM durumu, Mali GPU Güvenli Çizim Modu, PixelCopy yüzey sağlığı ve son 60 sistem olayı
                    </div>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                    {report.platform === 'android-tv' && (
                        <button
                            type="button"
                            onClick={handleToggleSafeRaster}
                            style={{
                                background: report.softwareLayerActive
                                    ? 'rgba(16, 185, 129, 0.16)'
                                    : 'rgba(245, 158, 11, 0.16)',
                                border: report.softwareLayerActive
                                    ? '1px solid rgba(16, 185, 129, 0.45)'
                                    : '1px solid rgba(245, 158, 11, 0.45)',
                                color: report.softwareLayerActive ? '#34D399' : '#FBBF24',
                                borderRadius: '9px',
                                padding: '8px 13px',
                                fontSize: '12px',
                                fontWeight: 700,
                                cursor: 'pointer',
                            }}
                        >
                            {report.softwareLayerActive
                                ? '✓ TV Güvenli Çizim (SOFTWARE) Aktif'
                                : '⚡ Donanım GL Aktif (Güvenli Moda Geç)'}
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={refreshDiagnostics}
                        style={{
                            background: 'rgba(212, 167, 49, 0.14)',
                            border: '1px solid rgba(212, 167, 49, 0.35)',
                            color: '#F5D56E',
                            borderRadius: '9px',
                            padding: '8px 13px',
                            fontSize: '12px',
                            fontWeight: 700,
                            cursor: 'pointer',
                        }}
                    >
                        🔄 Yenile
                    </button>
                    <button
                        type="button"
                        onClick={handleCopyReport}
                        style={{
                            background: 'rgba(59, 130, 246, 0.14)',
                            border: '1px solid rgba(59, 130, 246, 0.35)',
                            color: '#60A5FA',
                            borderRadius: '9px',
                            padding: '8px 13px',
                            fontSize: '12px',
                            fontWeight: 700,
                            cursor: 'pointer',
                        }}
                    >
                        {copied ? '✓ Kopyalandı' : '📋 JSON Kopyala'}
                    </button>
                    <button
                        type="button"
                        onClick={handleClearLogs}
                        style={{
                            background: 'rgba(239, 68, 68, 0.12)',
                            border: '1px solid rgba(239, 68, 68, 0.32)',
                            color: '#F87171',
                            borderRadius: '9px',
                            padding: '8px 13px',
                            fontSize: '12px',
                            fontWeight: 700,
                            cursor: 'pointer',
                        }}
                    >
                        🗑️ Kayıtları Temizle
                    </button>
                </div>
            </div>

            {/* Donanım & Yüzey Özeti Kartları */}
            <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: '12px',
            }}>
                <MetricCard
                    label="CİHAZ & DONANIM"
                    value={report.deviceModel}
                    sub={`${report.hardware} • ${report.screenResolution}`}
                    accent="#F5D56E"
                />
                <MetricCard
                    label="BELLEK (RAM / HEAP)"
                    value={ramText}
                    sub={report.lowMemory
                        ? '⚠ Düşük RAM Uyarısı Aktif (Önbellek Tahliyesi Devrede)'
                        : (report.isLowRamDevice ? 'Düşük RAM TV Profili Korumalı' : 'Bellek Seviyesi Normal')}
                    accent={report.lowMemory ? '#FBBF24' : '#34D399'}
                />
                <MetricCard
                    label="WEBVIEW & ÇİZİM KATMANI"
                    value={report.rasterMode}
                    sub={report.webViewVersion}
                    accent="#60A5FA"
                />
                <MetricCard
                    label="GÖRSEL YÜZEY (PIXELCOPY) & KURTARMA"
                    value={`Çökme: ${report.sessionCrashCount} • Yüzey Kilidi: ${report.sessionSurfaceLockCount}`}
                    sub={`Yüzey: ${report.lastPixelHealth} (Toplam Onarım: ${report.totalPersistedRecoveries})`}
                    accent={pixelHealthy ? '#34D399' : '#F87171'}
                />
            </div>

            {/* Yönetici Ekranında Uzaktan Bağlı TV & Cihaz Filosu Durumu */}
            {showFleetOverview && fleetRows.length > 0 && (
                <div style={{
                    background: 'rgba(15, 22, 41, 0.92)',
                    border: '1px solid rgba(212, 167, 49, 0.24)',
                    borderRadius: '14px',
                    padding: '16px 20px',
                }}>
                    <div style={{ fontSize: '14px', fontWeight: 800, color: '#F5D56E', marginBottom: '12px' }}>
                        📡 Bağlı Vitrin &amp; Kiosk Cihaz Filosu Canlı Telemetrisi ({fleetRows.length} Cihaz)
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px' }}>
                            <thead>
                                <tr style={{ borderBottom: '1px solid rgba(212, 167, 49, 0.22)', color: '#94A3B8', textAlign: 'left' }}>
                                    <th style={{ padding: '8px 10px' }}>Mağaza / Üye</th>
                                    <th style={{ padding: '8px 10px' }}>Durum</th>
                                    <th style={{ padding: '8px 10px' }}>Donanım, Bellek &amp; WebView Özeti</th>
                                </tr>
                            </thead>
                            <tbody>
                                {fleetRows.slice(0, 20).map((row) => (
                                    <tr key={row.member_id} style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.05)' }}>
                                        <td style={{ padding: '8px 10px', fontWeight: 700, color: '#F8FAFC' }}>
                                            {row.member_name || row.member_id}
                                        </td>
                                        <td style={{ padding: '8px 10px' }}>
                                            <span style={{
                                                padding: '2px 8px',
                                                borderRadius: '999px',
                                                fontSize: '11px',
                                                fontWeight: 700,
                                                background: row.is_online ? 'rgba(16, 185, 129, 0.16)' : 'rgba(148, 163, 184, 0.15)',
                                                color: row.is_online ? '#34D399' : '#94A3B8',
                                            }}>
                                                {row.is_online ? 'Çevrimiçi' : 'Pasif'}
                                            </span>
                                        </td>
                                        <td style={{ padding: '8px 10px', color: '#CBD5E1', fontFamily: 'var(--font-mono)', fontSize: '11.5px' }}>
                                            {row.device_info || 'Telemetri bekleniyor...'}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* Döngüsel Kara Kutu Olay Tablosu (Maksimum 60 Kayıt) */}
            <div style={{
                background: 'rgba(15, 22, 41, 0.92)',
                border: '1px solid rgba(212, 167, 49, 0.24)',
                borderRadius: '14px',
                padding: '16px 20px',
            }}>
                <div style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '12px',
                    gap: '8px',
                }}>
                    <span style={{ fontSize: '14px', fontWeight: 800, color: '#F5D56E' }}>
                        📜 Döngüsel Kara Kutu Kayıtları ({report.events.length} / 60)
                    </span>
                    <span style={{
                        fontSize: '11.5px',
                        fontWeight: 700,
                        color: report.isOnline ? '#34D399' : '#FBBF24',
                    }}>
                        {report.isOnline ? '● Ağ Bağlı' : '⚠ Çevrimdışı (Önbellek Modu)'}
                    </span>
                </div>

                {report.events.length === 0 ? (
                    <div style={{
                        padding: '28px 16px',
                        textAlign: 'center',
                        color: '#94A3B8',
                        fontSize: '13px',
                        background: 'rgba(10, 14, 26, 0.55)',
                        borderRadius: '10px',
                        border: '1px dashed rgba(148, 163, 184, 0.22)',
                    }}>
                        Kayıtlı çökme, bellek sıkışması veya yüzey kilidi bulunmuyor. Sistem %100 sağlıklı çalışıyor.
                    </div>
                ) : (
                    <div style={{ overflowX: 'auto', maxHeight: '380px', overflowY: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                            <thead>
                                <tr style={{ borderBottom: '1px solid rgba(212, 167, 49, 0.22)', color: '#94A3B8', textAlign: 'left' }}>
                                    <th style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>Zaman (TSİ)</th>
                                    <th style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>Olay Türü</th>
                                    <th style={{ padding: '8px 10px' }}>Neden / Ayrıntı</th>
                                    <th style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>Bellek &amp; Mod</th>
                                </tr>
                            </thead>
                            <tbody>
                                {report.events.map((ev, idx) => {
                                    const tone = getEventBadgeColors(ev.type);
                                    const memInfo = ev.totalRamMb
                                        ? `${ev.availRamMb ?? 0}/${ev.totalRamMb}MB`
                                        : (ev.jsHeapUsedMb !== undefined ? `Heap ${ev.jsHeapUsedMb}MB` : '—');
                                    return (
                                        <tr key={`${ev.ts}-${idx}`} style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.05)' }}>
                                            <td style={{ padding: '8px 10px', whiteSpace: 'nowrap', fontFamily: 'var(--font-mono)', color: '#CBD5E1' }}>
                                                {ev.time}
                                            </td>
                                            <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>
                                                <span style={{
                                                    display: 'inline-block',
                                                    padding: '2px 8px',
                                                    borderRadius: '6px',
                                                    background: tone.bg,
                                                    border: `1px solid ${tone.border}`,
                                                    color: tone.text,
                                                    fontWeight: 700,
                                                    fontSize: '11px',
                                                }}>
                                                    {ev.type}
                                                </span>
                                            </td>
                                            <td style={{ padding: '8px 10px', color: '#E2E8F0', wordBreak: 'break-word' }}>
                                                {ev.reason || '—'}
                                            </td>
                                            <td style={{ padding: '8px 10px', whiteSpace: 'nowrap', fontFamily: 'var(--font-mono)', color: '#94A3B8', fontSize: '11px' }}>
                                                {memInfo}{ev.rasterMode ? ` • ${ev.rasterMode}` : ''}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </div>
    );
};

const MetricCard: React.FC<{ label: string; value: string; sub: string; accent: string }> = ({
    label,
    value,
    sub,
    accent,
}) => (
    <div style={{
        background: 'rgba(15, 22, 41, 0.92)',
        border: '1px solid rgba(212, 167, 49, 0.22)',
        borderRadius: '12px',
        padding: '14px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: '5px',
    }}>
        <div style={{ fontSize: '11px', fontWeight: 800, color: '#94A3B8', letterSpacing: '0.8px' }}>
            {label}
        </div>
        <div style={{ fontSize: '14.5px', fontWeight: 800, color: accent, wordBreak: 'break-word' }}>
            {value}
        </div>
        <div style={{ fontSize: '11.5px', color: '#CBD5E1', lineHeight: 1.35, wordBreak: 'break-word' }}>
            {sub}
        </div>
    </div>
);

export const TvDiagnosticsModal: React.FC<{ isOpen: boolean; onClose: () => void }> = ({ isOpen, onClose }) => {
    useEffect(() => {
        if (!isOpen) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [isOpen, onClose]);

    if (!isOpen) return null;

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-label="TV Kara Kutu ve Cihaz Tanı Penceresi"
            onClick={onClose}
            style={{
                position: 'fixed',
                top: 0,
                right: 0,
                bottom: 0,
                left: 0,
                background: 'rgba(5, 8, 18, 0.88)',
                zIndex: 9998,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '16px',
            }}
        >
            <div
                onClick={(e) => e.stopPropagation()}
                style={{
                    width: '100%',
                    maxWidth: '960px',
                    maxHeight: '90vh',
                    overflowY: 'auto',
                    background: '#0A0E1A',
                    border: '1px solid rgba(212, 167, 49, 0.42)',
                    borderRadius: '18px',
                    padding: '20px',
                    boxShadow: '0 24px 64px rgba(0, 0, 0, 0.85)',
                }}
            >
                <div style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '14px',
                    paddingBottom: '10px',
                    borderBottom: '1px solid rgba(212, 167, 49, 0.2)',
                }}>
                    <span style={{ color: '#F5D56E', fontWeight: 800, fontSize: '16px' }}>
                        🛡️ Cihaz &amp; Android TV Kara Kutu Tanı Raporu
                    </span>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Tanı penceresini kapat"
                        style={{
                            background: 'rgba(239, 68, 68, 0.14)',
                            border: '1px solid rgba(239, 68, 68, 0.35)',
                            color: '#F87171',
                            borderRadius: '8px',
                            padding: '5px 12px',
                            fontSize: '13px',
                            fontWeight: 800,
                            cursor: 'pointer',
                        }}
                    >
                        ✕ Kapat
                    </button>
                </div>
                <TvDiagnosticsPanel showFleetOverview={false} />
            </div>
        </div>
    );
};

export default TvDiagnosticsPanel;
