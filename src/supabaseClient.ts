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

// flowType: 'pkce' ile HashRouter (/#/login) üzerinde çift '#' çakışması olmadan şifre sıfırlama çalışır
export const supabase = createClient(supabaseUrl, supabaseKey, {
    auth: {
        flowType: 'pkce',
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
    },
});
