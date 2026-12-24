import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import ErrorBoundary from './components/Shared/ErrorBoundary.tsx'

// STRESS-05: Canlı güncelleme sonrası eski sekmede silinmiş JS chunk (404) istenirse döngüye girmeden sayfayı bir kez yenile
window.addEventListener('vite:preloadError', (event) => {
  try {
    const lastReload = Number(sessionStorage.getItem('kurmatik_chunk_reload_ts') || '0');
    if (Date.now() - lastReload > 30_000) {
      event.preventDefault();
      sessionStorage.setItem('kurmatik_chunk_reload_ts', String(Date.now()));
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
      if (rootEl.childElementCount > 0) {
        window.requestAnimationFrame(() => {
          try {
            window.KurmatikAndroidUpdater?.notifyShowcaseReady?.();
          } catch {
            // ignore bridge race
          }
        });
      } else if (attempt < 25) {
        setTimeout(() => signalNativeTvShowcaseReady(attempt + 1), 80);
      }
    });
  };
  signalNativeTvShowcaseReady(0);
}
