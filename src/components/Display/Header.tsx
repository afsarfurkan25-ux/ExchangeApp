import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useExchange } from '../../hooks/useExchange';

interface HeaderProps {
    shopName: string;
    onLogoClick?: () => void;
}

const Header: React.FC<HeaderProps> = ({ shopName, onLogoClick }) => {
    const { isOffline, isStaleOrOffline, lastUpdated, currentUser } = useExchange();
    const navigate = useNavigate();

    const handleLogoActivate = () => {
        if (onLogoClick) {
            onLogoClick();
            return;
        }
        if (currentUser) {
            navigate(currentUser.role === 'Admin' || currentUser.role === 'Yönetici' ? '/admin' : '/panel');
        } else {
            navigate('/login');
        }
    };

    const resolvedShopName = shopName?.trim() || 'KURMATİK';

    return (
        <div className="display-header" style={{
            flexShrink: 0,
            padding: 'clamp(3px, 0.45vh, 6px) 16px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center',
            position: 'relative',
            background: 'linear-gradient(180deg, rgba(30, 36, 58, 0.96), rgba(12, 17, 34, 0.99))',
            borderBottom: '1.5px solid rgba(212, 167, 49, 0.42)',
        }}>
            {/* Sol üst Kurmatik logosu */}
            <button
                type="button"
                onClick={handleLogoActivate}
                aria-label="Kullanıcı Girişi"
                className="header-logo-btn"
                style={{
                    position: 'absolute',
                    left: '14px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    background: 'transparent',
                    border: 'none',
                    padding: 0,
                    margin: 0,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    zIndex: 5,
                    WebkitTapHighlightColor: 'transparent',
                }}
            >
                <img
                    src="./Kurmatiklogo_256.png"
                    alt="Kurmatik Logo"
                    className="header-logo"
                    style={{
                        height: 'clamp(32px, 5.4vh, 52px)',
                        width: 'auto',
                        borderRadius: '7px',
                        objectFit: 'contain',
                        display: 'block',
                        boxShadow: '0 2px 8px rgba(0,0,0,0.5)',
                    }}
                />
            </button>

            {/* Merkez Mağaza Başlığı: Üstte Büyük Mağaza Adı (Bannerı Dolduran), Altta — KUYUMCULUK — */}
            <div className="header-center-group" style={{
                width: '100%',
                padding: '0 clamp(48px, 6vw, 88px)',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
            }}>
                <h1 className="header-title" style={{
                    fontFamily: "'Playfair Display', Georgia, 'Times New Roman', serif",
                    fontSize: 'clamp(25px, 4.9vh, 46px)',
                    fontWeight: 900,
                    color: '#F5D56E',
                    letterSpacing: 'clamp(2px, 0.35vw, 5px)',
                    textTransform: 'uppercase',
                    textShadow: 'none',
                    lineHeight: 0.98,
                    margin: 0,
                    maxWidth: '100%',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                }}>
                    {resolvedShopName}
                </h1>

                <div className="header-subtitle" style={{
                    fontSize: 'clamp(8.5px, 1.2vh, 11.5px)',
                    fontWeight: 700,
                    color: 'rgba(245, 213, 110, 0.65)',
                    letterSpacing: 'clamp(4px, 0.5vw, 7px)',
                    textTransform: 'uppercase',
                    lineHeight: 1.05,
                    marginTop: 'clamp(2px, 0.3vh, 4px)',
                    whiteSpace: 'nowrap',
                }}>
                    — Kuyumculuk —
                </div>
            </div>

            {/* Sağ Taraf: Çevrimdışı Rozeti veya İnce Süs Yıldızı */}
            {isStaleOrOffline ? (
                <div className="header-offline-badge" style={{
                    position: 'absolute',
                    right: '14px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    background: 'rgba(245, 158, 11, 0.18)',
                    border: '1px solid #F59E0B',
                    color: '#FBBF24',
                    padding: '3px 9px',
                    borderRadius: '6px',
                    fontSize: 'clamp(9.5px, 1.15vh, 11.5px)',
                    fontWeight: 700,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: '1px',
                    boxShadow: '0 2px 10px rgba(245, 158, 11, 0.18)',
                    animation: isOffline ? 'pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite' : 'none',
                    zIndex: 10,
                    whiteSpace: 'nowrap',
                }}>
                    <span>⚠ Piyasa Kapalı / Çevrimdışı</span>
                    <span style={{ fontSize: '9.5px', opacity: 0.9 }}>
                        Son kur: {lastUpdated.toLocaleTimeString('tr-TR')}
                    </span>
                </div>
            ) : (
                <span className="header-star" style={{
                    position: 'absolute',
                    right: '16px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    fontSize: 'clamp(14px, 2vh, 18px)',
                    color: '#D4A731',
                    opacity: 0.6,
                    lineHeight: 1,
                }}>✦</span>
            )}

            <style>{`
                @keyframes pulse {
                    0%, 100% { opacity: 1; }
                    50% { opacity: 0.5; }
                }
            `}</style>
        </div>
    );
};

export default Header;
