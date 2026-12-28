import { createClient } from '@supabase/supabase-js';

const envUrl = typeof import.meta.env.VITE_SUPABASE_URL === 'string' ? import.meta.env.VITE_SUPABASE_URL.trim() : import.meta.env.VITE_SUPABASE_URL;
const envKey = typeof import.meta.env.VITE_SUPABASE_ANON_KEY === 'string' ? import.meta.env.VITE_SUPABASE_ANON_KEY.trim() : import.meta.env.VITE_SUPABASE_ANON_KEY;

if ((envUrl && !envKey) || (!envUrl && envKey)) {
    throw new Error(
        'Eksik Supabase yapılandırması: VITE_SUPABASE_URL ve VITE_SUPABASE_ANON_KEY birlikte tanımlanmalıdır.'
    );
}

const rawUrl = envUrl || 'https://sptmzqontngwkdqyhvdg.supabase.co';
export const supabaseKey = envKey || 'sb_publishable_oCgFRkEYm91EGrGSGu6lDg_37jS2TZl';

export const supabaseUrl = rawUrl.replace(/\/+$/, '');

const SUPABASE_FETCH_TIMEOUT_MS = 20_000;

/**
 * Uzun süreli modem/WAN kesintilerinde (navigator.onLine === true iken)
 * asılı kalan Supabase HTTP isteklerinin WebView soket havuzunda birikmesini önler.
 */
function createTimedFetch(timeoutMs = SUPABASE_FETCH_TIMEOUT_MS): typeof fetch {
    return (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        if (typeof AbortController === 'undefined') {
            return fetch(input, init);
        }
        const controller = new AbortController();
        const externalSignal = init?.signal;
        const onExternalAbort = () => controller.abort();

        if (externalSignal) {
            if (externalSignal.aborted) {
                controller.abort();
            } else {
                externalSignal.addEventListener('abort', onExternalAbort, { once: true });
            }
        }

        const timer = setTimeout(() => controller.abort(), timeoutMs);
        return fetch(input, { ...init, signal: controller.signal }).finally(() => {
            clearTimeout(timer);
            if (externalSignal) {
                externalSignal.removeEventListener('abort', onExternalAbort);
            }
        });
    };
}

const timedFetch = createTimedFetch();

// flowType: 'pkce' ile HashRouter (/#/login) üzerinde çift '#' çakışması olmadan şifre sıfırlama çalışır
export const supabase = createClient(supabaseUrl, supabaseKey, {
    global: {
        fetch: timedFetch,
    },
    auth: {
        flowType: 'pkce',
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
    },
});

/**
 * Admin panelinden yeni üye eklenirken aktif Admin oturumunu (localStorage JWT)
 * kesinlikle bozmadan Supabase Auth (auth.users + auth.identities) kaydını
 * aynı anda oluşturmak için kullanılan tek kullanımlık bellek-içi istemci.
 */
export function createEphemeralAuthClient() {
    return createClient(supabaseUrl, supabaseKey, {
        global: {
            fetch: timedFetch,
        },
        auth: {
            persistSession: false,
            autoRefreshToken: false,
            detectSessionInUrl: false,
            storageKey: 'kurmatik_ephemeral_admin_auth',
        },
    });
}
