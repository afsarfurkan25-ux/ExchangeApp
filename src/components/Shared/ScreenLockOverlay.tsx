import React from 'react';

/**
 * Uzaktan ekran karartma (screen_locked = true) aktif olduğunda tüm arayüzü
 * (vitrin, fiyatlar, paneller) DOM'dan kaldırarak yerine yalnızca bu yüksek
 * kontrastlı kilit kartını çizer.
 *
 * 7/24 TV donanım koruması:
 * - Tam siyah (#000000) yerine koyu lacivert (#0A0E1A) + kalın altın çerçeve (#D4A731)
 *   kullanılır; TV Auto-Backlight PWM, HDMI uyku veya siyah-ekran kurtarma tetiklenmez.
 * - Sıfır animasyon, sıfır zamanlayıcı, sıfır kapatma/çıkış butonu.
 */
const ScreenLockOverlay: React.FC = () => {
    return (
        <div
            role="alertdialog"
            aria-modal="true"
            aria-live="assertive"
            data-testid="screen-lock-overlay"
            style={{
                position: 'fixed',
                top: 0,
                right: 0,
                bottom: 0,
                left: 0,
                width: '100vw',
                height: '100vh',
                zIndex: 99999,
                background: 'linear-gradient(160deg, #0d1428 0%, #090e1c 100%)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '32px',
                boxSizing: 'border-box',
                userSelect: 'none',
            }}
        >
            <div
                className="screen-lock-card"
                style={{
                    maxWidth: '920px',
                    width: '100%',
                    borderRadius: '24px',
                    background: '#131B33',
                    border: '3px solid #D4A731',
                    boxShadow: '0 24px 72px rgba(0, 0, 0, 0.72)',
                    textAlign: 'center',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: '20px',
                }}
            >
                <div
                    aria-hidden="true"
                    style={{
                        width: '78px',
                        height: '78px',
                        borderRadius: '50%',
                        border: '2px solid rgba(245, 213, 110, 0.55)',
                        background: 'rgba(212, 167, 49, 0.14)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: '36px',
                    }}
                >
                    🔒
                </div>
                <h1
                    className="screen-lock-title"
                    style={{
                        margin: 0,
                        color: '#F5D56E',
                        fontFamily: "'Playfair Display', Georgia, serif",
                        fontWeight: 900,
                        letterSpacing: '2px',
                        lineHeight: 1.2,
                        textTransform: 'uppercase',
                    }}
                >
                    YÖNETİCİNİZİ ARAYINIZ
                </h1>
            </div>
        </div>
    );
};

export default ScreenLockOverlay;
