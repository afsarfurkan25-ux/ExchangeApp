import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useExchange } from '../../hooks/useExchange';

interface HeaderProps {
    shopName: string;
}

const Header: React.FC<HeaderProps> = ({ shopName }) => {
    const { isOffline, isStaleOrOffline, lastUpdated, currentUser } = useExchange();
    const navigate = useNavigate();

    return (
        <div style={{
            flexShrink: 0,
            padding: '12px 24px',
            textAlign: 'center',
            position: 'relative',
            background: 'linear-gradient(180deg, rgba(30, 35, 55, 0.9), rgba(13, 18, 37, 0.95))',
            borderBottom: '2px solid rgba(212, 167, 49, 0.3)'
        }}>
            {/* Piyasa Kapalı / Çevrimdışı Sarı Koruma Rozeti */}
            {isStaleOrOffline && (
                <div style={{
                    position: 'absolute',
                    right: currentUser ? '165px' : '56px',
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

            {/* Decorative elements */}
            <img src="./Kurmatiklogo_256.png" alt="Kurmatik Logo" className="header-logo" style={{
                position: 'absolute',
                left: '24px',
                top: '50%',
                transform: 'translateY(-50%)',
                height: '75px',
                width: 'auto',
                objectFit: 'contain',
                filter: 'drop-shadow(0 2px 4px rgba(0,0,0,0.5))'
            }} />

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

            {currentUser ? (
                <button
                    onClick={() => navigate(currentUser.role === 'Admin' || currentUser.role === 'Yönetici' ? '/admin' : '/panel')}
                    style={{
                        position: 'absolute',
                        right: '20px',
                        top: '50%',
                        transform: 'translateY(-50%)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        padding: '6px 14px',
                        background: 'rgba(212, 167, 49, 0.15)',
                        border: '1px solid rgba(212, 167, 49, 0.35)',
                        borderRadius: '20px',
                        color: '#F5D56E',
                        fontSize: '12px',
                        fontWeight: 700,
                        cursor: 'pointer',
                        transition: 'all 0.2s ease',
                        boxShadow: '0 2px 10px rgba(0,0,0,0.3)',
                        zIndex: 20
                    }}
                    onMouseEnter={(e) => {
                        e.currentTarget.style.background = 'rgba(212, 167, 49, 0.3)';
                        e.currentTarget.style.transform = 'translateY(-50%) scale(1.05)';
                    }}
                    onMouseLeave={(e) => {
                        e.currentTarget.style.background = 'rgba(212, 167, 49, 0.15)';
                        e.currentTarget.style.transform = 'translateY(-50%) scale(1)';
                    }}
                >
                    <span>⚙ {currentUser.name}</span>
                    <span style={{ fontSize: '11px', opacity: 0.85 }}>Panel &rarr;</span>
                </button>
            ) : (
                <span style={{
                    position: 'absolute',
                    right: '24px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    fontSize: '20px',
                    color: '#D4A731',
                    opacity: 0.6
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
