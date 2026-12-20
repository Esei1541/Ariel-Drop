-keepattributes SourceFile,LineNumberTable
-keep class com.arieldrop.app.core.model.** { *; }
-keepclassmembers enum com.arieldrop.app.core.model.** { *; }
-keep class com.arieldrop.app.core.network.** { *; }
-keep class com.arieldrop.app.core.dialogue.** { *; }
-keep class com.arieldrop.app.core.direct.** { *; }
# These classes are instantiated by name at runtime, so R8 full mode cannot see the constructor calls.
-keep class * extends androidx.work.ListenableWorker {
    <init>(android.content.Context, androidx.work.WorkerParameters);
}
-keep class * extends androidx.work.InputMerger { <init>(); }
-keep class * extends androidx.room.RoomDatabase { <init>(); }
-keep class * implements androidx.startup.Initializer { <init>(); }
-keep class * implements com.google.firebase.components.ComponentRegistrar { <init>(); }
-dontwarn okhttp3.**
-dontwarn okio.**
