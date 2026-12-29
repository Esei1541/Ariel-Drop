package com.arieldrop.app.core.direct

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.ForegroundInfo
import com.arieldrop.app.MainActivity
import com.arieldrop.app.R

/** Notifications of a media save that started in the share sheet. */
object SnsSaveNotifier {
    const val CHANNEL = "sns_save"
    const val EXTRA_OPEN_SNS_SETTINGS = "com.arieldrop.app.EXTRA_OPEN_SNS_SETTINGS"
    const val LOADING_TEXT = "SNS 미디어를 불러오는 중..."

    private const val ACCENT_COLOR = 0xFFBE8925.toInt()
    private const val RESULT_BASE_ID = 61_000
    private const val PROGRESS_BASE_ID = 71_000

    private fun offset(url: String): Int = (url.hashCode() and 0x7FFFFFFF) % 10_000

    fun resultIdFor(url: String): Int = RESULT_BASE_ID + offset(url)

    fun progressIdFor(url: String): Int = PROGRESS_BASE_ID + offset(url)

    private fun builder(context: Context, title: String, text: String): NotificationCompat.Builder {
        context.getSystemService(NotificationManager::class.java)?.createNotificationChannel(
            NotificationChannel(CHANNEL, "SNS 미디어 저장", NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = "공유한 SNS 링크의 미디어 저장 진행 및 결과 알림"
            },
        )
        return NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(ACCENT_COLOR)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
    }

    /** Without [number] the bar does not show how far it is. */
    fun progress(context: Context, text: String, number: Int = 0, total: Int = 0): Notification =
        builder(context, "미디어 저장 중", text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setProgress(total, number, total == 0)
            .build()

    fun foregroundInfo(url: String, notification: Notification): ForegroundInfo {
        val id = progressIdFor(url)
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ForegroundInfo(id, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            ForegroundInfo(id, notification)
        }
    }

    fun showCompleted(context: Context, url: String, result: SnsSaveResult.Saved) {
        val text = "${result.serviceLabel} 미디어 ${result.count}개를 저장했어요 (${result.location})"
        showResult(context, url, "미디어 저장 완료", text, openSettings = false)
    }

    fun showFailed(context: Context, url: String, message: String, openSettings: Boolean) {
        showResult(context, url, "미디어 저장 실패", message, openSettings)
    }

    private fun showResult(context: Context, url: String, title: String, text: String, openSettings: Boolean) {
        val open = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            if (openSettings) putExtra(EXTRA_OPEN_SNS_SETTINGS, true)
        }
        val pending = PendingIntent.getActivity(
            context,
            resultIdFor(url),
            open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        notify(
            context,
            resultIdFor(url),
            builder(context, title, text).setAutoCancel(true).setContentIntent(pending).build(),
        )
    }

    fun notify(context: Context, id: Int, notification: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        try {
            NotificationManagerCompat.from(context).notify(id, notification)
        } catch (_: SecurityException) {
            // The permission was taken back just now.
        }
    }

    fun cancel(context: Context, id: Int) {
        NotificationManagerCompat.from(context).cancel(id)
    }
}
