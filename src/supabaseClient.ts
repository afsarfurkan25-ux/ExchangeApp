import { createClient } from '@supabase/supabase-js';

const envUrl = import.meta.env.VITE_SUPABASE_URL;
const envKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

// Yalnızca ikisinden biri verilip diğeri unutulursa sessizce yanlış veritabanına bağlanmayı engelle
if ((envUrl && !envKey) || (!envUrl && envKey)) {
    throw new Error(
        'Eksik Supabase yapılandırması: VITE_SUPABASE_URL ve VITE_SUPABASE_ANON_KEY birlikte tanımlanmalıdır.'
    );
}

const rawUrl = envUrl || 'https://sptmzqontngwkdqyhvdg.supabase.co';
export const supabaseKey = envKey || 'sb_publishable_oCgFRkEYm91EGrGSGu6lDg_37jS2TZl';

// Sondaki eğik çizgi supabase-js'in ürettiği adresleri bozar (".../co//rest/v1")
export const supabaseUrl = rawUrl.replace(/\/+$/, '');

export const supabase = createClient(supabaseUrl, supabaseKey);
