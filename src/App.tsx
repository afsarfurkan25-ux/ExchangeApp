import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { HashRouter as Router, Routes, Route, Navigate, useNavigate } from 'react-router-dom';
import { ExchangeProvider, ExchangeContext } from './context/ExchangeContext';
import {
  DEFAULT_RIGHT_PANEL_WIDTH,
  DEFAULT_PRODUCT_COL_WIDTH,
  DEFAULT_BOTTOM_BAR_SCALE,
  clampRightPanelWidth,
  clampProductColWidth,
  clampBottomBarScale,
} from './utils/priceGuard';
import type { UserRole } from './context/ExchangeContext';
import { useOptionalShowcaseCore, type ShowcaseCoreValue } from './context/ShowcaseContexts';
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
import { WidgetErrorBoundary } from './components/Shared/ErrorBoundary';
import ShowcaseAutoUpdateWatcher from './components/Shared/ShowcaseAutoUpdateWatcher';
import ScreenLockOverlay from './components/Shared/ScreenLockOverlay';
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
      <div style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'linear-gradient(180deg, #0d1225 0%, #0a0e1a 100%)',
        padding: '24px',
      }}>
        <div style={{
          background: '#131B33',
          border: '2px solid #D4A731',
          borderRadius: '16px',
          padding: '28px 38px',
          textAlign: 'center',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '10px',
          minWidth: '280px',
        }}>
          <div style={{ fontSize: '22px', fontWeight: 900, color: '#F5D56E', letterSpacing: '1.5px', fontFamily: 'var(--font-serif)' }}>
            KURMATİK
          </div>
          <div style={{ fontSize: '14px', fontWeight: 700, color: '#F8FAFC' }}>
            Oturum kontrol ediliyor...
          </div>
        </div>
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

const LAYOUT_STORAGE_KEY = 'kurmatik_layout_widths_v1';
const HEADER_FALLBACK_STYLE: React.CSSProperties = { height: '86px', flexShrink: 0, borderRadius: 0 };
const TABLE_FALLBACK_STYLE: React.CSSProperties = { flex: 1, minWidth: 0 };
const BOTTOM_BAR_FALLBACK_STYLE: React.CSSProperties = { height: '40px', flexShrink: 0, borderRadius: 0 };

interface LocalLayoutOverride {
  rightPanelWidth?: number;
  productColWidth?: number;
  bottomBarScale?: number;
}

function loadLocalLayoutOverride(): LocalLayoutOverride | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage?.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LocalLayoutOverride;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      rightPanelWidth: parsed.rightPanelWidth !== undefined ? clampRightPanelWidth(parsed.rightPanelWidth) : undefined,
      productColWidth: parsed.productColWidth !== undefined ? clampProductColWidth(parsed.productColWidth) : undefined,
      bottomBarScale: parsed.bottomBarScale !== undefined ? clampBottomBarScale(parsed.bottomBarScale) : undefined,
    };
  } catch {
    return null;
  }
}

const DisplayScreenLegacyBridge: React.FC = () => {
  const ctx = useExchange();
  return <DisplayScreenCore core={ctx} />;
};

const DisplayScreen: React.FC = () => {
  const showcaseCore = useOptionalShowcaseCore();
  if (showcaseCore) {
    return <DisplayScreenCore core={showcaseCore} />;
  }
  return <DisplayScreenLegacyBridge />;
};

const DisplayScreenCore: React.FC<{ core: ShowcaseCoreValue }> = React.memo(({ core }) => {
  const navigate = useNavigate();
  const { displaySettings, displayRates, currentUser, refreshTables, settings, updateSettings } = core;
  const canSaveCentralLayout = currentUser?.role === 'Admin' || currentUser?.role === 'Yönetici';

  const [localLayout, setLocalLayout] = useState<LocalLayoutOverride | null>(loadLocalLayoutOverride);
  const [isLayoutTunerOpen, setIsLayoutTunerOpen] = useState(false);
  const [layoutSaveStatus, setLayoutSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const mainContentRef = useRef<HTMLDivElement | null>(null);
  const panelDragCleanupRef = useRef<(() => void) | null>(null);

  // Merkezden (Admin panelden) yeni genişlik ayarı geldiğinde yerel önizleme kilidini senkronla
  const serverRightWidth = clampRightPanelWidth(displaySettings.rightPanelWidth ?? DEFAULT_RIGHT_PANEL_WIDTH);
  const serverProductColWidth = clampProductColWidth(displaySettings.productColWidth ?? DEFAULT_PRODUCT_COL_WIDTH);
  const serverBottomBarScale = clampBottomBarScale(displaySettings.bottomBarScale ?? DEFAULT_BOTTOM_BAR_SCALE);
  const serverWidthsSig = `${serverRightWidth}:${serverProductColWidth}:${serverBottomBarScale}`;
  const [prevServerWidthsSig, setPrevServerWidthsSig] = useState(serverWidthsSig);
  if (prevServerWidthsSig !== serverWidthsSig) {
    setPrevServerWidthsSig(serverWidthsSig);
    if (localLayout !== null) {
      setLocalLayout(null);
    }
  }

  useEffect(() => {
    if (localLayout === null) {
      try {
        window.localStorage?.removeItem(LAYOUT_STORAGE_KEY);
      } catch { /* ignore */ }
    }
  }, [localLayout, serverWidthsSig]);

  useEffect(() => {
    return () => {
      if (panelDragCleanupRef.current) panelDragCleanupRef.current();
    };
  }, []);

  const effectiveRightPanelWidth = localLayout?.rightPanelWidth ?? serverRightWidth;
  const effectiveProductColWidth = localLayout?.productColWidth ?? serverProductColWidth;
  const effectiveBottomBarScale = localLayout?.bottomBarScale ?? serverBottomBarScale;

  const updateLocalLayout = useCallback((patch: LocalLayoutOverride) => {
    setLayoutSaveStatus('idle');
    setLocalLayout((prev) => {
      const next: LocalLayoutOverride = {
        rightPanelWidth: patch.rightPanelWidth !== undefined
          ? clampRightPanelWidth(patch.rightPanelWidth)
          : (prev?.rightPanelWidth ?? serverRightWidth),
        productColWidth: patch.productColWidth !== undefined
          ? clampProductColWidth(patch.productColWidth)
          : (prev?.productColWidth ?? serverProductColWidth),
        bottomBarScale: patch.bottomBarScale !== undefined
          ? clampBottomBarScale(patch.bottomBarScale)
          : (prev?.bottomBarScale ?? serverBottomBarScale),
      };
      try {
        window.localStorage?.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(next));
      } catch { /* ignore */ }
      return next;
    });
  }, [serverRightWidth, serverProductColWidth, serverBottomBarScale]);

  const handleResetLayout = useCallback(() => {
    setLayoutSaveStatus('idle');
    const defaults: LocalLayoutOverride = {
      rightPanelWidth: DEFAULT_RIGHT_PANEL_WIDTH,
      productColWidth: DEFAULT_PRODUCT_COL_WIDTH,
      bottomBarScale: DEFAULT_BOTTOM_BAR_SCALE,
    };
    setLocalLayout(defaults);
    try {
      window.localStorage?.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(defaults));
    } catch { /* ignore */ }
  }, []);

  const handleSaveCentralLayout = useCallback(async () => {
    if (!canSaveCentralLayout) return;
    setLayoutSaveStatus('saving');
    const ok = await updateSettings({
      ...settings,
      rightPanelWidth: effectiveRightPanelWidth,
      productColWidth: effectiveProductColWidth,
      bottomBarScale: effectiveBottomBarScale,
    });
    if (ok) {
      setLayoutSaveStatus('saved');
      try {
        window.localStorage?.removeItem(LAYOUT_STORAGE_KEY);
      } catch { /* ignore */ }
      setLocalLayout(null);
    } else {
      setLayoutSaveStatus('idle');
    }
  }, [canSaveCentralLayout, updateSettings, settings, effectiveRightPanelWidth, effectiveProductColWidth, effectiveBottomBarScale]);

  const handleRightPanelResizerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!mainContentRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    if (panelDragCleanupRef.current) panelDragCleanupRef.current();

    const updateFromClientX = (clientX: number) => {
      const rect = mainContentRef.current?.getBoundingClientRect();
      if (!rect || rect.width < 480) return;
      const rightPx = rect.right - clientX - 6;
      const nextVw = (rightPx / window.innerWidth) * 100;
      updateLocalLayout({ rightPanelWidth: clampRightPanelWidth(nextVw) });
    };

    const onMove = (ev: PointerEvent) => updateFromClientX(ev.clientX);
    const onUp = () => {
      if (panelDragCleanupRef.current) panelDragCleanupRef.current();
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      panelDragCleanupRef.current = null;
    };

    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    panelDragCleanupRef.current = cleanup;
  }, [updateLocalLayout]);

  // Oturum açık TV vitrinlerinde gerçek fiyat geçmişini yalnızca ilk girişte yükle (her 3sn yenileme döngüsü yaratma!)
  const currentUserId = currentUser?.id ?? null;
  useEffect(() => {
    if (currentUserId) {
      refreshTables(['history_logs']);
    }
  }, [currentUserId, refreshTables]);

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

  const handleProductColResize = useCallback((pct: number) => {
    updateLocalLayout({ productColWidth: pct });
  }, [updateLocalLayout]);

  const handleToggleLayoutTuner = useCallback(() => {
    setIsLayoutTunerOpen((prev) => !prev);
  }, []);

  const visibleRates = useMemo(
    () => displayRates.filter((r) => r.isVisible !== false),
    [displayRates]
  );

  // Sağ panel kuyumcu adı ayrıştırma: "COSKUN" -> Üstte "COSKUN", altta "— KUYUMCULUK —"
  // Eğer mağaza adının sonunda zaten "KUYUMCULUK" veya "SARRAFİYE" yazılıysa tekrarı önleyip alt satıra alır
  const { mainBrandText, subBrandText, brandLenScale } = useMemo(() => {
    const raw = (displaySettings.shopName || 'KURMATİK').trim();
    const suffixMatch = raw.match(/^(.*?)\s+(KUYUMCULUK|SARRAFİYE|SARRAFIYE|KUYUMCU)$/i);
    const main = (suffixMatch ? suffixMatch[1].trim() : raw) || raw;
    const sub = suffixMatch ? suffixMatch[2].toLocaleUpperCase('tr-TR') : 'KUYUMCULUK';
    const scale = main.length > 7 ? Math.max(0.52, Number((7 / main.length).toFixed(3))) : 1;
    return { mainBrandText: main, subBrandText: sub, brandLenScale: scale };
  }, [displaySettings.shopName]);

  // TV Mode & Ekran Uyku Engelleme (Wake Lock)
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showCursor, setShowCursor] = useState(true);
  const showCursorRef = useRef(true);
  const [isInfoPanelOpen, setIsInfoPanelOpen] = useState(false);
  const handleOpenInfoPanel = useCallback(() => {
    setIsInfoPanelOpen(true);
  }, []);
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

  // 7/24 Kesintisiz Vitrin (Madde 2): Zorunlu gece 04:00 window.location.reload() mekanizması kaldırıldı;
  // ekran fiyat değişmediği sürece günler/haftalar boyunca tek bir tam sayfa yenilemesi yapmadan açık kalır.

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
  // (Madde 6: Air-mouse / USB kumanda mikroskobik titreşiminde gereksiz re-render yapmamak için yalnızca gizli->görünür geçişinde state günceller!)
  useEffect(() => {
    const handleMouseMove = () => {
      if (!showCursorRef.current) {
        showCursorRef.current = true;
        setShowCursor(true);
      }
      if (cursorTimeout.current) clearTimeout(cursorTimeout.current);
      cursorTimeout.current = setTimeout(() => {
        showCursorRef.current = false;
        setShowCursor(false);
      }, 3000);
    };

    document.addEventListener('mousemove', handleMouseMove, { passive: true });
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

      <WidgetErrorBoundary name="Header" fallbackStyle={HEADER_FALLBACK_STYLE}>
        <Header bannerText={displaySettings.scrollingText} onLogoClick={goToLoginOrPanel} />
      </WidgetErrorBoundary>

      <div ref={mainContentRef} className="main-content" style={{
        flex: 1,
        display: 'flex',
        gap: 0,
        minHeight: 0,
        padding: '4px 6px'
      }}>
        {/* Left: Rate Table */}
        <WidgetErrorBoundary name="RateTable" fallbackStyle={TABLE_FALLBACK_STYLE}>
          <RateTable
            rates={visibleRates}
            productColWidth={effectiveProductColWidth}
            onProductColResize={handleProductColResize}
          />
        </WidgetErrorBoundary>

        {/* Tablo ile Sağ Panel (Grafik & Saat) Arası Canlı Sürükle-Bırak Genişlik Ayırıcısı */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Sağ grafik paneli genişliğini ayarla"
          title="Sağ panel (grafik, kuyumcu adı ve saat) genişliğini sola/sağa sürükleyerek ayarlayın"
          className="layout-panel-resizer"
          onPointerDown={handleRightPanelResizerDown}
        />

        {/* Info Panel Overlay for mobile */}
        <div
          className={`info-panel-overlay ${isInfoPanelOpen ? 'open' : ''}`}
          onClick={() => setIsInfoPanelOpen(false)}
        />

        {/* Right: Info Panel — Genişliği hem sürükle-bırak hem de ayar çubuğuyla dinamik olarak ayarlanabilir */}
        <div className={`info-panel-wrapper ${isInfoPanelOpen ? 'open' : ''}`} style={{
          ['--right-panel-vw' as string]: `${effectiveRightPanelWidth}vw`,
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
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
            aria-label={displaySettings.shopName || 'Kuyumcu Adı'}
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
            <WidgetErrorBoundary name="InfoCarousel">
              <InfoCarousel />
            </WidgetErrorBoundary>
          </div>

          {/* 4. Küçültülmüş ve İçinde Bulunduğu Kareye Boşluksuz Tam Oturan Saat & QR Kutusu */}
          <div className="clock-slot-box" style={{
            flexShrink: 0,
            width: '100%',
            display: 'flex',
            flexDirection: 'column',
          }}>
            <WidgetErrorBoundary name="Clock">
              <Clock />
            </WidgetErrorBoundary>
          </div>
        </div>
      </div>

      {/* Hızlı Vitrin Sütun & Sağ Panel Genişlik Ayarlayıcı (yalnızca sağ alttaki Genişlik düğmesine basıldığında açılır) */}
      {isLayoutTunerOpen && !isFullscreen && (
        <div
          className="layout-tuner-popover"
          style={{
            position: 'absolute',
            right: '14px',
            bottom: '46px',
            width: '320px',
            maxWidth: 'calc(100vw - 28px)',
            background: 'linear-gradient(145deg, rgba(16, 23, 44, 0.98), rgba(10, 14, 26, 0.99))',
            border: '1px solid rgba(212, 167, 49, 0.55)',
            borderRadius: '12px',
            padding: '14px 16px',
            boxShadow: '0 14px 36px rgba(0, 0, 0, 0.78)',
            zIndex: 120,
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ color: '#F5D56E', fontSize: '13px', fontWeight: 800, letterSpacing: '0.4px' }}>
              📐 VİTRİN GENİŞLİK AYARI
            </span>
            <button
              type="button"
              onClick={() => setIsLayoutTunerOpen(false)}
              style={{
                background: 'transparent',
                border: 'none',
                color: '#94A3B8',
                fontSize: '14px',
                fontWeight: 800,
                cursor: 'pointer',
                padding: '2px 6px',
              }}
            >
              ✕
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#E2E8F0', fontWeight: 700 }}>
              <span>1. Ürün Çizgisi Konumu</span>
              <span style={{ color: '#F5D56E', fontFamily: 'var(--font-mono)' }}>%{effectiveProductColWidth}</span>
            </div>
            <input
              type="range"
              min={26}
              max={55}
              step={0.5}
              aria-label="Ürün Çizgisi Konumu"
              value={effectiveProductColWidth}
              onChange={(e) => updateLocalLayout({ productColWidth: Number(e.target.value) })}
              style={{ width: '100%', accentColor: '#D4A731', cursor: 'pointer' }}
            />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#E2E8F0', fontWeight: 700 }}>
              <span>2. Sağ Panel (Grafik & Saat)</span>
              <span style={{ color: '#4ADE80', fontFamily: 'var(--font-mono)' }}>%{effectiveRightPanelWidth}</span>
            </div>
            <input
              type="range"
              min={15}
              max={38}
              step={0.5}
              aria-label="Sağ Panel Genişliği"
              value={effectiveRightPanelWidth}
              onChange={(e) => updateLocalLayout({ rightPanelWidth: Number(e.target.value) })}
              style={{ width: '100%', accentColor: '#4ADE80', cursor: 'pointer' }}
            />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#E2E8F0', fontWeight: 700 }}>
              <span>3. Alt Bant Boyutu (HAS / ONS)</span>
              <span style={{ color: '#F5D56E', fontFamily: 'var(--font-mono)' }}>%{effectiveBottomBarScale}</span>
            </div>
            <input
              type="range"
              min={70}
              max={200}
              step={5}
              aria-label="Alt Bant Boyutu"
              value={effectiveBottomBarScale}
              onChange={(e) => updateLocalLayout({ bottomBarScale: Number(e.target.value) })}
              style={{ width: '100%', accentColor: '#D4A731', cursor: 'pointer' }}
            />
          </div>

          <div style={{ fontSize: '11px', color: '#94A3B8', lineHeight: 1.35 }}>
            İpucu: Tablodaki <strong>ÜRÜN | ALIŞ</strong> çizgisini veya sağ panelin sol kenarını doğrudan fareyle sürükleyerek de ayarlayabilirsiniz.
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
            <button
              type="button"
              onClick={handleResetLayout}
              style={{
                background: 'rgba(255, 255, 255, 0.06)',
                border: '1px solid rgba(255, 255, 255, 0.14)',
                color: '#CBD5E1',
                borderRadius: '7px',
                padding: '6px 11px',
                fontSize: '11.5px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Varsayılana Dön
            </button>
            {canSaveCentralLayout && (
              <button
                type="button"
                onClick={handleSaveCentralLayout}
                disabled={layoutSaveStatus === 'saving'}
                style={{
                  background: 'linear-gradient(135deg, #D4A731, #9A7518)',
                  border: 'none',
                  color: '#0A0E1A',
                  borderRadius: '7px',
                  padding: '6px 13px',
                  fontSize: '11.5px',
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                {layoutSaveStatus === 'saving'
                  ? 'Kaydediliyor...'
                  : layoutSaveStatus === 'saved'
                    ? '✓ Tüm TV’lere Kaydedildi'
                    : 'Merkeze Kaydet'}
              </button>
            )}
          </div>
        </div>
      )}

      <WidgetErrorBoundary name="BottomBar" fallbackStyle={BOTTOM_BAR_FALLBACK_STYLE}>
        <BottomBar
          bottomBarScale={effectiveBottomBarScale}
          isFullscreen={isFullscreen}
          onToggleFullscreen={toggleFullscreen}
          isLayoutTunerOpen={isLayoutTunerOpen}
          onToggleLayoutTuner={handleToggleLayoutTuner}
          onOpenInfoPanel={handleOpenInfoPanel}
        />
      </WidgetErrorBoundary>
    </div>
  );
});

const ScreenLockGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const context = React.useContext(ExchangeContext);
  if (context?.currentUser?.screenLocked) {
    return <ScreenLockOverlay />;
  }
  return <>{children}</>;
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
          <ShowcaseAutoUpdateWatcher />
          <ScreenLockGate>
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
          </ScreenLockGate>
        </Router>
      </NotificationProvider>
    </ExchangeProvider>
  );
}

export default App;
