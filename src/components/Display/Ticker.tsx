import React, { useMemo, useState, useEffect } from 'react';
import { useExchange } from '../../hooks/useExchange';
import { useOptionalShowcaseCore, useOptionalLiveQuotes } from '../../context/ShowcaseContexts';
import type { LiveMarketRate, Rate, Settings, TickerItem } from '../../context/ExchangeContext';
import { isStaticUsdOrEurTickerItem } from '../../utils/priceGuard';

function resolveZeroMarginTickerQuote(
  item: TickerItem,
  liveMarketRates: LiveMarketRate[],
  isApiMode: boolean
): LiveMarketRate | undefined {
  const upperName = (item.name || '').trim().toLocaleUpperCase('tr-TR').replace(/\s+/g, ' ');
  const upperSym = (item.liveSymbol || '').trim().toUpperCase();

  let targetSym: 'HAS' | 'ONS' | null = null;
  if (upperName === 'HAS' || upperName === 'HAS ALTIN' || upperName === 'GRAM HAS ALTIN') {
    targetSym = 'HAS';
  } else if (upperName === 'ONS' || upperName === 'ONS ALTIN' || upperName === 'ALTIN ONS') {
    targetSym = 'ONS';
  } else if (isApiMode && (upperSym === 'HAS' || upperSym === 'ONS')) {
    targetSym = upperSym;
  }

  if (!targetSym) return undefined;
  return liveMarketRates.find((l) => l.symbol === targetSym);
}

function resolveLiveRate(item: TickerItem, displayRates: Rate[]): Rate | undefined {
  // Yalnızca açıkça canlı sembole (liveSymbol) bağlı olan satırları otomatik güncelle;
  // Admin tarafından elle düzenlenmiş (liveSymbol === null) alt bant satırlarını ASLA ezme!
  if (!item.liveSymbol) {
    return undefined;
  }
  return displayRates.find((r) => r.liveSymbol === item.liveSymbol);
}

const TickerLegacyBridge: React.FC = () => {
  const { tickerItems, displayRates, displaySettings, liveMarketRates } = useExchange();
  return (
    <TickerView
      tickerItems={tickerItems}
      displayRates={displayRates}
      displaySettings={displaySettings}
      liveMarketRates={liveMarketRates}
    />
  );
};

const Ticker: React.FC = () => {
  const core = useOptionalShowcaseCore();
  const live = useOptionalLiveQuotes();
  if (core && live) {
    return (
      <TickerView
        tickerItems={core.tickerItems}
        displayRates={core.displayRates}
        displaySettings={core.displaySettings}
        liveMarketRates={live.liveMarketRates}
      />
    );
  }
  return <TickerLegacyBridge />;
};

const TickerView: React.FC<{
  tickerItems: TickerItem[];
  displayRates: Rate[];
  displaySettings: Settings;
  liveMarketRates: LiveMarketRate[];
}> = React.memo(({ tickerItems, displayRates, displaySettings, liveMarketRates }) => {
  const isNativeTv = typeof window !== 'undefined' && Boolean(window.KurmatikAndroidUpdater);
  const [tvPage, setTvPage] = useState(0);

  const resolvedItems = useMemo(() => {
    // USD ve EURO artık kayan yazı yerine BottomBar içinde sabit gösterilir
    const visible = tickerItems.filter(
      (item) => item.isVisible !== false && !isStaticUsdOrEurTickerItem(item)
    );

    return visible.map((item) => {
      const directZeroMargin = resolveZeroMarginTickerQuote(item, liveMarketRates, displaySettings.isApiMode);
      if (directZeroMargin && Number.isFinite(directZeroMargin.ask) && directZeroMargin.ask > 0) {
        const pct = Number.isFinite(Number(directZeroMargin.change_pct))
          ? Number(directZeroMargin.change_pct)
          : 0;
        const isUp = pct >= 0;
        return {
          ...item,
          value: directZeroMargin.ask.toFixed(2),
          change: `${isUp ? '+' : ''}${pct.toFixed(2)}%`,
          isUp,
        };
      }

      if (!displaySettings.isApiMode) return item;

      const matched = resolveLiveRate(item, displayRates);
      if (!matched) return item;
      const rawChange = String(matched.change ?? '0').replace('%', '').replace(',', '.');
      const numChange = parseFloat(rawChange);
      const safeChange = Number.isFinite(numChange) ? numChange : 0;
      const isUp = safeChange >= 0;
      return {
        ...item,
        value: matched.sell?.trim() ? matched.sell : matched.buy,
        change: `${isUp ? '+' : ''}${safeChange.toFixed(2)}%`,
        isUp,
      };
    });
  }, [tickerItems, displayRates, displaySettings.isApiMode, liveMarketRates]);

  const tvPageCount = isNativeTv ? Math.max(1, Math.ceil(resolvedItems.length / 4)) : 1;

  useEffect(() => {
    if (!isNativeTv || tvPageCount <= 1) return;
    const pageTimer = setInterval(() => {
      setTvPage((prev) => (prev + 1) % tvPageCount);
    }, 6000);
    return () => clearInterval(pageTimer);
  }, [isNativeTv, tvPageCount]);

  if (resolvedItems.length === 0) {
    return null;
  }

  const safeTvPage = tvPage % tvPageCount;
  const visibleSlice = isNativeTv
    ? resolvedItems.slice(safeTvPage * 4, safeTvPage * 4 + 4)
    : resolvedItems;

  return (
    <div style={{
      flex: 1,
      overflow: 'hidden',
      margin: '0 20px',
      position: 'relative'
    }}>
      <div className="ticker-container" style={{
        display: 'inline-flex',
        minWidth: '100%',
        justifyContent: 'space-around',
        whiteSpace: 'nowrap',
        backfaceVisibility: 'hidden',
        // Android TV Güvenli Çizim Modunda 60 FPS dev kayan doku yüklemesi yerine 0-FPS statik/sayfalı gösterim
        animation: !isNativeTv && resolvedItems.length > 0 ? 'ticker-scroll 28s linear infinite' : 'none',
      }}>
        {visibleSlice.map((item, index) => (
          <div key={item.id ?? `${item.name}-${index}`} className="ticker-item" style={{
            display: 'flex',
            alignItems: 'center',
            fontSize: '12px',
            color: '#8B97B8',
            marginRight: index < visibleSlice.length - 1 ? '44px' : '0px',
          }}>
            <span style={{ fontWeight: 600, color: '#C8D4E8', marginRight: '6px' }}>{item.name}</span>
            <span style={{ fontFamily: 'var(--font-mono)', color: '#F5D56E', fontWeight: 600 }}>
              {item.value}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
});

export default React.memo(Ticker);
