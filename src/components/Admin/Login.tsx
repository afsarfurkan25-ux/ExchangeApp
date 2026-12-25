import React, { useState, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useExchange } from '../../hooks/useExchange';
import DeviceInstallModal from '../Shared/DeviceInstallModal';
import { TvDiagnosticsModal } from '../Shared/TvDiagnosticsPanel';

const Login: React.FC = () => {
    const isNativeDeviceApp = typeof window !== 'undefined' && Boolean(window.KurmatikAndroidUpdater || window.electronAPI);
    const storedRememberPref = localStorage.getItem('kurmatik_remember_me');
    const savedRememberMe = storedRememberPref !== null ? storedRememberPref === 'true' : isNativeDeviceApp;
    const savedUsername = localStorage.getItem('kurmatik_remembered_username') || '';

    const [username, setUsername] = useState(savedUsername);
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [rememberMe, setRememberMe] = useState(savedRememberMe);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [showDeviceInstallModal, setShowDeviceInstallModal] = useState(false);
    const [showDiagnosticsModal, setShowDiagnosticsModal] = useState(false);
    const isWebBrowser = typeof window !== 'undefined' && !window.KurmatikAndroidUpdater && !window.electronAPI;

    // Forgot Password Info Modal State (Yerel Sunucu / Yönetim Paneli Şifre Sıfırlama)
    const [showForgotPw, setShowForgotPw] = useState(false);

    useEffect(() => {
        if (!showForgotPw) return;
        const handleEsc = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                setShowForgotPw(false);
            }
        };
        window.addEventListener('keydown', handleEsc);
        return () => window.removeEventListener('keydown', handleEsc);
    }, [showForgotPw]);

    const navigate = useNavigate();
    const { currentUser, isAuthChecking, authenticateUser } = useExchange();

    // Oturum zaten açıksa doğrudan panele yönlendir
    useEffect(() => {
        if (!isAuthChecking && currentUser) {
            if (currentUser.role === 'Admin' || currentUser.role === 'Yönetici') {
                navigate('/admin', { replace: true });
            } else {
                navigate('/panel', { replace: true });
            }
        }
    }, [currentUser, isAuthChecking, navigate]);

    const handleLogin = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');

        if (!username.trim() || !password.trim()) {
            setError('Kullanıcı adı ve şifre gereklidir!');
            return;
        }

        setIsSubmitting(true);

        if (rememberMe) {
            localStorage.setItem('kurmatik_remember_me', 'true');
            localStorage.setItem('kurmatik_remembered_username', username.trim());
        } else {
            localStorage.removeItem('kurmatik_remember_me');
            localStorage.removeItem('kurmatik_remembered_username');
        }

        // Proceed to custom authentication logic (checks 'members' table)
        const result = await authenticateUser(username.trim(), password, rememberMe);
        setIsSubmitting(false);

        if (result.success && result.user) {
            // Yönetim paneline erişimi olan roller oraya, diğerleri kendi paneline.
            // Rota koruması (App.tsx) ile aynı rol listesi kullanılmalı.
            if (result.user.role === 'Admin' || result.user.role === 'Yönetici') {
                navigate('/admin');
            } else {
                navigate('/panel');
            }
        } else {
            setError(result.error || 'Giriş başarısız.');
        }
    };

    const inputFocusStyle = (e: React.FocusEvent<HTMLInputElement>) => e.target.style.borderColor = '#D4A731';
    const inputBlurStyle = (e: React.FocusEvent<HTMLInputElement>) => e.target.style.borderColor = 'rgba(212, 167, 49, 0.1)';

    return (
        <div style={{
            minHeight: '100vh',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'linear-gradient(135deg, #0d1225 0%, #0a0e1a 100%)',
            fontFamily: "'DM Sans', sans-serif",
            position: 'relative',
            overflow: 'hidden'
        }}>
            {/* Background pattern */}
            <div style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                height: '100%',
                opacity: 0.05,
                backgroundImage: 'radial-gradient(#d4af37 1px, transparent 1px)',
                backgroundSize: '20px 20px',
                pointerEvents: 'none'
            }}></div>

            <div className="auth-card" style={{
                position: 'relative',
                background: 'rgba(20, 28, 50, 0.94)',
                padding: '48px 40px',
                borderRadius: '20px',
                border: '1px solid rgba(212, 167, 49, 0.2)',
                boxShadow: '0 20px 60px rgba(0,0,0,0.5), 0 0 80px rgba(212, 167, 49, 0.05)',
                width: '100%',
                maxWidth: '420px',
                zIndex: 10,
                textAlign: 'center'
            }}>
                {/* Logo */}
                <div style={{
                    width: '64px',
                    height: '64px',
                    borderRadius: '16px',
                    background: 'linear-gradient(135deg, #D4A731, #8B6914)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    margin: '0 auto 24px',
                    fontFamily: "'Playfair Display', serif",
                    fontWeight: 900,
                    fontSize: '32px',
                    color: '#0a0e1a',
                    boxShadow: '0 8px 25px rgba(212, 167, 49, 0.3)'
                }}>K</div>

                <h2 style={{
                    fontFamily: "'Playfair Display', serif",
                    fontSize: '28px',
                    fontWeight: 700,
                    color: '#F5D56E',
                    marginBottom: '6px'
                }}>Sistem Girişi</h2>
                <p style={{ color: '#5A6480', fontSize: '14px', marginBottom: '36px' }}>Kurmatik.net Yönetim Sistemi</p>

                {/* Tabs */}
                <div style={{ display: 'flex', background: 'rgba(255, 255, 255, 0.05)', borderRadius: '12px', marginBottom: '32px', padding: '4px' }}>
                    <div style={{
                        flex: 1,
                        background: 'linear-gradient(135deg, #D4A731, #8B6914)',
                        color: '#0a0e1a',
                        padding: '12px 0',
                        borderRadius: '10px',
                        fontWeight: 700,
                        fontSize: '15px',
                        cursor: 'default',
                        boxShadow: '0 4px 12px rgba(212, 167, 49, 0.2)'
                    }}>
                        Giriş Yap
                    </div>
                    <Link to="/register" style={{
                        flex: 1,
                        color: '#8B97B8',
                        padding: '12px 0',
                        borderRadius: '10px',
                        fontWeight: 600,
                        fontSize: '15px',
                        cursor: 'pointer',
                        textDecoration: 'none',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        transition: 'background 0.3s'
                    }}
                        onMouseOver={(e) => (e.currentTarget.style.background = 'rgba(255, 255, 255, 0.05)')}
                        onMouseOut={(e) => (e.currentTarget.style.background = 'transparent')}
                    >
                        Kayıt Ol
                    </Link>
                </div>

                <form onSubmit={handleLogin} style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
                    {/* Username/Email */}
                    <div style={{ textAlign: 'left' }}>
                        <label style={{ display: 'block', color: '#8B97B8', fontSize: '12px', marginBottom: '8px', fontWeight: 700, letterSpacing: '1px', textTransform: 'uppercase' }}>E-POSTA VEYA KULLANICI ADI</label>
                        <div style={{ position: 'relative' }}>
                            <span style={{ position: 'absolute', left: '14px', top: '50%', transform: 'translateY(-50%)', color: '#5A6480', fontSize: '15px' }}>👤</span>
                            <input
                                type="text"
                                style={{
                                    width: '100%',
                                    padding: '14px 16px 14px 42px',
                                    background: 'rgba(255, 255, 255, 0.04)',
                                    border: '1px solid rgba(212, 167, 49, 0.1)',
                                    borderRadius: '12px',
                                    color: '#fff',
                                    outline: 'none',
                                    fontSize: '15px',
                                    transition: 'all 0.3s',
                                    boxSizing: 'border-box'
                                }}
                                onFocus={inputFocusStyle}
                                onBlur={inputBlurStyle}
                                value={username}
                                onChange={(e) => setUsername(e.target.value)}
                                placeholder="Kullanıcı adınız veya e-posta"
                                autoComplete="username"
                            />
                        </div>
                    </div>

                    {/* Password */}
                    <div style={{ textAlign: 'left' }}>
                        <label style={{ display: 'block', color: '#8B97B8', fontSize: '12px', marginBottom: '8px', fontWeight: 700, letterSpacing: '1px', textTransform: 'uppercase' }}>ŞİFRE</label>
                        <div style={{ position: 'relative' }}>
                            <span style={{ position: 'absolute', left: '14px', top: '50%', transform: 'translateY(-50%)', color: '#5A6480', fontSize: '15px' }}>🔒</span>
                            <input
                                type="password"
                                style={{
                                    width: '100%',
                                    padding: '14px 16px 14px 42px',
                                    background: 'rgba(255, 255, 255, 0.04)',
                                    border: '1px solid rgba(212, 167, 49, 0.1)',
                                    borderRadius: '12px',
                                    color: '#fff',
                                    outline: 'none',
                                    fontSize: '15px',
                                    transition: 'all 0.3s',
                                    boxSizing: 'border-box'
                                }}
                                onFocus={inputFocusStyle}
                                onBlur={inputBlurStyle}
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                placeholder="••••••••"
                                autoComplete="current-password"
                            />
                        </div>
                    </div>

                    {/* Remember me & Forgot Password */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '-4px' }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', color: '#C8D4E8', fontSize: '13px' }}>
                            <input
                                type="checkbox"
                                checked={rememberMe}
                                onChange={(e) => setRememberMe(e.target.checked)}
                                style={{
                                    accentColor: '#D4A731',
                                    width: '16px',
                                    height: '16px',
                                    cursor: 'pointer'
                                }}
                            />
                            Beni hatırla
                        </label>
                        <button
                            type="button"
                            onClick={() => setShowForgotPw(true)}
                            style={{
                                background: 'none',
                                border: 'none',
                                color: '#D4A731',
                                fontSize: '13px',
                                fontWeight: 600,
                                cursor: 'pointer',
                                padding: 0
                            }}
                        >
                            Şifremi unuttum
                        </button>
                    </div>

                    {/* Error message */}
                    {error && (
                        <div style={{
                            background: 'rgba(239, 68, 68, 0.1)',
                            border: '1px solid rgba(239, 68, 68, 0.3)',
                            borderRadius: '10px',
                            padding: '12px 16px',
                            color: '#F87171',
                            fontSize: '13px',
                            fontWeight: 600,
                            textAlign: 'left',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px'
                        }}>
                            <span>⚠️</span> {error}
                        </div>
                    )}

                    {/* Submit */}
                    <button
                        type="submit"
                        disabled={isSubmitting}
                        style={{
                            background: isSubmitting ? '#5A6480' : 'linear-gradient(135deg, #D4A731, #8B6914)',
                            color: '#0a0e1a',
                            padding: '15px',
                            borderRadius: '12px',
                            border: 'none',
                            fontWeight: 700,
                            fontSize: '15px',
                            cursor: isSubmitting ? 'not-allowed' : 'pointer',
                            transition: 'all 0.3s',
                            marginTop: '8px',
                            boxShadow: '0 4px 20px rgba(212, 167, 49, 0.3)',
                            letterSpacing: '0.5px',
                            opacity: isSubmitting ? 0.7 : 1
                        }}
                        onMouseOver={(e) => { if (!isSubmitting) e.currentTarget.style.filter = 'brightness(1.1)'; }}
                        onMouseOut={(e) => { e.currentTarget.style.filter = 'none'; }}
                    >
                        {isSubmitting ? 'GİRİŞ YAPILIYOR...' : 'GİRİŞ YAP'}
                    </button>

                    <div style={{ marginTop: '16px', color: '#8B97B8', fontSize: '14px' }}>
                        Hesabınız yok mu?{' '}
                        <Link to="/register" style={{ color: '#D4A731', fontWeight: 700, textDecoration: 'none' }}>Kayıt Ol</Link>
                    </div>

                    <div style={{
                        marginTop: '14px',
                        paddingTop: '14px',
                        borderTop: '1px solid rgba(212, 167, 49, 0.15)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                    }}>
                        {isWebBrowser && (
                            <button
                                type="button"
                                onClick={() => setShowDeviceInstallModal(true)}
                                style={{
                                    background: 'rgba(212, 167, 49, 0.08)',
                                    border: '1px solid rgba(212, 167, 49, 0.28)',
                                    borderRadius: '10px',
                                    color: '#F5D56E',
                                    padding: '8px 14px',
                                    fontSize: '12.5px',
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                    width: '100%',
                                }}
                            >
                                📺 Android TV &amp; 💻 PC Vitrin Uygulamasını İndir
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => setShowDiagnosticsModal(true)}
                            style={{
                                background: 'rgba(255, 255, 255, 0.03)',
                                border: '1px solid rgba(148, 163, 184, 0.22)',
                                borderRadius: '10px',
                                color: '#94A3B8',
                                padding: '7px 12px',
                                fontSize: '11.5px',
                                fontWeight: 700,
                                cursor: 'pointer',
                                width: '100%',
                            }}
                        >
                            🛡️ Cihaz &amp; TV Kara Kutu Tanı Raporu
                        </button>
                    </div>
                </form>
            </div>

            {/* Forgot Password Modal */}
            {showForgotPw && (
                <div
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="forgot-pw-title"
                    onClick={() => setShowForgotPw(false)}
                    style={{
                        position: 'fixed',
                        top: 0, left: 0, right: 0, bottom: 0,
                        background: 'rgba(0,0,0,0.85)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: '16px',
                        zIndex: 100
                    }}
                >
                    <div className="auth-modal-card" onClick={(e) => e.stopPropagation()} style={{
                        background: '#141C32',
                        padding: '40px',
                        borderRadius: '24px',
                        border: '1px solid rgba(255, 255, 255, 0.05)',
                        width: '100%',
                        maxWidth: '440px',
                        boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.7)',
                        position: 'relative',
                        textAlign: 'left'
                    }}>
                        {/* Close Button */}
                        <button
                            type="button"
                            aria-label="Kapat"
                            onClick={() => setShowForgotPw(false)}
                            style={{
                                position: 'absolute',
                                top: '24px',
                                right: '24px',
                                background: 'rgba(255, 255, 255, 0.1)',
                                border: 'none',
                                borderRadius: '50%',
                                width: '36px',
                                height: '36px',
                                color: '#8B97B8',
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                transition: 'background 0.3s'
                            }}
                            onMouseOver={(e) => (e.currentTarget.style.background = 'rgba(255, 255, 255, 0.15)')}
                            onMouseOut={(e) => (e.currentTarget.style.background = 'rgba(255, 255, 255, 0.1)')}
                        >
                            ✕
                        </button>

                        <h3 id="forgot-pw-title" style={{ color: '#F5D56E', margin: '0 0 28px 0', fontSize: '22px', fontWeight: 700, fontFamily: "'DM Sans', sans-serif" }}>
                            Şifremi Unuttum
                        </h3>

                        {/* Lock Icon */}
                        <div style={{ margin: '0 auto 24px', width: '80px', height: '80px', borderRadius: '50%', background: 'rgba(212, 167, 49, 0.08)', border: '1px solid rgba(212, 167, 49, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#D4A731" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
                                <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
                            </svg>
                        </div>

                        <p style={{ color: '#C8D4E8', fontSize: '15px', marginBottom: '28px', lineHeight: 1.65 }}>
                            Güvenliğiniz için şifre sıfırlama işlemleri merkezi olarak yapılmaktadır. Yeni şifre tanımlanması için lütfen <strong>Dernek Yönetimi</strong> veya <strong>Sistem Yöneticisi</strong> ile iletişime geçiniz.
                        </p>

                        <button
                            type="button"
                            onClick={() => setShowForgotPw(false)}
                            style={{
                                width: '100%',
                                padding: '16px',
                                background: 'linear-gradient(135deg, #DFB13E, #B8860B)',
                                border: 'none',
                                borderRadius: '12px',
                                color: '#0a0e1a',
                                fontWeight: 700,
                                fontSize: '16px',
                                cursor: 'pointer',
                                boxShadow: '0 4px 15px rgba(212, 167, 49, 0.2)',
                                transition: 'filter 0.3s'
                            }}
                            onMouseOver={(e) => { e.currentTarget.style.filter = 'brightness(1.1)'; }}
                            onMouseOut={(e) => { e.currentTarget.style.filter = 'none'; }}
                        >
                            Anladım
                        </button>
                    </div>
                </div>
            )}
            <DeviceInstallModal
                isOpen={showDeviceInstallModal}
                onClose={() => setShowDeviceInstallModal(false)}
            />
            <TvDiagnosticsModal
                isOpen={showDiagnosticsModal}
                onClose={() => setShowDiagnosticsModal(false)}
            />
        </div>
    );
};

export default Login;
