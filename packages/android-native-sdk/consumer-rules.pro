-keep class com.callstack.performanceanalytics.** { *; }
-keep class com.margelo.analytics.nativecore.AnalyticsUploadWorker { *; }

# LabMode looks up the host application's flag by class and field name.
-keepclasseswithmembers class **.BuildConfig {
    public static final boolean CALLSTACK_REGRESSION_LAB;
}
