import React, { useEffect, useState, useRef } from 'react';
import { QRCodeSVG } from 'qrcode.react';

interface DeviceInstallModalProps {
    isOpen: boolean;
    onClose: () => void;
}

interface BinaryMeta {
    version: string;
    sizeMb: string;
}

function formatMb(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '';
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function resolveDownloadBase(): string {
    if (typeof window === 'undefined') return 'https://kurmatik.net';
    const host = window.location.hostname.toLowerCase();
    if (host === 'kurmatik.net' || host === 'www.kurmatik.net') {
        return '';
    }
    return 'https://kurmatik.net';
}

const DeviceInstallModal: React.FC<DeviceInstallModalProps> = ({ isOpen, onClose }) => {
    const [tvMeta, setTvMeta] = useState<BinaryMeta | null>(null);
    const [pcMeta, setPcMeta] = useState<BinaryMeta | null>(null);
    const [copiedKey, setCopiedKey] = useState<'tv' | 'pc' | null>(null);
    const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const downloadBase = resolveDownloadBase();
    const tvHref = `${downloadBase}/indir/Kurmatik-Exchange-TV.apk`;
    const pcHref = `${downloadBase}/indir/Kurmatik-Exchange-PC-Setup.exe`;
    const kurHref = `${downloadBase}/kur`;

    useEffect(() => {
        return () => {
            if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        };
    }, []);

    useEffect(() => {
        if (!isOpen) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isOpen, onClose]);

    // Yalnızca modal açıldığında tek seferlik gerçek sürüm / boyut bilgisi okunur (arka plan polling yok)
    useEffect(() => {
        if (!isOpen || typeof fetch === 'undefined') return;
        const isTest = typeof import.meta !== 'undefined' && import.meta.env?.MODE === 'test';
        if (isTest) return;

        const controller = new AbortController();
        const ts = Date.now();
        const metaBase = resolveDownloadBase();

        void (async () => {
            try {
                const res = await fetch(`${metaBase}/indir/android-latest.json?t=${ts}`, {
                    signal: controller.signal,
                    cache: 'no-store',
                });
                if (res.ok) {
                    const data = (await res.json()) as { versionName?: string; size?: number };
                    if (data?.versionName) {
                        setTvMeta({
                            version: String(data.versionName).trim(),
                            sizeMb: formatMb(Number(data.size ?? 0)),
                        });
                    }
                }
            } catch {
                // Ağ geçici kesilirse indirme linkleri yine çalışır
            }
        })();

        void (async () => {
            try {
                const res = await fetch(`${metaBase}/indir/latest.yml?t=${ts}`, {
                    signal: controller.signal,
                    cache: 'no-store',
                });
                if (res.ok) {
                    const text = await res.text();
                    const vMatch = text.match(/version:\s*([^\s'"]+)/);
                    const sMatch = text.match(/size:\s*(\d+)/);
                    if (vMatch?.[1]) {
                        setPcMeta({
                            version: vMatch[1].trim(),
                            sizeMb: formatMb(Number(sMatch?.[1] ?? 0)),
                        });
                    }
                }
            } catch {
                // Ağ geçici kesilirse indirme linkleri yine çalışır
            }
        })();

        return () => controller.abort();
    }, [isOpen]);

    const handleCopyShortUrl = async (key: 'tv' | 'pc', url: string) => {
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(url);
            } else {
                const ta = document.createElement('textarea');
                ta.value = url;
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                document.execCommand('copy');
                document.body.removeChild(ta);
            }
            setCopiedKey(key);
            if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
            copyTimerRef.current = setTimeout(() => setCopiedKey(null), 2000);
        } catch {
            // Clipboard engellenirse kullanıcı metni elle kopyalayabilir
        }
    };

    if (!isOpen) return null;

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="kurmatik-device-install-title"
            onClick={onClose}
            style={{
                position: 'fixed',
                top: 0,
                right: 0,
                bottom: 0,
                left: 0,
                background: 'rgba(5, 8, 18, 0.92)',
                zIndex: 10060,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '16px',
            }}
        >
            <div
                onClick={(e) => e.stopPropagation()}
                style={{
                    background: 'linear-gradient(145deg, #11192e, #0c1222)',
                    border: '1px solid rgba(212, 167, 49, 0.45)',
                    borderRadius: '22px',
                    padding: '26px 24px',
                    maxWidth: '640px',
                    width: '100%',
                    maxHeight: '92vh',
                    overflowY: 'auto',
                    boxSizing: 'border-box',
                    boxShadow: '0 24px 64px rgba(0, 0, 0, 0.8)',
                    color: '#E2E8F0',
                    fontFamily: "'DM Sans', sans-serif",
                    position: 'relative',
                }}
            >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', marginBottom: '18px' }}>
                    <div>
                        <h3
                            id="kurmatik-device-install-title"
                            style={{
                                margin: '0 0 4px 0',
                                fontSize: '21px',
                                fontWeight: 700,
                                color: '#F5D56E',
                                fontFamily: "'Playfair Display', serif",
                            }}
                        >
                            Android TV &amp; Bilgisayar Kurulumu
                        </h3>
                        <p style={{ margin: 0, fontSize: '13px', color: '#94A3B8' }}>
                            Mağaza ekranınız için resmi tam ekran vitrin uygulamaları
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Kapat"
                        style={{
                            background: 'rgba(255, 255, 255, 0.06)',
                            border: '1px solid rgba(255, 255, 255, 0.12)',
                            color: '#94A3B8',
                            width: '34px',
                            height: '34px',
                            borderRadius: '10px',
                            cursor: 'pointer',
                            fontSize: '16px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                        }}
                    >
                        ✕
                    </button>
                </div>

                <div
                    style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                        gap: '16px',
                        marginBottom: '18px',
                    }}
                >
                    {/* Android TV APK Card */}
                    <div
                        style={{
                            background: 'rgba(212, 167, 49, 0.07)',
                            border: '1px solid rgba(212, 167, 49, 0.35)',
                            borderRadius: '16px',
                            padding: '18px 16px',
                            boxSizing: 'border-box',
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            textAlign: 'center',
                            gap: '10px',
                        }}
                    >
                        <div style={{ fontSize: '15px', fontWeight: 800, color: '#F5D56E' }}>
                            📺 Android TV &amp; TV Box (.APK)
                        </div>
                        {tvMeta && (
                            <div style={{ fontSize: '11.5px', color: '#CBD5E1', fontWeight: 600 }}>
                                Sürüm v{tvMeta.version}{tvMeta.sizeMb ? ` · ${tvMeta.sizeMb}` : ''}
                            </div>
                        )}
                        <div
                            style={{
                                background: '#ffffff',
                                padding: '10px',
                                borderRadius: '12px',
                                display: 'inline-flex',
                                boxShadow: '0 6px 18px rgba(0, 0, 0, 0.45)',
                            }}
                        >
                            <QRCodeSVG
                                value="https://kurmatik.net/tv"
                                size={124}
                                bgColor="#ffffff"
                                fgColor="#0a0e1a"
                                level="M"
                            />
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', justifyContent: 'center' }}>
                            <span
                                style={{
                                    fontSize: '12px',
                                    fontFamily: 'Consolas, monospace',
                                    background: 'rgba(10, 14, 26, 0.65)',
                                    border: '1px solid rgba(212, 167, 49, 0.3)',
                                    color: '#F5D56E',
                                    padding: '4px 10px',
                                    borderRadius: '999px',
                                    fontWeight: 700,
                                }}
                            >
                                kurmatik.net/tv
                            </span>
                            <button
                                type="button"
                                onClick={() => void handleCopyShortUrl('tv', 'https://kurmatik.net/tv')}
                                style={{
                                    background: 'rgba(212, 167, 49, 0.14)',
                                    border: '1px solid rgba(212, 167, 49, 0.35)',
                                    color: '#F5D56E',
                                    borderRadius: '999px',
                                    padding: '4px 9px',
                                    fontSize: '11px',
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                }}
                            >
                                {copiedKey === 'tv' ? '✓ Kopyalandı' : 'Kopyala'}
                            </button>
                        </div>
                        <a
                            href={tvHref}
                            download="Kurmatik-Exchange-TV.apk"
                            rel="noopener noreferrer"
                            style={{
                                width: '100%',
                                boxSizing: 'border-box',
                                marginTop: 'auto',
                                padding: '11px 14px',
                                borderRadius: '11px',
                                background: 'linear-gradient(135deg, #D4A731, #F5D56E)',
                                color: '#0a0e1a',
                                fontWeight: 800,
                                fontSize: '13.5px',
                                textDecoration: 'none',
                                display: 'inline-block',
                                boxShadow: '0 6px 18px rgba(212, 167, 49, 0.28)',
                            }}
                        >
                            Android TV APK İndir
                        </a>
                    </div>

                    {/* Windows PC EXE Card */}
                    <div
                        style={{
                            background: 'rgba(255, 255, 255, 0.03)',
                            border: '1px solid rgba(255, 255, 255, 0.12)',
                            borderRadius: '16px',
                            padding: '18px 16px',
                            boxSizing: 'border-box',
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            textAlign: 'center',
                            gap: '10px',
                        }}
                    >
                        <div style={{ fontSize: '15px', fontWeight: 800, color: '#E2E8F0' }}>
                            💻 Windows Bilgisayar (.EXE)
                        </div>
                        {pcMeta && (
                            <div style={{ fontSize: '11.5px', color: '#CBD5E1', fontWeight: 600 }}>
                                Sürüm v{pcMeta.version}{pcMeta.sizeMb ? ` · ${pcMeta.sizeMb}` : ''}
                            </div>
                        )}
                        <div
                            style={{
                                width: '144px',
                                height: '144px',
                                borderRadius: '14px',
                                background: 'linear-gradient(135deg, rgba(59, 130, 246, 0.14), rgba(212, 167, 49, 0.1))',
                                border: '1px solid rgba(212, 167, 49, 0.25)',
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: '6px',
                            }}
                        >
                            <span style={{ fontSize: '42px', lineHeight: 1 }}>🖥️</span>
                            <span style={{ fontSize: '11.5px', color: '#94A3B8', fontWeight: 600 }}>
                                Windows 10 / 11 Kiosk
                            </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', justifyContent: 'center' }}>
                            <span
                                style={{
                                    fontSize: '12px',
                                    fontFamily: 'Consolas, monospace',
                                    background: 'rgba(10, 14, 26, 0.65)',
                                    border: '1px solid rgba(255, 255, 255, 0.15)',
                                    color: '#CBD5E1',
                                    padding: '4px 10px',
                                    borderRadius: '999px',
                                    fontWeight: 700,
                                }}
                            >
                                kurmatik.net/pc
                            </span>
                            <button
                                type="button"
                                onClick={() => void handleCopyShortUrl('pc', 'https://kurmatik.net/pc')}
                                style={{
                                    background: 'rgba(255, 255, 255, 0.08)',
                                    border: '1px solid rgba(255, 255, 255, 0.18)',
                                    color: '#E2E8F0',
                                    borderRadius: '999px',
                                    padding: '4px 9px',
                                    fontSize: '11px',
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                }}
                            >
                                {copiedKey === 'pc' ? '✓ Kopyalandı' : 'Kopyala'}
                            </button>
                        </div>
                        <a
                            href={pcHref}
                            download="Kurmatik-Exchange-PC-Setup.exe"
                            rel="noopener noreferrer"
                            style={{
                                width: '100%',
                                boxSizing: 'border-box',
                                marginTop: 'auto',
                                padding: '11px 14px',
                                borderRadius: '11px',
                                background: 'rgba(212, 167, 49, 0.16)',
                                border: '1px solid rgba(212, 167, 49, 0.45)',
                                color: '#F5D56E',
                                fontWeight: 800,
                                fontSize: '13.5px',
                                textDecoration: 'none',
                                display: 'inline-block',
                            }}
                        >
                            Windows PC Kurulum İndir
                        </a>
                    </div>
                </div>

                <div
                    style={{
                        background: 'rgba(10, 14, 26, 0.68)',
                        border: '1px solid rgba(212, 167, 49, 0.2)',
                        borderRadius: '12px',
                        padding: '13px 16px',
                        fontSize: '12.5px',
                        lineHeight: 1.6,
                        color: '#CBD5E1',
                    }}
                >
                    <strong style={{ color: '#F5D56E' }}>TV Hızlı Kurulum:</strong> TV&apos;nizdeki{' '}
                    <strong>Downloader</strong> uygulamasına veya tarayıcıya{' '}
                    <strong style={{ color: '#F5D56E' }}>kurmatik.net/tv</strong> yazıp kumandadan{' '}
                    <strong>OK</strong> tuşuna basın. Kurulumdan sonra sol üstteki logoya tıklayarak dükkan hesabınıza giriş yapabilirsiniz.{' '}
                    <a
                        href={kurHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ color: '#F5D56E', fontWeight: 700, textDecoration: 'underline' }}
                    >
                        Kurulum sayfasını aç →
                    </a>
                </div>
            </div>
        </div>
    );
};

export default DeviceInstallModal;
