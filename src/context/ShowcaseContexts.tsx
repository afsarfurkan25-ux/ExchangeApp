import { createContext, useContext } from 'react';
import type {
    LazyTable,
    LiveMarketRate,
    Member,
    HistoryLog,
    Rate,
    Settings,
    TickerItem,
} from './ExchangeContext';

export interface ShowcaseCoreValue {
    displayRates: Rate[];
    displaySettings: Settings;
    tickerItems: TickerItem[];
    currentUser: Member | null;
    isOffline: boolean;
    isStaleOrOffline: boolean;
    hasHydratedRealRates?: boolean;
    lastUpdated: Date;
    settings: Settings;
    updateSettings: (newSettings: Settings) => Promise<boolean>;
    refreshTables: (tables: LazyTable[]) => Promise<void>;
}

export interface LiveQuotesValue {
    liveRates: {
        has: string;
        ons: string;
        hasChange: string;
        onsChange: string;
    };
    liveMarketRates: LiveMarketRate[];
}

export const ShowcaseCoreContext = createContext<ShowcaseCoreValue | null>(null);
export const LiveQuotesContext = createContext<LiveQuotesValue | null>(null);
export const ShowcaseHistoryContext = createContext<HistoryLog[] | null>(null);

export function useOptionalShowcaseCore(): ShowcaseCoreValue | null {
    return useContext(ShowcaseCoreContext);
}

export function useOptionalLiveQuotes(): LiveQuotesValue | null {
    return useContext(LiveQuotesContext);
}

export function useOptionalShowcaseHistory(): HistoryLog[] | null {
    return useContext(ShowcaseHistoryContext);
}
