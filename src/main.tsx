import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import ErrorBoundary from './components/Shared/ErrorBoundary.tsx'
import { installGlobalBlackboxListeners, recordBlackboxEvent } from './utils/tvBlackbox.ts'

installGlobalBlackboxListeners();

// STRESS-05: Canlı güncelleme sonrası eski sekmede silinmiş JS chunk (404) istenirse döngüye girmeden sayfayı bir kez yenile
window.addEventListener('vite:preloadError', (event) => {
  try {
    const now = Date.now();
    const lastReload = Number(sessionStorage.getItem('kurmatik_chunk_reload_ts') || '0');
    if (now < lastReload || now - lastReload > 30_000) {
      event.preventDefault();
      sessionStorage.setItem('kurmatik_chunk_reload_ts', String(now));
      recordBlackboxEvent('CHUNK_PRELOAD_RELOAD', 'Yeni dagitim sonrasi eksik JS paketi algilandi; sayfa yenileniyor');
      window.location.reload();
    }
  } catch {
    // sessionStorage kısıtlıysa varsayılan davranışa bırak
  }
})

const rootEl = document.getElementById('root')!;
createRoot(rootEl).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)

// Android TV yerel koruma perdesini (recoveryCurtainView) YALNIZCA React #root DOM ağacı çizilip
// ilk boyama karesi (double-rAF) tamamlandığında kaldır — yarım çizilmiş/boş kare sızıntısını sıfırlar!
if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
  const signalNativeTvShowcaseReady = (attempt = 0) => {
    window.requestAnimationFrame(() => {
      const hasLayoutHeight = rootEl.offsetHeight > 80 || attempt >= 8;
      if (rootEl.childElementCount > 0 && hasLayoutHeight) {
        window.requestAnimationFrame(() => {
          try {
            window.KurmatikAndroidUpdater?.notifyShowcaseReady?.();
          } catch {
            // ignore bridge race
          }
          try {
            void window.electronAPI?.confirmWebBundle?.()?.catch?.(() => {});
          } catch {
            // ignore IPC race
          }
        });
      } else if (attempt < 25) {
        setTimeout(() => signalNativeTvShowcaseReady(attempt + 1), 80);
      }
    });
  };
  signalNativeTvShowcaseReady(0);
}
