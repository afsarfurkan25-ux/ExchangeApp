package com.kurmatik.exchangeapp;

import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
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
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Kurmatik Exchange — Yerel (Native Android View) Sıfır-Kesinti Vitrin Kalkanı
 *
 * WebView herhangi bir nedenle (soğuk açılış, Google Play arka plan WebView güncellemesi,
 * Linux lmkd bellek tahliyesi veya Mali GPU sıfırlaması) yeniden oluşturulurken:
 * 1. Son doğrulanmış gerçek kur tablosunu, kuyumcu adını, üst duyuruyu ve canlı Türkiye saatini
 *    %100 yerel Android View katmanında (Chromium'dan tamamen bağımsız) kesintisiz ekranda tutar.
 * 2. Ekranda 1 milisaniye dahi beyaz/siyah boşluk oluşmasını ve MStar/Realtek/TCL TV panellerinin
 *    karanlık sahnede arka aydınlatmayı (Auto-Backlight PWM) kapatmasını fiziksel olarak engeller.
 * 3. Sabit 15 satır yuvası önceden tahsis edilir (çalışma zamanında 0 View tahsisi, 0 bellek büyümesi);
 *    saniye sayacı yalnızca kalkan görünürken (VISIBLE) çalışır, GONE olduğunda %0 CPU tüketir.
 */
public class NativeShowcaseShieldView extends FrameLayout {
    private static final String PREFS_NAME = "kurmatik_native_showcase_v1";
    private static final String KEY_SNAPSHOT_JSON = "last_valid_snapshot_json";
    private static final int MAX_ROWS = 15;

    private static final int COLOR_BG_ROOT = Color.parseColor("#0A0E1A");
    private static final int COLOR_BG_HEADER = Color.parseColor("#131B33");
    private static final int COLOR_BG_CARD = Color.parseColor("#0E1529");
    private static final int COLOR_ROW_EVEN = Color.parseColor("#11192E");
    private static final int COLOR_ROW_ODD = Color.parseColor("#17223F");
    private static final int COLOR_GOLD_BRIGHT = Color.parseColor("#F5D56E");
    private static final int COLOR_GOLD_BORDER = Color.parseColor("#D4A731");
    private static final int COLOR_GOLD_SUBTLE = Color.parseColor("#5C4818");
    private static final int COLOR_GREEN = Color.parseColor("#4ADE80");
    private static final int COLOR_WHITE = Color.parseColor("#F8FAFC");
    private static final int COLOR_TEXT_ROW = Color.parseColor("#E2E8F0");
    private static final int COLOR_SLATE = Color.parseColor("#94A3B8");

    private static final String[] DAYS_TR = {
            "Pazar", "Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi"
    };
    private static final String[] MONTHS_TR = {
            "Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran",
            "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"
    };

    private static final class RowHolder {
        final LinearLayout container;
        final TextView nameView;
        final TextView buyView;
        final TextView sellView;

        RowHolder(LinearLayout container, TextView nameView, TextView buyView, TextView sellView) {
            this.container = container;
            this.nameView = nameView;
            this.buyView = buyView;
            this.sellView = sellView;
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
    private final TextView bottomQuotesView;
    private final LinearLayout rowsContainer;
    private final LinearLayout emptyBootstrapBox;
    private final RowHolder[] rowHolders = new RowHolder[MAX_ROWS];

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
        tableHead.setBackgroundColor(Color.parseColor("#16203C"));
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

        // Önceden tahsisli 15 gerçek kur satırı
        rowsContainer = new LinearLayout(context);
        rowsContainer.setOrientation(LinearLayout.VERTICAL);
        rowsContainer.setVisibility(View.GONE);
        for (int i = 0; i < MAX_ROWS; i++) {
            LinearLayout row = new LinearLayout(context);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setBackgroundColor(i % 2 == 0 ? COLOR_ROW_EVEN : COLOR_ROW_ODD);
            row.setPadding(dp(12), dp(2), dp(12), dp(2));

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

            row.addView(nameTv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 0.38f));
            row.addView(buyTv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 0.31f));
            row.addView(sellTv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 0.31f));

            rowHolders[i] = new RowHolder(row, nameTv, buyTv, sellTv);
            rowsContainer.addView(row, new LinearLayout.LayoutParams(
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

        // 3. Alt Çubuk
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

        bottomQuotesView = new TextView(context);
        bottomQuotesView.setText("KURMATİK CANLI VİTRİN KORUMA KALKANI AKTİF");
        bottomQuotesView.setTextColor(COLOR_GOLD_BRIGHT);
        bottomQuotesView.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        bottomQuotesView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f);
        bottomQuotesView.setSingleLine(true);
        bottomQuotesView.setEllipsize(TextUtils.TruncateAt.END);
        bottomBar.addView(bottomQuotesView, new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f
        ));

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

        refreshClockTexts();
        loadPersistedSnapshot();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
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
        long nowMs = System.currentTimeMillis();
        TimeZone trTz = TimeZone.getTimeZone("GMT+03:00");
        Date nowDate = new Date(nowMs);

        SimpleDateFormat dateDots = new SimpleDateFormat("dd.MM.yyyy", Locale.US);
        dateDots.setTimeZone(trTz);
        headerDateView.setText(dateDots.format(nowDate));

        SimpleDateFormat hms = new SimpleDateFormat("HH:mm:ss", Locale.US);
        hms.setTimeZone(trTz);
        clockTimeView.setText(hms.format(nowDate));

        java.util.Calendar cal = java.util.Calendar.getInstance(trTz);
        cal.setTimeInMillis(nowMs);
        int dom = cal.get(java.util.Calendar.DAY_OF_MONTH);
        int month = cal.get(java.util.Calendar.MONTH);
        int dow = cal.get(java.util.Calendar.DAY_OF_WEEK) - 1;
        String dayName = (dow >= 0 && dow < DAYS_TR.length) ? DAYS_TR[dow] : "";
        String monthName = (month >= 0 && month < MONTHS_TR.length) ? MONTHS_TR[month] : "";
        clockDateSubView.setText(dom + " " + monthName + " " + dayName);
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

    private void applySnapshotJsonInternal(String jsonPayload, boolean persist) {
        try {
            JSONObject obj = new JSONObject(jsonPayload);
            String shopName = obj.optString("shopName", "").trim();
            String banner = obj.optString("scrollingText", "").trim();
            String hasVal = obj.optString("has", "").trim();
            String onsVal = obj.optString("ons", "").trim();
            JSONArray ratesArr = obj.optJSONArray("rates");

            if (!banner.isEmpty()) {
                bannerTextView.setText(banner.toUpperCase(new Locale("tr", "TR")));
            }
            if (!shopName.isEmpty()) {
                applyShopBranding(shopName);
            }

            StringBuilder bottomSb = new StringBuilder();
            if (!hasVal.isEmpty() && !"—".equals(hasVal)) {
                bottomSb.append("HAS  ").append(hasVal);
            }
            if (!onsVal.isEmpty() && !"—".equals(onsVal)) {
                if (bottomSb.length() > 0) bottomSb.append("   |   ");
                bottomSb.append("ONS  ").append(onsVal);
            }
            if (bottomSb.length() > 0) {
                bottomQuotesView.setText(bottomSb.toString());
            }

            int populated = 0;
            if (ratesArr != null) {
                int limit = Math.min(ratesArr.length(), MAX_ROWS);
                for (int i = 0; i < limit; i++) {
                    JSONObject item = ratesArr.optJSONObject(i);
                    if (item == null) continue;
                    String name = item.optString("name", "").trim();
                    String buy = item.optString("buy", "").trim();
                    String sell = item.optString("sell", "").trim();
                    if (name.isEmpty() || buy.isEmpty()) continue;

                    RowHolder holder = rowHolders[populated];
                    holder.nameView.setText(name);
                    holder.buyView.setText(buy);
                    holder.sellView.setText(sell);
                    holder.container.setVisibility(View.VISIBLE);
                    populated++;
                }
            }

            for (int i = populated; i < MAX_ROWS; i++) {
                rowHolders[i].container.setVisibility(View.GONE);
            }

            if (populated > 0) {
                emptyBootstrapBox.setVisibility(View.GONE);
                rowsContainer.setVisibility(View.VISIBLE);
                if (persist) {
                    prefs.edit().putString(KEY_SNAPSHOT_JSON, jsonPayload).apply();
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
