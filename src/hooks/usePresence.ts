import { useEffect, useRef } from 'react';
import { supabase } from '../supabaseClient';
import type { Member } from '../context/ExchangeContext';
import { buildPresenceDeviceInfo } from '../utils/tvBlackbox';

export function usePresence(currentUser: Member | null, onInvalidMember?: () => void) {
    const pingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
    const onInvalidRef = useRef(onInvalidMember);
    onInvalidRef.current = onInvalidMember;
    const memberId = currentUser?.id ?? null;
    const memberName = currentUser?.name ?? '';
    const memberRole = currentUser?.role ?? 'Üye';

    useEffect(() => {
        if (!memberId) return;

        let cancelled = false;
        let inFlight = false;
        const normalizedRole = memberRole === 'Admin' ? 'admin' : memberRole === 'Yönetici' ? 'yonetici' : 'uye';

        const pingPresence = async () => {
            if (cancelled || inFlight || !navigator.onLine) return;
            inFlight = true;

            try {
                const { error } = await supabase.from('user_presence').upsert({
                    member_id: memberId,
                    member_name: memberName,
                    member_role: normalizedRole,
                    is_online: true,
                    last_seen: new Date().toISOString(),
                    device_info: buildPresenceDeviceInfo(),
                }, { onConflict: 'member_id' });

                if (error && !cancelled) {
                    // 23503: Üye public.members tablosundan silinmişse açık oturumu anında düşür
                    if (error.code === '23503') {
                        onInvalidRef.current?.();
                        return;
                    }
                    throw error;
                }
            } catch (err) {
                if (!cancelled && navigator.onLine) {
                    console.error('Ping error:', err);
                }
            } finally {
                inFlight = false;
            }
        };

        pingPresence();
        // 7/24 TV stabilizasyonu (Madde 6): Veritabanı ve Realtime yazma trafiğini 3 kat azaltmak için 90 sn kalp atışı
        pingIntervalRef.current = setInterval(pingPresence, 90_000);

        return () => {
            cancelled = true;
            if (pingIntervalRef.current) {
                clearInterval(pingIntervalRef.current);
                pingIntervalRef.current = null;
            }
        };
    }, [memberId, memberName, memberRole]);
}
