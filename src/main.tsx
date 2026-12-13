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

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
