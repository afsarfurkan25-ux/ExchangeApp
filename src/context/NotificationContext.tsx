import React, { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import type { ReactNode } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from '../supabaseClient';
import { useExchange } from '../hooks/useExchange';
import { forceEvictTopicChannels, safeDisposeRealtimeChannel } from '../utils/tvBlackbox';

export type AnnouncementType = 'onemli' | 'uyari' | 'bilgi' | 'basari' | 'duyuru';

export interface AnnouncementOptions {
    flash?: boolean;
    toast?: boolean;
    bell?: boolean;
}

export interface Announcement {
    id: string;
    title: string;
    message: string | null;
    type: AnnouncementType;
    target_group: string;
    options: AnnouncementOptions;
    created_at: string;
    created_by: string | null;
    is_read?: boolean;
}

interface NotificationContextProps {
    announcements: Announcement[];
    unreadCount: number;
    markAsRead: (id: string) => Promise<void>;
    markAllAsRead: () => Promise<void>;
    deleteAnnouncement: (id: string) => Promise<boolean>;
    sendAnnouncement: (data: Omit<Announcement, 'id' | 'created_at'>) => Promise<boolean>;
    activeFlash: Announcement | null;
    hideFlash: () => void;
    activeToasts: Announcement[];
    removeToast: (id: string) => void;
    triggerShake: boolean;
}

const NotificationContext = createContext<NotificationContextProps | undefined>(undefined);

export const NotificationProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const { currentUser } = useExchange();
    const userId = currentUser?.id ?? null;
    const userRole = currentUser?.role ?? null;
    const userName = currentUser?.name ?? null;
    const userIdRef = useRef<string | null>(userId);
    const userRoleRef = useRef<string | null>(userRole);
    userIdRef.current = userId;
    userRoleRef.current = userRole;

    const [announcements, setAnnouncements] = useState<Announcement[]>([]);
    const [activeFlash, setActiveFlash] = useState<Announcement | null>(null);
    const [activeToasts, setActiveToasts] = useState<Announcement[]>([]);
    const [triggerShake, setTriggerShake] = useState(false);

    const unreadCount = announcements.filter(a => !a.is_read && a.options?.bell !== false).length;

    const fetchAnnouncements = useCallback(async () => {
        if (!userId || !userRole) {
            setAnnouncements(prev => (prev.length === 0 ? prev : []));
            return;
        }

        try {
            const query = supabase
                .from('announcements')
                .select('*')
                .order('created_at', { ascending: false });

            // Admin ve Yönetici tüm gruplara gönderdiği duyuruları görüp silebilmelidir;
            // Üye yalnızca Tüm Üyeler, Tüm Vitrinler (TV) ve Standart Üye duyurularını alır.
            if (userRole === 'Üye') {
                query.or('target_group.eq.Tüm Üyeler,target_group.eq.Standart Üye,target_group.eq.Tüm Vitrinler (TV)');
            }

            const { data: annData, error: annError } = await query.limit(50);

            if (annError) {
                console.error('Error fetching announcements:', annError);
                return;
            }

            if (!annData || annData.length === 0) {
                setAnnouncements([]);
                return;
            }

            const { data: readData, error: readError } = await supabase
                .from('user_notifications')
                .select('announcement_id, is_read')
                .eq('user_id', userId);

            if (readError) {
                console.error('Error fetching read statuses:', readError);
            }

            const readSet = new Set(readData?.filter(r => r.is_read).map(r => r.announcement_id) || []);

            const enriched = annData.map(a => ({
                ...a,
                options: (a.options && typeof a.options === 'object') ? a.options : {},
                is_read: readSet.has(a.id),
            })) as Announcement[];

            setAnnouncements(enriched);
        } catch (err) {
            console.error(err);
        }
    }, [userId, userRole]);

    useEffect(() => {
        fetchAnnouncements();
    }, [fetchAnnouncements]);

    useEffect(() => {
        const timers = new Set<ReturnType<typeof setTimeout>>();
        const trackTimer = (fn: () => void, ms: number) => {
            const id = setTimeout(() => {
                timers.delete(id);
                fn();
            }, ms);
            timers.add(id);
        };

        const handleNewAnnouncement = (payload: { new: Record<string, unknown> }) => {
            const curUserId = userIdRef.current;
            const curUserRole = userRoleRef.current;
            const raw = payload.new as unknown as Announcement;
            const newObj: Announcement = {
                ...raw,
                options: (raw.options && typeof raw.options === 'object') ? raw.options : {},
            };
            const tg = newObj.target_group;
            const isGuestTv = !curUserId || !curUserRole;
            const isAdminOrMgr = curUserRole === 'Admin' || curUserRole === 'Yönetici';
            // STRESS-12: Giriş yapılmamış vitrin TV'leri yalnızca 'Tüm Vitrinler (TV)' acil yayınlarını gösterir
            const isTargetedForPopup = isGuestTv
                ? tg === 'Tüm Vitrinler (TV)'
                : (
                    tg === 'Tüm Vitrinler (TV)' ||
                    tg === 'Tüm Üyeler' ||
                    (tg === 'Yöneticiler' && isAdminOrMgr) ||
                    (tg === 'Standart Üye' && curUserRole === 'Üye')
                );

            if (!isGuestTv && (isTargetedForPopup || isAdminOrMgr)) {
                newObj.is_read = false;
                setAnnouncements(prev => [newObj, ...prev.filter(a => a.id !== newObj.id)].slice(0, 50));
            }

            if (isTargetedForPopup) {
                const opts = newObj.options || {};

                if (opts.flash) {
                    setActiveFlash(newObj);
                    trackTimer(() => {
                        setActiveFlash(prev => prev?.id === newObj.id ? null : prev);
                    }, 7000);
                }

                if (opts.toast) {
                    setActiveToasts(prev => [newObj, ...prev].slice(0, 5));
                    trackTimer(() => {
                        setActiveToasts(prev => prev.filter(t => t.id !== newObj.id));
                    }, 4500);
                }

                if (!isGuestTv && opts.bell) {
                    setTriggerShake(true);
                    trackTimer(() => {
                        setTriggerShake(false);
                    }, 500);
                }
            }
        };

        let activeAnnChannel: RealtimeChannel | null = null;
        let annSubscribed = false;
        let unmounted = false;
        let reconnectingAnn = false;

        const createAnnouncementsChannel = () => {
            forceEvictTopicChannels(supabase, 'announcements_changes');
            const ch = supabase.channel('announcements_changes')
                .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'announcements' }, handleNewAnnouncement)
                .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'announcements' }, (payload) => {
                    const deletedId = payload.old?.id as string | undefined;
                    if (!deletedId) return;
                    setAnnouncements(prev => prev.filter(a => a.id !== deletedId));
                    setActiveToasts(prev => prev.filter(t => t.id !== deletedId));
                    setActiveFlash(prev => prev?.id === deletedId ? null : prev);
                })
                .subscribe((status) => {
                    annSubscribed = status === 'SUBSCRIBED';
                });
            activeAnnChannel = ch;
            return ch;
        };

        const handleAnnOnline = async () => {
            if (unmounted || annSubscribed || reconnectingAnn) return;
            reconnectingAnn = true;
            try {
                const prev = activeAnnChannel;
                activeAnnChannel = null;
                await safeDisposeRealtimeChannel(supabase, prev, 'announcements_changes');
                if (!unmounted) {
                    createAnnouncementsChannel();
                }
            } catch {
                // ignore
            } finally {
                reconnectingAnn = false;
            }
        };

        try {
            createAnnouncementsChannel();
        } catch {
            // ignore
        }
        window.addEventListener('online', handleAnnOnline);

        return () => {
            unmounted = true;
            window.removeEventListener('online', handleAnnOnline);
            timers.forEach(clearTimeout);
            timers.clear();
            setActiveFlash(null);
            setActiveToasts([]);
            setTriggerShake(false);
            const ch = activeAnnChannel;
            activeAnnChannel = null;
            void safeDisposeRealtimeChannel(supabase, ch, 'announcements_changes');
        };
    }, []);

    // Admin kur güncellemesi yaptığında ("para yattı" zili çaldığında) üyelere anlık görsel bildirim + zil sallanması göster
    useEffect(() => {
        if (typeof window === 'undefined') return;
        const timers = new Set<ReturnType<typeof setTimeout>>();

        const handlePriceChimeEvent = (evt: Event) => {
            const curUserId = userIdRef.current;
            const hash = window.location.hash || '';
            const isShowcaseRoot = hash === '' || hash === '#' || hash === '#/';
            // Oturumsuz TV vitrininde veya tam ekran TV vitrin ana sayfasında (#/) sağ alt bildirim kutusu açıp ekranı kapatma;
            // yalnızca Yönetim (#/admin) ve Üye (#/panel) ekranlarında görsel toast + zil sallanması göster.
            if (!curUserId || isShowcaseRoot) {
                return;
            }
            const detail = (evt as CustomEvent<{ batchId?: string; updatedBy?: string }>).detail;
            const toastId = `rate-chime-${detail?.batchId || Date.now()}`;
            const nowStr = new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
            const rateNotice: Announcement = {
                id: toastId,
                title: '💰 Kurlar Güncellendi',
                message: `Merkez alış/satış fiyatları güncellendi (${nowStr}).`,
                type: 'basari',
                target_group: 'Tüm Üyeler',
                options: { toast: true, bell: true, flash: false },
                created_at: new Date().toISOString(),
                created_by: detail?.updatedBy || 'Yönetim',
                is_read: false,
            };

            setActiveToasts((prev) => [rateNotice, ...prev.filter((t) => t.id !== toastId)].slice(0, 5));
            const t1 = setTimeout(() => {
                timers.delete(t1);
                setActiveToasts((prev) => prev.filter((t) => t.id !== toastId));
            }, 4500);
            timers.add(t1);

            setTriggerShake(true);
            const t2 = setTimeout(() => {
                timers.delete(t2);
                setTriggerShake(false);
            }, 600);
            timers.add(t2);
        };

        window.addEventListener('kurmatik:price-chime', handlePriceChimeEvent);
        return () => {
            window.removeEventListener('kurmatik:price-chime', handlePriceChimeEvent);
            timers.forEach(clearTimeout);
            timers.clear();
        };
    }, []);

    const markAsRead = useCallback(async (id: string) => {
        if (!userId) return;
        setAnnouncements(prev => prev.map(a => a.id === id ? { ...a, is_read: true } : a));

        const { error } = await supabase.from('user_notifications').upsert({
            user_id: userId,
            announcement_id: id,
            is_read: true,
        }, { onConflict: 'user_id,announcement_id' });

        if (error) {
            console.error('markAsRead error:', error);
            setAnnouncements(prev => prev.map(a => a.id === id ? { ...a, is_read: false } : a));
        }
    }, [userId]);

    const markAllAsRead = useCallback(async () => {
        if (!userId) return;
        const unreadIds = announcements.filter(a => !a.is_read).map(a => a.id);
        if (unreadIds.length === 0) return;

        setAnnouncements(prev => prev.map(a => ({ ...a, is_read: true })));

        const inserts = unreadIds.map(aid => ({
            user_id: userId,
            announcement_id: aid,
            is_read: true,
        }));

        const { error } = await supabase.from('user_notifications').upsert(inserts, {
            onConflict: 'user_id,announcement_id',
        });
        if (error) {
            console.error('markAllAsRead error:', error);
            const failedSet = new Set(unreadIds);
            setAnnouncements(prev => prev.map(a => failedSet.has(a.id) ? { ...a, is_read: false } : a));
        }
    }, [userId, announcements]);

    const deleteAnnouncement = useCallback(async (id: string) => {
        try {
            const { error } = await supabase.from('announcements').delete().eq('id', id);
            if (error) throw error;
            setAnnouncements(prev => prev.filter(a => a.id !== id));
            setActiveToasts(prev => prev.filter(t => t.id !== id));
            setActiveFlash(prev => prev?.id === id ? null : prev);
            return true;
        } catch (err) {
            console.error('Failed to delete announcement', err);
            return false;
        }
    }, []);

    const sendAnnouncement = useCallback(async (data: Omit<Announcement, 'id' | 'created_at'>) => {
        try {
            const { error } = await supabase.from('announcements').insert([{
                ...data,
                created_by: data.created_by || userName || userId,
            }]);
            if (error) throw error;
            await fetchAnnouncements();
            return true;
        } catch (err) {
            console.error('Failed to send announcement', err);
            return false;
        }
    }, [userName, userId, fetchAnnouncements]);

    const hideFlash = useCallback(() => setActiveFlash(null), []);
    const removeToast = useCallback((id: string) => setActiveToasts(prev => prev.filter(t => t.id !== id)), []);

    const providerValue = useMemo<NotificationContextProps>(() => ({
        announcements,
        unreadCount,
        markAsRead,
        markAllAsRead,
        deleteAnnouncement,
        sendAnnouncement,
        activeFlash,
        hideFlash,
        activeToasts,
        removeToast,
        triggerShake,
    }), [
        announcements,
        unreadCount,
        markAsRead,
        markAllAsRead,
        deleteAnnouncement,
        sendAnnouncement,
        activeFlash,
        hideFlash,
        activeToasts,
        removeToast,
        triggerShake,
    ]);

    return (
        <NotificationContext.Provider value={providerValue}>
            {children}
        </NotificationContext.Provider>
    );
};

// eslint-disable-next-line react-refresh/only-export-components
export const useNotifications = () => {
    const context = useContext(NotificationContext);
    if (context === undefined) {
        throw new Error('useNotifications must be used within a NotificationProvider');
    }
    return context;
};
