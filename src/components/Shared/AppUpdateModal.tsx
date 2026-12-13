import React, { useEffect, useRef } from 'react';
import type { NativeUpdaterStatus } from '../../types/electron';
import type { AppPlatform } from '../../hooks/useAppUpdater';

interface AppUpdateModalProps {
    isOpen: boolean;
    platform: AppPlatform;
    status: NativeUpdaterStatus;
    onConfirmInstall: () => void;
    onClose: () => void;
}

const AppUpdateModal: React.FC<AppUpdateModalProps> = ({
    isOpen,
    platform,
    status,
    onConfirmInstall,
    onClose,
}) => {
    const primaryBtnRef = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (!isOpen) return;
        const focusTimer = setTimeout(() => {
            primaryBtnRef.current?.focus();
        }, 60);

        const handleKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
            }
        };
        window.addEventListener('keydown', handleKey);
        return () => {
            clearTimeout(focusTimer);
            window.removeEventListener('keydown', handleKey);
        };
    }, [isOpen, onClose]);

    if (!isOpen) return null;

    const isAndroid = platform === 'android';
    const isPermissionStep = status.state === 'permission_required';
    const versionBadge = status.version ? `v${status.version}` : 'Yeni Sürüm';
    const currentBadge = status.currentVersion ? `v${status.currentVersion}` : '';

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="kurmatik-update-modal-title"
            onClick={onClose}
            style={{
                position: 'fixed',
                inset: 0,
                background: 'rgba(5, 8, 18, 0.78)',
                backdropFilter: 'blur(8px)',
                WebkitBackdropFilter: 'blur(8px)',
                zIndex: 10050,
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
                    border: '1px solid rgba(212, 167, 49, 0.4)',
                    borderRadius: '20px',
                    padding: '28px 26px',
                    maxWidth: '440px',
                    width: '100%',
                    boxShadow: '0 24px 64px rgba(0, 0, 0, 0.75)',
                    textAlign: 'center',
                    color: '#E2E8F0',
                    fontFamily: "'DM Sans', sans-serif",
                }}
            >
                <div
                    style={{
                        width: '64px',
                        height: '64px',
                        borderRadius: '18px',
                        margin: '0 auto 16px',
                        background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.2), rgba(212, 167, 49, 0.15))',
                        border: '1px solid rgba(16, 185, 129, 0.45)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: '30px',
                    }}
                >
                    {isPermissionStep ? '🛡️' : '🚀'}
                </div>

                <h3
                    id="kurmatik-update-modal-title"
                    style={{
                        margin: '0 0 8px 0',
                        fontSize: '20px',
                        fontWeight: 700,
                        color: '#F5D56E',
                        fontFamily: "'Playfair Display', serif",
                    }}
                >
                    {isPermissionStep
                        ? 'Android TV Kurulum İzni Gerekli'
                        : isAndroid
                            ? 'Yeni Android TV Güncellemesi Hazır!'
                            : 'Yeni Masaüstü Güncellemesi Hazır!'}
                </h3>

                <div
                    style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '8px',
                        padding: '4px 12px',
                        borderRadius: '999px',
                        background: 'rgba(16, 185, 129, 0.14)',
                        border: '1px solid rgba(16, 185, 129, 0.35)',
                        color: '#34D399',
                        fontSize: '12px',
                        fontWeight: 700,
                        marginBottom: '14px',
                    }}
                >
                    {currentBadge ? `${currentBadge} → ${versionBadge}` : versionBadge}
                </div>

                <p
                    style={{
                        margin: '0 0 22px 0',
                        fontSize: '14px',
                        lineHeight: 1.6,
                        color: '#94A3B8',
                    }}
                >
                    {isPermissionStep
                        ? (status.message ||
                            "Açılan Android TV güvenlik ekranından 'Kurmatik Exchange' için yükleme iznini aktif edip kumandadan GERİ tuşuna basın; kurulum otomatik başlayacaktır.")
                        : isAndroid
                            ? 'Güncelleme paketi doğrulanarak indirildi. Şimdi kurduğunuzda oturumunuz ve dükkan ayarlarınız korunarak uygulama güncellenecektir.'
                            : 'Yeni sürüm indirildi ve doğrulandı. Şimdi kurduğunuzda uygulama otomatik güncellenip birkaç saniye içinde yeniden açılacaktır.'}
                </p>

                <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
                    <button
                        type="button"
                        onClick={onClose}
                        style={{
                            flex: 1,
                            minWidth: '120px',
                            padding: '12px 16px',
                            borderRadius: '12px',
                            background: 'rgba(255, 255, 255, 0.05)',
                            border: '1px solid rgba(255, 255, 255, 0.12)',
                            color: '#94A3B8',
                            fontSize: '13px',
                            fontWeight: 600,
                            cursor: 'pointer',
                        }}
                    >
                        Daha Sonra
                    </button>
                    <button
                        ref={primaryBtnRef}
                        type="button"
                        onClick={onConfirmInstall}
                        style={{
                            flex: 1.4,
                            minWidth: '160px',
                            padding: '12px 18px',
                            borderRadius: '12px',
                            background: 'linear-gradient(135deg, #D4A731, #F5D56E)',
                            border: 'none',
                            color: '#0a0e1a',
                            fontSize: '14px',
                            fontWeight: 800,
                            cursor: 'pointer',
                            boxShadow: '0 6px 20px rgba(212, 167, 49, 0.35)',
                        }}
                    >
                        {isPermissionStep
                            ? 'İzin Ekranını Aç / Kur'
                            : isAndroid
                                ? 'Şimdi Güncelle (TV)'
                                : 'Şimdi Kur & Yeniden Başlat'}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default AppUpdateModal;
