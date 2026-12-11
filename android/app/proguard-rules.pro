# Capacitor & WebView JS bridge korumalari (Release derlemesi icin — OPS-03)
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,SourceFile,LineNumberTable
-keepattributes JavascriptInterface

-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

-keep class com.getcapacitor.** { *; }
-keep class com.kurmatik.exchangeapp.** { *; }
-dontwarn com.getcapacitor.**
