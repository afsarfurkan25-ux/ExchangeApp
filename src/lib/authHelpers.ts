import { supabase } from '../supabaseClient';
import type { Member } from '../context/ExchangeContext';

export const escapeHtml = (str: string) =>
    String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

function detectDeviceInfo(ua: string): string {
    const browser = ua.includes('Edg') ? 'Edge'
        : ua.includes('Chrome') ? 'Chrome'
            : ua.includes('Firefox') ? 'Firefox'
                : 'Safari';
    // iPhone/iPad UA dizgisi "like Mac OS X" içerdiği için önce iOS kontrol edilmelidir
    const os = /iPhone|iPad|iPod/i.test(ua) ? 'iOS'
        : /Android/i.test(ua) ? 'Android'
            : /Windows/i.test(ua) ? 'Win'
                : /Mac/i.test(ua) ? 'Mac'
                    : /Linux/i.test(ua) ? 'Linux'
                        : 'Diğer';
    return `${browser} / ${os}`;
}

export const onMemberLogin = async (member: Member) => {
    const deviceInfo = detectDeviceInfo(typeof navigator !== 'undefined' ? navigator.userAgent : '');

    let memberRole = 'uye';
    if (member.role === 'Admin') memberRole = 'admin';
    else if (member.role === 'Yönetici') memberRole = 'yonetici';

    // 1. Create user_sessions record
    const { data: sessionData, error: sessionError } = await supabase.from('user_sessions').insert([{
        member_id: member.id,
        ip_address: null,
        device_info: deviceInfo,
    }]).select('id').single();

    if (sessionError) {
        console.error('Error creating user session', sessionError);
    }

    // 2. Upsert real-time user_presence
    const { error: presenceError } = await supabase.from('user_presence').upsert({
        member_id: member.id,
        member_name: member.name,
        member_role: memberRole,
        is_online: true,
        last_seen: new Date().toISOString(),
        login_time: new Date().toISOString(),
        device_info: deviceInfo,
    }, { onConflict: 'member_id' });

    if (presenceError) {
        console.error('Error updating user presence on login', presenceError);
    }

    // 3. Log activity
    await supabase.from('activities').insert([{
        member_id: member.id,
        user_name: member.name,
        type: 'giris',
        icon: '🔑',
        text_content: `<span class="ak-isim">${escapeHtml(member.name)}</span> sisteme giriş yaptı`
    }]);

    return sessionData;
};

export const onMemberLogout = async (member: Member, sessionId: string | null) => {
    // 1. End current user_sessions record
    if (sessionId) {
        await supabase.from('user_sessions')
            .update({ is_active: false, logout_time: new Date().toISOString() })
            .eq('id', sessionId);
    }

    // 2. Aynı kullanıcının başka bir cihazda (ör. TV + Masaüstü) açık oturumu yoksa offline işaretle
    const { data: activeSessions } = await supabase
        .from('user_sessions')
        .select('id')
        .eq('member_id', member.id)
        .eq('is_active', true)
        .limit(1);

    const stillOnlineElsewhere = Array.isArray(activeSessions) && activeSessions.length > 0;
    if (!stillOnlineElsewhere) {
        await supabase.from('user_presence').upsert({
            member_id: member.id,
            is_online: false,
            last_seen: new Date().toISOString()
        }, { onConflict: 'member_id' });
    }

    // 3. Log activity
    await supabase.from('activities').insert([{
        member_id: member.id,
        user_name: member.name,
        type: 'cikis',
        icon: '🚪',
        text_content: `<span class="ak-isim">${escapeHtml(member.name)}</span> oturumu kapattı`
    }]);
};
