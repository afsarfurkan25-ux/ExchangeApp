import { Component, type CSSProperties, type ErrorInfo, type ReactNode } from 'react';
import { recordBlackboxEvent } from '../../utils/tvBlackbox';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  private recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryCount = 0;
  private lastErrorAt = 0;

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('ErrorBoundary caught an error:', error, errorInfo);
    recordBlackboxEvent('REACT_ERROR_BOUNDARY', error);
    const now = Date.now();
    if (now - this.lastErrorAt > 60_000) {
      this.retryCount = 0;
    }
    this.lastErrorAt = now;
    this.retryCount += 1;

    // 7/24 Kiosk / TV Kendi Kendini Onarma: 3 denemede pes etmez; üst sınırı 30 sn olan geri çekilmeyle sürekli iyileşir
    const delay = Math.min(30_000, this.retryCount * 5_000);
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    this.recoveryTimer = setTimeout(() => {
      this.setState({ hasError: false, error: null });
    }, delay);
  }

  public componentWillUnmount() {
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
  }

  public render() {
    if (this.state.hasError) {
      return (
        <div style={{
          minHeight: '100vh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#0a0e1a',
          color: '#f8fafc',
          padding: '20px',
          textAlign: 'center',
          fontFamily: 'system-ui, -apple-system, sans-serif'
        }}>
          <div style={{
            background: 'rgba(20, 28, 50, 0.9)',
            border: '1px solid rgba(239, 68, 68, 0.3)',
            borderRadius: '16px',
            padding: '32px',
            maxWidth: '540px',
            boxShadow: '0 10px 25px rgba(0,0,0,0.5)'
          }}>
            <div style={{ fontSize: '48px', marginBottom: '16px' }}>⚠️</div>
            <h1 style={{ fontSize: '20px', fontWeight: 'bold', color: '#f87171', marginBottom: '12px' }}>
              Bir Yükleme Hatası Oluştu
            </h1>
            <p style={{ fontSize: '14px', color: '#94a3b8', marginBottom: '20px', lineHeight: '1.5' }}>
              Sayfa yüklenirken beklenmeyen bir hata ile karşılaşıldı. Ekran otomatik olarak onarılıyor...
            </p>
            {this.state.error?.message && (
              <div style={{
                background: 'rgba(0, 0, 0, 0.4)',
                padding: '12px',
                borderRadius: '8px',
                fontSize: '12px',
                color: '#fca5a5',
                textAlign: 'left',
                overflowX: 'auto',
                marginBottom: '20px',
                fontFamily: 'monospace'
              }}>
                {this.state.error.message}
              </div>
            )}
            <button
              onClick={() => window.location.reload()}
              style={{
                background: 'linear-gradient(135deg, #D4A731, #8B6914)',
                border: 'none',
                color: '#fff',
                padding: '10px 24px',
                borderRadius: '8px',
                fontWeight: 'bold',
                cursor: 'pointer',
                fontSize: '14px'
              }}
            >
              Sayfayı Yenile
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

interface WidgetErrorBoundaryProps {
  name: string;
  children: ReactNode;
  fallbackStyle?: CSSProperties;
}

interface WidgetErrorBoundaryState {
  hasError: boolean;
}

/**
 * TV vitrinindeki her bir bileşeni (Header, RateTable, InfoCarousel, Clock, BottomBar) bağımsız
 * korur: Tek bir bileşende bozuk veri veya çizim hatası oluşursa tüm ekranın kararmasını önler
 * ve koyu lacivert zeminde sessizce kendini onarır.
 */
export class WidgetErrorBoundary extends Component<WidgetErrorBoundaryProps, WidgetErrorBoundaryState> {
  public state: WidgetErrorBoundaryState = { hasError: false };

  public static getDerivedStateFromError(): WidgetErrorBoundaryState {
    return { hasError: true };
  }

  private recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryCount = 0;

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.warn(`[WidgetErrorBoundary:${this.props.name}] yakalandı ve izole edildi:`, error, errorInfo);
    recordBlackboxEvent(`WIDGET_RECOVERY:${this.props.name}`, error);
    this.retryCount += 1;
    const delay = Math.min(20_000, this.retryCount * 3_000);
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    this.recoveryTimer = setTimeout(() => {
      this.setState({ hasError: false });
    }, delay);
  }

  public componentWillUnmount() {
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
  }

  public render() {
    if (this.state.hasError) {
      return (
        <div
          data-widget-recovery={this.props.name}
          style={{
            background: '#11192E',
            borderRadius: '8px',
            border: '1px solid rgba(245, 213, 110, 0.42)',
            width: '100%',
            height: '100%',
            minHeight: '36px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#F5D56E',
            fontSize: '12px',
            fontWeight: 700,
            letterSpacing: '0.5px',
            padding: '6px 10px',
            ...this.props.fallbackStyle,
          }}
        >
          KURMATİK • {this.props.name} Otomatik Onarılıyor...
        </div>
      );
    }
    return this.props.children;
  }
}

export default ErrorBoundary;
