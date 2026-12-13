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

    return (
        <div className="display-header" style={{
            flexShrink: 0,
            padding: '12px 24px',
            textAlign: 'center',
            position: 'relative',
            background: 'linear-gradient(180deg, rgba(30, 35, 55, 0.9), rgba(13, 18, 37, 0.95))',
            borderBottom: '2px solid rgba(212, 167, 49, 0.3)'
        }}>
            {/* Piyasa Kapalı / Çevrimdışı Sarı Koruma Rozeti */}
            {isStaleOrOffline && (
                <div className="header-offline-badge" style={{
                    position: 'absolute',
                    right: '56px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    background: 'rgba(245, 158, 11, 0.18)',
                    border: '1px solid #F59E0B',
                    color: '#FBBF24',
                    padding: '5px 12px',
                    borderRadius: '8px',
                    fontSize: '12px',
                    fontWeight: 700,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: '2px',
                    boxShadow: '0 2px 12px rgba(245, 158, 11, 0.2)',
                    animation: isOffline ? 'pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite' : 'none',
                    zIndex: 10
                }}>
                    <span>⚠ Piyasa Kapalı / Çevrimdışı</span>
                    <span style={{ fontSize: '10px', opacity: 0.9 }}>
                        Son geçerli kur: {lastUpdated.toLocaleTimeString('tr-TR')}
                    </span>
                </div>
            )}

            {/* Sol üst Kurmatik logosu: Mobil ve dokunmatik cihazlardan kullanıcı girişi / panele geçiş */}
            <button
                type="button"
                onClick={handleLogoActivate}
                aria-label="Kullanıcı Girişi"
                className="header-logo-btn"
                style={{
                    position: 'absolute',
                    left: '24px',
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
                    minWidth: '44px',
                    minHeight: '44px',
                    zIndex: 5,
                    WebkitTapHighlightColor: 'transparent',
                }}
            >
                <img
                    src="./Kurmatiklogo_256.png"
                    alt="Kurmatik Logo"
                    className="header-logo"
                    style={{
                        height: '75px',
                        width: 'auto',
                        objectFit: 'contain',
                        display: 'block',
                        filter: 'drop-shadow(0 2px 4px rgba(0,0,0,0.5))'
                    }}
                />
            </button>

            <h1 className="header-title" style={{
                fontFamily: "'Playfair Display', serif",
                fontSize: '42px',
                fontWeight: 900,
                background: 'linear-gradient(135deg, #C49A1A, #F5D56E, #D4A731, #F5D56E, #C49A1A)',
                WebkitBackgroundClip: 'text',
                WebkitTextFillColor: 'transparent',
                backgroundClip: 'text',
                filter: 'drop-shadow(0 2px 8px rgba(212, 167, 49, 0.3))',
                lineHeight: 1.2,
                margin: 0
            }}>
                {shopName}
            </h1>

            <div className="header-subtitle" style={{
                fontSize: '12px',
                color: 'rgba(212, 167, 49, 0.5)',
                letterSpacing: '6px',
                textTransform: 'uppercase',
                marginTop: '2px'
            }}>
                — Kuyumculuk —
            </div>

            <span className="header-star" style={{
                position: 'absolute',
                right: '24px',
                top: '50%',
                transform: 'translateY(-50%)',
                fontSize: '20px',
                color: '#D4A731',
                opacity: 0.6
            }}>✦</span>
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
