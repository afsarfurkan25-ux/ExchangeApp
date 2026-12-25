package com.kurmatik.exchangeapp;

import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Kurmatik Exchange — Yerel (Native Android View) Sıfır-Kesinti Vitrin Kalkanı
 *
 * WebView herhangi bir nedenle (soğuk açılış, Google Play arka plan WebView güncellemesi,
 * Linux lmkd bellek tahliyesi veya Mali GPU sıfırlaması) yeniden oluşturulurken:
 * 1. Son doğrulanmış gerçek kur tablosunu, 14 Ayar altın kalın ayırıcı çizgisini, kuyumcu adını,
 *    üst duyuruyu, alt bant HAS/ONS/USD/EUR kotalarını ve sunucu-senkronlu canlı Türkiye saatini
 *    %100 yerel Android View katmanında (Chromium'dan tamamen bağımsız) kesintisiz ekranda tutar.
 * 2. Ekranda 1 milisaniye dahi beyaz/siyah boşluk oluşmasını ve MStar/Realtek/TCL TV panellerinin
 *    karanlık sahnede arka aydınlatmayı (Auto-Backlight PWM) kapatmasını fiziksel olarak engeller.
 * 3. Sabit 15 satır yuvası ve 6 alt bant kota yuvası önceden tahsis edilir (çalışma zamanında
 *    0 View tahsisi, 0 bellek büyümesi); saniye sayacı yalnızca kalkan görünürken (VISIBLE)
 *    çalışır, GONE olduğunda %0 CPU tüketir.
 */
public class NativeShowcaseShieldView extends FrameLayout {
    private static final String PREFS_NAME = "kurmatik_native_showcase_v1";
    private static final String KEY_SNAPSHOT_JSON = "last_valid_snapshot_json";
    private static final String KEY_CLOCK_OFFSET_MS = "last_valid_clock_offset_ms";
    private static final int MAX_ROWS = 15;
    static final int MAX_BOTTOM_QUOTES = 6;
    static final long MAX_REASONABLE_CLOCK_OFFSET_MS = 100L * 365L * 24L * 3600L * 1000L;
    static final long MIN_PLAUSIBLE_EPOCH_MS = 1_700_000_000_000L;

    private static final int COLOR_BG_ROOT = 0xFF0A0E1A;
    private static final int COLOR_BG_HEADER = 0xFF131B33;
    private static final int COLOR_BG_TABLE_HEAD = 0xFF16203C;
    private static final int COLOR_BG_CARD = 0xFF0E1529;
    private static final int COLOR_ROW_EVEN = 0xFF11192E;
    private static final int COLOR_ROW_ODD = 0xFF17223F;
    private static final int COLOR_GOLD_BRIGHT = 0xFFF5D56E;
    private static final int COLOR_GOLD_LABEL = 0xFFE5BC4A;
    private static final int COLOR_GOLD_BORDER = 0xFFD4A731;
    private static final int COLOR_GOLD_SUBTLE = 0xFF5C4818;
    private static final int COLOR_GREEN = 0xFF4ADE80;
    private static final int COLOR_WHITE = 0xFFF8FAFC;
    private static final int COLOR_TEXT_ROW = 0xFFE2E8F0;
    private static final int COLOR_SLATE = 0xFF94A3B8;

    private static final String[] DAYS_TR = {
            "Pazar", "Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi"
    };
    private static final String[] MONTHS_TR = {
            "Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran",
            "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"
    };

    public static final class FormattedTurkeyClock {
        public final long syncedEpochMs;
        public final String headerDateDots;
        public final String timeHms;
        public final String dateSubtitleTr;

        public FormattedTurkeyClock(
                long syncedEpochMs,
                String headerDateDots,
                String timeHms,
                String dateSubtitleTr
        ) {
            this.syncedEpochMs = syncedEpochMs;
            this.headerDateDots = headerDateDots;
            this.timeHms = timeHms;
            this.dateSubtitleTr = dateSubtitleTr;
        }
    }

    public static final class BottomQuoteItem {
        public final String label;
        public final String value;

        public BottomQuoteItem(String label, String value) {
            this.label = label != null ? label.trim() : "";
            this.value = value != null ? value.trim() : "";
        }
    }

    private static final class ParsedRateRow {
        final String name;
        final String buy;
        final String sell;
        final String type;
        final Boolean explicitThickDivider;

        ParsedRateRow(
                String name,
                String buy,
                String sell,
                String type,
                Boolean explicitThickDivider
        ) {
            this.name = name;
            this.buy = buy;
            this.sell = sell;
            this.type = type;
            this.explicitThickDivider = explicitThickDivider;
        }
    }

    private static final class RowHolder {
        final LinearLayout container;
        final TextView nameView;
        final TextView buyView;
        final TextView sellView;
        final View dividerView;

        RowHolder(
                LinearLayout container,
                TextView nameView,
                TextView buyView,
                TextView sellView,
                View dividerView
        ) {
            this.container = container;
            this.nameView = nameView;
            this.buyView = buyView;
            this.sellView = sellView;
            this.dividerView = dividerView;
        }
    }

    private static final class BottomQuoteHolder {
        final LinearLayout container;
        final View separatorView;
        final TextView labelView;
        final TextView valueView;

        BottomQuoteHolder(
                LinearLayout container,
                View separatorView,
                TextView labelView,
                TextView valueView
        ) {
            this.container = container;
            this.separatorView = separatorView;
            this.labelView = labelView;
            this.valueView = valueView;
        }
    }

    private final SharedPreferences prefs;
    private final Handler clockHandler = new Handler(Looper.getMainLooper());
    private final TextView bannerTextView;
    private final TextView headerDateView;
    private final TextView shopTitleView;
    private final TextView shopSubtitleView;
    private final TextView clockTimeView;
    private final TextView clockDateSubView;
    private final TextView bottomFallbackView;
    private final LinearLayout bottomQuotesRow;
    private final LinearLayout rowsContainer;
    private final LinearLayout emptyBootstrapBox;
    private final RowHolder[] rowHolders = new RowHolder[MAX_ROWS];
    private final BottomQuoteHolder[] bottomQuoteHolders = new BottomQuoteHolder[MAX_BOTTOM_QUOTES];
    private final List<BottomQuoteItem> lastExtraCurrencyQuotes = new ArrayList<>();
    private volatile long clockOffsetMs = 0L;

    private final Runnable nativeClockTick = new Runnable() {
        @Override
        public void run() {
            if (getVisibility() == View.VISIBLE && isAttachedToWindow()) {
                refreshClockTexts();
                clockHandler.postDelayed(this, 1_000L);
            }
        }
    };

    public NativeShowcaseShieldView(Context context) {
        super(context);
        this.prefs = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);

        setBackgroundColor(COLOR_BG_ROOT);
        setKeepScreenOn(true);
        setClickable(false);
        setFocusable(false);

        LinearLayout rootCol = new LinearLayout(context);
        rootCol.setOrientation(LinearLayout.VERTICAL);
        rootCol.setBackgroundColor(COLOR_BG_ROOT);

        // Üst altın şerit (2dp)
        View topGoldBar = new View(context);
        topGoldBar.setBackgroundColor(COLOR_GOLD_BORDER);
        rootCol.addView(topGoldBar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(2)
        ));

        // 1. Üst Başlık Çubuğu
        LinearLayout headerBar = new LinearLayout(context);
        headerBar.setOrientation(LinearLayout.HORIZONTAL);
        headerBar.setGravity(Gravity.CENTER_VERTICAL);
        headerBar.setBackgroundColor(COLOR_BG_HEADER);
        headerBar.setPadding(dp(14), dp(8), dp(14), dp(8));

        TextView logoBadge = new TextView(context);
        logoBadge.setText("KURMATİK");
        logoBadge.setTextColor(COLOR_GOLD_BRIGHT);
        logoBadge.setTypeface(Typeface.SERIF, Typeface.BOLD);
        logoBadge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f);
        headerBar.addView(logoBadge, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        bannerTextView = new TextView(context);
        bannerTextView.setText("SOMA SARRAF VE KUYUMCULAR DERNEĞİ TAVSİYE EDİLEN PERAKENDE SATIŞ FİYATLARIDIR.");
        bannerTextView.setTextColor(COLOR_GOLD_BRIGHT);
        bannerTextView.setTypeface(Typeface.SERIF, Typeface.BOLD);
        bannerTextView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f);
        bannerTextView.setGravity(Gravity.CENTER);
        bannerTextView.setMaxLines(2);
        bannerTextView.setEllipsize(TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams bannerLp = new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f
        );
        bannerLp.leftMargin = dp(12);
        bannerLp.rightMargin = dp(12);
        headerBar.addView(bannerTextView, bannerLp);

        headerDateView = new TextView(context);
        headerDateView.setTextColor(COLOR_GOLD_BRIGHT);
        headerDateView.setTypeface(Typeface.SERIF, Typeface.BOLD);
        headerDateView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f);
        headerBar.addView(headerDateView, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        rootCol.addView(headerBar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        View headerDivider = new View(context);
        headerDivider.setBackgroundColor(COLOR_GOLD_SUBTLE);
        rootCol.addView(headerDivider, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(1)
        ));

        // 2. Orta 2 Sütunlu Vitrin Gövdesi (Sol: Kur Tablosu, Sağ: Kuyumcu Adı + Güven Kartı + Canlı Saat)
        LinearLayout bodyRow = new LinearLayout(context);
        bodyRow.setOrientation(LinearLayout.HORIZONTAL);
        bodyRow.setPadding(dp(6), dp(5), dp(6), dp(5));

        // Sol Sütun: Kur Tablosu Kartı
        LinearLayout tableCard = new LinearLayout(context);
        tableCard.setOrientation(LinearLayout.VERTICAL);
        tableCard.setBackground(makeCardBackground(COLOR_BG_CARD, COLOR_GOLD_BORDER, dp(8)));

        // Tablo Başlığı
        LinearLayout tableHead = new LinearLayout(context);
        tableHead.setOrientation(LinearLayout.HORIZONTAL);
        tableHead.setGravity(Gravity.CENTER_VERTICAL);
        tableHead.setBackgroundColor(COLOR_BG_TABLE_HEAD);
        tableHead.setPadding(dp(12), dp(6), dp(12), dp(6));

        TextView thProd = makeHeaderCell(context, "ÜRÜN", COLOR_TEXT_ROW, Gravity.START | Gravity.CENTER_VERTICAL);
        TextView thBuy = makeHeaderCell(context, "ALIŞ", COLOR_GOLD_BRIGHT, Gravity.CENTER);
        TextView thSell = makeHeaderCell(context, "SATIŞ", COLOR_GREEN, Gravity.CENTER);
        tableHead.addView(thProd, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 0.38f));
        tableHead.addView(thBuy, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 0.31f));
        tableHead.addView(thSell, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 0.31f));
        tableCard.addView(tableHead, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        View thBorder = new View(context);
        thBorder.setBackgroundColor(COLOR_GOLD_BORDER);
        tableCard.addView(thBorder, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(2)
        ));

        // İlk kurulumda (henüz önbellekte hiçbir kur yokken) sahte fiyat göstermeyen yüksek kontrastlı hazırlık kutusu
        emptyBootstrapBox = new LinearLayout(context);
        emptyBootstrapBox.setOrientation(LinearLayout.VERTICAL);
        emptyBootstrapBox.setGravity(Gravity.CENTER);
        emptyBootstrapBox.setPadding(dp(20), dp(20), dp(20), dp(20));

        TextView bootTitle = new TextView(context);
        bootTitle.setText("KURMATİK");
        bootTitle.setTextColor(COLOR_GOLD_BRIGHT);
        bootTitle.setTypeface(Typeface.SERIF, Typeface.BOLD);
        bootTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 28f);
        bootTitle.setGravity(Gravity.CENTER);

        TextView bootSub = new TextView(context);
        bootSub.setText("CANLI KUR & VİTRİN VERİLERİ YÜKLENİYOR");
        bootSub.setTextColor(COLOR_WHITE);
        bootSub.setTypeface(Typeface.SANS_SERIF, Typeface.BOLD);
        bootSub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f);
        bootSub.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams bootSubLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT
        );
        bootSubLp.topMargin = dp(8);

        emptyBootstrapBox.addView(bootTitle);
        emptyBootstrapBox.addView(bootSub, bootSubLp);
        tableCard.addView(emptyBootstrapBox, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f
        ));

        // Önceden tahsisli 15 gerçek kur satırı (+ 14 Ayar altın kalın ayırıcı çizgi desteği)
        rowsContainer = new LinearLayout(context);
        rowsContainer.setOrientation(LinearLayout.VERTICAL);
        rowsContainer.setVisibility(View.GONE);
        for (int i = 0; i < MAX_ROWS; i++) {
            LinearLayout slot = new LinearLayout(context);
            slot.setOrientation(LinearLayout.VERTICAL);
            slot.setBackgroundColor(i % 2 == 0 ? COLOR_ROW_EVEN : COLOR_ROW_ODD);

            LinearLayout cellsRow = new LinearLayout(context);
            cellsRow.setOrientation(LinearLayout.HORIZONTAL);
            cellsRow.setGravity(Gravity.CENTER_VERTICAL);
            cellsRow.setPadding(dp(12), dp(1), dp(12), dp(1));

            TextView nameTv = new TextView(context);
            nameTv.setTextColor(COLOR_TEXT_ROW);
            nameTv.setTypeface(Typeface.SERIF, Typeface.BOLD);
            nameTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14.5f);
            nameTv.setSingleLine(true);
            nameTv.setEllipsize(TextUtils.TruncateAt.END);

            TextView buyTv = new TextView(context);
            buyTv.setTextColor(COLOR_GOLD_BRIGHT);
            buyTv.setTypeface(Typeface.SERIF, Typeface.BOLD);
            buyTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f);
            buyTv.setGravity(Gravity.CENTER);
            buyTv.setSingleLine(true);

            TextView sellTv = new TextView(context);
            sellTv.setTextColor(COLOR_GREEN);
            sellTv.setTypeface(Typeface.SERIF, Typeface.BOLD);
            sellTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f);
            sellTv.setGravity(Gravity.CENTER);
            sellTv.setSingleLine(true);

            cellsRow.addView(nameTv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 0.38f));
            cellsRow.addView(buyTv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 0.31f));
            cellsRow.addView(sellTv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 0.31f));
            slot.addView(cellsRow, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f
            ));

            View rowDivider = new View(context);
            rowDivider.setBackgroundColor(COLOR_GOLD_SUBTLE);
            slot.addView(rowDivider, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, dp(1))
            ));

            rowHolders[i] = new RowHolder(slot, nameTv, buyTv, sellTv, rowDivider);
            rowsContainer.addView(slot, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f
            ));
        }
        tableCard.addView(rowsContainer, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f
        ));

        LinearLayout.LayoutParams leftLp = new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.MATCH_PARENT, 0.74f
        );
        leftLp.rightMargin = dp(6);
        bodyRow.addView(tableCard, leftLp);

        // Sağ Sütun: Mağaza Kartı + Güven Kartı + Canlı Türkiye Saati Kartı
        LinearLayout rightCol = new LinearLayout(context);
        rightCol.setOrientation(LinearLayout.VERTICAL);

        // Mağaza Kartı
        LinearLayout shopCard = new LinearLayout(context);
        shopCard.setOrientation(LinearLayout.VERTICAL);
        shopCard.setGravity(Gravity.CENTER);
        shopCard.setPadding(dp(10), dp(10), dp(10), dp(10));
        shopCard.setBackground(makeCardBackground(COLOR_BG_HEADER, COLOR_GOLD_SUBTLE, dp(9)));

        shopTitleView = new TextView(context);
        shopTitleView.setText("KURMATİK");
        shopTitleView.setTextColor(COLOR_GOLD_BRIGHT);
        shopTitleView.setTypeface(Typeface.SERIF, Typeface.BOLD);
        shopTitleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20f);
        shopTitleView.setGravity(Gravity.CENTER);
        shopTitleView.setSingleLine(true);
        shopTitleView.setEllipsize(TextUtils.TruncateAt.END);

        shopSubtitleView = new TextView(context);
        shopSubtitleView.setText("— KUYUMCULUK —");
        shopSubtitleView.setTextColor(COLOR_SLATE);
        shopSubtitleView.setTypeface(Typeface.SANS_SERIF, Typeface.BOLD);
        shopSubtitleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 9.5f);
        shopSubtitleView.setGravity(Gravity.CENTER);

        shopCard.addView(shopTitleView);
        shopCard.addView(shopSubtitleView);
        LinearLayout.LayoutParams shopCardLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        );
        shopCardLp.bottomMargin = dp(6);
        rightCol.addView(shopCard, shopCardLp);

        // Güven & Yüksek APL Arka Aydınlatma Çapası Kartı (TV LED PWM Kapanmasını Fiziksel Olarak Engeller)
        LinearLayout trustCard = new LinearLayout(context);
        trustCard.setOrientation(LinearLayout.VERTICAL);
        trustCard.setGravity(Gravity.CENTER);
        trustCard.setPadding(dp(12), dp(14), dp(12), dp(14));
        trustCard.setBackground(makeCardBackground(COLOR_BG_HEADER, COLOR_GOLD_SUBTLE, dp(9)));

        TextView trustTop = new TextView(context);
        trustTop.setText("BU EKRANIN AÇIK OLDUĞU\nİŞLETMELERDEN,");
        trustTop.setTextColor(COLOR_WHITE);
        trustTop.setTypeface(Typeface.SERIF, Typeface.BOLD);
        trustTop.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f);
        trustTop.setGravity(Gravity.CENTER);

        TextView trustGold = new TextView(context);
        trustGold.setText("GÜVENLE ALIŞVERİŞ\nYAPABİLİRSİNİZ.");
        trustGold.setTextColor(COLOR_GOLD_BRIGHT);
        trustGold.setTypeface(Typeface.SERIF, Typeface.BOLD);
        trustGold.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f);
        trustGold.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams tgLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT
        );
        tgLp.topMargin = dp(4);

        trustCard.addView(trustTop);
        trustCard.addView(trustGold, tgLp);
        LinearLayout.LayoutParams trustLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f
        );
        trustLp.bottomMargin = dp(6);
        rightCol.addView(trustCard, trustLp);

        // Canlı Saat Kartı
        LinearLayout clockCard = new LinearLayout(context);
        clockCard.setOrientation(LinearLayout.VERTICAL);
        clockCard.setGravity(Gravity.CENTER);
        clockCard.setPadding(dp(10), dp(14), dp(10), dp(14));
        clockCard.setBackground(makeCardBackground(COLOR_BG_HEADER, COLOR_GOLD_BORDER, dp(9)));

        clockTimeView = new TextView(context);
        clockTimeView.setTextColor(COLOR_GOLD_BRIGHT);
        clockTimeView.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        clockTimeView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22f);
        clockTimeView.setGravity(Gravity.CENTER);

        clockDateSubView = new TextView(context);
        clockDateSubView.setTextColor(COLOR_SLATE);
        clockDateSubView.setTypeface(Typeface.SANS_SERIF, Typeface.BOLD);
        clockDateSubView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f);
        clockDateSubView.setGravity(Gravity.CENTER);

        clockCard.addView(clockTimeView);
        clockCard.addView(clockDateSubView);
        rightCol.addView(clockCard, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        bodyRow.addView(rightCol, new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.MATCH_PARENT, 0.26f
        ));

        rootCol.addView(bodyRow, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f
        ));

        // 3. Alt Çubuk (Canlı Vitrin ile Birebir Uyumlu HAS, ONS, USD/TRY ve EUR/TRY Kotaları)
        View bottomDivider = new View(context);
        bottomDivider.setBackgroundColor(COLOR_GOLD_SUBTLE);
        rootCol.addView(bottomDivider, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(1)
        ));

        LinearLayout bottomBar = new LinearLayout(context);
        bottomBar.setOrientation(LinearLayout.HORIZONTAL);
        bottomBar.setGravity(Gravity.CENTER_VERTICAL);
        bottomBar.setBackgroundColor(COLOR_BG_HEADER);
        bottomBar.setPadding(dp(14), dp(6), dp(14), dp(6));

        bottomFallbackView = new TextView(context);
        bottomFallbackView.setText("KURMATİK CANLI VİTRİN KORUMA KALKANI AKTİF");
        bottomFallbackView.setTextColor(COLOR_GOLD_BRIGHT);
        bottomFallbackView.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        bottomFallbackView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f);
        bottomFallbackView.setSingleLine(true);
        bottomFallbackView.setEllipsize(TextUtils.TruncateAt.END);
        bottomBar.addView(bottomFallbackView, new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f
        ));

        bottomQuotesRow = new LinearLayout(context);
        bottomQuotesRow.setOrientation(LinearLayout.HORIZONTAL);
        bottomQuotesRow.setGravity(Gravity.CENTER_VERTICAL);
        bottomQuotesRow.setVisibility(View.GONE);
        for (int q = 0; q < MAX_BOTTOM_QUOTES; q++) {
            LinearLayout qSlot = new LinearLayout(context);
            qSlot.setOrientation(LinearLayout.HORIZONTAL);
            qSlot.setGravity(Gravity.CENTER_VERTICAL);
            qSlot.setVisibility(View.GONE);

            View sep = new View(context);
            sep.setBackgroundColor(COLOR_GOLD_SUBTLE);
            LinearLayout.LayoutParams sepLp = new LinearLayout.LayoutParams(Math.max(1, dp(1)), dp(16));
            sepLp.leftMargin = dp(11);
            sepLp.rightMargin = dp(11);
            sep.setVisibility(q == 0 ? View.GONE : View.VISIBLE);
            qSlot.addView(sep, sepLp);

            TextView qLabel = new TextView(context);
            qLabel.setTextColor(COLOR_GOLD_LABEL);
            qLabel.setTypeface(Typeface.SANS_SERIF, Typeface.BOLD);
            qLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
            qLabel.setSingleLine(true);
            qSlot.addView(qLabel, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT
            ));

            TextView qVal = new TextView(context);
            qVal.setTextColor(COLOR_GOLD_BRIGHT);
            qVal.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
            qVal.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f);
            qVal.setSingleLine(true);
            LinearLayout.LayoutParams qValLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT
            );
            qValLp.leftMargin = dp(6);
            qSlot.addView(qVal, qValLp);

            bottomQuoteHolders[q] = new BottomQuoteHolder(qSlot, sep, qLabel, qVal);
            bottomQuotesRow.addView(qSlot, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT
            ));
        }
        LinearLayout.LayoutParams quotesRowLp = new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f
        );
        quotesRowLp.rightMargin = dp(10);
        bottomBar.addView(bottomQuotesRow, quotesRowLp);

        TextView footerBrand = new TextView(context);
        footerBrand.setText("FİYATLAR BİLGİ AMAÇLIDIR • kurmatik.net");
        footerBrand.setTextColor(COLOR_SLATE);
        footerBrand.setTypeface(Typeface.SANS_SERIF, Typeface.BOLD);
        footerBrand.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10f);
        bottomBar.addView(footerBrand, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        rootCol.addView(bottomBar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        // Alt altın şerit (2dp)
        View bottomGoldBar = new View(context);
        bottomGoldBar.setBackgroundColor(COLOR_GOLD_BORDER);
        rootCol.addView(bottomGoldBar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(2)
        ));

        addView(rootCol, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT
        ));

        loadPersistedClockOffset();
        loadPersistedSnapshot();
        refreshClockTexts();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private static void setViewHeightIfChanged(View view, int heightPx) {
        ViewGroup.LayoutParams lp = view.getLayoutParams();
        if (lp != null && lp.height != heightPx) {
            lp.height = heightPx;
            view.setLayoutParams(lp);
        }
    }

    private static GradientDrawable makeCardBackground(int fillColor, int strokeColor, int radiusPx) {
        GradientDrawable gd = new GradientDrawable();
        gd.setShape(GradientDrawable.RECTANGLE);
        gd.setColor(fillColor);
        gd.setCornerRadius(radiusPx);
        gd.setStroke(2, strokeColor);
        return gd;
    }

    private static TextView makeHeaderCell(Context ctx, String text, int color, int gravity) {
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTextColor(color);
        tv.setGravity(gravity);
        tv.setTypeface(Typeface.SANS_SERIF, Typeface.BOLD);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
        return tv;
    }

    public static long sanitizeClockOffsetMs(long candidateOffsetMs) {
        if (candidateOffsetMs < -MAX_REASONABLE_CLOCK_OFFSET_MS
                || candidateOffsetMs > MAX_REASONABLE_CLOCK_OFFSET_MS) {
            return 0L;
        }
        return candidateOffsetMs;
    }

    public static long computeSyncedEpochMs(long systemNowMs, long clockOffsetMs) {
        long safeOffset = sanitizeClockOffsetMs(clockOffsetMs);
        long candidate = systemNowMs + safeOffset;
        if (candidate < MIN_PLAUSIBLE_EPOCH_MS && systemNowMs >= MIN_PLAUSIBLE_EPOCH_MS) {
            return systemNowMs;
        }
        return candidate;
    }

    public static FormattedTurkeyClock formatTurkeyClockParts(long systemNowMs, long clockOffsetMs) {
        long syncedMs = computeSyncedEpochMs(systemNowMs, clockOffsetMs);
        TimeZone trTz = TimeZone.getTimeZone("GMT+03:00");
        Calendar cal = Calendar.getInstance(trTz, Locale.US);
        cal.setTimeInMillis(syncedMs);

        int year = cal.get(Calendar.YEAR);
        int month = cal.get(Calendar.MONTH);
        int dom = cal.get(Calendar.DAY_OF_MONTH);
        int dow = cal.get(Calendar.DAY_OF_WEEK) - 1;
        int hour = cal.get(Calendar.HOUR_OF_DAY);
        int minute = cal.get(Calendar.MINUTE);
        int second = cal.get(Calendar.SECOND);

        String headerDateDots = String.format(Locale.US, "%02d.%02d.%04d", dom, month + 1, year);
        String timeHms = String.format(Locale.US, "%02d:%02d:%02d", hour, minute, second);
        String dayName = (dow >= 0 && dow < DAYS_TR.length) ? DAYS_TR[dow] : "";
        String monthName = (month >= 0 && month < MONTHS_TR.length) ? MONTHS_TR[month] : "";
        String dateSubtitleTr = dom + " " + monthName + " " + dayName;

        return new FormattedTurkeyClock(syncedMs, headerDateDots, timeHms, dateSubtitleTr);
    }

    /**
     * RateTable.tsx (Madde #47) ile birebir aynı kural:
     * "14 Ayar" satırının altında bir sonraki altın satırı varsa 5dp kalın altın (#F5D56E) ayırıcı çizer.
     */
    public static boolean shouldRenderThickAyarDivider(
            String rowName,
            String rowType,
            String nextRowType,
            boolean hasNextRow,
            Boolean explicitThickFlag
    ) {
        if (!hasNextRow) {
            return false;
        }
        if (explicitThickFlag != null) {
            return explicitThickFlag;
        }
        if (rowName == null) {
            return false;
        }
        if (rowType != null && !rowType.isEmpty() && !"gold".equalsIgnoreCase(rowType)) {
            return false;
        }
        if (nextRowType != null && !nextRowType.isEmpty() && !"gold".equalsIgnoreCase(nextRowType)) {
            return false;
        }
        return rowName.trim().toLowerCase(new Locale("tr", "TR")).contains("14 ayar");
    }

    public static List<BottomQuoteItem> buildBottomQuoteItems(
            String hasVal,
            String onsVal,
            List<BottomQuoteItem> extraCurrencyQuotes,
            boolean hasHydratedRates
    ) {
        String cleanHas = (hasVal == null || hasVal.trim().isEmpty()) ? "—" : hasVal.trim();
        String cleanOns = (onsVal == null || onsVal.trim().isEmpty()) ? "—" : onsVal.trim();
        List<BottomQuoteItem> validExtras = new ArrayList<>();
        if (extraCurrencyQuotes != null) {
            int maxExtras = MAX_BOTTOM_QUOTES - 2;
            for (int i = 0; i < extraCurrencyQuotes.size() && validExtras.size() < maxExtras; i++) {
                BottomQuoteItem q = extraCurrencyQuotes.get(i);
                if (q != null && !q.label.isEmpty() && !q.value.isEmpty()) {
                    validExtras.add(q);
                }
            }
        }
        boolean hasAnyMeaningfulData = hasHydratedRates
                || !"—".equals(cleanHas)
                || !"—".equals(cleanOns)
                || !validExtras.isEmpty();
        if (!hasAnyMeaningfulData) {
            return Collections.emptyList();
        }
        List<BottomQuoteItem> result = new ArrayList<>(2 + validExtras.size());
        result.add(new BottomQuoteItem("HAS", cleanHas));
        result.add(new BottomQuoteItem("ONS", cleanOns));
        result.addAll(validExtras);
        return result;
    }

    @Override
    public void setVisibility(int visibility) {
        super.setVisibility(visibility);
        clockHandler.removeCallbacks(nativeClockTick);
        if (visibility == View.VISIBLE) {
            refreshClockTexts();
            clockHandler.postDelayed(nativeClockTick, 1_000L);
        }
    }

    @Override
    protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        if (getVisibility() == View.VISIBLE) {
            refreshClockTexts();
            clockHandler.removeCallbacks(nativeClockTick);
            clockHandler.postDelayed(nativeClockTick, 1_000L);
        }
    }

    @Override
    protected void onDetachedFromWindow() {
        clockHandler.removeCallbacks(nativeClockTick);
        super.onDetachedFromWindow();
    }

    private void refreshClockTexts() {
        FormattedTurkeyClock parts = formatTurkeyClockParts(System.currentTimeMillis(), clockOffsetMs);
        headerDateView.setText(parts.headerDateDots);
        clockTimeView.setText(parts.timeHms);
        clockDateSubView.setText(parts.dateSubtitleTr);
    }

    private void loadPersistedClockOffset() {
        try {
            if (prefs.contains(KEY_CLOCK_OFFSET_MS)) {
                this.clockOffsetMs = sanitizeClockOffsetMs(prefs.getLong(KEY_CLOCK_OFFSET_MS, 0L));
            }
        } catch (Throwable ignored) {
        }
    }

    private void loadPersistedSnapshot() {
        try {
            String raw = prefs.getString(KEY_SNAPSHOT_JSON, null);
            if (raw != null && !raw.isEmpty()) {
                applySnapshotJsonInternal(raw, false);
            }
        } catch (Throwable ignored) {
        }
    }

    public void updateFromJsSnapshot(String jsonPayload) {
        if (jsonPayload == null || jsonPayload.isEmpty() || jsonPayload.length() > 32_768) {
            return;
        }
        applySnapshotJsonInternal(jsonPayload, true);
    }

    private void applyRowDividerStyle(
            RowHolder holder,
            boolean isLastRow,
            boolean thickAyarDivider,
            boolean goldToCurrencyDivider
    ) {
        if (isLastRow) {
            holder.dividerView.setVisibility(View.GONE);
            return;
        }
        if (thickAyarDivider) {
            setViewHeightIfChanged(holder.dividerView, Math.max(3, dp(5)));
            holder.dividerView.setBackgroundColor(COLOR_GOLD_BRIGHT);
        } else if (goldToCurrencyDivider) {
            setViewHeightIfChanged(holder.dividerView, Math.max(2, dp(3)));
            holder.dividerView.setBackgroundColor(COLOR_GOLD_BORDER);
        } else {
            setViewHeightIfChanged(holder.dividerView, Math.max(1, dp(1)));
            holder.dividerView.setBackgroundColor(COLOR_GOLD_SUBTLE);
        }
        holder.dividerView.setVisibility(View.VISIBLE);
    }

    private void applyBottomQuotesToViews(List<BottomQuoteItem> items) {
        if (items == null || items.isEmpty()) {
            bottomQuotesRow.setVisibility(View.GONE);
            bottomFallbackView.setVisibility(View.VISIBLE);
            return;
        }
        int count = Math.min(items.size(), MAX_BOTTOM_QUOTES);
        for (int i = 0; i < count; i++) {
            BottomQuoteItem item = items.get(i);
            BottomQuoteHolder holder = bottomQuoteHolders[i];
            holder.separatorView.setVisibility(i == 0 ? View.GONE : View.VISIBLE);
            holder.labelView.setText(item.label.toUpperCase(new Locale("tr", "TR")));
            holder.valueView.setText(item.value);
            holder.container.setVisibility(View.VISIBLE);
        }
        for (int i = count; i < MAX_BOTTOM_QUOTES; i++) {
            bottomQuoteHolders[i].container.setVisibility(View.GONE);
        }
        bottomFallbackView.setVisibility(View.GONE);
        bottomQuotesRow.setVisibility(View.VISIBLE);
    }

    private void applySnapshotJsonInternal(String jsonPayload, boolean persist) {
        try {
            JSONObject obj = new JSONObject(jsonPayload);
            String shopName = obj.optString("shopName", "").trim();
            String banner = obj.optString("scrollingText", "").trim();
            String hasVal = obj.optString("has", "").trim();
            String onsVal = obj.optString("ons", "").trim();
            JSONArray ratesArr = obj.optJSONArray("rates");

            if (obj.has("clockOffsetMs") && !obj.isNull("clockOffsetMs")) {
                long safeOffset = sanitizeClockOffsetMs(obj.optLong("clockOffsetMs", 0L));
                boolean offsetChanged = (safeOffset != this.clockOffsetMs);
                this.clockOffsetMs = safeOffset;
                if (offsetChanged) {
                    refreshClockTexts();
                }
                if (persist) {
                    prefs.edit().putLong(KEY_CLOCK_OFFSET_MS, safeOffset).apply();
                }
            }

            if (!banner.isEmpty()) {
                bannerTextView.setText(banner.toUpperCase(new Locale("tr", "TR")));
            }
            if (!shopName.isEmpty()) {
                applyShopBranding(shopName);
            }

            if (obj.has("bottomQuotes") && !obj.isNull("bottomQuotes")) {
                lastExtraCurrencyQuotes.clear();
                JSONArray bqArr = obj.optJSONArray("bottomQuotes");
                if (bqArr != null) {
                    int bqLimit = Math.min(bqArr.length(), MAX_BOTTOM_QUOTES - 2);
                    for (int i = 0; i < bqLimit; i++) {
                        JSONObject qObj = bqArr.optJSONObject(i);
                        if (qObj == null) continue;
                        String lbl = qObj.optString("label", "").trim();
                        String val = qObj.optString("value", "").trim();
                        if (!lbl.isEmpty() && !val.isEmpty()) {
                            lastExtraCurrencyQuotes.add(new BottomQuoteItem(lbl, val));
                        }
                    }
                }
            }

            List<ParsedRateRow> parsedRows = new ArrayList<>(MAX_ROWS);
            if (ratesArr != null) {
                int limit = Math.min(ratesArr.length(), MAX_ROWS);
                for (int i = 0; i < limit; i++) {
                    JSONObject item = ratesArr.optJSONObject(i);
                    if (item == null) continue;
                    String name = item.optString("name", "").trim();
                    String buy = item.optString("buy", "").trim();
                    String sell = item.optString("sell", "").trim();
                    if (name.isEmpty() || buy.isEmpty()) continue;
                    String rowType = item.optString("type", "").trim();
                    Boolean explicitThick = item.has("thickDivider") && !item.isNull("thickDivider")
                            ? item.optBoolean("thickDivider", false)
                            : null;
                    parsedRows.add(new ParsedRateRow(name, buy, sell, rowType, explicitThick));
                }
            }

            int populated = parsedRows.size();
            for (int i = 0; i < populated; i++) {
                ParsedRateRow cur = parsedRows.get(i);
                boolean hasNext = (i + 1) < populated;
                ParsedRateRow next = hasNext ? parsedRows.get(i + 1) : null;
                boolean thickAyar = shouldRenderThickAyarDivider(
                        cur.name,
                        cur.type,
                        next != null ? next.type : null,
                        hasNext,
                        cur.explicitThickDivider
                );
                boolean goldToCurrency = hasNext
                        && !thickAyar
                        && (cur.type.isEmpty() || "gold".equalsIgnoreCase(cur.type))
                        && next != null
                        && "currency".equalsIgnoreCase(next.type);

                RowHolder holder = rowHolders[i];
                holder.nameView.setText(cur.name);
                holder.buyView.setText(cur.buy);
                holder.sellView.setText(cur.sell);
                applyRowDividerStyle(holder, !hasNext, thickAyar, goldToCurrency);
                holder.container.setVisibility(View.VISIBLE);
            }

            for (int i = populated; i < MAX_ROWS; i++) {
                rowHolders[i].container.setVisibility(View.GONE);
            }

            List<BottomQuoteItem> bottomItems = buildBottomQuoteItems(
                    hasVal,
                    onsVal,
                    lastExtraCurrencyQuotes,
                    populated > 0
            );
            applyBottomQuotesToViews(bottomItems);

            if (populated > 0) {
                emptyBootstrapBox.setVisibility(View.GONE);
                rowsContainer.setVisibility(View.VISIBLE);
                if (persist) {
                    String toPersist = jsonPayload;
                    if (!obj.has("bottomQuotes") && !lastExtraCurrencyQuotes.isEmpty()) {
                        JSONArray preservedBq = new JSONArray();
                        for (BottomQuoteItem q : lastExtraCurrencyQuotes) {
                            JSONObject qJson = new JSONObject();
                            qJson.put("label", q.label);
                            qJson.put("value", q.value);
                            preservedBq.put(qJson);
                        }
                        obj.put("bottomQuotes", preservedBq);
                        toPersist = obj.toString();
                    }
                    prefs.edit().putString(KEY_SNAPSHOT_JSON, toPersist).apply();
                }
            }
        } catch (Throwable ignored) {
        }
    }

    private void applyShopBranding(String rawShopName) {
        String upper = rawShopName.trim().toUpperCase(new Locale("tr", "TR"));
        String[] suffixes = {" KUYUMCULUK", " SARRAFİYE", " SARRAFIYE", " KUYUMCU"};
        String main = upper;
        String sub = "KUYUMCULUK";
        for (String sfx : suffixes) {
            if (upper.endsWith(sfx) && upper.length() > sfx.length()) {
                main = upper.substring(0, upper.length() - sfx.length()).trim();
                sub = sfx.trim();
                break;
            }
        }
        shopTitleView.setText(main);
        shopSubtitleView.setText("— " + sub + " —");
    }

    public void shutdown() {
        clockHandler.removeCallbacksAndMessages(null);
    }
}
