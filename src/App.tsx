import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { HashRouter as Router, Routes, Route, Navigate, useNavigate } from 'react-router-dom';
import { ExchangeProvider, ExchangeContext } from './context/ExchangeContext';
import type { UserRole } from './context/ExchangeContext';
import { NotificationProvider } from './context/NotificationContext';
import NotificationOverlay from './components/Shared/NotificationOverlay';
import { useExchange } from './hooks/useExchange';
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
  const { displaySettings, displayRates, currentUser, refreshTables } = context;

  // Oturum açık TV vitrinlerinde gerçek fiyat geçmişini yalnızca ilk girişte yükle (her 3sn yenileme döngüsü yaratma!)
  useEffect(() => {
    if (currentUser) {
      refreshTables(['history_logs']);
    }
  }, [currentUser, refreshTables]);

  const goToLoginOrPanel = useCallback(() => {
    if (currentUser) {
      navigate(currentUser.role === 'Admin' || currentUser.role === 'Yönetici' ? '/admin' : '/panel');
    } else {
      navigate('/login');
    }
  }, [navigate, currentUser]);

  // Shortcut for Login / Panel: Ctrl + Space
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === 'Space' || e.key === ' ' || e.key === 'Spacebar')) {
        e.preventDefault();
        e.stopPropagation();
        goToLoginOrPanel();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [goToLoginOrPanel]);

  const visibleRates = useMemo(
    () => displayRates.filter((r) => r.isVisible !== false),
    [displayRates]
  );

  const userSettings = {
    shopName: displaySettings.shopName,
    scrollingText: displaySettings.scrollingText,
  };

  // Sağ panel kuyumcu adı ayrıştırma: "COSKUN" -> Üstte "COSKUN", altta "— KUYUMCULUK —"
  // Eğer mağaza adının sonunda zaten "KUYUMCULUK" veya "SARRAFİYE" yazılıysa tekrarı önleyip alt satıra alır
  const { mainBrandText, subBrandText, brandLenScale } = useMemo(() => {
    const raw = (userSettings.shopName || 'KURMATİK').trim();
    const suffixMatch = raw.match(/^(.*?)\s+(KUYUMCULUK|SARRAFİYE|SARRAFIYE|KUYUMCU)$/i);
    const main = (suffixMatch ? suffixMatch[1].trim() : raw) || raw;
    const sub = suffixMatch ? suffixMatch[2].toLocaleUpperCase('tr-TR') : 'KUYUMCULUK';
    const scale = main.length > 7 ? Math.max(0.52, Number((7 / main.length).toFixed(3))) : 1;
    return { mainBrandText: main, subBrandText: sub, brandLenScale: scale };
  }, [userSettings.shopName]);

  // TV Mode & Ekran Uyku Engelleme (Wake Lock)
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showCursor, setShowCursor] = useState(true);
  const [isInfoPanelOpen, setIsInfoPanelOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const cursorTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // 1. Android TV / Kiosk Ekran Uyku Koruması (Wake Lock API + Periyodik Teyit + Unmount Yarış Koruması)
  useEffect(() => {
    let wakeLockSentinel: WakeLockSentinel | null = null;
    let disposed = false;

    const requestWakeLock = async () => {
      try {
        if ('wakeLock' in navigator && navigator.wakeLock && !disposed) {
          if (!wakeLockSentinel || wakeLockSentinel.released) {
            const sentinel = await navigator.wakeLock.request('screen');
            if (disposed) {
              sentinel.release().catch(() => {});
              return;
            }
            wakeLockSentinel = sentinel;
          }
        }
      } catch {
        // Tarayıcı desteklemiyorsa veya arka plandaysa sessiz kal
      }
    };

    requestWakeLock();

    const handleVisibilityChange = () => {
      if (!disposed && document.visibilityState === 'visible') {
        requestWakeLock();
      }
    };

    const verifyInterval = setInterval(() => {
      if (!disposed && document.visibilityState === 'visible') {
        requestWakeLock();
      }
    }, 300_000);

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      disposed = true;
      clearInterval(verifyInterval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (wakeLockSentinel) {
        wakeLockSentinel.release().catch(() => {});
      }
    };
  }, []);

  // 2. 7/24 TV Bellek Temizliği:
  //    - 08:00 - 20:00 çalışma saatleri içinde ASLA tam sayfa yenilemesi yapmaz (kesintisiz vitrin).
  //    - Yalnızca gece 04:00'te ve gerçekten yerel paket (file:// veya localhost APK) ya da çevrimiçi ağ varsa çalışır.
  useEffect(() => {
    const checkNightlyReload = () => {
      const now = new Date();
      const hour = now.getHours();
      // Mesai saatlerinde (08:00 - 20:00) kesinlikle yenileme yapma
      if (hour >= 8 && hour < 20) return;

      if (hour === 4 && now.getMinutes() < 5) {
        const todayKey = now.toDateString();
        const lastReload = localStorage.getItem('tv_last_nightly_reload');
        if (lastReload !== todayKey) {
          const isTrueLocalOrigin =
            window.location.protocol === 'file:' ||
            window.location.hostname === 'localhost' ||
            window.location.hostname === '127.0.0.1';

          if (navigator.onLine || isTrueLocalOrigin) {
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
      className="display-screen-root"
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
        height: '2px',
        background: 'linear-gradient(90deg, #8B6914, #D4A731, #F5D56E, #D4A731, #8B6914)',
        zIndex: 10
      }} />

      {/* Bottom border */}
      <div style={{
        position: 'absolute',
        bottom: 0,
        left: 0,
        right: 0,
        height: '2px',
        background: 'linear-gradient(90deg, #8B6914, #D4A731, #F5D56E, #D4A731, #8B6914)',
        zIndex: 10
      }} />

      <Header bannerText={userSettings.scrollingText} onLogoClick={goToLoginOrPanel} />

      <div className="main-content" style={{
        flex: 1,
        display: 'flex',
        gap: 0,
        minHeight: 0,
        padding: '4px 6px'
      }}>
        {/* Left: Rate Table */}
        <RateTable rates={visibleRates} />

        {/* Info Panel Overlay for mobile */}
        <div
          className={`info-panel-overlay ${isInfoPanelOpen ? 'open' : ''}`}
          onClick={() => setIsInfoPanelOpen(false)}
        />

        {/* Right: Info Panel — Alt saat/QR kutusunun tam kareye boşluksuz oturması için dengeli sütun genişliği */}
        <div className={`info-panel-wrapper ${isInfoPanelOpen ? 'open' : ''}`} style={{
          width: 'clamp(220px, 21.5vw, 290px)',
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: 'clamp(5px, 0.85vh, 9px)',
          height: '100%',
          minHeight: 0,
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
          {/* 1. Sağ Panel Kuyumcu İsmi Kutusu (Madde 2: Üst banner ile yer değiştirdi, gölgesiz ve ekran boyutuna duyarlı) */}
          <div
            className="right-shop-card"
            aria-label={userSettings.shopName || 'Kuyumcu Adı'}
            style={{
              background: 'linear-gradient(145deg, rgba(20, 28, 50, 0.88), rgba(13, 18, 36, 0.96))',
              borderRadius: '10px',
              border: '1px solid rgba(212, 167, 49, 0.34)',
              padding: 'clamp(6px, 1.1vh, 14px) clamp(8px, 1vw, 14px)',
              textAlign: 'center',
              flexShrink: 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 'clamp(2px, 0.35vh, 5px)',
            }}
          >
            <div
              className="right-shop-title"
              style={{
                fontFamily: "'Playfair Display', Georgia, 'Times New Roman', serif",
                fontWeight: 900,
                color: '#F5D56E',
                letterSpacing: 'clamp(1.5px, 0.28vw, 4px)',
                textTransform: 'uppercase',
                textShadow: 'none',
                boxShadow: 'none',
                lineHeight: 1.02,
                maxWidth: '100%',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                ['--brand-len-scale' as string]: String(brandLenScale),
              }}
            >
              {mainBrandText}
            </div>
            <div
              className="right-shop-subtitle"
              style={{
                fontSize: 'clamp(8.5px, min(1.2vh, 1vw), 11.5px)',
                fontWeight: 700,
                color: 'rgba(245, 213, 110, 0.7)',
                letterSpacing: 'clamp(3px, 0.45vw, 6px)',
                textTransform: 'uppercase',
                textShadow: 'none',
                lineHeight: 1.05,
                whiteSpace: 'nowrap',
              }}
            >
              — {subBrandText} —
            </div>
          </div>

          {/* 2. Sağ Panel Güven Mesajı Kutusu (Madde 3: Büyük puntolu ve her ekran boyutuna duyarlı) */}
          <div
            className="right-trust-card"
            style={{
              background: 'linear-gradient(145deg, rgba(22, 31, 56, 0.92), rgba(13, 19, 38, 0.97))',
              borderRadius: '10px',
              border: '1px solid rgba(212, 167, 49, 0.32)',
              padding: 'clamp(7px, 1.25vh, 16px) clamp(8px, 1vw, 14px)',
              textAlign: 'center',
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <div
              className="right-trust-text"
              style={{
                fontFamily: "'Playfair Display', Georgia, 'Times New Roman', serif",
                fontWeight: 800,
                color: '#F8FAFC',
                lineHeight: 1.3,
                letterSpacing: '0.35px',
                textShadow: 'none',
                margin: 0,
                maxWidth: '100%',
              }}
            >
              {'BU EKRANIN AÇIK OLDUĞU\nİŞLETMELERDEN,\n'}
              <span style={{ color: '#F5D56E' }}>{'GÜVENLE ALIŞVERİŞ\nYAPABİLİRSİNİZ.'}</span>
            </div>
          </div>

          {/* 3. Tam Panel Grafik (Alış/Satış alt kutuları kaldırıldı, kalan tüm dikey alanı bütün olarak doldurur) */}
          <div style={{ flex: '1 1 0', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            <InfoCarousel />
          </div>

          {/* 4. Küçültülmüş ve İçinde Bulunduğu Kareye Boşluksuz Tam Oturan Saat & QR Kutusu */}
          <div style={{
            flexShrink: 0,
            width: '100%',
            height: 'clamp(132px, min(19.8vw, 22.8vh), 246px)',
            display: 'flex',
            flexDirection: 'column',
          }}>
            <Clock />
          </div>
        </div>
      </div>

      <BottomBar
        hasValue={context.liveRates.has}
        hasChange={context.liveRates.hasChange}
        onsValue={context.liveRates.ons}
        onsChange={context.liveRates.onsChange}
        isFullscreen={isFullscreen}
        onToggleFullscreen={toggleFullscreen}
        onOpenInfoPanel={() => setIsInfoPanelOpen(true)}
      />
    </div>
  );
};

function App() {
  useTvNavigation();

  // Eski Android TV WebView (Android 8-10) sürümlerinde yakalanmamış ağ Promise
  // reddedilmelerinin (UnhandledRejection) WebView sürecini sonlandırmasını engelle
  useEffect(() => {
    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      console.warn('Yakalanan arka plan Promise hatası (TV koruma):', event.reason);
      event.preventDefault();
    };
    window.addEventListener('unhandledrejection', handleUnhandledRejection);
    return () => window.removeEventListener('unhandledrejection', handleUnhandledRejection);
  }, []);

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
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Router>
      </NotificationProvider>
    </ExchangeProvider>
  );
}

export default App;
