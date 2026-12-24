/**
 * Kurmatik Exchange — Önyükleme (Chunk 404 / Beyaz-Siyah Boş Ekran) Koruma Kalkanı
 * CSP 'script-src self' ile %100 uyumlu harici betik.
 * Dağıtım anında eski önbellekli index.html silinmiş bir JS modülünü isterse 60 saniyede en fazla 1 kez
 * önbellek kırıcı sorgu ile sayfayı sessizce yenileyerek boş siyah ekranda kalmayı kesin engeller.
 */
(function () {
  var GUARD_KEY = 'kurmatik_chunk_reload_at_v1';
  var COOLDOWN_MS = 60000;

  function recoverFromChunkError() {
    try {
      var now = Date.now();
      var last = Number(window.sessionStorage.getItem(GUARD_KEY) || '0');
      if (now - last < COOLDOWN_MS) return;
      window.sessionStorage.setItem(GUARD_KEY, String(now));
    } catch (_e) {
      return;
    }
    try {
      var url = new URL(window.location.href);
      url.searchParams.set('_kb', String(Date.now()));
      window.location.replace(url.toString());
    } catch (_e2) {
      window.location.reload();
    }
  }

  window.addEventListener(
    'error',
    function (ev) {
      var target = ev && ev.target;
      if (target && target.tagName === 'SCRIPT' && target.src && target.src.indexOf('/assets/') !== -1) {
        recoverFromChunkError();
      }
    },
    true
  );

  window.addEventListener('vite:preloadError', function (ev) {
    if (ev && typeof ev.preventDefault === 'function') {
      ev.preventDefault();
    }
    recoverFromChunkError();
  });
})();
