import { supabase } from '../supabaseClient';
import type { RealtimeChannel } from '@supabase/supabase-js';
import React, { useState, useEffect, type ReactNode, createContext, useMemo, useCallback, useRef } from 'react';
import { onMemberLogin, onMemberLogout, escapeHtml } from '../lib/authHelpers';
import { usePresence } from '../hooks/usePresence';
import * as bcrypt from 'bcryptjs';
import { hashPasswordBcrypt } from '../utils/validation';
import {
    validateRateList,
    validateRateRow,
    validateTickerItemValue,
    calculateMarginedPrice,
    applyMemberIsolationToRates,
    applyZeroMarginHasOnsOverlay,
    parseTurkishPrice,
    isEmptySellValue,
    DEFAULT_RIGHT_PANEL_WIDTH,
    DEFAULT_PRODUCT_COL_WIDTH,
    DEFAULT_PRICE_FONT_SIZE,
    DEFAULT_QR_URL,
    normalizeQrUrl,
    isDefaultQrUrl,
    clampRightPanelWidth,
    clampProductColWidth,
    clampBottomBarScale,
    clampBottomBarFontSize,
    clampDisplayFontSize,
    clampPriceFontSize,
    DEFAULT_BOTTOM_BAR_SCALE,
    DEFAULT_BOTTOM_BAR_FONT_SIZE,
    type MemberShopPreferences,
} from '../utils/priceGuard';
import { offlineCache } from '../utils/offlineCache';
import { getSyncedNowMs, recordServerEpochSample, subscribeClockSync } from '../utils/turkeyClock';
import { initAudioUnlockListeners, playPriceUpdateChime, claimNewBatchNotification, markBatchChimeSeenSilently } from '../utils/soundChime';
import {
    forceEvictTopicChannels,
    recordBlackboxEvent,
    safeDisposeRealtimeChannel,
    syncShowcaseSnapshotToNativeShield,
} from '../utils/tvBlackbox';
import {
    ShowcaseCoreContext,
    LiveQuotesContext,
    ShowcaseHistoryContext,
    type ShowcaseCoreValue,
    type LiveQuotesValue,
} from './ShowcaseContexts';

export interface Rate {
    id?: number;
    name: string;
    buy: string;
    sell: string;
    type: 'gold' | 'currency';
    change?: string;
    isVisible?: boolean;
    isStale?: boolean;
    liveSymbol?: string | null;
    isManual?: boolean;
    marginType?: 'percent' | 'amount' | null;
    marginBuy?: number | null;
    marginSell?: number | null;
}

export interface Settings {
    shopName: string;
    scrollingText: string;
    infoPanelText: string;
    chartItems?: string[] | null;
    rightPanelWidth?: number;
    productColWidth?: number;
    bottomBarScale?: number;
    bottomBarFontSize?: number;
    isApiMode: boolean;
    margin: number;
    displayFontSize: number;
    priceFontSize?: number;
    qrUrl?: string;
}

const CHART_ITEMS_PREFIX = '__KURMATIK_CHART__:';
const LIVE_QUOTES_API_URL = 'https://kurmatik.net/api/live-quotes';
const IS_TEST_ENV = Boolean(
    (import.meta as unknown as { env?: Record<string, unknown> })?.env?.VITEST ||
    (import.meta as unknown as { env?: Record<string, unknown> })?.env?.MODE === 'test'
);

interface ParsedInfoPanelMetadata {
    chartItems: string[] | null;
    rightPanelWidth: number;
    productColWidth: number;
    bottomBarScale: number;
    bottomBarFontSize: number;
    qrCustomized: boolean;
    priceFontSize: number;
}

function parseInfoPanelMetadata(raw: unknown): ParsedInfoPanelMetadata {
    const fallback: ParsedInfoPanelMetadata = {
        chartItems: null,
        rightPanelWidth: DEFAULT_RIGHT_PANEL_WIDTH,
        productColWidth: DEFAULT_PRODUCT_COL_WIDTH,
        bottomBarScale: DEFAULT_BOTTOM_BAR_SCALE,
        bottomBarFontSize: DEFAULT_BOTTOM_BAR_FONT_SIZE,
        qrCustomized: false,
        priceFontSize: DEFAULT_PRICE_FONT_SIZE,
    };
    if (typeof raw !== 'string' || !raw.startsWith(CHART_ITEMS_PREFIX)) return fallback;
    try {
        const parsed = JSON.parse(raw.slice(CHART_ITEMS_PREFIX.length));
        if (Array.isArray(parsed)) {
            return {
                ...fallback,
                chartItems: Array.from(new Set(parsed.map((v) => String(v ?? '').trim()).filter(Boolean))),
            };
        }
        if (parsed && typeof parsed === 'object') {
            const obj = parsed as Record<string, unknown>;
            const rawItems = Array.isArray(obj.items) ? obj.items : null;
            return {
                chartItems: rawItems
                    ? Array.from(new Set(rawItems.map((v) => String(v ?? '').trim()).filter(Boolean)))
                    : null,
                rightPanelWidth: obj.rightPanelWidth !== undefined
                    ? clampRightPanelWidth(obj.rightPanelWidth)
                    : DEFAULT_RIGHT_PANEL_WIDTH,
                productColWidth: obj.productColWidth !== undefined
                    ? clampProductColWidth(obj.productColWidth)
                    : DEFAULT_PRODUCT_COL_WIDTH,
                bottomBarScale: obj.bottomBarScale !== undefined
                    ? clampBottomBarScale(obj.bottomBarScale)
                    : DEFAULT_BOTTOM_BAR_SCALE,
                bottomBarFontSize: obj.bottomBarFontSize !== undefined
                    ? clampBottomBarFontSize(obj.bottomBarFontSize)
                    : DEFAULT_BOTTOM_BAR_FONT_SIZE,
                qrCustomized: obj.qrCustomized === true,
                priceFontSize: obj.priceFontSize !== undefined
                    ? clampPriceFontSize(obj.priceFontSize)
                    : DEFAULT_PRICE_FONT_SIZE,
            };
        }
    } catch {
        // ignore malformed legacy string
    }
    return fallback;
}

function serializeInfoPanelMetadata(
    items: string[] | null | undefined,
    rightPanelWidth: number | undefined,
    productColWidth: number | undefined,
    qrCustomized: boolean | undefined,
    fallbackText = '',
    priceFontSize?: number | undefined,
    bottomBarScale?: number | undefined,
    bottomBarFontSize?: number | undefined
): string {
    const existing = parseInfoPanelMetadata(fallbackText);
    const resolvedItems = Array.isArray(items)
        ? Array.from(new Set(items.map((v) => String(v ?? '').trim()).filter(Boolean)))
        : existing.chartItems;
    const rWidth = rightPanelWidth !== undefined ? clampRightPanelWidth(rightPanelWidth) : existing.rightPanelWidth;
    const pWidth = productColWidth !== undefined ? clampProductColWidth(productColWidth) : existing.productColWidth;
    const bScale = bottomBarScale !== undefined ? clampBottomBarScale(bottomBarScale) : existing.bottomBarScale;
    const bFontSize = bottomBarFontSize !== undefined ? clampBottomBarFontSize(bottomBarFontSize) : existing.bottomBarFontSize;
    const isQrCustom = qrCustomized !== undefined ? qrCustomized : existing.qrCustomized;
    const pFontSize = priceFontSize !== undefined ? clampPriceFontSize(priceFontSize) : existing.priceFontSize;

    const hasCustomLayout =
        rWidth !== DEFAULT_RIGHT_PANEL_WIDTH ||
        pWidth !== DEFAULT_PRODUCT_COL_WIDTH ||
        bScale !== DEFAULT_BOTTOM_BAR_SCALE ||
        bFontSize !== DEFAULT_BOTTOM_BAR_FONT_SIZE ||
        isQrCustom ||
        pFontSize !== DEFAULT_PRICE_FONT_SIZE;
    if (!Array.isArray(resolvedItems) && !hasCustomLayout) {
        return fallbackText;
    }
    return `${CHART_ITEMS_PREFIX}${JSON.stringify({
        ...(Array.isArray(resolvedItems) ? { items: resolvedItems } : {}),
        rightPanelWidth: rWidth,
        productColWidth: pWidth,
        bottomBarScale: bScale,
        bottomBarFontSize: bFontSize,
        qrCustomized: isQrCustom,
        priceFontSize: pFontSize,
    })}`;
}

export interface TickerItem {
    id?: number;
    name: string;
    value: string;
    change: string;
    isUp: boolean;
    isVisible?: boolean;
    liveSymbol?: string | null;
}

export type UserRole = 'Admin' | 'Yönetici' | 'Üye';

export interface Member {
    id: string;
    name: string;
    username: string;
    password: string;
    role: UserRole;
    status: 'Aktif' | 'Pasif';
    screenLocked?: boolean;
    shopName?: string;
    email?: string;
    organization_id?: string;
    app_role?: 'admin' | 'user';
}

export interface LiveMarketRate {
    symbol: string;
    bid: number;
    ask: number;
    change_pct: number | null;
    category: string | null;
    source: string;
    is_stale: boolean;
    fetched_at: string;
    updated_at: string;
}

export interface HistoryLog {
    id: string;
    item_name: string;
    item_type: string;
    old_buy?: string;
    old_sell?: string;
    new_buy?: string;
    new_sell?: string;
    user_name?: string;
    user_role?: string;
    item_group?: string;
    source?: string;
    batch_id?: string;
    created_at: string;
}

export interface UserSession {
    id: string;
    member_id: string;
    login_time: string;
    logout_time: string | null;
    ip_address: string | null;
    device_info: string | null;
    is_active: boolean;
    members?: { name: string; role: string };
}

export interface Activity {
    id: string;
    member_id: string | null;
    user_name: string;
    type: 'giris' | 'cikis' | 'fiyat' | 'sistem';
    icon: string;
    text_content: string;
    created_at: string;
}

type CoreTable = 'settings' | 'rates' | 'ticker_items' | 'live_rates';
export type LazyTable = 'members' | 'history_logs' | 'user_sessions' | 'activities';

export interface ExchangeContextType {
    /** Merkez (Admin/Dernek) kurları */
    rates: Rate[];
    /** Kiosk / Vitrin ekranında gösterilecek nihai kurlar (Üye giriş yaptıysa izole marjı uygulanmış hali) */
    displayRates: Rate[];
    /** Merkez ayarları */
    settings: Settings;
    /** Kiosk / Vitrin ekranında gösterilecek nihai ayarlar (Üye giriş yaptıysa izole dükkan ayarları) */
    displaySettings: Settings;
    /** Üyenin sadece kendi ekranını etkileyen izole dükkan ve marj tercihleri */
    memberPreferences: MemberShopPreferences | null;
    updateMemberPreferences: (updates: Partial<MemberShopPreferences>) => Promise<{ ok: boolean; error?: string }>;
    tickerItems: TickerItem[];
    members: Member[];
    liveMarketRates: LiveMarketRate[];
    updateRateMargin: (rateId: number, marginType: 'percent' | 'amount', marginBuy: number, marginSell: number) => Promise<boolean>;
    liveRates: {
        has: string;
        ons: string;
        hasChange: string;
        onsChange: string;
    };
    historyLogs: HistoryLog[];
    sessions: UserSession[];
    activities: Activity[];
    currentUser: Member | null;
    updateSettings: (newSettings: Settings) => Promise<boolean>;
    updateRates: (newRates: Rate[], source?: 'manuel' | 'toplu') => Promise<boolean>;
    updateTickerItems: (newItems: TickerItem[]) => Promise<boolean>;
    updateMembers: (newMembers: Member[]) => Promise<boolean>;
    setMemberScreenLocked: (memberId: string, locked: boolean) => Promise<{ ok: boolean; error?: string }>;
    deleteMembers: (memberIds: string[]) => Promise<{ ok: boolean; error?: string }>;
    updateMemberPassword: (memberId: string, newPassword: string, oldEmail?: string) => Promise<boolean>;
    updateCurrentMemberProfile: (updates: { name: string; email?: string; shopName?: string }) => Promise<boolean>;
    clearHistory: () => Promise<void>;
    refreshTables: (tables: LazyTable[]) => Promise<void>;
    /** Tüm verileri (fiyatlar, ayarlar, tablolar) tek seferde sunucudan tazeler */
    refreshAllData: () => Promise<void>;
    authenticateUser: (username: string, password: string, rememberMe?: boolean) => Promise<{ success: boolean; error?: string; user?: Member }>;
    logoutUser: () => Promise<void>;
    lastUpdated: Date;
    isOffline: boolean;
    /** İnternet kesikse, sunucuya ulaşılamıyorsa veya tüm canlı kurlar bayatladıysa true */
    isStaleOrOffline: boolean;
    isAuthChecking: boolean;
}

// eslint-disable-next-line react-refresh/only-export-components
export const ExchangeContext = createContext<ExchangeContextType | undefined>(undefined);

const defaultSettings: Settings = {
    shopName: 'COŞKUN SARRAFİYE',
    scrollingText: 'Soma Sarraf ve Kuyumcular Derneği Tavsiye edilen perakende satış fiyatlarıdır.',
    infoPanelText: 'Soma Sarraf ve Kuyumcular Derneği',
    rightPanelWidth: DEFAULT_RIGHT_PANEL_WIDTH,
    productColWidth: DEFAULT_PRODUCT_COL_WIDTH,
    bottomBarScale: DEFAULT_BOTTOM_BAR_SCALE,
    bottomBarFontSize: DEFAULT_BOTTOM_BAR_FONT_SIZE,
    isApiMode: false,
    margin: 0,
    displayFontSize: 100,
    priceFontSize: DEFAULT_PRICE_FONT_SIZE,
    qrUrl: DEFAULT_QR_URL,
};

const defaultRates: Rate[] = [
    { id: 1, name: '24 Ayar (Has) Gram', buy: '3076.00', sell: '3082.00', type: 'gold', isVisible: true, isStale: true },
    { id: 2, name: '22 Ayar Bilezik', buy: '2820.00', sell: '2950.00', type: 'gold', isVisible: true, isStale: true },
    { id: 3, name: '18 Ayar', buy: '2250.00', sell: '2550.00', type: 'gold', isVisible: true, isStale: true },
    { id: 4, name: '14 Ayar', buy: '1750.00', sell: '2050.00', type: 'gold', isVisible: true, isStale: true },
    { id: 5, name: 'Gram Altın', buy: '3076.00', sell: '3082.00', type: 'gold', isVisible: true, isStale: true },
    { id: 6, name: 'Çeyrek Altın', buy: '5050.00', sell: '5150.00', type: 'gold', isVisible: true, isStale: true },
    { id: 7, name: 'Yarım Altın', buy: '10100.00', sell: '10300.00', type: 'gold', isVisible: true, isStale: true },
    { id: 8, name: 'Tam Altın', buy: '20200.00', sell: '20600.00', type: 'gold', isVisible: true, isStale: true },
    { id: 9, name: 'Cumhuriyet Altını', buy: '20700.00', sell: '21100.00', type: 'gold', isVisible: true, isStale: true },
    { id: 10, name: 'Ata Altın', buy: '20800.00', sell: '21200.00', type: 'gold', isVisible: true, isStale: true },
    { id: 11, name: 'Gremse (2.5)', buy: '50500.00', sell: '51500.00', type: 'gold', isVisible: true, isStale: true },
    { id: 12, name: 'Gümüş (Gram)', buy: '35.00', sell: '38.50', type: 'gold', isVisible: true, isStale: true },
    { id: 13, name: 'Amerikan Doları', buy: '34.25', sell: '34.35', type: 'currency', isVisible: true, isStale: true },
    { id: 14, name: 'Euro', buy: '36.80', sell: '36.95', type: 'currency', isVisible: true, isStale: true },
    { id: 15, name: 'İngiliz Sterlini', buy: '42.50', sell: '43.10', type: 'currency', isVisible: true, isStale: true },
];

const defaultTickerItems: TickerItem[] = [
    { id: 1, name: 'Gram Altın', value: '7076.00', change: '+2.56%', isUp: true, isVisible: true, liveSymbol: 'HAS' },
    { id: 2, name: 'Çeyrek', value: '11955.00', change: '-0.41%', isUp: false, isVisible: true, liveSymbol: 'CEYREK' },
    { id: 3, name: 'Tam Altın', value: '47675.00', change: '+0.41%', isUp: true, isVisible: true, liveSymbol: 'TAM' },
    { id: 4, name: 'USD/TRY', value: '43.73', change: '+0.10%', isUp: true, isVisible: true, liveSymbol: 'USD' },
    { id: 5, name: 'EUR/TRY', value: '51.83', change: '-0.15%', isUp: false, isVisible: true, liveSymbol: 'EUR' },
];

/** Oturum nesnesinde şifre hash'inin bile tarayıcı belleğinde/localStorage'da saklanmasını engeller. */
function stripSensitiveMemberFields(member: Member): Member {
    return { ...member, password: '' };
}

function areSettingsEqual(a: Settings, b: Settings): boolean {
    return (
        a.shopName === b.shopName &&
        a.scrollingText === b.scrollingText &&
        a.infoPanelText === b.infoPanelText &&
        a.isApiMode === b.isApiMode &&
        a.margin === b.margin &&
        a.displayFontSize === b.displayFontSize &&
        (a.priceFontSize ?? DEFAULT_PRICE_FONT_SIZE) === (b.priceFontSize ?? DEFAULT_PRICE_FONT_SIZE) &&
        (a.rightPanelWidth ?? DEFAULT_RIGHT_PANEL_WIDTH) === (b.rightPanelWidth ?? DEFAULT_RIGHT_PANEL_WIDTH) &&
        (a.productColWidth ?? DEFAULT_PRODUCT_COL_WIDTH) === (b.productColWidth ?? DEFAULT_PRODUCT_COL_WIDTH) &&
        (a.bottomBarScale ?? DEFAULT_BOTTOM_BAR_SCALE) === (b.bottomBarScale ?? DEFAULT_BOTTOM_BAR_SCALE) &&
        (a.bottomBarFontSize ?? DEFAULT_BOTTOM_BAR_FONT_SIZE) === (b.bottomBarFontSize ?? DEFAULT_BOTTOM_BAR_FONT_SIZE) &&
        (a.qrUrl || '') === (b.qrUrl || '') &&
        JSON.stringify(a.chartItems ?? null) === JSON.stringify(b.chartItems ?? null)
    );
}

function areRateListsEqual(a: Rate[], b: Rate[]): boolean {
    if (a === b) return true;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        const x = a[i];
        const y = b[i];
        if (
            x.id !== y.id ||
            x.name !== y.name ||
            x.buy !== y.buy ||
            x.sell !== y.sell ||
            (x.change ?? '') !== (y.change ?? '') ||
            x.type !== y.type ||
            (x.isVisible !== false) !== (y.isVisible !== false) ||
            Boolean(x.isStale) !== Boolean(y.isStale) ||
            (x.liveSymbol ?? null) !== (y.liveSymbol ?? null) ||
            Boolean(x.isManual) !== Boolean(y.isManual) ||
            (x.marginType ?? null) !== (y.marginType ?? null) ||
            (x.marginBuy ?? null) !== (y.marginBuy ?? null) ||
            (x.marginSell ?? null) !== (y.marginSell ?? null)
        ) {
            return false;
        }
    }
    return true;
}

function areTickerListsEqual(a: TickerItem[], b: TickerItem[]): boolean {
    if (a === b) return true;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        const x = a[i];
        const y = b[i];
        if (
            x.id !== y.id ||
            x.name !== y.name ||
            x.value !== y.value ||
            (x.isVisible !== false) !== (y.isVisible !== false) ||
            (x.liveSymbol ?? null) !== (y.liveSymbol ?? null)
        ) {
            return false;
        }
    }
    return true;
}

function areLiveMarketListsEqual(a: LiveMarketRate[], b: LiveMarketRate[]): boolean {
    if (a === b) return true;
    if (a.length !== b.length) return false;
    const bySymA = new Map(a.map((q) => [q.symbol, q]));
    for (const y of b) {
        const x = bySymA.get(y.symbol);
        if (!x) return false;
        if (
            x.bid.toFixed(2) !== y.bid.toFixed(2) ||
            x.ask.toFixed(2) !== y.ask.toFixed(2) ||
            (x.change_pct ?? 0).toFixed(2) !== (y.change_pct ?? 0).toFixed(2) ||
            Boolean(x.is_stale) !== Boolean(y.is_stale)
        ) {
            return false;
        }
    }
    return true;
}

function buildDefaultMemberPrefs(member: Member, baseSettings: Settings): MemberShopPreferences {
    // Tüm kullanıcılar için varsayılan QR kodu www.kurmatik.net olarak başlar;
    // yalnızca üyenin kendisi manuel özel QR kaydettiyse (qrCustomized=true) devralınır
    let legacyScrolling = baseSettings.scrollingText;
    let defaultQr = DEFAULT_QR_URL;
    try {
        const legacyRaw = localStorage.getItem(`userPanelSettings_${member.name}`);
        if (legacyRaw) {
            const parsed = JSON.parse(legacyRaw);
            if (parsed.scrollingText) legacyScrolling = parsed.scrollingText;
            if (parsed.qrCustomized === true && parsed.qrUrl) {
                defaultQr = normalizeQrUrl(parsed.qrUrl, true);
            }
        }
    } catch { /* ignore */ }

    return {
        shopName: member.shopName || `${member.name.toUpperCase()} SARRAFİYE`,
        scrollingText: legacyScrolling,
        qrUrl: defaultQr,
        displayFontSize: clampDisplayFontSize(baseSettings.displayFontSize || 100),
        priceFontSize: clampPriceFontSize(baseSettings.priceFontSize ?? DEFAULT_PRICE_FONT_SIZE),
        marginType: 'percent',
        marginBuy: 0,
        marginSell: 0,
        rateOverrides: {},
    };
}

function isInteractiveAdminOrMemberRoute(): boolean {
    if (typeof window === 'undefined') return false;
    const h = window.location.hash || '';
    return h.startsWith('#/admin') || h.startsWith('#/panel');
}

export const ExchangeProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const [rates, setRates] = useState<Rate[]>(defaultRates);
    const [tickerItems, setTickerItems] = useState<TickerItem[]>(defaultTickerItems);
    const [members, setMembers] = useState<Member[]>([]);
    const [settings, setSettings] = useState<Settings>(defaultSettings);
    const [memberPreferences, setMemberPreferences] = useState<MemberShopPreferences | null>(null);
    const [historyLogs, setHistoryLogs] = useState<HistoryLog[]>([]);
    const [liveMarketRates, setLiveMarketRates] = useState<LiveMarketRate[]>([]);
    const [sessions, setSessions] = useState<UserSession[]>([]);
    const [activities, setActivities] = useState<Activity[]>([]);
    const [currentUser, setCurrentUser] = useState<Member | null>(null);
    const [lastUpdated, setLastUpdated] = useState<Date>(() => new Date(getSyncedNowMs()));
    const [isOffline, setIsOffline] = useState(!navigator.onLine);
    const [fetchFailed, setFetchFailed] = useState(false);
    const [isAuthChecking, setIsAuthChecking] = useState(true);
    const [hasHydratedRealRates, setHasHydratedRealRates] = useState(false);
    const [hasHydratedTickerItems, setHasHydratedTickerItems] = useState(false);
    const [showcaseChartHistory, setShowcaseChartHistory] = useState<HistoryLog[]>([]);
    const settingsRef = useRef<Settings>(defaultSettings);
    const lastChartHistorySigRef = useRef<string>('');
    const ratesRef = useRef<Rate[]>(defaultRates);
    const tickerItemsRef = useRef<TickerItem[]>(defaultTickerItems);
    const liveMarketRatesRef = useRef<LiveMarketRate[]>([]);
    const lastLiveQuoteSyncMsRef = useRef<number>(0);
    const currentUserIdRef = useRef<string | null>(null);
    const activeChannelRef = useRef<RealtimeChannel | null>(null);
    const accessTokenRef = useRef<string | null>(null);
    const failedAuthRef = useRef<{ count: number; lockedUntil: number }>({ count: 0, lockedUntil: 0 });
    const sessionEpochRef = useRef(0);
    const lockUpdateSeqRef = useRef(0);
    const lastOnlineReconnectAtRef = useRef(0);

    const forceDropDeletedCurrentSession = useCallback(() => {
        sessionEpochRef.current += 1;
        currentUserIdRef.current = null;
        supabase.auth?.signOut?.({ scope: 'local' }).catch(() => {});
        accessTokenRef.current = null;
        setCurrentUser(null);
        setMemberPreferences(null);
        localStorage.removeItem('currentUser');
        localStorage.removeItem('currentSessionId');
        localStorage.removeItem('kurmatik_session_persistent');
        sessionStorage.removeItem('kurmatik_tab_alive');
    }, []);

    // Tüm rotalarda (/, /admin, /panel) çevrimiçi kalp atışını sürdür; üye silinmişse (23503) oturumu anında düşür
    usePresence(currentUser, forceDropDeletedCurrentSession);

    useEffect(() => {
        currentUserIdRef.current = currentUser?.id ?? null;
    }, [currentUser]);

    useEffect(() => {
        if (typeof supabase.auth?.onAuthStateChange === 'function') {
            const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
                accessTokenRef.current = session?.access_token ?? null;
            });
            return () => {
                sub?.subscription?.unsubscribe();
            };
        }
    }, []);

    useEffect(() => {
        settingsRef.current = settings;
    }, [settings]);

    useEffect(() => {
        ratesRef.current = rates;
    }, [rates]);

    useEffect(() => {
        tickerItemsRef.current = tickerItems;
    }, [tickerItems]);

    useEffect(() => {
        liveMarketRatesRef.current = liveMarketRates;
    }, [liveMarketRates]);

    const prevLiveRatesRef = useRef<{ has: string; ons: string; hasChange: string; onsChange: string }>({
        has: '—',
        ons: '—',
        hasChange: '0.00',
        onsChange: '0.00',
    });

    const liveRates = useMemo(() => {
        const pick = (symbol: string) => liveMarketRates.find(l => l.symbol === symbol);
        const has = pick('HAS');
        const ons = pick('ONS');
        const fmt = (n: unknown) => {
            const num = typeof n === 'number' ? n : Number(n);
            return n === null || n === undefined || n === '' || !Number.isFinite(num) ? '—' : num.toFixed(2);
        };
        const pct = (n: unknown) => {
            const num = typeof n === 'number' ? n : Number(n);
            return n === null || n === undefined || n === '' || !Number.isFinite(num) ? '0.00' : num.toFixed(2);
        };
        const next = {
            has: fmt(has?.ask),
            ons: fmt(ons?.ask),
            hasChange: pct(has?.change_pct),
            onsChange: pct(ons?.change_pct),
        };
        const prev = prevLiveRatesRef.current;
        if (
            prev.has === next.has &&
            prev.ons === next.ons &&
            prev.hasChange === next.hasChange &&
            prev.onsChange === next.onsChange
        ) {
            return prev;
        }
        prevLiveRatesRef.current = next;
        return next;
    }, [liveMarketRates]);

    // Piyasa Kapalı / Çevrimdışı tespiti (manuel modda yanıltıcı bayat uyarısı vermez)
    const isStaleOrOffline = useMemo(() => {
        if (isOffline || fetchFailed) return true;
        if (!settings.isApiMode) return false;
        const tracked = rates.filter(r => Boolean(r.liveSymbol) && !r.isManual);
        if (tracked.length > 0 && tracked.every(r => r.isStale)) return true;
        return false;
    }, [isOffline, fetchFailed, settings.isApiMode, rates]);

    // Kiracı (Multi-Tenant) İzolasyonu:
    // Üye rolündeki kuyumcu giriş yaptığında YALNIZCA kendi ekranı etkilenir (boş metin/QR temizlemesi merkez veriyi sızdırmaz).
    const prevDisplaySettingsRef = useRef<Settings>({
        ...defaultSettings,
        qrUrl: normalizeQrUrl(defaultSettings.qrUrl, true),
    });

    const displaySettings = useMemo<Settings>(() => {
        let next: Settings;
        if (!currentUser) {
            next = {
                ...settings,
                qrUrl: normalizeQrUrl(settings.qrUrl, true),
            };
        } else if (currentUser.role === 'Admin' || currentUser.role === 'Yönetici') {
            // Admin, Yönetici ve Üye tamamen bağımsızdır: mağaza adı ve tüm büyüklük ayarları (ürün adı, fiyat, alt bant) kullanıcıya özeldir
            const ownShopName = (memberPreferences?.shopName || currentUser.shopName || settings.shopName).trim() || settings.shopName;
            next = {
                ...settings,
                shopName: ownShopName,
                displayFontSize: clampDisplayFontSize(memberPreferences?.displayFontSize ?? settings.displayFontSize ?? 100),
                priceFontSize: clampPriceFontSize(memberPreferences?.priceFontSize ?? settings.priceFontSize ?? DEFAULT_PRICE_FONT_SIZE),
                bottomBarScale: clampBottomBarScale(memberPreferences?.bottomBarScale ?? settings.bottomBarScale ?? DEFAULT_BOTTOM_BAR_SCALE),
                bottomBarFontSize: clampBottomBarFontSize(memberPreferences?.bottomBarFontSize ?? settings.bottomBarFontSize ?? DEFAULT_BOTTOM_BAR_FONT_SIZE),
                qrUrl: normalizeQrUrl(settings.qrUrl, true),
            };
        } else {
            const prefs = memberPreferences ?? buildDefaultMemberPrefs(currentUser, settings);
            next = {
                ...settings,
                shopName: prefs.shopName || currentUser.shopName || settings.shopName,
                scrollingText: prefs.scrollingText ?? settings.scrollingText,
                qrUrl: normalizeQrUrl(prefs.qrUrl, true),
                displayFontSize: prefs.displayFontSize || settings.displayFontSize,
                priceFontSize: clampPriceFontSize(prefs.priceFontSize ?? settings.priceFontSize ?? DEFAULT_PRICE_FONT_SIZE),
                bottomBarScale: clampBottomBarScale(prefs.bottomBarScale ?? settings.bottomBarScale ?? DEFAULT_BOTTOM_BAR_SCALE),
                bottomBarFontSize: clampBottomBarFontSize(prefs.bottomBarFontSize ?? settings.bottomBarFontSize ?? DEFAULT_BOTTOM_BAR_FONT_SIZE),
            };
        }
        if (areSettingsEqual(prevDisplaySettingsRef.current, next)) {
            return prevDisplaySettingsRef.current;
        }
        prevDisplaySettingsRef.current = next;
        return next;
    }, [currentUser, settings, memberPreferences]);

    const prevStableDisplayRatesRef = useRef<Rate[]>(defaultRates);

    const displayRates = useMemo<Rate[]>(() => {
        // Sunucudan bozuk veri gelse bile vitrinde NaN / <=0 / alış > satış gösterilmesini kesin engelle,
        // ancak Admin panelindeki ham 'rates' dizisini koru ki geçici hatalı satır kayıtta kalıcı silinmesin (BUG-06).
        const baseValid = rates.filter((r) => validateRateRow(r).valid);
        const isolated = (!currentUser || currentUser.role === 'Admin' || currentUser.role === 'Yönetici')
            ? baseValid
            : applyMemberIsolationToRates(baseValid, memberPreferences).filter((r) => validateRateRow(r).valid);

        // Yalnızca HAS ALTIN ve ONS satırları (açıkça isimlendirilmiş veya kilitsiz API modunda) %0 marj ile anlık yansır
        const nextDisplay = applyZeroMarginHasOnsOverlay(isolated, liveMarketRates, settings.isApiMode)
            .filter((r) => validateRateRow(r).valid);

        // Fiyat değişikliği yoksa aynı referansı koru — ana tablo ve grafik gereksiz yenilenmesin!
        if (areRateListsEqual(prevStableDisplayRatesRef.current, nextDisplay)) {
            return prevStableDisplayRatesRef.current;
        }
        prevStableDisplayRatesRef.current = nextDisplay;
        return nextDisplay;
    }, [currentUser, rates, memberPreferences, liveMarketRates, settings.isApiMode]);

    // Android TV Yerel Vitrin Kalkanını (NativeShowcaseShieldView) YALNIZCA önbellek veya sunucudan
    // doğrulanmış gerçek kurlar yüklendikten sonra güncel tut; soğuk açılıştaki kod içi varsayılan
    // (defaultRates = 3076.00 / defaultTickerItems) yer tutucu verilerin kuyumcunun gerçek kayıtlı
    // kurlarını ezmesini engeller ve sunucu saat farkı (clockOffsetMs) senkronlandığında anında iletir!
    useEffect(() => {
        if (!hasHydratedRealRates) return;
        const effectiveTickers = hasHydratedTickerItems ? tickerItems : undefined;
        const pushNativeSnapshot = () => {
            syncShowcaseSnapshotToNativeShield(displayRates, displaySettings, liveRates, effectiveTickers);
        };
        pushNativeSnapshot();
        const unsubscribeClock = subscribeClockSync(pushNativeSnapshot);
        return () => {
            unsubscribeClock();
        };
    }, [hasHydratedRealRates, hasHydratedTickerItems, displayRates, displaySettings, liveRates, tickerItems]);

    // İlk açılışta veritabanındaki eski manuel batch kimliğini sessizce kaydet ki sayfa yenilemede eski kur için zil çalmasın
    const initialRatesSeededRef = useRef(false);

    useEffect(() => {
        initAudioUnlockListeners();
    }, []);
    // Offline status listeners
    useEffect(() => {
        const handleOnline = () => setIsOffline(false);
        const handleOffline = () => setIsOffline(true);
        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);
        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
        };
    }, []);

    // Load isolated preferences for EVERY logged-in user (Admin, Yönetici, Üye — Supabase member_settings + Offline Cache)
    const loadPreferencesForMember = useCallback(async (member: Member) => {
        const epoch = sessionEpochRef.current;
        const cached = await offlineCache.loadMemberPrefs(member.id);
        if (sessionEpochRef.current !== epoch || (currentUserIdRef.current && currentUserIdRef.current !== member.id)) return;
        const sanitizedCached = cached
            ? {
                ...cached,
                displayFontSize: clampDisplayFontSize(cached.displayFontSize || 100),
                priceFontSize: clampPriceFontSize(
                    cached.priceFontSize
                    ?? cached.rateOverrides?.__meta_price_font_v1__?.customBuy
                    ?? DEFAULT_PRICE_FONT_SIZE
                ),
                bottomBarScale: cached.bottomBarScale !== undefined
                    ? clampBottomBarScale(cached.bottomBarScale)
                    : (cached.rateOverrides?.__meta_bottom_bar_scale_v1__?.customBuy !== undefined
                        ? clampBottomBarScale(cached.rateOverrides.__meta_bottom_bar_scale_v1__.customBuy)
                        : undefined),
                bottomBarFontSize: cached.bottomBarFontSize !== undefined
                    ? clampBottomBarFontSize(cached.bottomBarFontSize)
                    : (cached.rateOverrides?.__meta_bottom_bar_font_v1__?.customBuy !== undefined
                        ? clampBottomBarFontSize(cached.rateOverrides.__meta_bottom_bar_font_v1__.customBuy)
                        : undefined),
                qrUrl: cached.rateOverrides?.__meta_qr_v1__?.isVisible === true
                    ? normalizeQrUrl(cached.qrUrl, true)
                    : DEFAULT_QR_URL,
            }
            : null;
        // Özel üye kaydı yoksa null bırak ki displaySettings canlı merkez duyuru/punto güncellemelerini ve varsayılan www.kurmatik.net QR linkini yansıtsın
        setMemberPreferences(sanitizedCached);

        try {
            const { data, error } = await supabase
                .from('member_settings')
                .select('*')
                .eq('member_id', member.id)
                .maybeSingle();

            if (!error && sessionEpochRef.current === epoch && (!currentUserIdRef.current || currentUserIdRef.current === member.id)) {
                if (data) {
                    const fallback = sanitizedCached ?? buildDefaultMemberPrefs(member, settingsRef.current);
                    const rawOverrides = (data.rate_overrides && typeof data.rate_overrides === 'object')
                        ? (data.rate_overrides as MemberShopPreferences['rateOverrides'])
                        : {};
                    const hasMemberCustomQr = rawOverrides.__meta_qr_v1__?.isVisible === true;
                    const rawMemberPriceFont = rawOverrides.__meta_price_font_v1__?.customBuy;
                    const rawMemberBottomScale = rawOverrides.__meta_bottom_bar_scale_v1__?.customBuy;
                    const rawMemberBottomFont = rawOverrides.__meta_bottom_bar_font_v1__?.customBuy;
                    const remotePrefs: MemberShopPreferences = {
                        shopName: data.shop_name || member.shopName || fallback.shopName,
                        scrollingText: data.scrolling_text ?? fallback.scrollingText,
                        qrUrl: hasMemberCustomQr ? normalizeQrUrl(data.qr_url, true) : DEFAULT_QR_URL,
                        displayFontSize: clampDisplayFontSize(data.display_font_size || fallback.displayFontSize || 100),
                        priceFontSize: rawMemberPriceFont !== undefined
                            ? clampPriceFontSize(rawMemberPriceFont)
                            : clampPriceFontSize(fallback.priceFontSize ?? DEFAULT_PRICE_FONT_SIZE),
                        bottomBarScale: rawMemberBottomScale !== undefined
                            ? clampBottomBarScale(rawMemberBottomScale)
                            : fallback.bottomBarScale,
                        bottomBarFontSize: rawMemberBottomFont !== undefined
                            ? clampBottomBarFontSize(rawMemberBottomFont)
                            : fallback.bottomBarFontSize,
                        marginType: data.margin_type === 'amount' ? 'amount' : 'percent',
                        marginBuy: Number(data.margin_buy) || 0,
                        marginSell: Number(data.margin_sell) || 0,
                        rateOverrides: rawOverrides,
                    };
                    setMemberPreferences(remotePrefs);
                    await offlineCache.saveMemberPrefs(member.id, remotePrefs);
                } else if (!sanitizedCached) {
                    setMemberPreferences(null);
                }
            }
        } catch {
            // Çevrimdışı veya tablo henüz yoksa yerel önbellekle kesintisiz devam et
        }
    }, []);

    // Load currentUser from localStorage on mount and verify session against DB
    useEffect(() => {
        const checkSession = async () => {
            const savedUserStr = localStorage.getItem('currentUser');
            const sessionId = localStorage.getItem('currentSessionId');
            const isPersistent = localStorage.getItem('kurmatik_session_persistent') === 'true';
            const tabAlive = sessionStorage.getItem('kurmatik_tab_alive') === '1';

            if (savedUserStr) {
                try {
                    let savedUser = stripSensitiveMemberFields(JSON.parse(savedUserStr) as Member);

                    // "Beni Hatırla" seçilmemişse ve tarayıcı/uygulama tamamen kapatılıp yeniden açılmışsa oturumu sonlandır
                    if (!isPersistent && !tabAlive) {
                        await onMemberLogout(savedUser, sessionId).catch(() => {});
                        await supabase.auth?.signOut?.({ scope: 'local' }).catch(() => {});
                        accessTokenRef.current = null;
                        localStorage.removeItem('currentUser');
                        localStorage.removeItem('currentSessionId');
                        localStorage.removeItem('kurmatik_session_persistent');
                        setCurrentUser(null);
                        setIsAuthChecking(false);
                        return;
                    }

                    // F5 / sayfa yenilemesinde RLS sorgularından önce Supabase Auth JWT oturumunun yüklenmesini bekle
                    let hasVerifiedJwt = Boolean(accessTokenRef.current);
                    let authNetworkFailed = false;
                    if (typeof supabase.auth?.getSession === 'function') {
                        const sessionRes = await supabase.auth.getSession().catch((err: unknown) => {
                            authNetworkFailed = true;
                            return { data: null, error: err };
                        });
                        const authSession = sessionRes?.data;
                        const authErr = (sessionRes as { error?: unknown })?.error;
                        if (authErr) {
                            const errMsg = String((authErr as { message?: string })?.message ?? authErr);
                            if (/fetch|network|timeout|abort|load failed|5\d\d|connection/i.test(errMsg)) {
                                authNetworkFailed = true;
                            }
                        }
                        if (authSession?.session?.access_token) {
                            accessTokenRef.current = authSession.session.access_token;
                            hasVerifiedJwt = true;
                        }
                    }

                    // SEC-07: Çevrimiçiyken DevTools üzerinden localStorage'a sahte currentUser (ör. role: 'Admin')
                    // yazılmasına karşı gerçek Supabase JWT oturumu yoksa yerel sahte kaydı anında reddet!
                    // Geçici WAN/modem kesintisi veya zaman aşımında "Beni Hatırla" oturumu silinmez.
                    if (!hasVerifiedJwt && navigator.onLine && !authNetworkFailed) {
                        await supabase.auth?.signOut?.({ scope: 'local' }).catch(() => {});
                        accessTokenRef.current = null;
                        localStorage.removeItem('currentUser');
                        localStorage.removeItem('currentSessionId');
                        localStorage.removeItem('kurmatik_session_persistent');
                        sessionStorage.removeItem('kurmatik_tab_alive');
                        setCurrentUser(null);
                        setIsAuthChecking(false);
                        return;
                    }

                    // Çevrimiçiyken üyenin güncel durumunu, rolünü ve ekran kilidini doğrula (Pasif yapılmışsa veya silinmişse anında düşür)
                    try {
                        const lockSeqBefore = lockUpdateSeqRef.current;
                        let usedFallbackWithoutLockCol = false;
                        let liveMemberRes = await supabase
                            .from('members')
                            .select('id, name, username, role, status, shop_name, email, screen_locked')
                            .eq('id', savedUser.id)
                            .maybeSingle();
                        if (liveMemberRes.error && /screen_locked/i.test(liveMemberRes.error.message || '')) {
                            usedFallbackWithoutLockCol = true;
                            liveMemberRes = await supabase
                                .from('members')
                                .select('id, name, username, role, status, shop_name, email')
                                .eq('id', savedUser.id)
                                .maybeSingle() as typeof liveMemberRes;
                        }
                        const liveMember = liveMemberRes.data as Record<string, unknown> | null;
                        const memberErr = liveMemberRes.error;

                        if (!memberErr && liveMember) {
                            if (liveMember.status === 'Pasif') {
                                await onMemberLogout(savedUser, sessionId).catch(() => {});
                                await supabase.auth?.signOut?.({ scope: 'local' }).catch(() => {});
                                accessTokenRef.current = null;
                                localStorage.removeItem('currentUser');
                                localStorage.removeItem('currentSessionId');
                                localStorage.removeItem('kurmatik_session_persistent');
                                sessionStorage.removeItem('kurmatik_tab_alive');
                                setCurrentUser(null);
                                setIsAuthChecking(false);
                                return;
                            }
                            const resolvedScreenLocked = lockUpdateSeqRef.current !== lockSeqBefore
                                ? savedUser.screenLocked === true
                                : (usedFallbackWithoutLockCol
                                    ? savedUser.screenLocked === true
                                    : liveMember.screen_locked === true);
                            savedUser = stripSensitiveMemberFields({
                                ...savedUser,
                                name: String(liveMember.name ?? savedUser.name),
                                username: String(liveMember.username ?? savedUser.username),
                                role: (liveMember.role as UserRole) ?? savedUser.role,
                                status: 'Aktif',
                                screenLocked: resolvedScreenLocked,
                                shopName: (liveMember.shop_name as string | undefined) ?? savedUser.shopName,
                                email: (liveMember.email as string | undefined) ?? savedUser.email,
                            });
                            localStorage.setItem('currentUser', JSON.stringify(savedUser));
                        } else if (!memberErr && !liveMember && Boolean(accessTokenRef.current) && navigator.onLine) {
                            // Üye veritabanından silinmişse yerel hayalet oturumu anında sonlandır
                            await supabase.auth?.signOut?.({ scope: 'local' }).catch(() => {});
                            accessTokenRef.current = null;
                            localStorage.removeItem('currentUser');
                            localStorage.removeItem('currentSessionId');
                            localStorage.removeItem('kurmatik_session_persistent');
                            sessionStorage.removeItem('kurmatik_tab_alive');
                            setCurrentUser(null);
                            setIsAuthChecking(false);
                            return;
                        }
                    } catch {
                        // Ağ veya RLS kısıtında doğrulanmış JWT oturumuyla devam et
                    }

                    const isUuid = sessionId ? /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId) : false;

                    if (sessionId && isUuid) {
                        const { data, error } = await supabase
                            .from('user_sessions')
                            .select('is_active')
                            .eq('id', sessionId)
                            .maybeSingle();

                        if (!error && data) {
                            if (data.is_active) {
                                sessionStorage.setItem('kurmatik_tab_alive', '1');
                                setCurrentUser(savedUser);
                                await loadPreferencesForMember(savedUser);
                            } else if (isPersistent) {
                                // TV / PC Kiosk gece kapatılıp açıldığında veya APK güncellendiğinde eski oturum satırı
                                // is_active=false işaretlenmiş olabilir; üye hâlâ Aktif ve JWT geçerli olduğu için yeni oturum satırı aç!
                                sessionStorage.setItem('kurmatik_tab_alive', '1');
                                setCurrentUser(savedUser);
                                await loadPreferencesForMember(savedUser);
                                onMemberLogin(savedUser).then(s => {
                                    if (s?.id) localStorage.setItem('currentSessionId', s.id);
                                }).catch(() => {});
                            } else {
                                await supabase.auth?.signOut?.({ scope: 'local' }).catch(() => {});
                                accessTokenRef.current = null;
                                localStorage.removeItem('currentUser');
                                localStorage.removeItem('currentSessionId');
                                localStorage.removeItem('kurmatik_session_persistent');
                                sessionStorage.removeItem('kurmatik_tab_alive');
                                setCurrentUser(null);
                            }
                        } else if (error) {
                            console.warn('Oturum doğrulama sırasında ağ sorunu, yerel oturum korunuyor:', error);
                            sessionStorage.setItem('kurmatik_tab_alive', '1');
                            setCurrentUser(savedUser);
                            await loadPreferencesForMember(savedUser);
                        } else if (isPersistent || tabAlive) {
                            sessionStorage.setItem('kurmatik_tab_alive', '1');
                            setCurrentUser(savedUser);
                            await loadPreferencesForMember(savedUser);
                            onMemberLogin(savedUser).then(s => {
                                if (s?.id) localStorage.setItem('currentSessionId', s.id);
                            }).catch(() => {});
                        } else {
                            localStorage.removeItem('currentUser');
                            localStorage.removeItem('currentSessionId');
                            sessionStorage.removeItem('kurmatik_tab_alive');
                            setCurrentUser(null);
                        }
                    } else if (isPersistent || tabAlive) {
                        sessionStorage.setItem('kurmatik_tab_alive', '1');
                        setCurrentUser(savedUser);
                        await loadPreferencesForMember(savedUser);
                        onMemberLogin(savedUser).then(s => {
                            if (s?.id) localStorage.setItem('currentSessionId', s.id);
                        }).catch(() => {});
                    } else {
                        localStorage.removeItem('currentUser');
                        localStorage.removeItem('currentSessionId');
                        sessionStorage.removeItem('kurmatik_tab_alive');
                        setCurrentUser(null);
                    }
                } catch (error) {
                    console.error('Error parsing or verifying session:', error);
                    localStorage.removeItem('currentUser');
                    localStorage.removeItem('currentSessionId');
                    sessionStorage.removeItem('kurmatik_tab_alive');
                    setCurrentUser(null);
                }
            }
            setIsAuthChecking(false);
        };

        checkSession();
    }, [loadPreferencesForMember]);

    // ─── Veri Yükleme & Çevrimdışı Önbellek Yazımı ──────────────────────────
    const fetchSettings = useCallback(async () => {
        const { data, error } = await supabase.from('settings').select('*').limit(1).maybeSingle();
        if (error) {
            console.error('Error fetching settings:', error);
            setFetchFailed((prev) => (prev ? prev : true));
            return;
        }
        setFetchFailed((prev) => (prev ? false : prev));
        if (data) {
            const meta = parseInfoPanelMetadata(data.info_panel_text);
            const loaded: Settings = {
                shopName: data.shop_name,
                scrollingText: data.scrolling_text,
                infoPanelText: data.info_panel_text,
                chartItems: meta.chartItems,
                rightPanelWidth: meta.rightPanelWidth,
                productColWidth: meta.productColWidth,
                bottomBarScale: meta.bottomBarScale,
                bottomBarFontSize: meta.bottomBarFontSize,
                isApiMode: Boolean(data.is_api_mode),
                margin: Number(data.margin) || 0,
                displayFontSize: clampDisplayFontSize(data.display_font_size || 100),
                priceFontSize: meta.priceFontSize,
                qrUrl: meta.qrCustomized ? normalizeQrUrl(data.qr_url, true) : DEFAULT_QR_URL,
            };
            const didSettingsChange = !areSettingsEqual(settingsRef.current, loaded);
            if (didSettingsChange) {
                settingsRef.current = loaded;
                setSettings(loaded);
                await offlineCache.saveCore('settings', loaded);
            }
        }
    }, []);

    const fetchRates = useCallback(async () => {
        const { data, error } = await supabase.from('rates').select('*').order('order_index');
        if (error) {
            console.error('Error fetching rates:', error);
            setFetchFailed((prev) => (prev ? prev : true));
            return;
        }
        setFetchFailed((prev) => (prev ? false : prev));
        if (data && data.length > 0) {
            // Admin tarafından kur güncellendiğinde source alanında gelen "manuel:<batchId>" imzasını yakala
            let detectedManualBatchId: string | null = null;
            for (const row of data as Array<Record<string, unknown>>) {
                const src = typeof row.source === 'string' ? row.source : '';
                if (src.startsWith('manuel:') && src.length > 7) {
                    detectedManualBatchId = src.slice('manuel:'.length).trim();
                    break;
                }
            }

            if (!initialRatesSeededRef.current) {
                initialRatesSeededRef.current = true;
                if (detectedManualBatchId) {
                    markBatchChimeSeenSilently(detectedManualBatchId);
                }
            } else if (detectedManualBatchId && claimNewBatchNotification(detectedManualBatchId)) {
                if (currentUserIdRef.current || IS_TEST_ENV) {
                    playPriceUpdateChime();
                }
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('kurmatik:price-chime', {
                        detail: { batchId: detectedManualBatchId },
                    }));
                }
            }

            const mapped: Rate[] = (data as Record<string, unknown>[])
                .filter((r) => r && typeof r.name === 'string' && r.name.trim().length > 0)
                .map((r: Record<string, unknown>) => ({
                    id: r.id as number | undefined,
                    name: String(r.name ?? ''),
                    buy: String(r.buy ?? '0'),
                    sell: isEmptySellValue(r.sell as string | number | null | undefined) ? '' : String(r.sell),
                    type: (r.type === 'currency' ? 'currency' : 'gold') as 'gold' | 'currency',
                    change: r.change ? String(r.change) : '0.00',
                    isVisible: r.is_visible !== false,
                    isStale: r.is_stale === true,
                    liveSymbol: (r.live_symbol as string | null) ?? null,
                    isManual: r.is_manual === true,
                    marginType: (r.margin_type as 'percent' | 'amount' | null) ?? null,
                    marginBuy: r.margin_buy !== null && r.margin_buy !== undefined ? Number(r.margin_buy) : null,
                    marginSell: r.margin_sell !== null && r.margin_sell !== undefined ? Number(r.margin_sell) : null,
                }));

            if (mapped.length > 0) {
                const nowIso = new Date(getSyncedNowMs()).toISOString();
                // Canlı API otomasyonu (isApiMode) kurları güncellediğinde YALNIZCA yönetim/üye paneli açıkken Geçmiş Listeleme ekranına anlık canlı akış yansıt
                // (7/24 vitrin #/ ekranında ilgisiz ürünler için bellek ve InfoCarousel re-render'ı üretmez!)
                const prevList = ratesRef.current;
                if (initialRatesSeededRef.current && prevList.length > 0 && !detectedManualBatchId && isInteractiveAdminOrMemberRoute()) {
                    const liveDiffLogs: HistoryLog[] = [];
                    const autoBatchId = `live-${nowIso.slice(0, 19)}`;
                    for (const nextR of mapped) {
                        const prevR = prevList.find((p) => (nextR.id !== undefined && p.id === nextR.id) || p.name === nextR.name);
                        if (prevR && (prevR.buy !== nextR.buy || prevR.sell !== nextR.sell)) {
                            const grp = nextR.type === 'gold' && nextR.name.toLocaleLowerCase('tr-TR').includes('gümüş')
                                ? 'gumus'
                                : (nextR.type === 'gold' ? 'altin' : 'doviz');
                            liveDiffLogs.push({
                                id: `${autoBatchId}-${nextR.id ?? nextR.name}`,
                                item_name: nextR.name,
                                item_type: nextR.type,
                                old_buy: prevR.buy || '',
                                old_sell: prevR.sell || '',
                                new_buy: nextR.buy || '',
                                new_sell: nextR.sell || '',
                                user_name: 'Canlı Piyasa',
                                user_role: 'sistem',
                                item_group: grp,
                                source: 'api_otomatik',
                                batch_id: autoBatchId,
                                created_at: nowIso,
                            });
                        }
                    }
                    if (liveDiffLogs.length > 0) {
                        setHistoryLogs((prev) => {
                            const existingIds = new Set(prev.map((h) => h.id));
                            const fresh = liveDiffLogs.filter((l) => !existingIds.has(l.id));
                            return fresh.length > 0 ? [...fresh, ...prev].slice(0, 500) : prev;
                        });
                    }
                }

                setHasHydratedRealRates(true);
                const didRatesChange = !areRateListsEqual(ratesRef.current, mapped);
                if (didRatesChange) {
                    ratesRef.current = mapped;
                    setRates(mapped);
                    setLastUpdated(new Date(nowIso));
                    const validForCache = mapped.filter((r) => validateRateRow(r).valid);
                    if (validForCache.length > 0) {
                        await offlineCache.saveCore('rates', validForCache);
                        await offlineCache.saveCore('lastSyncedAt', nowIso);
                    }
                }
            }
        }
    }, []);

    const fetchTickerItems = useCallback(async () => {
        const { data, error } = await supabase.from('ticker_items').select('*').order('order_index');
        if (error) {
            console.error('Error fetching ticker items:', error);
            return;
        }
        if (Array.isArray(data)) {
            const validRows = (data as Record<string, unknown>[]).filter(
                (t) => t && typeof t.name === 'string' && t.name.trim().length > 0
            );
            // Veritabanı bilerek boşaltılmışsa ([]) veya geçerli satırlar varsa uygula (varsayılan hayalet satırların F5'te geri gelmesini önler)
            if (data.length === 0 || validRows.length > 0) {
                const mapped: TickerItem[] = validRows.map((t) => ({
                    id: t.id as number | undefined,
                    name: String(t.name ?? ''),
                    value: String(t.value ?? '0'),
                    change: String(t.change ?? '0.00%'),
                    isUp: Boolean(t.is_up),
                    isVisible: t.is_visible !== false,
                    liveSymbol: (t.live_symbol as string | null) ?? null,
                }));
                setHasHydratedTickerItems(true);
                const didTickerChange = !areTickerListsEqual(tickerItemsRef.current, mapped);
                if (didTickerChange) {
                    tickerItemsRef.current = mapped;
                    setTickerItems(mapped);
                    await offlineCache.saveCore('tickerItems', mapped);
                }
            }
        }
    }, []);

    const mapLiveRateRow = useCallback((r: Record<string, unknown>): LiveMarketRate | null => {
        const symbol = String(r.symbol ?? '');
        const bid = Number(r.bid);
        const ask = Number(r.ask);
        if (!symbol || !Number.isFinite(bid) || !Number.isFinite(ask)) return null;
        return {
            symbol,
            bid,
            ask,
            change_pct: r.change_pct !== null && r.change_pct !== undefined ? Number(r.change_pct) : null,
            category: (r.category as string | null) ?? null,
            source: String(r.source ?? ''),
            is_stale: Boolean(r.is_stale),
            fetched_at: String(r.fetched_at ?? ''),
            updated_at: String(r.updated_at ?? ''),
        };
    }, []);

    const lastLiveCacheSaveRef = useRef<number>(0);

    const fetchLiveMarketRates = useCallback(async () => {
        const allowAllSymbols = IS_TEST_ENV || isInteractiveAdminOrMemberRoute();
        let fastQuotes: LiveMarketRate[] = [];

        // 1. Birincil Kaynak: Kapalıçarşı HAS ALTIN & ONS %0 Marjlı Canlı Akış Uç Noktası (+ Milisaniye Sunucu Saati Senkronu)
        if (!IS_TEST_ENV && typeof fetch === 'function') {
            const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const timeoutId = controller ? setTimeout(() => controller.abort(), 4000) : null;
            try {
                const reqStartMs = Date.now();
                const res = await fetch(LIVE_QUOTES_API_URL, {
                    method: 'GET',
                    cache: 'no-store',
                    ...(controller ? { signal: controller.signal } : {}),
                });
                const reqEndMs = Date.now();
                const reqMidpointMs = (reqStartMs + reqEndMs) / 2;
                let syncedClockFromPayload = false;
                if (res.ok) {
                    const payload = (await res.json()) as {
                        ok?: boolean;
                        serverEpochMs?: number;
                        updatedAt?: string;
                        quotes?: Record<string, unknown>[];
                    };
                    if (typeof payload?.serverEpochMs === 'number' && Number.isFinite(payload.serverEpochMs)) {
                        recordServerEpochSample(payload.serverEpochMs, reqMidpointMs);
                        syncedClockFromPayload = true;
                    } else if (typeof payload?.updatedAt === 'string') {
                        const parsedUpdated = Date.parse(payload.updatedAt);
                        if (Number.isFinite(parsedUpdated)) {
                            recordServerEpochSample(parsedUpdated, reqMidpointMs);
                            syncedClockFromPayload = true;
                        }
                    }
                    if (!syncedClockFromPayload) {
                        const hdrDate = res.headers?.get?.('Date') || res.headers?.get?.('date');
                        if (hdrDate) {
                            const parsedHdr = Date.parse(hdrDate);
                            if (Number.isFinite(parsedHdr)) {
                                recordServerEpochSample(parsedHdr, reqMidpointMs);
                                syncedClockFromPayload = true;
                            }
                        }
                    }
                    if (payload?.ok && Array.isArray(payload.quotes)) {
                        fastQuotes = payload.quotes
                            .map(mapLiveRateRow)
                            .filter((r): r is LiveMarketRate => r !== null && (allowAllSymbols || r.symbol === 'HAS' || r.symbol === 'ONS'));
                        if (fastQuotes.length > 0 && !allowAllSymbols) {
                            lastLiveQuoteSyncMsRef.current = Date.now();
                            const didLiveChange = !areLiveMarketListsEqual(liveMarketRatesRef.current, fastQuotes);
                            if (didLiveChange) {
                                liveMarketRatesRef.current = fastQuotes;
                                setLiveMarketRates(fastQuotes);
                                lastLiveCacheSaveRef.current = Date.now();
                                await offlineCache.saveCore('liveMarketRates', fastQuotes);
                            }
                            return;
                        }
                    }
                } else {
                    const hdrDate = res.headers?.get?.('Date') || res.headers?.get?.('date');
                    if (hdrDate) {
                        const parsedHdr = Date.parse(hdrDate);
                        if (Number.isFinite(parsedHdr)) {
                            recordServerEpochSample(parsedHdr, reqMidpointMs);
                        }
                    }
                }
            } catch {
                // Ağ gecikmesinde sessizce veritabanı yedeğine düş
            } finally {
                if (timeoutId) clearTimeout(timeoutId);
            }
        }

        // 2. Yedek Kaynak (veya #/admin & #/panel tam sembol tablosu): live_rates tablosu
        const { data, error } = await supabase.from('live_rates').select('*');
        if (error) {
            if (fastQuotes.length > 0) {
                lastLiveQuoteSyncMsRef.current = Date.now();
                if (!areLiveMarketListsEqual(liveMarketRatesRef.current, fastQuotes)) {
                    liveMarketRatesRef.current = fastQuotes;
                    setLiveMarketRates(fastQuotes);
                    if (Date.now() - lastLiveCacheSaveRef.current >= 30_000) {
                        lastLiveCacheSaveRef.current = Date.now();
                        await offlineCache.saveCore('liveMarketRates', fastQuotes);
                    }
                }
                return;
            }
            if (error.code !== '42P01') console.error('Error fetching live rates:', error);
            return;
        }
        if (data) {
            const dbQuotes: LiveMarketRate[] = (data as Record<string, unknown>[])
                .map(mapLiveRateRow)
                .filter((r): r is LiveMarketRate => r !== null && (allowAllSymbols || r.symbol === 'HAS' || r.symbol === 'ONS'));
            const mergedMap = new Map<string, LiveMarketRate>(dbQuotes.map((q) => [q.symbol, q]));
            for (const fq of fastQuotes) {
                mergedMap.set(fq.symbol, fq);
            }
            const typed = Array.from(mergedMap.values());
            lastLiveQuoteSyncMsRef.current = Date.now();
            const didLiveChange = !areLiveMarketListsEqual(liveMarketRatesRef.current, typed);
            if (didLiveChange) {
                liveMarketRatesRef.current = typed;
                setLiveMarketRates(typed);
                if (Date.now() - lastLiveCacheSaveRef.current >= 30_000) {
                    lastLiveCacheSaveRef.current = Date.now();
                    await offlineCache.saveCore('liveMarketRates', typed);
                }
            }
        }
    }, [mapLiveRateRow]);

    const fetchMembers = useCallback(async () => {
        let res = await supabase
            .from('members')
            .select('id, name, username, role, status, shop_name, email, created_at, screen_locked');
        if (res.error && /screen_locked/i.test(res.error.message || '')) {
            res = await supabase
                .from('members')
                .select('id, name, username, role, status, shop_name, email, created_at') as typeof res;
        }
        const { data, error } = res;
        if (error) {
            console.error('Error fetching members:', error);
            return;
        }
        if (data) {
            setMembers(
                data.map((m: Record<string, unknown>) =>
                    stripSensitiveMemberFields({
                        ...(m as unknown as Member),
                        shopName: (m.shop_name as string | undefined) ?? undefined,
                        screenLocked: m.screen_locked === true,
                    })
                )
            );
        }
    }, []);

    const fetchHistoryLogs = useCallback(async () => {
        const { data, error } = await supabase
            .from('history_logs')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(500);
        if (error) {
            console.error('Error fetching history:', error);
            return;
        }
        if (data) {
            setHistoryLogs((prev) => {
                const dbRows = data as HistoryLog[];
                const dbIds = new Set(dbRows.map((r) => r.id));
                const liveOnly = prev.filter((p) => p.source === 'api_otomatik' && String(p.id).startsWith('live-') && !dbIds.has(p.id));
                const merged = [...liveOnly, ...dbRows]
                    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
                    .slice(0, 500);
                if (
                    merged.length === prev.length &&
                    merged.every((m, idx) => m.id === prev[idx]?.id)
                ) {
                    return prev;
                }
                return merged;
            });
        }
    }, []);

    const fetchSessions = useCallback(async () => {
        const { data, error } = await supabase
            .from('user_sessions')
            .select('*, members(name, role)')
            .order('login_time', { ascending: false })
            .limit(50);
        if (error) {
            console.error('Error fetching sessions:', error);
            return;
        }
        if (data) setSessions((data as UserSession[]).slice(0, 50));
    }, []);

    const fetchActivities = useCallback(async () => {
        const { data, error } = await supabase
            .from('activities')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(100);
        if (error) {
            console.error('Error fetching activities:', error);
            return;
        }
        if (data) setActivities((data as Activity[]).slice(0, 100));
    }, []);

    // Ağ kesintisinde (modem açık ama internet yokken navigator.onLine=true kaldığında)
    // asılı kalan isteklerin 12 saat boyunca bellekte yığılmasını (OOM) kesin olarak engeller.
    // İstek yığılmasını (OOM) önlerken uçuş sırasında gelen Realtime bildirimlerini
    // düşürmemek için kuyruk birleştirme (trailing coalescing) + 15 sn zaman aşımı koruması
    const inFlightTablesRef = useRef<Set<string>>(new Set());
    const pendingTablesRef = useRef<Set<string>>(new Set());

    const runDeduped = useCallback(async (key: string, fn: () => Promise<void>) => {
        if (inFlightTablesRef.current.has(key)) {
            pendingTablesRef.current.add(key);
            return;
        }
        inFlightTablesRef.current.add(key);
        try {
            do {
                pendingTablesRef.current.delete(key);
                let timerId: ReturnType<typeof setTimeout> | null = null;
                try {
                    await Promise.race([
                        fn(),
                        new Promise<void>((resolve) => {
                            timerId = setTimeout(resolve, 15_000);
                        }),
                    ]);
                } finally {
                    if (timerId) clearTimeout(timerId);
                }
            } while (pendingTablesRef.current.has(key));
        } finally {
            inFlightTablesRef.current.delete(key);
        }
    }, []);

    const refreshCore = useCallback(async (table?: CoreTable) => {
        const jobs: Promise<void>[] = [];
        if (!table || table === 'settings') jobs.push(runDeduped('settings', fetchSettings));
        if (!table || table === 'rates') jobs.push(runDeduped('rates', fetchRates));
        if (!table || table === 'ticker_items') jobs.push(runDeduped('ticker_items', fetchTickerItems));
        if (!table || table === 'live_rates') jobs.push(runDeduped('live_rates', fetchLiveMarketRates));
        await Promise.all(jobs);
    }, [runDeduped, fetchSettings, fetchRates, fetchTickerItems, fetchLiveMarketRates]);

    const refreshTables = useCallback(async (tables: LazyTable[]) => {
        // STRESS-13: Hızlı sekme geçişlerinde (20x tıklama) aynı tabloya mükerrer paralel sorgu yığılmasını önle
        const jobs = tables.map((t) => {
            switch (t) {
                case 'members': return runDeduped('members', fetchMembers);
                case 'history_logs': return runDeduped('history_logs', fetchHistoryLogs);
                case 'user_sessions': return runDeduped('user_sessions', fetchSessions);
                case 'activities': return runDeduped('activities', fetchActivities);
            }
        });
        if (!IS_TEST_ENV && isInteractiveAdminOrMemberRoute() && liveMarketRatesRef.current.length <= 2) {
            jobs.push(runDeduped('live_rates', fetchLiveMarketRates));
        }
        await Promise.all(jobs);
    }, [runDeduped, fetchMembers, fetchHistoryLogs, fetchSessions, fetchActivities, fetchLiveMarketRates]);

    const refreshAllData = useCallback(async () => {
        await Promise.all([
            refreshCore(),
            refreshTables(['members', 'history_logs', 'user_sessions', 'activities'])
        ]);
    }, [refreshCore, refreshTables]);

    useEffect(() => {
        const realtimeOk = { current: false };
        let pollTicks = 0;
        let reconnecting = false;
        let unmounted = false;
        const pendingLivePatches = new Map<string, LiveMarketRate>();
        let livePatchTimer: ReturnType<typeof setTimeout> | null = null;
        const pendingHistoryInserts: HistoryLog[] = [];
        let historyFlushTimer: ReturnType<typeof setTimeout> | null = null;
        const tableDebounceTimers = new Map<CoreTable, ReturnType<typeof setTimeout>>();

        const init = async () => {
            // 1. Önce yerel çok katmanlı önbellekten (Electron Store / IndexedDB / LocalStorage) anında yükle!
            //    İnternet kesik başlasa bile son geçerli kurlar ekranda olur, beyaz ekran veya sahte fiyat çıkmaz.
            try {
                const cached = await offlineCache.loadSnapshot();
                if (unmounted) return;
                if (cached.rates && cached.rates.length > 0) {
                    const validCachedRates = cached.rates.filter((r) => validateRateRow(r).valid);
                    if (validCachedRates.length > 0) {
                        setHasHydratedRealRates(true);
                        if (!areRateListsEqual(ratesRef.current, validCachedRates)) {
                            ratesRef.current = validCachedRates;
                            setRates(validCachedRates);
                        }
                    }
                }
                if (cached.tickerItems !== undefined) {
                    setHasHydratedTickerItems(true);
                    if (!areTickerListsEqual(tickerItemsRef.current, cached.tickerItems)) {
                        tickerItemsRef.current = cached.tickerItems;
                        setTickerItems(cached.tickerItems);
                    }
                }
                if (cached.settings) {
                    const cachedMeta = parseInfoPanelMetadata(cached.settings.infoPanelText);
                    const hydratedSettings: Settings = {
                        ...cached.settings,
                        qrUrl: cachedMeta.qrCustomized
                            ? normalizeQrUrl(cached.settings.qrUrl, true)
                            : DEFAULT_QR_URL,
                    };
                    if (!areSettingsEqual(settingsRef.current, hydratedSettings)) {
                        settingsRef.current = hydratedSettings;
                        setSettings(hydratedSettings);
                    }
                }
                if (cached.liveMarketRates && cached.liveMarketRates.length > 0) {
                    if (!areLiveMarketListsEqual(liveMarketRatesRef.current, cached.liveMarketRates)) {
                        liveMarketRatesRef.current = cached.liveMarketRates;
                        setLiveMarketRates(cached.liveMarketRates);
                    }
                }
                if (cached.lastSyncedAt && !Number.isNaN(Date.parse(cached.lastSyncedAt))) {
                    const parsedLastMs = Date.parse(cached.lastSyncedAt);
                    setLastUpdated((prev) => (prev.getTime() === parsedLastMs ? prev : new Date(parsedLastMs)));
                }
            } catch (e) {
                console.error('Error loading offline cache:', e);
            }

            if (unmounted) return;
            // 2. Ağdan güncel veriyi çek
            await refreshCore();
        };

        init();

        const flushHistoryInserts = () => {
            historyFlushTimer = null;
            if (unmounted || pendingHistoryInserts.length === 0) return;
            const batch = pendingHistoryInserts.splice(0, pendingHistoryInserts.length);
            const maxRows = isInteractiveAdminOrMemberRoute() ? 500 : 120;
            setHistoryLogs((prev) => {
                const existingIds = new Set(prev.map((h) => h.id));
                const fresh = batch.filter((item) => !existingIds.has(item.id));
                if (fresh.length === 0) return prev;
                return [...fresh, ...prev]
                    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
                    .slice(0, maxRows);
            });
        };

        const scheduleDebouncedCoreRefresh = (table: CoreTable, delayMs = 250) => {
            const prev = tableDebounceTimers.get(table);
            if (prev) clearTimeout(prev);
            tableDebounceTimers.set(
                table,
                setTimeout(() => {
                    tableDebounceTimers.delete(table);
                    if (!unmounted) refreshCore(table);
                }, delayMs)
            );
        };

        const flushLivePatches = () => {
            livePatchTimer = null;
            if (unmounted || pendingLivePatches.size === 0) return;
            const patches = new Map(pendingLivePatches);
            pendingLivePatches.clear();
            setLiveMarketRates((prev) => {
                const merged = new Map<string, LiveMarketRate>(prev.map((item) => [item.symbol, item]));
                for (const [sym, row] of patches.entries()) {
                    merged.set(sym, row);
                }
                const nextList = Array.from(merged.values());
                if (areLiveMarketListsEqual(prev, nextList)) {
                    return prev;
                }
                liveMarketRatesRef.current = nextList;
                const nowMs = Date.now();
                if (nowMs - lastLiveCacheSaveRef.current >= 30_000) {
                    lastLiveCacheSaveRef.current = nowMs;
                    offlineCache.saveCore('liveMarketRates', nextList).catch(() => {});
                }
                return nextList;
            });
        };

        // Tüm istemcilerin aynı 'exchange-core' konusunu dinlemesini sağla (STRESS-07: live_rates bellek içi birleştirme + 350ms debounce)
        let syncSelfInFlight = false;
        const syncAuthoritativeSelfState = async () => {
            const uid = currentUserIdRef.current;
            if (!uid || syncSelfInFlight || unmounted || !navigator.onLine) return;
            syncSelfInFlight = true;
            try {
                let res = await supabase
                    .from('members')
                    .select('id, status, screen_locked')
                    .eq('id', uid)
                    .maybeSingle();
                let missingLockCol = false;
                if (res.error && /screen_locked/i.test(res.error.message || '')) {
                    missingLockCol = true;
                    res = await supabase
                        .from('members')
                        .select('id, status')
                        .eq('id', uid)
                        .maybeSingle() as typeof res;
                }
                if (unmounted || currentUserIdRef.current !== uid || res.error) return;
                const row = res.data as { id?: string; status?: string; screen_locked?: boolean } | null;
                if (!row) {
                    forceDropDeletedCurrentSession();
                    return;
                }
                if (row.status === 'Pasif') {
                    forceDropDeletedCurrentSession();
                    return;
                }
                if (!missingLockCol && typeof row.screen_locked === 'boolean') {
                    const nextLocked = row.screen_locked;
                    lockUpdateSeqRef.current += 1;
                    setMembers((prev) => prev.map((m) => (m.id === uid ? { ...m, screenLocked: nextLocked } : m)));
                    setCurrentUser((prev) => {
                        if (!prev || prev.id !== uid || Boolean(prev.screenLocked) === nextLocked) return prev;
                        const updated = stripSensitiveMemberFields({ ...prev, screenLocked: nextLocked });
                        try { localStorage.setItem('currentUser', JSON.stringify(updated)); } catch { /* ignore */ }
                        return updated;
                    });
                }
            } catch {
                // Ağ geçici kesintisinde mevcut yetkili durumu koru
            } finally {
                syncSelfInFlight = false;
            }
        };

        const createCoreChannel = () => {
            // Önceki kanal ağ zaman aşımı nedeniyle RealtimeClient.channels veya Phoenix.Socket.channels
            // dizisinde joinedOnce=true olarak asılı kaldıysa eksiksiz tahliye et ("tried to join multiple times" çökmesini sıfırlar!)
            forceEvictTopicChannels(supabase, 'exchange-core');

            const ch = supabase.channel('exchange-core')
                .on('postgres_changes', { event: '*', schema: 'public', table: 'settings' }, () => scheduleDebouncedCoreRefresh('settings', 150))
                .on('postgres_changes', { event: '*', schema: 'public', table: 'rates' }, () => scheduleDebouncedCoreRefresh('rates', 250))
                .on('postgres_changes', { event: '*', schema: 'public', table: 'ticker_items' }, () => scheduleDebouncedCoreRefresh('ticker_items', 250))
                .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'history_logs' }, (payload) => {
                    const rawNew = (payload as unknown as { new?: HistoryLog })?.new;
                    if (rawNew && rawNew.id && rawNew.item_name) {
                        pendingHistoryInserts.push(rawNew);
                        if (!historyFlushTimer) {
                            historyFlushTimer = setTimeout(flushHistoryInserts, 250);
                        }
                    } else {
                        runDeduped('history_logs', fetchHistoryLogs);
                    }
                })
                .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'history_logs' }, () => {
                    runDeduped('history_logs', fetchHistoryLogs);
                })
                .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'members' }, (payload) => {
                    const rawNew = (payload as unknown as { new?: { id?: string; screen_locked?: boolean; status?: string } })?.new;
                    if (!rawNew || !rawNew.id) return;
                    const targetId = String(rawNew.id);
                    if (typeof rawNew.screen_locked === 'boolean') {
                        const nextLocked = rawNew.screen_locked;
                        lockUpdateSeqRef.current += 1;
                        setMembers((prev) => prev.map((m) => (m.id === targetId ? { ...m, screenLocked: nextLocked } : m)));
                        if (currentUserIdRef.current && targetId === currentUserIdRef.current) {
                            setCurrentUser((prev) => {
                                if (!prev || Boolean(prev.screenLocked) === nextLocked) return prev;
                                const updated = stripSensitiveMemberFields({ ...prev, screenLocked: nextLocked });
                                try { localStorage.setItem('currentUser', JSON.stringify(updated)); } catch { /* ignore */ }
                                return updated;
                            });
                        }
                    }
                    if (rawNew.status === 'Pasif' && currentUserIdRef.current && targetId === currentUserIdRef.current) {
                        forceDropDeletedCurrentSession();
                    }
                })
                .on('postgres_changes', { event: '*', schema: 'public', table: 'live_rates' }, (payload) => {
                    const isPanelOrAdmin = isInteractiveAdminOrMemberRoute();
                    // Vitrinde (#/) HAS/ONS verisi kendi VDS'imizden dakikada bir yenilenir;
                    // Yönetim (#/admin) ve Üye (#/panel) ekranları açıkken Piyasa Canlı / Fiyat Alarmları anlık çalışır!
                    const elapsedSinceSync = Date.now() - lastLiveQuoteSyncMsRef.current;
                    if (!IS_TEST_ENV && !isPanelOrAdmin && liveMarketRatesRef.current.length > 0 && elapsedSinceSync < 55_000) {
                        return;
                    }
                    const eventType = (payload as { eventType?: string })?.eventType;
                    const rawNew = (payload as { new?: Record<string, unknown> })?.new;
                    if ((eventType === 'INSERT' || eventType === 'UPDATE') && rawNew) {
                        const parsed = mapLiveRateRow(rawNew);
                        if (parsed) {
                            if (!IS_TEST_ENV && !isPanelOrAdmin && parsed.symbol !== 'HAS' && parsed.symbol !== 'ONS') {
                                return;
                            }
                            lastLiveQuoteSyncMsRef.current = Date.now();
                            pendingLivePatches.set(parsed.symbol, parsed);
                            if (!livePatchTimer) {
                                livePatchTimer = setTimeout(flushLivePatches, 350);
                            }
                            return;
                        }
                    }
                    scheduleDebouncedCoreRefresh('live_rates', 350);
                })
                .on('broadcast', { event: 'data-update' }, (msg) => {
                    const payload = (msg as {
                        payload?: {
                            type?: string;
                            deletedIds?: string[];
                            memberId?: string;
                            locked?: boolean;
                            manualAdminUpdate?: boolean;
                            chimeId?: string;
                            updatedBy?: string;
                        };
                    })?.payload;
                    if (payload?.type === 'screen-lock' && typeof payload.memberId === 'string') {
                        // Yetkisiz istemci broadcast spoofing ve sıra dışı olayları engelle:
                        // yalnızca DB'deki yetkili satırı yeniden doğrula!
                        if (currentUserIdRef.current && payload.memberId === currentUserIdRef.current) {
                            void syncAuthoritativeSelfState();
                        } else if (isInteractiveAdminOrMemberRoute()) {
                            refreshTables(['members']);
                        }
                        return;
                    }
                    if (payload?.type === 'members-deleted' && Array.isArray(payload.deletedIds)) {
                        if (currentUserIdRef.current && payload.deletedIds.includes(currentUserIdRef.current)) {
                            void syncAuthoritativeSelfState();
                            return;
                        }
                        refreshTables(['members', 'user_sessions', 'activities']);
                        return;
                    }
                    if (payload?.type === 'rates' && payload?.manualAdminUpdate) {
                        const incomingChimeId = typeof payload.chimeId === 'string' ? payload.chimeId : undefined;
                        if (claimNewBatchNotification(incomingChimeId)) {
                            if (currentUserIdRef.current || IS_TEST_ENV) {
                                playPriceUpdateChime();
                            }
                            if (typeof window !== 'undefined') {
                                window.dispatchEvent(new CustomEvent('kurmatik:price-chime', {
                                    detail: {
                                        batchId: incomingChimeId,
                                        updatedBy: payload.updatedBy,
                                    },
                                }));
                            }
                        }
                    }
                    if (payload?.type === 'settings') {
                        refreshCore('settings');
                    } else if (payload?.type === 'rates') {
                        refreshCore('rates');
                    } else if (payload?.type === 'ticker') {
                        refreshCore('ticker_items');
                    } else {
                        Promise.all([
                            refreshCore('settings'),
                            refreshCore('rates'),
                            refreshCore('ticker_items'),
                        ]).catch(() => {});
                    }
                    if (payload?.type === 'rates' || payload?.type === 'ticker') {
                        const hash = typeof window !== 'undefined' ? window.location.hash : '';
                        if (hash.startsWith('#/admin') || hash.startsWith('#/panel')) {
                            runDeduped('history_logs', fetchHistoryLogs);
                        }
                    }
                })
                .subscribe((status) => {
                    const wasReconnecting = reconnectAttempt > 0;
                    realtimeOk.current = status === 'SUBSCRIBED';
                    if (status === 'SUBSCRIBED') {
                        pollTicks = 0;
                        reconnectAttempt = 0;
                        if (wasReconnecting) {
                            recordBlackboxEvent('REALTIME_RECOVERED', 'Supabase WebSocket kanali yeniden baglandi');
                        }
                    } else {
                        console.warn('Supabase realtime durumu:', status);
                        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
                            recordBlackboxEvent('REALTIME_DROP', `Supabase WebSocket durumu: ${status}`);
                        }
                    }
                });
            activeChannelRef.current = ch;
            return ch;
        };

        let reconnectAttempt = 0;
        let nextReconnectAfterMs = 0;
        const RECONNECT_BACKOFF_STEPS_MS = [15_000, 30_000, 60_000, 120_000, 300_000];

        const reconnectCoreChannel = async () => {
            if (reconnecting || unmounted) return;
            reconnecting = true;
            try {
                const chToClose = activeChannelRef.current;
                activeChannelRef.current = null;
                await safeDisposeRealtimeChannel(supabase, chToClose, 'exchange-core');
                if (!unmounted) {
                    const stepDelay = RECONNECT_BACKOFF_STEPS_MS[Math.min(reconnectAttempt, RECONNECT_BACKOFF_STEPS_MS.length - 1)];
                    const jitter = Math.floor(Math.random() * 3000);
                    reconnectAttempt += 1;
                    nextReconnectAfterMs = Date.now() + stepDelay + jitter;
                    try {
                        createCoreChannel();
                    } catch (err) {
                        recordBlackboxEvent('REALTIME_CREATE_ERR', err);
                    }
                }
            } finally {
                reconnecting = false;
            }
        };

        try {
            createCoreChannel();
        } catch (err) {
            recordBlackboxEvent('REALTIME_CREATE_ERR', err);
        }

        // 7/24 TV Stabilizasyonu:
        // - Ana tablo/ayarlar emniyet doğrulaması saat başında (3.600.000 ms); Admin değişikliği Realtime ile anında düşer.
        // - Alt bant HAS & ONS kotası kendi VDS belleğimizden (/api/live-quotes) dakikada 1 kez (60.000 ms) yenilenir
        //   (Supabase kotasına 0 etki; RateTable/Header/Clock izole olduğu için 0 ek render!).
        const HOURLY_SYNC_MS = 3_600_000;
        const LIVE_QUOTES_TV_SYNC_MS = 60_000;
        let hourlyAlignTimer: ReturnType<typeof setTimeout> | null = null;

        const scheduleNextHourlyCheck = () => {
            if (unmounted || IS_TEST_ENV) return;
            const now = Date.now();
            const msUntilTopOfHour = Math.max(15_000, HOURLY_SYNC_MS - (now % HOURLY_SYNC_MS) + 1500);
            hourlyAlignTimer = setTimeout(() => {
                hourlyAlignTimer = null;
                if (unmounted) return;
                if (navigator.onLine) {
                    refreshCore();
                }
                scheduleNextHourlyCheck();
            }, msUntilTopOfHour);
        };
        scheduleNextHourlyCheck();

        const liveQuotesMinuteInterval = IS_TEST_ENV
            ? null
            : setInterval(() => {
                if (!navigator.onLine || unmounted || isInteractiveAdminOrMemberRoute()) return;
                refreshCore('live_rates').catch(() => {});
            }, LIVE_QUOTES_TV_SYNC_MS);

        // Yalnızca WebSocket (Realtime) bağlantısı kopukken devreye giren yedek toparlanma döngüsü;
        // Realtime bağlıyken (realtimeOk.current === true) vitrinde SIFIR ağ isteği ve SIFIR state güncellemesi yapar!
        const offlineWatchdogInterval = setInterval(() => {
            if (!navigator.onLine || unmounted) return;
            // Yönetim (#/admin) veya Üye (#/panel) ekranı açıkken Piyasa Canlı / Fiyat Alarmları taze kalsın
            if (isInteractiveAdminOrMemberRoute()) {
                refreshCore('live_rates').catch(() => {});
            }
            if (realtimeOk.current) return;
            pollTicks++;
            if (pollTicks % 4 === 0) {
                Promise.all([
                    refreshCore('settings'),
                    refreshCore('rates'),
                    refreshCore('ticker_items'),
                ]).catch(() => {});
                if (currentUserIdRef.current) {
                    void syncAuthoritativeSelfState();
                }
            }
            if (Date.now() >= nextReconnectAfterMs) {
                void reconnectCoreChannel().catch(() => {});
            }
        }, 15_000);

        const handleHashRouteSync = () => {
            if (!unmounted && navigator.onLine && isInteractiveAdminOrMemberRoute()) {
                refreshCore('live_rates').catch(() => {});
            }
        };
        window.addEventListener('hashchange', handleHashRouteSync);
        window.addEventListener('popstate', handleHashRouteSync);

        const handleNetworkOnline = () => {
            const now = Date.now();
            if (now - lastOnlineReconnectAtRef.current < 3_000) return;
            lastOnlineReconnectAtRef.current = now;
            reconnectAttempt = 0;
            nextReconnectAfterMs = 0;
            refreshCore();
            if (currentUserIdRef.current) {
                void syncAuthoritativeSelfState();
            }
            if (!realtimeOk.current) {
                pollTicks = 0;
                void reconnectCoreChannel().catch(() => {});
            }
        };
        window.addEventListener('online', handleNetworkOnline);

        return () => {
            unmounted = true;
            if (livePatchTimer) {
                clearTimeout(livePatchTimer);
                livePatchTimer = null;
            }
            if (historyFlushTimer) {
                clearTimeout(historyFlushTimer);
                historyFlushTimer = null;
            }
            if (hourlyAlignTimer) {
                clearTimeout(hourlyAlignTimer);
                hourlyAlignTimer = null;
            }
            if (liveQuotesMinuteInterval) {
                clearInterval(liveQuotesMinuteInterval);
            }
            for (const t of tableDebounceTimers.values()) {
                clearTimeout(t);
            }
            tableDebounceTimers.clear();
            if (activeChannelRef.current) {
                const ch = activeChannelRef.current;
                activeChannelRef.current = null;
                void safeDisposeRealtimeChannel(supabase, ch, 'exchange-core');
            }
            clearInterval(offlineWatchdogInterval);
            window.removeEventListener('hashchange', handleHashRouteSync);
            window.removeEventListener('popstate', handleHashRouteSync);
            window.removeEventListener('online', handleNetworkOnline);
        };
    }, [refreshCore, mapLiveRateRow, forceDropDeletedCurrentSession, refreshTables, runDeduped, fetchHistoryLogs, fetchLiveMarketRates]);

    // ─── Merkez Ayarlar (YALNIZCA Admin / Yönetici) ──────────────────────────
    const updateSettings = useCallback(async (newSettings: Settings): Promise<boolean> => {
        if (!currentUser || (currentUser.role !== 'Admin' && currentUser.role !== 'Yönetici')) {
            console.error('Merkez ayarları yalnızca Admin veya Yönetici değiştirebilir.');
            alert('Bu işlem için Admin veya Yönetici yetkisi gereklidir.');
            return false;
        }

        const normalizedQr = normalizeQrUrl(newSettings.qrUrl, true);
        const prevMeta = parseInfoPanelMetadata(settingsRef.current.infoPanelText);
        // Eğer Admin qrUrl alanını değiştirdiyse yeni duruma göre işaretle; başka bir ayar (örn. sadece grafik seçimi) kaydediliyorsa mevcut qrCustomized bayrağını koru
        const qrWasTouched = newSettings.qrUrl !== undefined && normalizeQrUrl(newSettings.qrUrl, true) !== normalizeQrUrl(settingsRef.current.qrUrl, true);
        const nextQrCustomized = qrWasTouched
            ? !isDefaultQrUrl(normalizedQr)
            : (prevMeta.qrCustomized && !isDefaultQrUrl(normalizedQr));

        const encodedInfoPanelText = serializeInfoPanelMetadata(
            newSettings.chartItems,
            newSettings.rightPanelWidth,
            newSettings.productColWidth,
            nextQrCustomized,
            newSettings.infoPanelText,
            newSettings.priceFontSize,
            newSettings.bottomBarScale,
            newSettings.bottomBarFontSize
        );
        const parsedMeta = parseInfoPanelMetadata(encodedInfoPanelText);
        const normalizedSettings: Settings = {
            ...newSettings,
            displayFontSize: clampDisplayFontSize(newSettings.displayFontSize || 100),
            priceFontSize: clampPriceFontSize(newSettings.priceFontSize ?? parsedMeta.priceFontSize),
            qrUrl: normalizedQr,
            infoPanelText: encodedInfoPanelText,
            chartItems: Array.isArray(newSettings.chartItems)
                ? Array.from(new Set(newSettings.chartItems.map((v) => v.trim()).filter(Boolean)))
                : parsedMeta.chartItems,
            rightPanelWidth: clampRightPanelWidth(newSettings.rightPanelWidth ?? parsedMeta.rightPanelWidth),
            productColWidth: clampProductColWidth(newSettings.productColWidth ?? parsedMeta.productColWidth),
            bottomBarScale: clampBottomBarScale(newSettings.bottomBarScale ?? parsedMeta.bottomBarScale),
            bottomBarFontSize: clampBottomBarFontSize(newSettings.bottomBarFontSize ?? parsedMeta.bottomBarFontSize),
        };

        const prevSettings = settingsRef.current;
        setSettings(normalizedSettings);

        try {
            const { data, error } = await supabase.from('settings').upsert({
                id: 1,
                shop_name: normalizedSettings.shopName,
                scrolling_text: normalizedSettings.scrollingText,
                info_panel_text: normalizedSettings.infoPanelText,
                is_api_mode: normalizedSettings.isApiMode,
                margin: normalizedSettings.margin,
                margin_sell: normalizedSettings.margin,
                display_font_size: normalizedSettings.displayFontSize,
                qr_url: normalizedSettings.qrUrl,
            }, { onConflict: 'id' }).select('id');

            if (error || !data || data.length === 0) {
                console.error('Error updating settings:', error ?? '0 rows affected (RLS)');
                setSettings(prevSettings);
                return false;
            }
            await offlineCache.saveCore('settings', normalizedSettings);
            activeChannelRef.current?.send({
                type: 'broadcast',
                event: 'data-update',
                payload: { type: 'settings' },
            });
            return true;
        } catch (error) {
            console.error('Unexpected error updating settings:', error);
            setSettings(prevSettings);
            return false;
        }
    }, [currentUser]);

    // ─── Merkez Fiyatlar (YALNIZCA Admin / Yönetici + Sıfır Hata Matematik Koruması) ───
    const updateRates = useCallback(async (newRates: Rate[], updateSource: 'manuel' | 'toplu' = 'manuel'): Promise<boolean> => {
        if (!currentUser || (currentUser.role !== 'Admin' && currentUser.role !== 'Yönetici')) {
            console.error('Merkez kurları yalnızca Admin veya Yönetici güncelleyebilir!');
            alert('Yetkisiz işlem: Merkez fiyatları yalnızca Admin veya Yönetici güncelleyebilir. Kendi dükkan marjınızı Genel Ayarlar sekmesinden belirleyebilirsiniz.');
            return false;
        }

        const validation = validateRateList(newRates);
        if (!validation.valid) {
            alert('Fiyat Güvenlik Koruması — Kayıt Engellendi:\n\n• ' + validation.errors.join('\n• '));
            return false;
        }
        const safeRates = validation.sanitized.map((r) => ({ ...r, isStale: false }));

        const historyInserts: Record<string, unknown>[] = [];
        const activityInserts: Record<string, unknown>[] = [];
        const batchId = crypto.randomUUID();

        const manualSourceTag = `manuel:${batchId}`;
        // Gönderen yönetici sekmesinde de onay zilini tek sefer çal ve aynı batchId için tekrar çalmasını engelle
        markBatchChimeSeenSilently(batchId);
        playPriceUpdateChime({ force: true });

        safeRates.forEach(newR => {
            const oldR = rates.find(r => r.id === newR.id || (r.name === newR.name && newR.id === undefined));
            if (oldR && (oldR.buy !== newR.buy || oldR.sell !== newR.sell)) {
                historyInserts.push({
                    item_name: newR.name,
                    item_type: newR.type,
                    old_buy: oldR.buy || null,
                    old_sell: oldR.sell || null,
                    new_buy: newR.buy || null,
                    new_sell: newR.sell || null,
                    user_name: currentUser.name,
                    user_role: currentUser.role,
                    item_group: newR.type === 'gold' && newR.name.toLowerCase().includes('gümüş') ? 'gumus' : (newR.type === 'gold' ? 'altin' : 'doviz'),
                    source: updateSource,
                    batch_id: batchId,
                });

                const oldSellText = isEmptySellValue(oldR.sell) ? '—' : oldR.sell;
                const newSellText = isEmptySellValue(newR.sell) ? '—' : newR.sell;
                activityInserts.push({
                    member_id: currentUser.id,
                    user_name: currentUser.name,
                    type: 'fiyat',
                    icon: '✏️',
                    text_content: `<span class="ak-isim">${escapeHtml(currentUser.name)}</span> → <span class="ak-urun">${escapeHtml(newR.name)}</span> güncelledi: Alış ${escapeHtml(oldR.buy)}→${escapeHtml(newR.buy)}, Satış ${escapeHtml(oldSellText)}→${escapeHtml(newSellText)}`,
                });
            }
        });

        try {
            const { data: existingRates } = await supabase.from('rates').select('id');
            const existingIds = (existingRates ?? []).map((r: { id: number }) => r.id);
            const keptIds = safeRates.map(r => r.id).filter((id): id is number => id !== undefined);
            const idsToDelete = existingIds.filter(id => !keptIds.includes(id));

            // PostgREST karma anahtar (id: undefined + id: number) hatasını (23502) önlemek için mevcut ve yeni satırları ayır
            const existingRows: Record<string, unknown>[] = [];
            const newRows: Record<string, unknown>[] = [];

            safeRates.forEach((r, index) => {
                const basePayload = {
                    name: r.name,
                    buy: r.buy,
                    sell: isEmptySellValue(r.sell) ? null : r.sell,
                    type: r.type,
                    order_index: index + 1,
                    is_visible: r.isVisible !== false,
                    is_stale: false,
                    change: r.change || '0.00',
                    live_symbol: r.liveSymbol ?? null,
                    is_manual: r.isManual ?? false,
                    margin_type: r.marginType ?? null,
                    margin_buy: r.marginBuy ?? null,
                    margin_sell: r.marginSell ?? null,
                    source: manualSourceTag,
                };
                if (r.id !== undefined) {
                    existingRows.push({ id: r.id, ...basePayload });
                } else {
                    newRows.push(basePayload);
                }
            });

            if (existingRows.length > 0) {
                const { error } = await supabase.from('rates').upsert(existingRows, { onConflict: 'id' });
                if (error) {
                    console.error('Error updating existing rates:', error);
                    const needsNullPatch = /not-null constraint|Fiyat sayısal olmalıdır|Alış ve satış fiyatları sonlu/i.test(error.message || '');
                    alert(
                        needsNullPatch
                            ? 'Veritabanında boş satış fiyatı izni henüz açılmamış.\nLütfen Supabase SQL Editor üzerinden sql/allow_null_sell_patch.sql dosyasını bir kez çalıştırın.\n\nDetay: ' + error.message
                            : 'Fiyatlar kaydedilirken hata oluştu: ' + error.message
                    );
                    return false;
                }
            }

            if (newRows.length > 0) {
                const { error: insertErr } = await supabase.from('rates').insert(newRows);
                if (insertErr) {
                    console.error('Error inserting new rates:', insertErr);
                    const needsNullPatch = /not-null constraint|Fiyat sayısal olmalıdır|Alış ve satış fiyatları sonlu/i.test(insertErr.message || '');
                    alert(
                        needsNullPatch
                            ? 'Veritabanında boş satış fiyatı izni henüz açılmamış.\nLütfen Supabase SQL Editor üzerinden sql/allow_null_sell_patch.sql dosyasını bir kez çalıştırın.\n\nDetay: ' + insertErr.message
                            : 'Yeni ürün eklenirken hata oluştu: ' + insertErr.message
                    );
                    return false;
                }
            }

            if (idsToDelete.length > 0) {
                const { error: deleteError } = await supabase.from('rates').delete().in('id', idsToDelete);
                if (deleteError) {
                    console.error('Error deleting rates:', deleteError);
                    alert('Silme işlemi sırasında hata oluştu: ' + deleteError.message);
                }
            }

            const nowIso = new Date(getSyncedNowMs()).toISOString();
            ratesRef.current = safeRates;
            setRates(safeRates);
            setHasHydratedRealRates(true);
            setLastUpdated(new Date(nowIso));
            await offlineCache.saveCore('rates', safeRates);
            await offlineCache.saveCore('lastSyncedAt', nowIso);

            if (newRows.length > 0) {
                await fetchRates();
            }

            if (historyInserts.length > 0) {
                const { data: insertedLogs, error: histError } = await supabase
                    .from('history_logs')
                    .insert(historyInserts)
                    .select('*');
                if (histError) {
                    console.error('Error saving history logs:', histError);
                } else if (Array.isArray(insertedLogs) && insertedLogs.length > 0) {
                    setHistoryLogs((prev) => {
                        const newIds = new Set((insertedLogs as HistoryLog[]).map((l) => l.id));
                        return [...(insertedLogs as HistoryLog[]), ...prev.filter((p) => !newIds.has(p.id))].slice(0, 500);
                    });
                } else {
                    await fetchHistoryLogs();
                }
            }
            if (activityInserts.length > 0) {
                const { error: actError } = await supabase.from('activities').insert(activityInserts);
                if (actError) console.error('Error saving activities:', actError);
            }

            activeChannelRef.current?.send({
                type: 'broadcast',
                event: 'data-update',
                payload: {
                    type: 'rates',
                    manualAdminUpdate: true,
                    chimeId: batchId,
                    updatedBy: currentUser.name,
                },
            });
            return true;
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error('Unexpected error updating rates:', err);
            alert('Beklenmedik hata: ' + msg);
            return false;
        }
    }, [rates, currentUser, fetchRates, fetchHistoryLogs]);

    // ─── Merkez Alt Bant (YALNIZCA Admin / Yönetici) ─────────────────────────
    const updateTickerItems = useCallback(async (newItems: TickerItem[]): Promise<boolean> => {
        if (!currentUser || (currentUser.role !== 'Admin' && currentUser.role !== 'Yönetici')) {
            console.error('Alt bant verilerini yalnızca Admin veya Yönetici değiştirebilir.');
            return false;
        }

        const sanitizedItems: TickerItem[] = [];
        for (const item of newItems) {
            if (!item.name || !item.name.trim()) {
                alert('Alt bant ürün adı boş bırakılamaz.');
                return false;
            }
            const check = validateTickerItemValue(item);
            if (!check.valid) {
                alert(check.error || `"${item.name}" alt bant değeri geçersiz (${item.value}).`);
                return false;
            }
            sanitizedItems.push({
                ...item,
                name: item.name.trim(),
                value: check.formattedValue ?? String(item.value).trim(),
            });
        }

        const historyInserts: Record<string, unknown>[] = [];
        sanitizedItems.forEach(newI => {
            const oldI = tickerItems.find(i => i.id === newI.id || (i.name === newI.name && newI.id === undefined));
            if (oldI && oldI.value !== newI.value) {
                historyInserts.push({
                    item_name: newI.name,
                    item_type: 'ticker',
                    old_buy: oldI.value || null,
                    old_sell: null,
                    new_buy: newI.value || null,
                    new_sell: null,
                    user_name: currentUser.name,
                    user_role: currentUser.role,
                    source: 'manuel',
                });
            }
        });

        try {
            if (typeof supabase.auth?.getSession === 'function') {
                await supabase.auth.getSession().catch(() => {});
            }

            const { data: existingItems, error: listErr } = await supabase.from('ticker_items').select('id');
            if (listErr) {
                console.error('Error reading ticker_items:', listErr);
                alert('Alt bant tablosu okunamadı: ' + listErr.message);
                return false;
            }
            const existingIds = (existingItems ?? []).map((t: { id: number }) => t.id);
            const existingIdSet = new Set<number>(existingIds);
            const keptIds = sanitizedItems
                .map(t => t.id)
                .filter((id): id is number => id !== undefined && existingIdSet.has(id));
            const idsToDelete = existingIds.filter(id => !keptIds.includes(id));

            const existingRows: Record<string, unknown>[] = [];
            const newRows: Record<string, unknown>[] = [];

            sanitizedItems.forEach((item, index) => {
                const payload = {
                    name: item.name.trim(),
                    value: String(item.value).trim(),
                    change: String(item.change || '0.00%').trim(),
                    is_up: Boolean(item.isUp),
                    order_index: index + 1,
                    is_visible: item.isVisible !== false,
                    live_symbol: item.liveSymbol ?? null,
                };
                // Yalnızca veritabanında gerçekten var olan ID'leri upsert et; varsayılan (henüz DB'ye yazılmamış) satırları BIGSERIAL sıra bozmadan insert et!
                if (item.id !== undefined && existingIdSet.has(item.id)) {
                    existingRows.push({ id: item.id, ...payload });
                } else {
                    newRows.push(payload);
                }
            });

            if (existingRows.length > 0) {
                const { data: upRows, error } = await supabase
                    .from('ticker_items')
                    .upsert(existingRows, { onConflict: 'id' })
                    .select('id');
                if (error || !upRows || upRows.length === 0) {
                    console.error('Error updating ticker items:', error ?? '0 rows affected (RLS)');
                    alert('Alt bant verileri kaydedilirken yetki/veritabanı hatası oluştu: ' + (error?.message || 'Oturumunuzu yenileyip tekrar deneyin.'));
                    return false;
                }
            }

            if (newRows.length > 0) {
                const { data: insRows, error: insErr } = await supabase
                    .from('ticker_items')
                    .insert(newRows)
                    .select('id');
                if (insErr || !insRows || insRows.length === 0) {
                    console.error('Error inserting ticker items:', insErr ?? '0 rows affected (RLS)');
                    alert('Yeni alt bant verisi eklenirken yetki/veritabanı hatası oluştu: ' + (insErr?.message || 'Oturumunuzu yenileyip tekrar deneyin.'));
                    return false;
                }
            }

            if (idsToDelete.length > 0) {
                const { error: deleteError } = await supabase.from('ticker_items').delete().in('id', idsToDelete);
                if (deleteError) {
                    console.error('Error deleting ticker items:', deleteError);
                    alert('Silme işlemi sırasında hata oluştu: ' + deleteError.message);
                    return false;
                }
            }

            const nowIso = new Date().toISOString();
            setLastUpdated(new Date(nowIso));
            await offlineCache.saveCore('lastSyncedAt', nowIso);
            await fetchTickerItems();

            if (historyInserts.length > 0) {
                const { data: insertedTickerLogs, error: histError } = await supabase
                    .from('history_logs')
                    .insert(historyInserts)
                    .select('*');
                if (histError) {
                    console.error('Error saving history logs:', histError);
                } else if (Array.isArray(insertedTickerLogs) && insertedTickerLogs.length > 0) {
                    setHistoryLogs((prev) => {
                        const newIds = new Set((insertedTickerLogs as HistoryLog[]).map((l) => l.id));
                        return [...(insertedTickerLogs as HistoryLog[]), ...prev.filter((p) => !newIds.has(p.id))].slice(0, 500);
                    });
                } else {
                    await fetchHistoryLogs();
                }
            }
            activeChannelRef.current?.send({
                type: 'broadcast',
                event: 'data-update',
                payload: { type: 'ticker' },
            });
            return true;
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error('Unexpected error updating ticker items:', err);
            alert('Beklenmedik hata: ' + msg);
            return false;
        }
    }, [tickerItems, currentUser, fetchTickerItems, fetchHistoryLogs]);

    // ─── Üye İzole Dükkan Ayarları & Kişisel Marj (Merkez Fiyatlara ASLA Dokunmaz!) ───
    const updateMemberPreferences = useCallback(async (
        updates: Partial<MemberShopPreferences>
    ): Promise<{ ok: boolean; error?: string }> => {
        if (!currentUser) {
            return { ok: false, error: 'Oturum açık değil.' };
        }

        const base = memberPreferences ?? buildDefaultMemberPrefs(currentUser, settingsRef.current);
        const normalizedMemberQr = updates.qrUrl !== undefined
            ? normalizeQrUrl(updates.qrUrl, true)
            : normalizeQrUrl(base.qrUrl, true);
        const isMemberQrCustom = !isDefaultQrUrl(normalizedMemberQr);
        const baseOverrides = updates.rateOverrides !== undefined ? updates.rateOverrides : base.rateOverrides;
        const nextPriceFontSize = clampPriceFontSize(
            updates.priceFontSize
            ?? base.priceFontSize
            ?? baseOverrides.__meta_price_font_v1__?.customBuy
            ?? settingsRef.current.priceFontSize
            ?? DEFAULT_PRICE_FONT_SIZE
        );
        const resolvedBottomBarScale = updates.bottomBarScale !== undefined
            ? clampBottomBarScale(updates.bottomBarScale)
            : (base.bottomBarScale !== undefined
                ? clampBottomBarScale(base.bottomBarScale)
                : (baseOverrides.__meta_bottom_bar_scale_v1__?.customBuy !== undefined
                    ? clampBottomBarScale(baseOverrides.__meta_bottom_bar_scale_v1__.customBuy)
                    : undefined));
        const resolvedBottomBarFontSize = updates.bottomBarFontSize !== undefined
            ? clampBottomBarFontSize(updates.bottomBarFontSize)
            : (base.bottomBarFontSize !== undefined
                ? clampBottomBarFontSize(base.bottomBarFontSize)
                : (baseOverrides.__meta_bottom_bar_font_v1__?.customBuy !== undefined
                    ? clampBottomBarFontSize(baseOverrides.__meta_bottom_bar_font_v1__.customBuy)
                    : undefined));
        const nextOverrides: MemberShopPreferences['rateOverrides'] = {
            ...baseOverrides,
            __meta_qr_v1__: { isVisible: isMemberQrCustom },
            __meta_price_font_v1__: { customBuy: String(nextPriceFontSize) },
            ...(resolvedBottomBarScale !== undefined
                ? { __meta_bottom_bar_scale_v1__: { customBuy: String(resolvedBottomBarScale) } }
                : {}),
            ...(resolvedBottomBarFontSize !== undefined
                ? { __meta_bottom_bar_font_v1__: { customBuy: String(resolvedBottomBarFontSize) } }
                : {}),
        };
        const next: MemberShopPreferences = {
            ...base,
            ...updates,
            displayFontSize: clampDisplayFontSize(updates.displayFontSize ?? base.displayFontSize ?? 100),
            priceFontSize: nextPriceFontSize,
            ...(resolvedBottomBarScale !== undefined ? { bottomBarScale: resolvedBottomBarScale } : {}),
            ...(resolvedBottomBarFontSize !== undefined ? { bottomBarFontSize: resolvedBottomBarFontSize } : {}),
            qrUrl: normalizedMemberQr,
            rateOverrides: nextOverrides,
        };

        // 1. Dükkan genel marjının matematiksel kontrolü
        if (!Number.isFinite(next.marginBuy) || !Number.isFinite(next.marginSell)) {
            return { ok: false, error: 'Marj değerleri sayısal olmalıdır.' };
        }
        if (next.marginType === 'percent' && (next.marginBuy >= 100 || next.marginSell <= -100)) {
            return { ok: false, error: 'Yüzde marj değeri fiyatı sıfır veya negatif yapamaz!' };
        }

        // Merkez kurlar üzerinde simülasyon yaparak hiçbir satırda (satış boş olan 18/14 Ayar dahil) Alış > Satış veya <= 0 oluşmadığını doğrula
        if (next.marginBuy !== 0 || next.marginSell !== 0) {
            for (const r of rates) {
                const b = parseTurkishPrice(r.buy);
                const s = isEmptySellValue(r.sell) ? null : parseTurkishPrice(r.sell);
                if (b !== null && b > 0) {
                    if (s !== null && s > 0) {
                        const sim = calculateMarginedPrice(b, s, next.marginType, next.marginBuy, next.marginSell);
                        if (!sim.valid) {
                            return { ok: false, error: `"${r.name}" ürününde: ${sim.error}` };
                        }
                    } else {
                        const nextBuy = next.marginType === 'percent'
                            ? b * (1 - next.marginBuy / 100)
                            : b - next.marginBuy;
                        if (!Number.isFinite(nextBuy) || nextBuy <= 0) {
                            return { ok: false, error: `"${r.name}" ürününde alış marjı fiyatı sıfır veya negatif yapıyor!` };
                        }
                    }
                }
            }
        }

        // 2. Özel satır fiyatları varsa doğrula (satış boş olan ürünlerde "" korunur, meta anahtarı atlanır)
        for (const [productKey, ov] of Object.entries(next.rateOverrides || {})) {
            if (
                productKey === '__meta_qr_v1__'
                || productKey === '__meta_price_font_v1__'
                || productKey === '__meta_bottom_bar_scale_v1__'
                || productKey === '__meta_bottom_bar_font_v1__'
                || !ov
            ) continue;
            if (ov.customBuy !== undefined || ov.customSell !== undefined) {
                const baseRate = rates.find(r => (r.id !== undefined && String(r.id) === productKey) || r.name === productKey);
                const buyStr = ov.customBuy ?? (baseRate ? baseRate.buy : '0');
                const sellStr = ov.customSell ?? (baseRate ? baseRate.sell : '');
                const check = validateRateRow({ name: baseRate?.name || productKey, buy: buyStr, sell: sellStr });
                if (!check.valid) {
                    return { ok: false, error: check.error };
                }
            }
        }

        const prevPreferences = memberPreferences;
        const prevUser = currentUser;
        const prevMembers = members;
        const userPanelKey = `userPanelSettings_${currentUser.id}`;
        let prevUserPanelRaw: string | null = null;
        try { prevUserPanelRaw = localStorage.getItem(userPanelKey); } catch { /* ignore */ }
        let prevCurrentUserRaw: string | null = null;
        try { prevCurrentUserRaw = localStorage.getItem('currentUser'); } catch { /* ignore */ }

        const rollbackLocalPrefs = async () => {
            setMemberPreferences(prevPreferences);
            setCurrentUser(prevUser);
            setMembers(prevMembers);
            if (prevPreferences) {
                await offlineCache.saveMemberPrefs(prevUser.id, prevPreferences);
            } else {
                try { localStorage.removeItem(`member_prefs_${prevUser.id}`); } catch { /* ignore */ }
            }
            try {
                if (prevUserPanelRaw === null) localStorage.removeItem(userPanelKey);
                else localStorage.setItem(userPanelKey, prevUserPanelRaw);
                if (prevCurrentUserRaw === null) localStorage.removeItem('currentUser');
                else localStorage.setItem('currentUser', prevCurrentUserRaw);
            } catch { /* ignore */ }
        };

        setMemberPreferences(next);
        await offlineCache.saveMemberPrefs(currentUser.id, next);

        // Eski anahtarla uyumluluk (üye ID bazlı izole — ortak kioskta isim çakışmasını önler)
        try {
            localStorage.setItem(userPanelKey, JSON.stringify({
                shopName: next.shopName,
                scrollingText: next.scrollingText,
                qrUrl: next.qrUrl,
                qrCustomized: isMemberQrCustom,
            }));
        } catch { /* ignore */ }

        // Kullanıcının kendi members.shop_name alanını ve member_settings tablosunu güncelle
        try {
            if (next.shopName && next.shopName !== currentUser.shopName) {
                const { data: memberUpdRows, error: memberUpdErr } = await supabase
                    .from('members')
                    .update({ shop_name: next.shopName })
                    .eq('id', currentUser.id)
                    .select('id');
                if (!memberUpdErr && memberUpdRows && memberUpdRows.length > 0) {
                    const updatedUser = stripSensitiveMemberFields({ ...currentUser, shopName: next.shopName });
                    setCurrentUser(updatedUser);
                    setMembers(prev => prev.map(m => m.id === currentUser.id ? { ...m, shopName: next.shopName } : m));
                    localStorage.setItem('currentUser', JSON.stringify(updatedUser));
                }
            }

            const { data: upsertedRows, error } = await supabase
                .from('member_settings')
                .upsert({
                    member_id: currentUser.id,
                    shop_name: next.shopName,
                    scrolling_text: next.scrollingText,
                    qr_url: next.qrUrl,
                    display_font_size: next.displayFontSize,
                    margin_type: next.marginType,
                    margin_buy: next.marginBuy,
                    margin_sell: next.marginSell,
                    rate_overrides: next.rateOverrides,
                    updated_at: new Date().toISOString(),
                }, { onConflict: 'member_id' })
                .select('member_id');

            if (error && error.code !== '42P01') {
                const isNetworkErr = !navigator.onLine || /Failed to fetch|NetworkError|Load failed/i.test(error.message || '');
                if (!isNetworkErr) {
                    console.error('member_settings RLS/yetki reddi:', error);
                    await rollbackLocalPrefs();
                    const errCode = error.code || 'ERR';
                    return {
                        ok: false,
                        error: errCode === '23514'
                            ? `Yazı boyutu veya marj değeri veritabanı sınırının dışında (kod: ${errCode}).`
                            : `Oturum yetkiniz doğrulanamadı (ayarlar sunucuya kaydedilemedi, kod: ${errCode}). Lütfen çıkış yapıp tekrar giriş yapın.`,
                    };
                }
                console.warn('member_settings ağ uyarısı (yerel önbellek aktif):', error.message);
            } else if (!error && navigator.onLine && Array.isArray(upsertedRows) && upsertedRows.length === 0) {
                console.error('member_settings 0 satır etkilendi (Hayalet/Zombi Oturum RLS engeli)');
                await rollbackLocalPrefs();
                return {
                    ok: false,
                    error: 'Oturum yetkiniz sona ermiş veya doğrulanamadı. Lütfen çıkış yapıp tekrar giriş yapın.',
                };
            }
        } catch (e) {
            console.warn('Çevrimdışı dükkan ayarı kaydedildi:', e);
        }

        return { ok: true };
    }, [currentUser, memberPreferences, members, rates]);

    // ─── Üyeler Yönetimi (Zorunlu Bcrypt Hash Koruması + ID Tabanlı Güvenli Upsert; Silme YALNIZCA deleteMembers ile yapılır!) ───
    const updateMembers = useCallback(async (newMembers: Member[]): Promise<boolean> => {
        if (!currentUser || (currentUser.role !== 'Admin' && currentUser.role !== 'Yönetici')) {
            alert('Üye yönetimi için Admin veya Yönetici yetkisi gereklidir.');
            return false;
        }

        try {
            const { data: existingRows, error: existingErr } = await supabase.from('members').select('id');
            if (existingErr) {
                console.error('Error reading existing member IDs:', existingErr);
                alert('Üye listesi doğrulanamadı: ' + existingErr.message);
                return false;
            }
            const existingIds = new Set<string>(
                (existingRows ?? []).map((r: { id: string }) => r.id)
            );

            for (const m of newMembers) {
                if (!m.password && (!m.id || !existingIds.has(m.id))) {
                    alert(`"${m.name || m.username}" üyesi için geçerli bir şifre belirlenmelidir.`);
                    return false;
                }
            }

            const plainPwSyncQueue: Array<{ id: string; plainPassword: string }> = [];
            const rowsToInsert: Array<Record<string, unknown>> = [];
            const rowsToUpdate: Array<{ id: string; payload: Record<string, unknown> }> = [];
            const sanitizedNextMembers: Member[] = [];

            for (const m of newMembers) {
                const memberId = m.id || crypto.randomUUID();
                const isExisting = existingIds.has(memberId);
                let hashedPw: string | undefined;
                if (m.password) {
                    if (!m.password.startsWith('$2')) {
                        plainPwSyncQueue.push({ id: memberId, plainPassword: m.password });
                        hashedPw = await hashPasswordBcrypt(m.password, 10);
                    } else {
                        hashedPw = m.password.replace(/^\$2[by]\$/, '$2a$');
                    }
                }

                const baseCols: Record<string, unknown> = {
                    name: m.name,
                    username: m.username,
                    role: m.role,
                    status: m.status,
                    shop_name: m.shopName ?? null,
                    email: m.email?.trim() ? m.email.trim() : null,
                };

                if (isExisting) {
                    if (hashedPw) {
                        baseCols.password = hashedPw;
                    }
                    rowsToUpdate.push({ id: memberId, payload: baseCols });
                } else {
                    rowsToInsert.push({
                        id: memberId,
                        ...baseCols,
                        password: hashedPw ?? '',
                    });
                }

                sanitizedNextMembers.push(
                    stripSensitiveMemberFields({
                        id: memberId,
                        name: m.name,
                        username: m.username,
                        password: '',
                        role: m.role,
                        status: m.status,
                        shopName: m.shopName ?? undefined,
                        email: m.email?.trim() ? m.email.trim() : undefined,
                    })
                );
            }

            if (rowsToInsert.length > 0) {
                const { error: insErr } = await supabase.from('members').insert(rowsToInsert);
                if (insErr) {
                    console.error('Error inserting members:', insErr);
                    alert('Yeni üyeler kaydedilirken hata oluştu: ' + insErr.message);
                    return false;
                }
            }

            for (const upd of rowsToUpdate) {
                const { error: updErr } = await supabase.from('members').update(upd.payload).eq('id', upd.id);
                if (updErr) {
                    console.error('Error updating member:', updErr);
                    alert('Üye güncellenirken hata oluştu: ' + updErr.message);
                    return false;
                }
            }

            if (typeof supabase.rpc === 'function' && plainPwSyncQueue.length > 0) {
                await Promise.all(
                    plainPwSyncQueue.map((item) =>
                        Promise.resolve(
                            supabase.rpc('sync_auth_user_credentials', {
                                p_member_id: item.id,
                                p_plain_password: item.plainPassword,
                                p_old_email: null,
                            })
                        ).catch(() => {})
                    )
                );
            }

            // O sırada /register üzerinden yeni kayıt olmuş üyeleri ezmemek için sunucudaki güncel listeyi çek
            setMembers(sanitizedNextMembers);
            await fetchMembers().catch(() => {});
            return true;
        } catch (error) {
            console.error('Unexpected error updating members:', error);
            alert('Bir hata oluştu: ' + error);
            return false;
        }
    }, [currentUser, fetchMembers]);

    // ─── Uzaktan Ekran Karartma (Admin -> Yönetici+Üye, Yönetici -> Yalnızca Üye) ───
    const setMemberScreenLocked = useCallback(async (
        memberId: string,
        locked: boolean
    ): Promise<{ ok: boolean; error?: string }> => {
        if (!currentUser || (currentUser.role !== 'Admin' && currentUser.role !== 'Yönetici')) {
            return { ok: false, error: 'Yetkisiz işlem: Ekran karartma yalnızca Admin veya Yönetici tarafından yapılabilir.' };
        }
        const target = members.find((m) => m.id === memberId);
        if (!target) {
            return { ok: false, error: 'Kullanıcı bulunamadı.' };
        }
        if (target.id === currentUser.id) {
            return { ok: false, error: 'Kendi ekranınızı kilitleyemezsiniz.' };
        }
        if (target.role === 'Admin' || target.username.toLowerCase() === 'admin') {
            return { ok: false, error: 'Admin hesabı kilitlenemez.' };
        }
        if (currentUser.role === 'Yönetici' && target.role !== 'Üye') {
            return { ok: false, error: 'Yönetici yalnızca Üye hesaplarının ekranını karartabilir.' };
        }

        try {
            const { error } = await supabase.rpc('set_member_screen_locked', {
                p_member_id: memberId,
                p_locked: locked,
            });
            if (error) {
                return { ok: false, error: error.message || 'Ekran kilidi güncellenemedi.' };
            }

            setMembers((prev) => prev.map((m) => (m.id === memberId ? { ...m, screenLocked: locked } : m)));
            activeChannelRef.current?.send({
                type: 'broadcast',
                event: 'data-update',
                payload: { type: 'screen-lock', memberId, locked },
            });
            return { ok: true };
        } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : 'Bağlantı hatası' };
        }
    }, [currentUser, members]);

    // ─── Atomik 3 Taraflı Üye Silme (Local State + public.members + auth.users) ───
    const deleteMembers = useCallback(async (
        memberIds: string[]
    ): Promise<{ ok: boolean; error?: string }> => {
        if (!currentUser || (currentUser.role !== 'Admin' && currentUser.role !== 'Yönetici')) {
            return { ok: false, error: 'Üye silme işlemi için Admin veya Yönetici yetkisi gereklidir.' };
        }

        const uniqueIds = Array.from(new Set(memberIds.map((id) => id.trim()).filter(Boolean)));
        if (uniqueIds.length === 0) {
            return { ok: false, error: 'Silinecek üye seçilmedi.' };
        }
        if (uniqueIds.includes(currentUser.id)) {
            return { ok: false, error: 'Kendi aktif yönetici hesabınızı silemezsiniz.' };
        }

        const targetMembers = members.filter((m) => uniqueIds.includes(m.id));
        if (targetMembers.some((m) => m.role === 'Admin' || m.username.toLowerCase() === 'admin')) {
            return { ok: false, error: 'Admin kullanıcısı silinemez!' };
        }

        try {
            if (typeof supabase.auth?.getSession === 'function') {
                await supabase.auth.getSession().catch(() => {});
            }

            let deletedViaRpc = false;
            if (typeof supabase.rpc === 'function') {
                const { data: deletedCount, error: rpcErr } = await supabase.rpc('delete_members_sync', {
                    p_member_ids: uniqueIds,
                });
                if (!rpcErr) {
                    if (typeof deletedCount === 'number' && deletedCount <= 0) {
                        return { ok: false, error: 'Seçilen üye bulunamadı veya silme yetkiniz doğrulanamadı.' };
                    }
                    deletedViaRpc = true;
                } else if (rpcErr.code !== 'PGRST202' && rpcErr.code !== '42883') {
                    console.warn('delete_members_sync RPC uyarısı, tablo silme yedeği deneniyor:', rpcErr.message);
                }
            }

            if (!deletedViaRpc) {
                const { data: delRows, error: delErr } = await supabase
                    .from('members')
                    .delete()
                    .in('id', uniqueIds)
                    .select('id');

                if (delErr) {
                    console.error('Error deleting members:', delErr);
                    return { ok: false, error: delErr.message };
                }
                if (!delRows || delRows.length === 0) {
                    return { ok: false, error: 'Silme işlemi yetki sınırı (RLS) nedeniyle gerçekleştirilemedi. Lütfen oturumunuzu yenileyip tekrar deneyin.' };
                }
            }

            const deletedSet = new Set(uniqueIds);
            setMembers((prev) => prev.filter((m) => !deletedSet.has(m.id)));
            setSessions((prev) => prev.filter((s) => !deletedSet.has(s.member_id)));
            setActivities((prev) => prev.filter((a) => !a.member_id || !deletedSet.has(a.member_id)));

            activeChannelRef.current?.send({
                type: 'broadcast',
                event: 'data-update',
                payload: { type: 'members-deleted', deletedIds: uniqueIds },
            });

            await refreshTables(['members', 'user_sessions', 'activities']).catch(() => {});
            return { ok: true };
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error('Unexpected error deleting members:', err);
            return { ok: false, error: msg };
        }
    }, [currentUser, members, refreshTables]);

    const updateMemberPassword = useCallback(async (memberId: string, newPassword: string, oldEmail?: string): Promise<boolean> => {
        try {
            // 1. Birincil Yol: public.members ve auth.users şifrelerini tek atomik RPC ile senkronize et (STRESS-02)
            if (typeof supabase.rpc === 'function') {
                const { data: syncOk, error: syncErr } = await supabase.rpc('sync_auth_user_credentials', {
                    p_member_id: memberId,
                    p_plain_password: newPassword,
                    p_old_email: oldEmail ?? null,
                });
                if (!syncErr && syncOk === true) {
                    if (currentUserIdRef.current === memberId) {
                        await supabase.auth?.updateUser?.({ password: newPassword }).catch(() => {});
                    }
                    return true;
                }
                if (syncErr && syncErr.code !== 'PGRST202' && syncErr.code !== '42883') {
                    console.warn('sync_auth_user_credentials RPC uyarısı, tablo yedeği deneniyor:', syncErr.message);
                }
            }

            // 2. Geriye Dönük Yedek Yol
            const hashedPassword = await hashPasswordBcrypt(newPassword, 10);
            const { data, error } = await supabase
                .from('members')
                .update({ password: hashedPassword })
                .eq('id', memberId)
                .select('id');
            if (error || !data || data.length === 0) {
                console.error('Error updating password:', error ?? '0 rows affected (RLS)');
                return false;
            }
            if (currentUserIdRef.current === memberId) {
                await supabase.auth?.updateUser?.({ password: newPassword }).catch(() => {});
            }
            return true;
        } catch (error) {
            console.error('Unexpected error updating password:', error);
            return false;
        }
    }, []);

    const updateCurrentMemberProfile = useCallback(async (updates: { name: string; email?: string; shopName?: string }): Promise<boolean> => {
        if (!currentUser) return false;
        try {
            const cleanName = updates.name.trim();
            const cleanEmail = updates.email?.trim() ? updates.email.trim() : undefined;
            const cleanShopName = updates.shopName?.trim() ? updates.shopName.trim() : undefined;
            const oldAuthEmail = (currentUser.email && currentUser.email.trim())
                ? currentUser.email.trim()
                : `${currentUser.username}@kurmatik.local`;
            const nextAuthEmail = cleanEmail || `${currentUser.username}@kurmatik.local`;

            const { data, error } = await supabase.from('members').update({
                name: cleanName,
                email: cleanEmail ?? null,
                shop_name: cleanShopName ?? null,
            }).eq('id', currentUser.id).select('id');

            if (error || !data || data.length === 0) {
                console.error('Error updating profile:', error ?? '0 rows affected (RLS)');
                return false;
            }

            if (oldAuthEmail.toLowerCase() !== nextAuthEmail.toLowerCase() && typeof supabase.rpc === 'function') {
                await Promise.resolve(
                    supabase.rpc('sync_auth_user_credentials', {
                        p_member_id: currentUser.id,
                        p_plain_password: null,
                        p_old_email: oldAuthEmail,
                    })
                ).catch(() => {});
                await supabase.auth?.refreshSession?.().catch(() => {});
            }

            const updatedMember = stripSensitiveMemberFields({
                ...currentUser,
                name: cleanName,
                email: cleanEmail,
                shopName: cleanShopName,
            });
            setCurrentUser(updatedMember);
            localStorage.setItem('currentUser', JSON.stringify(updatedMember));
            setMembers(prev => prev.map(m => m.id === currentUser.id ? { ...m, name: cleanName, email: cleanEmail, shopName: cleanShopName } : m));
            return true;
        } catch (error) {
            console.error('Unexpected error updating profile:', error);
            return false;
        }
    }, [currentUser]);

    const clearHistory = useCallback(async () => {
        if (currentUser?.role !== 'Admin' && currentUser?.role !== 'Yönetici') {
            alert('Geçmişi temizleme yetkisi yalnızca Admin ve Yöneticidedir.');
            return;
        }
        try {
            const { error } = await supabase.from('history_logs').delete().neq('id', '00000000-0000-0000-0000-000000000000');
            if (error) throw error;
            setHistoryLogs([]);
            try {
                localStorage.removeItem('kurmatik_tv_chart_ring_v1');
                localStorage.removeItem('kurmatik_tv_chart_ring_v2');
                localStorage.removeItem('kurmatik_tv_chart_ring_v3');
            } catch { /* ignore */ }
        } catch (error) {
            console.error('Error clearing history:', error);
            alert('Geçmiş temizlenirken hata oluştu.');
        }
    }, [currentUser]);

    const updateRateMargin = useCallback(async (
        rateId: number,
        marginType: 'percent' | 'amount',
        marginBuy: number,
        marginSell: number
    ): Promise<boolean> => {
        if (currentUser?.role !== 'Admin' && currentUser?.role !== 'Yönetici') {
            console.warn('Marj değiştirme yetkisi yok.');
            return false;
        }
        if (!Number.isFinite(marginBuy) || !Number.isFinite(marginSell)) {
            alert('Marj değerleri geçerli bir sayı olmalıdır.');
            return false;
        }
        if (marginType === 'percent' && (marginBuy >= 100 || marginSell <= -100)) {
            alert('Yüzde marj değeri fiyatı sıfır veya negatif yapamaz!');
            return false;
        }

        // Canlı kota mevcutsa alış > satış veya <= 0 üretmediğini kesin doğrula
        const targetRate = rates.find(r => r.id === rateId);
        if (targetRate?.liveSymbol) {
            const liveQuote = liveMarketRates.find(l => l.symbol === targetRate.liveSymbol);
            if (liveQuote) {
                const check = calculateMarginedPrice(liveQuote.bid, liveQuote.ask, marginType, marginBuy, marginSell);
                if (!check.valid) {
                    alert(`Marj Güvenlik Koruması:\n${check.error}`);
                    return false;
                }
            }
        }

        const { data, error } = await supabase
            .from('rates')
            .update({ margin_type: marginType, margin_buy: marginBuy, margin_sell: marginSell })
            .eq('id', rateId)
            .select('id');

        if (error || !data || data.length === 0) {
            console.error('Marj güncellenemedi:', error ?? '0 rows affected (RLS)');
            return false;
        }

        setRates(prev => prev.map(r =>
            r.id === rateId ? { ...r, marginType, marginBuy, marginSell } : r
        ));
        return true;
    }, [currentUser, rates, liveMarketRates]);

    const authenticateUser = useCallback(async (
        username: string,
        password: string,
        rememberMe: boolean = false
    ): Promise<{ success: boolean; error?: string; user?: Member }> => {
        const cleanIdentifier = username.trim();
        if (!cleanIdentifier || !password) {
            return { success: false, error: 'Kullanıcı adı ve şifre zorunludur.' };
        }

        // Kaba kuvvet (Brute-Force) koruması: ardışık 5 hatalı denemede 30 sn bekleme (SEC-06)
        const nowMs = Date.now();
        if (failedAuthRef.current.lockedUntil > nowMs) {
            const secsLeft = Math.ceil((failedAuthRef.current.lockedUntil - nowMs) / 1000);
            return {
                success: false,
                error: `Çok fazla başarısız giriş denemesi. Lütfen ${secsLeft} saniye sonra tekrar deneyin.`,
            };
        }

        const recordAuthFailure = () => {
            failedAuthRef.current.count += 1;
            if (failedAuthRef.current.count >= 5) {
                failedAuthRef.current.lockedUntil = Date.now() + 30_000;
                failedAuthRef.current.count = 0;
            }
        };

        let safeMember: Member | null = null;
        let legacyPlaintextUpgradeId: string | null = null;

        // 1. Birincil Güvenli Yol: Sunucu tarafı SECURITY DEFINER RPC ile bcrypt doğrulaması (şifre hash'leri ağdan asla dönmez — SEC-01/SEC-06)
        let rpcAvailable = false;
        if (typeof supabase.rpc === 'function') {
            const { data: rpcData, error: rpcError } = await supabase.rpc('verify_member_credentials', {
                p_identifier: cleanIdentifier,
                p_password: password,
            });

            if (!rpcError) {
                rpcAvailable = true;
                const rpcRows = Array.isArray(rpcData) ? rpcData : (rpcData ? [rpcData] : []);
                const matched = rpcRows[0] as Record<string, unknown> | undefined;
                if (!matched) {
                    // Öz-Onarım Kurtarma Yolu:
                    // 1) Daha önce $2b$ önekiyle kaydedilmiş bir hesap varsa veya
                    // 2) Kayıt Ol sırasında auth.users oluşup public.members satırı yarım kalmışsa,
                    // Supabase Auth doğrulaması başarılıysa profili $2a$ ile otomatik onar!
                    const candidateEmail = cleanIdentifier.includes('@')
                        ? cleanIdentifier.toLowerCase()
                        : `${cleanIdentifier.toLowerCase()}@kurmatik.local`;
                    const { data: recoverAuth } = await supabase.auth.signInWithPassword({
                        email: candidateEmail,
                        password,
                    });

                    if (recoverAuth?.user?.id && recoverAuth?.session?.access_token) {
                        accessTokenRef.current = recoverAuth.session.access_token;
                        const fixedHash = await hashPasswordBcrypt(password, 10);
                        let existingRes = await supabase
                            .from('members')
                            .select('id, name, username, role, status, shop_name, email, screen_locked')
                            .eq('id', recoverAuth.user.id)
                            .maybeSingle();
                        if (existingRes.error && /screen_locked/i.test(existingRes.error.message || '')) {
                            existingRes = await supabase
                                .from('members')
                                .select('id, name, username, role, status, shop_name, email')
                                .eq('id', recoverAuth.user.id)
                                .maybeSingle() as typeof existingRes;
                        }
                        const existingMember = existingRes.data as Record<string, unknown> | null;

                        if (existingMember) {
                            if (existingMember.status === 'Pasif') {
                                await supabase.auth?.signOut?.({ scope: 'local' }).catch(() => {});
                                accessTokenRef.current = null;
                                return { success: false, error: 'Hesabınız pasif durumdadır. Yöneticinizle iletişime geçin.' };
                            }
                            await supabase.from('members').update({ password: fixedHash }).eq('id', existingMember.id);
                            safeMember = stripSensitiveMemberFields({
                                id: String(existingMember.id),
                                name: String(existingMember.name ?? ''),
                                username: String(existingMember.username ?? ''),
                                password: '',
                                role: (existingMember.role as UserRole) ?? 'Üye',
                                status: 'Aktif',
                                screenLocked: existingMember.screen_locked === true,
                                shopName: (existingMember.shop_name as string | undefined) ?? undefined,
                                email: (existingMember.email as string | undefined) ?? undefined,
                            });
                        } else {
                            // Zombi Geri Dirilme Koruması:
                            // public.members tablosundan silinmiş bir kullanıcının yetim auth.users kaydı üzerinden
                            // otomatik olarak yeniden public.members satırı oluşturup içeri girmesini KESİNLİKLE engelle!
                            await supabase.auth?.signOut?.({ scope: 'local' }).catch(() => {});
                            accessTokenRef.current = null;
                        }

                        if (safeMember) {
                            failedAuthRef.current = { count: 0, lockedUntil: 0 };
                            currentUserIdRef.current = safeMember.id;
                            sessionStorage.setItem('kurmatik_tab_alive', '1');
                            setCurrentUser(safeMember);
                            localStorage.setItem('currentUser', JSON.stringify(safeMember));
                            if (rememberMe) {
                                localStorage.setItem('kurmatik_session_persistent', 'true');
                            } else {
                                localStorage.removeItem('kurmatik_session_persistent');
                            }
                            await loadPreferencesForMember(safeMember);
                            try {
                                const sessionData = await onMemberLogin(safeMember);
                                if (sessionData?.id) localStorage.setItem('currentSessionId', sessionData.id);
                            } catch (e) {
                                console.error('Session logging error:', e);
                            }
                            return { success: true, user: safeMember };
                        }
                    }

                    recordAuthFailure();
                    return { success: false, error: 'Kullanıcı adı veya şifre hatalı!' };
                }
                if (matched.status === 'Pasif') {
                    return { success: false, error: 'Hesabınız pasif durumdadır. Yöneticinizle iletişime geçin.' };
                }
                safeMember = stripSensitiveMemberFields({
                    id: String(matched.id),
                    name: String(matched.name ?? ''),
                    username: String(matched.username ?? ''),
                    password: '',
                    role: (matched.role as UserRole) ?? 'Üye',
                    status: (matched.status as 'Aktif' | 'Pasif') ?? 'Aktif',
                    screenLocked: matched.screen_locked === true,
                    shopName: (matched.shop_name as string | undefined) ?? undefined,
                    email: (matched.email as string | undefined) ?? undefined,
                    organization_id: (matched.organization_id as string | undefined) ?? undefined,
                    app_role: (matched.app_role as 'admin' | 'user' | undefined) ?? undefined,
                });
            } else if (rpcError.message?.includes('TOO_MANY_ATTEMPTS')) {
                const match = rpcError.message.match(/TOO_MANY_ATTEMPTS:(\d+)/);
                const secs = match ? Math.max(1, Number(match[1])) : 900;
                const mins = Math.ceil(secs / 60);
                failedAuthRef.current.lockedUntil = Date.now() + secs * 1000;
                return {
                    success: false,
                    error: secs >= 60
                        ? `Çok fazla başarısız giriş denemesi! Güvenlik kilidi aktif, lütfen ${mins} dakika sonra tekrar deneyin.`
                        : `Çok fazla başarısız giriş denemesi! Lütfen ${secs} saniye sonra tekrar deneyin.`,
                };
            } else if (rpcError.code !== 'PGRST202' && rpcError.code !== '42883') {
                console.warn('RPC verify_member_credentials uyarısı, tablo yedeği deneniyor:', rpcError.message);
            }
        }

        // 2. Geriye Dönük Uyumluluk Yolu (Uzak veritabanına henüz yeni schema.sql RPC fonksiyonu uygulanmamışsa)
        if (!rpcAvailable) {
            const lookup = async (column: 'username' | 'email') => {
                const { data, error } = await supabase
                    .from('members')
                    .select('*')
                    .eq(column, cleanIdentifier)
                    .limit(1);
                if (error) {
                    console.error(`Error looking up member by ${column}:`, error);
                    return null;
                }
                return data?.[0] ?? null;
            };

            const row = (await lookup('username')) ?? (await lookup('email'));
            if (!row) {
                recordAuthFailure();
                return { success: false, error: 'Kullanıcı adı veya şifre hatalı!' };
            }

            const fullMember: Member = { ...row, shopName: row.shop_name };

            // KRİTİK GÜVENLİK KORUMASI (SEC-03): Şifre alanı boş veya null ise girişi KESİNLİKLE reddet!
            if (!fullMember.password || !String(fullMember.password).trim()) {
                recordAuthFailure();
                return { success: false, error: 'Kullanıcı adı veya şifre hatalı!' };
            }

            const isHashed = Boolean(fullMember.password.startsWith('$2'));
            const memberTableMatch = isHashed
                ? await bcrypt.compare(password, fullMember.password)
                : fullMember.password === password;
            if (!memberTableMatch) {
                recordAuthFailure();
                return { success: false, error: 'Kullanıcı adı veya şifre hatalı!' };
            }

            if (fullMember.status === 'Pasif') {
                return { success: false, error: 'Hesabınız pasif durumdadır. Yöneticinizle iletişime geçin.' };
            }

            if (!isHashed) {
                legacyPlaintextUpgradeId = fullMember.id;
            }
            safeMember = stripSensitiveMemberFields({
                ...fullMember,
                screenLocked: (fullMember as unknown as { screen_locked?: boolean }).screen_locked === true,
            });
        }

        if (!safeMember) {
            recordAuthFailure();
            return { success: false, error: 'Kullanıcı adı veya şifre hatalı!' };
        }

        // Başarılı doğrulama — brute-force sayacını sıfırla
        failedAuthRef.current = { count: 0, lockedUntil: 0 };

        const memberEmail = (safeMember.email && safeMember.email.trim())
            ? safeMember.email.trim()
            : `${safeMember.username}@kurmatik.local`;

        // 3. Supabase Auth JWT oturumu açmayı dene
        const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
            email: memberEmail,
            password,
        });

        const fetchAuthoritativeScreenLock = async (member: Member): Promise<Member> => {
            try {
                const { data: lockRow, error: lockErr } = await supabase
                    .from('members')
                    .select('screen_locked')
                    .eq('id', member.id)
                    .maybeSingle();
                if (!lockErr && lockRow && typeof (lockRow as { screen_locked?: unknown }).screen_locked === 'boolean') {
                    return stripSensitiveMemberFields({
                        ...member,
                        screenLocked: (lockRow as { screen_locked: boolean }).screen_locked,
                    });
                }
            } catch {
                // Eski şema veya test mock durumunda RPC/fallback değerini koru
            }
            return member;
        };

        if (authData?.user && authData?.session) {
            accessTokenRef.current = authData.session.access_token;
            safeMember = await fetchAuthoritativeScreenLock(safeMember);
            if (legacyPlaintextUpgradeId) {
                const targetId = legacyPlaintextUpgradeId;
                hashPasswordBcrypt(password, 10).then(hashed => {
                    supabase.from('members').update({ password: hashed }).eq('id', targetId);
                }).catch(() => {});
            }

            currentUserIdRef.current = safeMember.id;
            sessionStorage.setItem('kurmatik_tab_alive', '1');
            setCurrentUser(safeMember);
            localStorage.setItem('currentUser', JSON.stringify(safeMember));
            if (rememberMe) {
                localStorage.setItem('kurmatik_session_persistent', 'true');
            } else {
                localStorage.removeItem('kurmatik_session_persistent');
            }
            await loadPreferencesForMember(safeMember);

            try {
                const sessionData = await onMemberLogin(safeMember);
                if (sessionData?.id) {
                    localStorage.setItem('currentSessionId', sessionData.id);
                }
            } catch (e) {
                console.error('Session logging error:', e);
            }

            return { success: true, user: safeMember };
        }

        if (legacyPlaintextUpgradeId) {
            try {
                const upgradedHash = await hashPasswordBcrypt(password, 10);
                await supabase.from('members').update({ password: upgradedHash }).eq('id', legacyPlaintextUpgradeId);
            } catch (e) {
                console.error('Legacy şifre bcrypt yükseltme hatası:', e);
            }
        }

        // 4. Henüz Supabase Auth'ta kaydı yoksa otomatik taşı ve gerekirse öz-onarımla JWT al (STRESS-02: Hayalet Oturum önleyici)
        let migratedAccessToken: string | null = null;
        let finalAuthError = authError ?? null;
        try {
            const { data: signUpData, error: signUpError } = await supabase.auth.signUp({
                email: memberEmail,
                password,
            });
            if (signUpData?.session?.access_token) {
                migratedAccessToken = signUpData.session.access_token;
                accessTokenRef.current = migratedAccessToken;
                finalAuthError = null;
            } else {
                if (typeof supabase.rpc === 'function') {
                    await Promise.resolve(
                        supabase.rpc('verify_member_credentials', {
                            p_identifier: cleanIdentifier,
                            p_password: password,
                        })
                    ).catch(() => {});
                }
                const { data: retryAuth, error: retryErr } = await supabase.auth.signInWithPassword({
                    email: memberEmail,
                    password,
                });
                if (retryAuth?.session?.access_token) {
                    migratedAccessToken = retryAuth.session.access_token;
                    accessTokenRef.current = migratedAccessToken;
                    finalAuthError = null;
                } else {
                    finalAuthError = retryErr ?? signUpError ?? authError ?? null;
                }
            }
        } catch (e) {
            console.error('Arka planda göç/migration uyarısı:', e);
        }

        // Sunucu açıkça Auth hatası döndürdüyse (ve JWT alınamadıysa) kullanıcıyı RLS'in her kaydı reddedeceği Hayalet Oturuma SOKMA!
        if (!migratedAccessToken && finalAuthError) {
            if (finalAuthError.message?.includes('Email not confirmed')) {
                return { success: false, error: 'Lütfen mailinizi doğrulayın.' };
            }
            return {
                success: false,
                error: 'Oturum anahtarı senkronize edilemedi (Auth/DB şifre uyuşmazlığı). Lütfen yöneticiyle iletişime geçin.',
            };
        }

        safeMember = await fetchAuthoritativeScreenLock(safeMember);
        currentUserIdRef.current = safeMember.id;
        sessionStorage.setItem('kurmatik_tab_alive', '1');
        setCurrentUser(safeMember);
        localStorage.setItem('currentUser', JSON.stringify(safeMember));
        if (rememberMe) {
            localStorage.setItem('kurmatik_session_persistent', 'true');
        } else {
            localStorage.removeItem('kurmatik_session_persistent');
        }
        await loadPreferencesForMember(safeMember);

        try {
            const sessionData = await onMemberLogin(safeMember);
            if (sessionData?.id) {
                localStorage.setItem('currentSessionId', sessionData.id);
            }
        } catch (e) {
            console.error('Session logging error:', e);
        }

        return { success: true, user: safeMember };
    }, [loadPreferencesForMember]);

    const logoutUser = useCallback(async () => {
        if (currentUser) {
            const sessionId = localStorage.getItem('currentSessionId');
            try {
                await onMemberLogout(currentUser, sessionId);
            } catch (e) {
                console.error('Error closing session/presence', e);
            }
        }

        sessionEpochRef.current += 1;
        currentUserIdRef.current = null;
        await supabase.auth?.signOut?.({ scope: 'local' }).catch(() => {});
        accessTokenRef.current = null;
        setCurrentUser(null);
        setMemberPreferences(null);
        localStorage.removeItem('currentUser');
        localStorage.removeItem('currentSessionId');
        localStorage.removeItem('kurmatik_session_persistent');
        sessionStorage.removeItem('kurmatik_tab_alive');
    }, [currentUser]);

    const contextValue = useMemo(() => ({
        rates,
        displayRates,
        settings,
        displaySettings,
        memberPreferences,
        updateMemberPreferences,
        tickerItems,
        members,
        liveRates,
        historyLogs,
        sessions,
        activities,
        currentUser,
        updateSettings,
        updateRates,
        updateTickerItems,
        updateMembers,
        setMemberScreenLocked,
        deleteMembers,
        updateMemberPassword,
        updateCurrentMemberProfile,
        clearHistory,
        refreshTables,
        refreshAllData,
        liveMarketRates,
        updateRateMargin,
        authenticateUser,
        logoutUser,
        lastUpdated,
        isOffline,
        isStaleOrOffline,
        isAuthChecking,
    }), [
        rates, displayRates, settings, displaySettings, memberPreferences, updateMemberPreferences,
        tickerItems, members, liveRates, historyLogs, sessions, activities, currentUser,
        updateSettings, updateRates, updateTickerItems, updateMembers, setMemberScreenLocked, deleteMembers, updateMemberPassword,
        updateCurrentMemberProfile, clearHistory, refreshTables, refreshAllData, liveMarketRates, updateRateMargin,
        authenticateUser, logoutUser, lastUpdated, isOffline, isStaleOrOffline, isAuthChecking,
    ]);

    const showcaseCoreValue = useMemo<ShowcaseCoreValue>(() => ({
        displayRates,
        displaySettings,
        tickerItems,
        currentUser,
        isOffline,
        isStaleOrOffline,
        hasHydratedRealRates,
        lastUpdated,
        settings,
        updateSettings,
        refreshTables,
    }), [
        displayRates, displaySettings, tickerItems, currentUser,
        isOffline, isStaleOrOffline, hasHydratedRealRates, lastUpdated, settings, updateSettings, refreshTables,
    ]);

    // Yalnızca vitrin grafiğindeki ürünlerin son 10 geçerli satış kaydını içerik imzasıyla süz.
    // Grafik dışı ürün / alış-only / geçici live-* kayıtlarında InfoCarousel HİÇ yeniden render edilmez!
    useEffect(() => {
        if (historyLogs.length === 0) {
            if (lastChartHistorySigRef.current !== '') {
                lastChartHistorySigRef.current = '';
                setShowcaseChartHistory([]);
            }
            return;
        }
        const configured = Array.isArray(displaySettings.chartItems)
            ? displaySettings.chartItems.map((n) => n.trim()).filter(Boolean)
            : [];
        const allowedNames = new Set(
            configured.length > 0
                ? configured
                : displayRates
                    .filter((r) => r.isVisible !== false && !isEmptySellValue(r.sell))
                    .map((r) => r.name.trim())
                    .filter(Boolean)
        );
        if (allowedNames.size === 0) {
            if (lastChartHistorySigRef.current !== '') {
                lastChartHistorySigRef.current = '';
                setShowcaseChartHistory([]);
            }
            return;
        }
        const perItemCount = new Map<string, number>();
        const compact: HistoryLog[] = [];
        for (const log of historyLogs) {
            const itemName = (log.item_name || '').trim();
            if (!allowedNames.has(itemName)) continue;
            if (log.source === 'api_otomatik' && String(log.id).startsWith('live-')) continue;
            const sellVal = parseTurkishPrice(log.new_sell || '') ?? 0;
            if (sellVal <= 0) continue;
            const count = perItemCount.get(itemName) ?? 0;
            if (count >= 10) continue;
            perItemCount.set(itemName, count + 1);
            compact.push(log);
        }
        const sig = compact.map((h) => `${h.item_name}=${h.new_sell}@${h.created_at}`).join('|');
        if (sig === lastChartHistorySigRef.current) return;
        lastChartHistorySigRef.current = sig;
        setShowcaseChartHistory(compact);
    }, [historyLogs, displayRates, displaySettings.chartItems]);

    const liveQuotesValue = useMemo<LiveQuotesValue>(() => ({
        liveRates,
        liveMarketRates,
    }), [liveRates, liveMarketRates]);

    return (
        <ExchangeContext.Provider value={contextValue}>
            <ShowcaseCoreContext.Provider value={showcaseCoreValue}>
                <LiveQuotesContext.Provider value={liveQuotesValue}>
                    <ShowcaseHistoryContext.Provider value={showcaseChartHistory}>
                        {children}
                    </ShowcaseHistoryContext.Provider>
                </LiveQuotesContext.Provider>
            </ShowcaseCoreContext.Provider>
        </ExchangeContext.Provider>
    );
};
