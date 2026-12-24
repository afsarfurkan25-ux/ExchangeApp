-- ==============================================================================
-- KURMATİK EXCHANGE — OPSİYONEL (BOŞ / NULL) SATIŞ FİYATI YAMASI
-- Amaç: 18 Ayar / 14 Ayar gibi yalnızca alış fiyatı gösterilen ürünlerde
--       public.rates.sell alanının NULL (boş) kaydedilebilmesine izin verir.
--       Satış fiyatı girildiğinde Alış <= Satış ve > 0 koruması aynen devam eder.
-- ==============================================================================

ALTER TABLE public.rates ALTER COLUMN sell DROP NOT NULL;

CREATE OR REPLACE FUNCTION public.validate_rate_math()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_buy NUMERIC;
    v_sell NUMERIC;
BEGIN
    BEGIN
        v_buy := replace(btrim(NEW.buy), ',', '.')::numeric;
    EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'Alış fiyatı sayısal olmalıdır (Ürün: %, Alış: %)', NEW.name, NEW.buy;
    END;

    IF v_buy IS NULL
       OR v_buy IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)
       OR v_buy <= 0 THEN
        RAISE EXCEPTION 'Alış fiyatı sonlu ve sıfırdan büyük olmalıdır (Ürün: %)', NEW.name;
    END IF;

    -- Satış fiyatı boş / NULL bırakılmışsa kabul et
    IF NEW.sell IS NULL OR btrim(NEW.sell) = '' OR btrim(NEW.sell) IN ('-', '—') THEN
        NEW.sell := NULL;
    ELSE
        BEGIN
            v_sell := replace(btrim(NEW.sell), ',', '.')::numeric;
        EXCEPTION WHEN OTHERS THEN
            RAISE EXCEPTION 'Satış fiyatı sayısal veya boş olmalıdır (Ürün: %, Satış: %)', NEW.name, NEW.sell;
        END;

        IF v_sell IS NULL
           OR v_sell IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)
           OR v_sell <= 0 THEN
            RAISE EXCEPTION 'Satış fiyatı girildiğinde sıfırdan büyük olmalıdır (Ürün: %)', NEW.name;
        END IF;

        IF v_buy > v_sell THEN
            RAISE EXCEPTION 'Alış fiyatı (%) satış fiyatından (%) büyük olamaz! (Ürün: %)', v_buy, v_sell, NEW.name;
        END IF;
    END IF;

    NEW.updated_at := now();
    RETURN NEW;
END;
$$;
