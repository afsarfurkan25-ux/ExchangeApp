/**
 * Kurmatik Exchange — Önyükleme & Eski Android TV WebView (Chromium 60-78) Tam Uyumluluk Kalkanı
 * CSP 'script-src self' ile %100 uyumlu harici ES5 betik.
 * 1. Fabrika çıkışı eski Android 7-9 TV WebView (Chromium 60-72) sürümlerinde @supabase/supabase-js
 *    ve modern paketlerin ihtiyaç duyduğu globalThis, queueMicrotask, Object.entries, Object.fromEntries,
 *    Array.prototype.flat/flatMap, String.prototype.replaceAll ve crypto.randomUUID desteğini sağlar.
 * 2. Dağıtım anında eski önbellekli index.html silinmiş bir JS modülünü isterse 60 saniyede en fazla 1 kez
 *    önbellek kırıcı sorgu ile sayfayı sessizce yenileyerek boş siyah ekranda kalmayı kesin engeller.
 */
(function () {
  if (typeof window.globalThis === 'undefined') {
    window.globalThis = window;
  }
  if (typeof window.queueMicrotask !== 'function') {
    window.queueMicrotask = function (cb) {
      Promise.resolve().then(cb);
    };
  }
  if (typeof Object.entries !== 'function') {
    Object.entries = function (obj) {
      if (obj == null) throw new TypeError('Cannot convert undefined or null to object');
      var ownProps = Object.keys(Object(obj));
      var i = ownProps.length;
      var resArray = new Array(i);
      while (i--) {
        resArray[i] = [ownProps[i], obj[ownProps[i]]];
      }
      return resArray;
    };
  }
  if (typeof Object.fromEntries !== 'function') {
    Object.fromEntries = function (iterable) {
      if (iterable == null) throw new TypeError('Object.fromEntries requires an iterable');
      var result = {};
      if (Array.isArray(iterable)) {
        for (var i = 0; i < iterable.length; i++) {
          var pair = iterable[i];
          if (pair != null) {
            result[pair[0]] = pair[1];
          }
        }
        return result;
      }
      if (typeof Symbol !== 'undefined' && iterable[Symbol.iterator]) {
        var iter = iterable[Symbol.iterator]();
        var step;
        while (!(step = iter.next()).done) {
          var entry = step.value;
          if (entry != null) {
            result[entry[0]] = entry[1];
          }
        }
      }
      return result;
    };
  }
  if (typeof Array.prototype.flat !== 'function') {
    Array.prototype.flat = function (depth) {
      var maxDepth = depth === undefined ? 1 : Number(depth);
      var flatten = function (arr, d) {
        var out = [];
        for (var i = 0; i < arr.length; i++) {
          if (!(i in arr)) continue;
          var item = arr[i];
          if (Array.isArray(item) && d > 0) {
            out = out.concat(flatten(item, d - 1));
          } else {
            out.push(item);
          }
        }
        return out;
      };
      return flatten(this, maxDepth);
    };
  }
  if (typeof Array.prototype.flatMap !== 'function') {
    Array.prototype.flatMap = function (callback, thisArg) {
      return Array.prototype.map.call(this, callback, thisArg).flat(1);
    };
  }
  if (typeof String.prototype.replaceAll !== 'function') {
    String.prototype.replaceAll = function (search, replacement) {
      var target = String(this);
      if (search instanceof RegExp) {
        if (search.flags.indexOf('g') === -1) {
          throw new TypeError('String.prototype.replaceAll called with a non-global RegExp');
        }
        return target.replace(search, replacement);
      }
      return target.split(String(search)).join(String(replacement));
    };
  }
  if (typeof window.crypto !== 'undefined' && typeof window.crypto.randomUUID !== 'function' && typeof window.crypto.getRandomValues === 'function') {
    window.crypto.randomUUID = function () {
      var bytes = new Uint8Array(16);
      window.crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      var hex = [];
      for (var i = 0; i < 16; i++) {
        hex.push((bytes[i] + 0x100).toString(16).slice(1));
      }
      return (
        hex.slice(0, 4).join('') + '-' +
        hex.slice(4, 6).join('') + '-' +
        hex.slice(6, 8).join('') + '-' +
        hex.slice(8, 10).join('') + '-' +
        hex.slice(10, 16).join('')
      );
    };
  }

  var GUARD_KEY = 'kurmatik_chunk_reload_at_v1';
  var COOLDOWN_MS = 60000;

  function recoverFromChunkError() {
    try {
      var now = Date.now();
      var last = Number(window.sessionStorage.getItem(GUARD_KEY) || '0');
      if (now >= last && now - last < COOLDOWN_MS) return;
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
