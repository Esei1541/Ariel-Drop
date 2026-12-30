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
import android.net.Uri
import android.os.Build
import android.widget.RemoteViews
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.ForegroundInfo
import com.arieldrop.app.MainActivity
import com.arieldrop.app.R
import com.arieldrop.app.core.model.SavedFileRef
import com.arieldrop.app.ui.components.formatBytes

object DirectTransferNotifier {
    const val CHANNEL_INCOMING = "direct_incoming"
    const val CHANNEL_STATUS = "direct_status"

    const val EXTRA_INCOMING_TRANSFER_ID = "com.arieldrop.app.EXTRA_INCOMING_TRANSFER_ID"
    private const val INCOMING_TITLE = "직접 전송 도착"
    private const val ACCENT_COLOR = 0xFFBE8925.toInt()
    private const val NOTIFICATION_BASE_ID = 41_000
    private const val FOREGROUND_NOTIFICATION_BASE_ID = 51_000

    fun ensureChannels(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val incoming = NotificationChannel(
            CHANNEL_INCOMING,
            "직접 전송 요청",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "다른 기기에서 보낸 직접 전송 수락 또는 거절 알림"
        }
        val status = NotificationChannel(
            CHANNEL_STATUS,
            "직접 전송 상태",
            NotificationManager.IMPORTANCE_DEFAULT,
        ).apply {
            description = "직접 전송 자동 수신 진행 및 완료 알림"
        }
        manager.createNotificationChannel(incoming)
        manager.createNotificationChannel(status)
    }

    fun notificationIdFor(transferId: String): Int =
        NOTIFICATION_BASE_ID + ((transferId.hashCode() and 0x7FFFFFFF) % 10_000)

    fun foregroundNotificationIdFor(transferId: String): Int =
        FOREGROUND_NOTIFICATION_BASE_ID + ((transferId.hashCode() and 0x7FFFFFFF) % 10_000)

    fun hasNotificationPermission(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
    }

    fun cancelNotification(context: Context, transferId: String) {
        runCatching {
            NotificationManagerCompat.from(context).cancel(notificationIdFor(transferId))
        }
    }

    private fun safeNotify(context: Context, notificationId: Int, notification: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS,
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        try {
            NotificationManagerCompat.from(context).notify(notificationId, notification)
        } catch (_: SecurityException) {
            // Ignored when notification permission is revoked concurrently.
        }
    }

    fun showIncomingRequestNotification(
        context: Context,
        transferId: String,
        senderName: String,
        fileCount: Int,
        totalSize: Long,
        folderAttentionNote: String? = null,
    ) {
        if (!hasNotificationPermission(context)) return
        ensureChannels(context)

        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_INCOMING_TRANSFER_ID, transferId)
        }
        val baseRequestCode = (transferId.hashCode() and 0x0FFFFFFF)
        val openPending = PendingIntent.getActivity(
            context,
            baseRequestCode,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val acceptIntent = Intent(context, DirectTransferActionReceiver::class.java).apply {
            action = DirectTransferActionReceiver.ACTION_ACCEPT
            putExtra(DirectTransferActionReceiver.EXTRA_TRANSFER_ID, transferId)
            putExtra(DirectTransferActionReceiver.EXTRA_SENDER_NAME, senderName)
        }
        val acceptPending = PendingIntent.getBroadcast(
            context,
            baseRequestCode + 1,
            acceptIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val rejectIntent = Intent(context, DirectTransferActionReceiver::class.java).apply {
            action = DirectTransferActionReceiver.ACTION_REJECT
            putExtra(DirectTransferActionReceiver.EXTRA_TRANSFER_ID, transferId)
        }
        val rejectPending = PendingIntent.getBroadcast(
            context,
            baseRequestCode + 2,
            rejectIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val summary = buildString {
            append("${senderName.ifBlank { "다른 기기" }}에서 ${fileCount}개 파일 (${formatBytes(totalSize)})")
            if (!folderAttentionNote.isNullOrBlank()) {
                append("\n")
                append(folderAttentionNote)
            }
        }

        val actions = listOf(
            NotificationCompat.Action(0, context.getString(R.string.notification_accept), acceptPending),
            NotificationCompat.Action(0, context.getString(R.string.notification_reject), rejectPending),
        )
        fun content(maxLines: Int) = RemoteViews(context.packageName, R.layout.notification_incoming).apply {
            setTextViewText(R.id.notification_title, INCOMING_TITLE)
            setTextViewText(R.id.notification_text, summary)
            setInt(R.id.notification_text, "setMaxLines", maxLines)
            setOnClickPendingIntent(R.id.notification_accept, acceptPending)
            setOnClickPendingIntent(R.id.notification_reject, rejectPending)
        }

        val builder = NotificationCompat.Builder(context, CHANNEL_INCOMING)
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(ACCENT_COLOR)
            .setContentTitle(INCOMING_TITLE)
            .setContentText("${senderName.ifBlank { "다른 기기" }}에서 ${fileCount}개 파일 (${formatBytes(totalSize)})")
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .setContentIntent(openPending)
            .setCustomHeadsUpContentView(content(maxLines = 3))
            .setCustomBigContentView(content(maxLines = 10))
        // The content draws its own buttons. From Android 12 on the system adds the icon row to it and
        // leaves standard actions out; before that the decorated style adds both, so watches get the
        // actions separately there.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            actions.forEach(builder::addAction)
        } else {
            builder.setStyle(NotificationCompat.DecoratedCustomViewStyle())
                .extend(NotificationCompat.WearableExtender().addActions(actions))
        }

        safeNotify(context, notificationIdFor(transferId), builder.build())
    }

    fun buildProgressNotification(
        context: Context,
        title: String,
        content: String,
    ): Notification {
        ensureChannels(context)
        return NotificationCompat.Builder(context, CHANNEL_STATUS)
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(ACCENT_COLOR)
            .setContentTitle(title)
            .setContentText(content)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setProgress(0, 0, true)
            .build()
    }

    fun buildForegroundInfo(
        context: Context,
        transferId: String,
        title: String,
        content: String,
    ): ForegroundInfo {
        val notification = buildProgressNotification(context, title, content)
        val id = foregroundNotificationIdFor(transferId)
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ForegroundInfo(id, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            ForegroundInfo(id, notification)
        }
    }

    fun showCompletedNotification(
        context: Context,
        transferId: String,
        senderName: String,
        fileCount: Int,
        firstFile: SavedFileRef? = null,
        folderTreeUri: Uri? = null,
    ) {
        if (!hasNotificationPermission(context)) return
        ensureChannels(context)

        // A tap opens the first file, else the folder, and only then the app.
        val folderIntent = SavedFileIntents.folder(context, folderTreeUri)
        val openIntent = firstFile?.let { SavedFileIntents.file(context, it) }
            ?: folderIntent
            ?: Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
        val baseRequestCode = (transferId.hashCode() and 0x0FFFFFFF)
        val openPending = SavedFileIntents.pendingIntent(context, baseRequestCode + 3, openIntent)

        val notification = NotificationCompat.Builder(context, CHANNEL_STATUS)
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(ACCENT_COLOR)
            .setContentTitle("직접 전송 수신 완료")
            .setContentText("${senderName.ifBlank { "다른 기기" }}에서 보낸 파일 ${fileCount}개를 저장했어요.")
            .setAutoCancel(true)
            .setContentIntent(openPending)
            .apply {
                if (fileCount > 1 && folderIntent != null) {
                    val folderPending = SavedFileIntents.pendingIntent(context, baseRequestCode + 5, folderIntent)
                    addAction(0, SavedFileIntents.OPEN_FOLDER_LABEL, folderPending)
                }
            }
            .build()

        safeNotify(context, notificationIdFor(transferId), notification)
    }

    fun showFailureNotification(
        context: Context,
        transferId: String,
        message: String,
    ) {
        if (!hasNotificationPermission(context)) return
        ensureChannels(context)

        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_INCOMING_TRANSFER_ID, transferId)
        }
        val openPending = PendingIntent.getActivity(
            context,
            (transferId.hashCode() and 0x0FFFFFFF) + 4,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val notification = NotificationCompat.Builder(context, CHANNEL_STATUS)
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(ACCENT_COLOR)
            .setContentTitle("직접 전송 수신 실패")
            .setContentText(message)
            .setAutoCancel(true)
            .setContentIntent(openPending)
            .build()

        safeNotify(context, notificationIdFor(transferId), notification)
    }
}
