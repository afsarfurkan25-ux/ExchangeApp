import React, { useMemo } from 'react';
import { useExchange } from '../../hooks/useExchange';
import type { Rate, TickerItem } from '../../context/ExchangeContext';

const NAME_TO_RATE_MAP: Record<string, string[]> = {
  'gram altın': ['Gram Altın', '24 Ayar (Has) Gram'],
  'çeyrek': ['Çeyrek Altın'],
  'çeyrek altın': ['Çeyrek Altın'],
  'yarım': ['Yarım Altın'],
  'yarım altın': ['Yarım Altın'],
  'tam altın': ['Tam Altın'],
  'cumhuriyet': ['Cumhuriyet Altını'],
  'ata altın': ['Ata Altın'],
  'usd/try': ['Amerikan Doları'],
  'dolar': ['Amerikan Doları'],
  'eur/try': ['Euro'],
  'euro': ['Euro'],
  'gbp/try': ['İngiliz Sterlini'],
};

function resolveLiveRate(item: TickerItem, displayRates: Rate[]): Rate | undefined {
  if (item.liveSymbol) {
    const bySym = displayRates.find((r) => r.liveSymbol === item.liveSymbol);
    if (bySym) return bySym;
  }
  const norm = item.name.trim().toLowerCase();
  const candidates = NAME_TO_RATE_MAP[norm];
  if (candidates) {
    for (const c of candidates) {
      const found = displayRates.find((r) => r.name === c);
      if (found) return found;
    }
  }
  return displayRates.find((r) => r.name.trim().toLowerCase() === norm);
}

const Ticker: React.FC = () => {
  const { tickerItems, displayRates, displaySettings } = useExchange();

  const resolvedItems = useMemo(() => {
    const visible = tickerItems.filter((item) => item.isVisible !== false);
    if (!displaySettings.isApiMode) return visible;

    return visible.map((item) => {
      const matched = resolveLiveRate(item, displayRates);
      if (!matched) return item;
      const rawChange = String(matched.change ?? '0').replace('%', '').replace(',', '.');
      const numChange = parseFloat(rawChange);
      const safeChange = Number.isFinite(numChange) ? numChange : 0;
      const isUp = safeChange >= 0;
      return {
        ...item,
        value: matched.sell,
        change: `${isUp ? '+' : ''}${safeChange.toFixed(2)}%`,
        isUp,
      };
    });
  }, [tickerItems, displayRates, displaySettings.isApiMode]);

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
        gap: '44px',
        justifyContent: 'space-around',
        whiteSpace: 'nowrap',
        willChange: 'transform',
        animation: resolvedItems.length > 0 ? 'ticker-scroll 28s linear infinite' : 'none',
      }}>
        {resolvedItems.map((item, index) => (
          <div key={item.id ?? `${item.name}-${index}`} className="ticker-item" style={{
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            fontSize: '12px',
            color: '#8B97B8'
          }}>
            <span style={{ fontWeight: 600, color: '#C8D4E8' }}>{item.name}</span>
            <span style={{ fontFamily: 'var(--font-mono)', color: '#F5D56E', fontWeight: 600 }}>
              {item.value}
            </span>
            <span style={{ color: item.isUp ? '#22C55E' : '#EF4444' }}>
              {item.change}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};

export default Ticker;
