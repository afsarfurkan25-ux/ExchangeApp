package com.kurmatik.exchangeapp;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.UserManager;
import android.provider.Settings;
import android.util.Log;

/**
 * Kuyumcu / Döviz bürosu sabah 08:00'de dükkan şalterini açtığında veya gece elektrik
 * kesintisi sonrası Android TV / TV Box yeniden başladığında vitrin ekranını kumandaya
 * dokunmadan otomatik olarak başlatır (OPS-02).
 */
public class BootReceiver extends BroadcastReceiver {
    private static final String TAG = "KurmatikTVBoot";
    public static final String EXTRA_BOOT_LAUNCH = "kurmatik_boot_launch";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null || intent.getAction() == null) {
            return;
        }
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || "android.intent.action.QUICKBOOT_POWERON".equals(action)
                || "com.htc.intent.action.QUICKBOOT_POWERON".equals(action)) {
            try {
                // Direct Boot sırasında Credential-Encrypted WebView profili henüz kilitliyse çökme önlemi
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    UserManager um = (UserManager) context.getSystemService(Context.USER_SERVICE);
                    if (um != null && !um.isUserUnlocked()) {
                        Log.w(TAG, "Kullanıcı depolaması henüz kilitli; BOOT_COMPLETED bekleniyor.");
                        return;
                    }
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && !Settings.canDrawOverlays(context)) {
                    Log.w(TAG, "Android 10+ cihazda SYSTEM_ALERT_WINDOW izni kapali; sistem arka plan acilisini kisitlayabilir.");
                }
                Intent launchIntent = new Intent(context, MainActivity.class);
                launchIntent.putExtra(EXTRA_BOOT_LAUNCH, true);
                launchIntent.addFlags(
                        Intent.FLAG_ACTIVITY_NEW_TASK
                                | Intent.FLAG_ACTIVITY_CLEAR_TOP
                                | Intent.FLAG_ACTIVITY_SINGLE_TOP
                );
                context.startActivity(launchIntent);
                Log.i(TAG, "Sabah acilis / elektrik kesintisi sonrasi MainActivity otomatik baslatildi (" + action + ")");
            } catch (Exception e) {
                Log.e(TAG, "BootReceiver baslatma hatasi", e);
            }
        }
    }
}
