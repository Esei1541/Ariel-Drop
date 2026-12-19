-keepattributes SourceFile,LineNumberTable
-keep class com.arieldrop.app.core.model.** { *; }
-keepclassmembers enum com.arieldrop.app.core.model.** { *; }
-keep class com.arieldrop.app.core.network.** { *; }
-keep class com.arieldrop.app.core.dialogue.** { *; }
-keep class com.arieldrop.app.core.direct.** { *; }
-keep class * extends androidx.work.CoroutineWorker {
    public <init>(android.content.Context, androidx.work.WorkerParameters);
}
-dontwarn okhttp3.**
-dontwarn okio.**
