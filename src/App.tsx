import React, { useState, useEffect, useRef, useCallback } from 'react';
import { HashRouter as Router, Routes, Route, Navigate, useNavigate } from 'react-router-dom';
import { ExchangeProvider, ExchangeContext } from './context/ExchangeContext';
import type { UserRole } from './context/ExchangeContext';
import { NotificationProvider } from './context/NotificationContext';
import NotificationOverlay from './components/Shared/NotificationOverlay';
import { useExchange } from './hooks/useExchange';
import { usePresence } from './hooks/usePresence';
import { useTvNavigation } from './hooks/useTvNavigation';
import Header from './components/Display/Header';
import RateTable from './components/Display/RateTable';
import Clock from './components/Display/Clock';
import InfoCarousel from './components/Display/InfoCarousel';
import BottomBar from './components/Display/BottomBar';
import Dashboard from './components/Admin/Dashboard';
import Login from './components/Admin/Login';
import Register from './components/Admin/Register';
import UserPanel from './components/User/UserPanel';
import AccessDenied from './components/Shared/AccessDenied';
import './index.css';

/**
 * Rota koruması.
 *
 * `roles` verilirse sayfa yalnızca o rollere açılır; yetkisiz kullanıcıya
 * 403 gösterilir ve korunan bileşen HİÇ render edilmez — dolayısıyla o
 * sayfanın veri çağrıları da hiç çalışmaz.
 *
 * NOT: Bu bir arayüz koruması. Asıl güvenlik sınırı veritabanındaki RLS
 * politikalarıdır; anon anahtar tarayıcıda görünür olduğu için sayfayı
 * gizlemek veriyi korumaz.
 */
const ProtectedRoute = ({ children, roles }: { children: React.ReactElement; roles?: UserRole[] }) => {
  const context = React.useContext(ExchangeContext);

  // Provider tüm uygulamayı sarıyor; context yoksa güvenli tarafta kal.
  // (Eskiden burada localStorage'a bakılıp içeri alınıyordu — taklit edilebilir.)
  if (!context) {
    return <Navigate to="/login" replace />;
  }

  const { currentUser, isAuthChecking } = context;

  if (isAuthChecking) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#0d1225', color: '#D4A731' }}>
        Oturum kontrol ediliyor...
      </div>
    );
  }

  if (!currentUser) {
    return <Navigate to="/login" replace />;
  }

  if (roles && !roles.includes(currentUser.role)) {
    return <AccessDenied role={currentUser.role} />;
  }

  return children;
};

const DisplayScreen: React.FC = () => {
  const context = useExchange();
  const navigate = useNavigate();
  const { displaySettings, displayRates, currentUser } = context;

  // Shortcut for Login / Panel: Alt + L
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.key.toLowerCase() === 'l') {
        if (currentUser) {
          navigate(currentUser.role === 'Admin' || currentUser.role === 'Yönetici' ? '/admin' : '/panel');
        } else {
          navigate('/login');
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [navigate, currentUser]);

  // Real-time presence tracking
  usePresence(currentUser);

  const userSettings = {
    shopName: displaySettings.shopName,
    scrollingText: displaySettings.scrollingText,
  };

  // TV Mode & Ekran Uyku Engelleme (Wake Lock)
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showCursor, setShowCursor] = useState(true);
  const [isInfoPanelOpen, setIsInfoPanelOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const cursorTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // 1. Android TV / Kiosk Ekran Uyku Koruması (Wake Lock API + Periyodik Teyit)
  useEffect(() => {
    let wakeLockSentinel: WakeLockSentinel | null = null;

    const requestWakeLock = async () => {
      try {
        if ('wakeLock' in navigator && navigator.wakeLock) {
          if (!wakeLockSentinel || wakeLockSentinel.released) {
            wakeLockSentinel = await navigator.wakeLock.request('screen');
          }
        }
      } catch {
        // Tarayıcı desteklemiyorsa veya arka plandaysa sessiz kal
      }
    };

    requestWakeLock();

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        requestWakeLock();
      }
    };

    // Bazı Android TV WebView sürümleri kilidi sessizce düşürür; 5 dakikada bir teyit et
    const verifyInterval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        requestWakeLock();
      }
    }, 300_000);

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      clearInterval(verifyInterval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (wakeLockSentinel) {
        wakeLockSentinel.release().catch(() => {});
      }
    };
  }, []);

  // 2. 7/24 TV Bellek Temizliği (Her gece 04:00'te güvenli yenileme — Çevrimdışıysa beyaz/dinozor ekranı engelle!)
  useEffect(() => {
    const checkNightlyReload = () => {
      const now = new Date();
      if (now.getHours() === 4 && now.getMinutes() < 5) {
        const todayKey = now.toDateString();
        const lastReload = localStorage.getItem('tv_last_nightly_reload');
        if (lastReload !== todayKey) {
          const isLocalBundle =
            window.location.protocol === 'file:' ||
            Boolean(window.electronAPI) ||
            Boolean((window as unknown as Record<string, unknown>).Capacitor);

          // Web HTTP üzerindeyken internet kesikse reload yapma (tarayıcı hata ekranına düşmesin)
          if (navigator.onLine || isLocalBundle) {
            localStorage.setItem('tv_last_nightly_reload', todayKey);
            window.location.reload();
          }
        }
      }
    };

    const interval = setInterval(checkNightlyReload, 60000);
    return () => clearInterval(interval);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await containerRef.current?.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch (err) {
      console.error('Fullscreen error:', err);
    }
  }, []);

  useEffect(() => {
    const handler = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', handler);
    return () => document.removeEventListener('fullscreenchange', handler);
  }, []);

  // TV ve masaüstünde 3 saniye hareketsizlik sonrası fare imlecini gizle
  useEffect(() => {
    const handleMouseMove = () => {
      setShowCursor(true);
      if (cursorTimeout.current) clearTimeout(cursorTimeout.current);
      cursorTimeout.current = setTimeout(() => setShowCursor(false), 3000);
    };

    document.addEventListener('mousemove', handleMouseMove);
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      if (cursorTimeout.current) clearTimeout(cursorTimeout.current);
    };
  }, []);

  return (
    <div
      ref={containerRef}
      style={{
        width: '100%',
        height: '100vh',
        display: 'flex',
        flexDirection: 'column',
        background: 'linear-gradient(180deg, #0d1225 0%, #0a0e1a 50%, #0d1225 100%)',
        position: 'relative',
        overflow: 'hidden',
        cursor: !showCursor ? 'none' : 'default',
      }}
    >
      {/* Top border */}
      <div style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        height: '4px',
        background: 'linear-gradient(90deg, #8B6914, #D4A731, #F5D56E, #D4A731, #8B6914)',
        zIndex: 10
      }} />

      {/* Bottom border */}
      <div style={{
        position: 'absolute',
        bottom: 0,
        left: 0,
        right: 0,
        height: '4px',
        background: 'linear-gradient(90deg, #8B6914, #D4A731, #F5D56E, #D4A731, #8B6914)',
        zIndex: 10
      }} />

      <Header shopName={userSettings.shopName} />

      <div className="main-content" style={{
        flex: 1,
        display: 'flex',
        gap: 0,
        minHeight: 0,
        padding: '8px'
      }}>
        {/* Left: Rate Table */}
        <RateTable rates={displayRates.filter(r => r.isVisible !== false)} />

        {/* Info Panel Overlay for mobile */}
        <div
          className={`info-panel-overlay ${isInfoPanelOpen ? 'open' : ''}`}
          onClick={() => setIsInfoPanelOpen(false)}
        />

        {/* Right: Info Panel */}
        <div className={`info-panel-wrapper ${isInfoPanelOpen ? 'open' : ''}`} style={{
          width: '320px',
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          height: '100%' // Fill height to distribute
        }}>
          {/* Mobile close button inside panel */}
          <div className="mobile-close-btn-wrapper" style={{ display: 'none', justifyContent: 'flex-end', marginBottom: '-4px' }}>
            <button
              onClick={() => setIsInfoPanelOpen(false)}
              style={{
                background: 'rgba(239, 68, 68, 0.15)',
                border: '1px solid rgba(239, 68, 68, 0.3)',
                color: '#F87171',
                padding: '4px 12px',
                borderRadius: '6px',
                fontSize: '12px',
                fontWeight: 'bold',
                cursor: 'pointer'
              }}
            >
              ✕ Kapat
            </button>
          </div>
          {/* 1. Text Info Panel */}
          <div style={{
            background: 'linear-gradient(145deg, rgba(20, 28, 50, 0.8), rgba(15, 20, 40, 0.9))',
            borderRadius: '12px',
            border: '1px solid rgba(212, 167, 49, 0.12)',
            padding: '20px',
            textAlign: 'center',
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: '100px'
          }}>
            <div style={{
              fontFamily: "'Playfair Display', serif",
              fontSize: '18px',
              fontWeight: 700,
              color: '#F5D56E',
              lineHeight: 1.4,
              whiteSpace: 'pre-wrap' // Allow newlines
            }}>
              {userSettings.scrollingText || 'Soma Sarraf ve Kuyumcular Derneği'}
            </div>
          </div>

          {/* 2. Chart Component */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
            <InfoCarousel />
          </div>

          {/* 3. Clock */}
          <div style={{ flexShrink: 0 }}>
            <Clock />
          </div>
        </div>
      </div>

      <BottomBar
        hasValue={context.liveRates.has}
        hasChange={context.liveRates.hasChange}
        onsValue={context.liveRates.ons}
        onsChange={context.liveRates.onsChange}
      />

      {/* Footer with TV Mode Button */}
      <div style={{
        flexShrink: 0,
        padding: '6px 16px',
        background: 'rgba(0, 0, 0, 0.3)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        borderTop: '1px solid rgba(212, 167, 49, 0.1)',
        zIndex: 5,
        position: 'relative',
      }}>
        <button
          className="mobile-info-btn"
          onClick={() => setIsInfoPanelOpen(true)}
          style={{
            position: 'absolute',
            left: '16px',
            display: 'none', // Set via CSS on mobile
            alignItems: 'center',
            gap: '6px',
            padding: '5px 12px',
            background: 'linear-gradient(135deg, rgba(212, 167, 49, 0.15), rgba(212, 167, 49, 0.05))',
            border: '1px solid rgba(212, 167, 49, 0.3)',
            borderRadius: '8px',
            color: '#D4A731',
            fontSize: '12px',
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          📊 Grafikler
        </button>

        <span
          tabIndex={0}
          role="button"
          data-tv-focusable="true"
          style={{
            fontSize: '11px',
            fontWeight: 700,
            color: currentUser ? '#F5D56E' : 'rgba(212, 167, 49, 0.5)',
            letterSpacing: '3px',
            textTransform: 'uppercase',
            cursor: 'pointer',
            position: 'relative',
            zIndex: 9999,
            padding: '10px',
            borderRadius: '6px',
          }}
          className="footer-info-text"
          onClick={() => {
            if (currentUser) {
              navigate(currentUser.role === 'Admin' || currentUser.role === 'Yönetici' ? '/admin' : '/panel');
            } else {
              navigate('/login');
            }
          }}
        >
          {currentUser ? `⚙ YÖNETİM PANELİNE GİT (${currentUser.name})` : 'FİYATLAR BİLGİ AMAÇLIDIR'}
        </span>

        {currentUser && (
          <button
            onClick={() => navigate(currentUser.role === 'Admin' || currentUser.role === 'Yönetici' ? '/admin' : '/panel')}
            style={{
              position: 'absolute',
              right: isFullscreen ? '110px' : '140px',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              padding: isFullscreen ? '5px 12px' : '5px 14px',
              background: 'linear-gradient(135deg, rgba(212, 167, 49, 0.25), rgba(139, 105, 20, 0.25))',
              border: '1px solid #D4A731',
              borderRadius: '8px',
              color: '#F5D56E',
              fontSize: '12px',
              fontWeight: 700,
              cursor: 'pointer',
              transition: 'all 0.3s ease',
              letterSpacing: '0.5px',
              zIndex: 10
            }}
            title="Yönetim Paneline Geri Dön"
          >
            ⚙ Paneli Aç ({currentUser.name})
          </button>
        )}

        <button
          onClick={toggleFullscreen}
          style={{
            position: 'absolute',
            right: '16px',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            padding: isFullscreen ? '5px 14px' : '5px 16px',
            background: isFullscreen
              ? 'rgba(239, 68, 68, 0.15)'
              : 'linear-gradient(135deg, rgba(212, 167, 49, 0.15), rgba(212, 167, 49, 0.05))',
            border: isFullscreen
              ? '1px solid rgba(239, 68, 68, 0.3)'
              : '1px solid rgba(212, 167, 49, 0.3)',
            borderRadius: '8px',
            color: isFullscreen ? '#F87171' : '#D4A731',
            fontSize: '12px',
            fontWeight: 700,
            cursor: 'pointer',
            transition: 'all 0.3s ease',
            letterSpacing: '1px',
          }}
          className="desktop-tv-btn"
          onMouseEnter={(e) => {
            e.currentTarget.style.transform = 'scale(1.05)';
            e.currentTarget.style.boxShadow = isFullscreen
              ? '0 0 12px rgba(239, 68, 68, 0.2)'
              : '0 0 12px rgba(212, 167, 49, 0.2)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.transform = 'scale(1)';
            e.currentTarget.style.boxShadow = 'none';
          }}
        >
          {isFullscreen ? '✕ Çık' : '📺 TV Modu'}
        </button>
      </div>
    </div>
  );
};

function App() {
  useTvNavigation();

  return (
    <ExchangeProvider>
      <NotificationProvider>
        <Router>
          <NotificationOverlay />
          <Routes>
            <Route path="/" element={<DisplayScreen />} />
            <Route path="/login" element={<Login />} />
            <Route path="/register" element={<Register />} />
            {/* Yönetim paneli yalnızca Admin ve Yönetici rollerine açık */}
            <Route path="/admin" element={
              <ProtectedRoute roles={['Admin', 'Yönetici']}>
                <Dashboard />
              </ProtectedRoute>
            } />
            <Route path="/panel" element={
              <ProtectedRoute>
                <UserPanel />
              </ProtectedRoute>
            } />
          </Routes>
        </Router>
      </NotificationProvider>
    </ExchangeProvider>
  );
}

export default App;
