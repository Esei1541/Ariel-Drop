package com.arieldrop.app.core.direct

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.view.View
import android.widget.FrameLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat
import androidx.test.core.app.ApplicationProvider
import com.arieldrop.app.R
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class DirectTransferNotifierTest {
    private val context: Application = ApplicationProvider.getApplicationContext()

    private fun post(folderAttentionNote: String? = null): Notification {
        shadowOf(context).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        DirectTransferNotifier.showIncomingRequestNotification(
            context = context,
            transferId = "tr-1",
            senderName = "Galaxy Tab S9",
            fileCount = 5,
            totalSize = 66_899_149L,
            folderAttentionNote = folderAttentionNote,
        )
        val manager = context.getSystemService(NotificationManager::class.java)
        return shadowOf(manager).getNotification(DirectTransferNotifier.notificationIdFor("tr-1"))
    }

    private fun headsUp(notification: Notification): View =
        notification.headsUpContentView.apply(context, FrameLayout(context))

    private fun View.text(id: Int): TextView = findViewById(id)

    @Test
    @Suppress("DEPRECATION")
    fun incomingRequestShowsOneSummaryLineWithColoredButtons() {
        val notification = post()

        assertEquals(R.drawable.ic_notification, notification.smallIcon.resId)
        assertEquals(listOf("수신", "거절"), notification.actions.map { it.title.toString() })
        assertNotNull(notification.bigContentView)
        with(headsUp(notification)) {
            assertEquals("직접 전송 도착", text(R.id.notification_title).text.toString())
            assertEquals("Galaxy Tab S9에서 5개 파일 (63.8 MB)", text(R.id.notification_text).text.toString())
            assertEquals("수신", text(R.id.notification_accept).text.toString())
            assertEquals(0xFF9E6D17.toInt(), text(R.id.notification_accept).currentTextColor)
            assertEquals("거절", text(R.id.notification_reject).text.toString())
            assertEquals(0xFFC83E5D.toInt(), text(R.id.notification_reject).currentTextColor)
        }
    }

    @Test
    fun buttonsSendTheirOwnBroadcast() {
        val content = headsUp(post())

        content.text(R.id.notification_accept).performClick()
        content.text(R.id.notification_reject).performClick()

        assertEquals(
            listOf(DirectTransferActionReceiver.ACTION_ACCEPT, DirectTransferActionReceiver.ACTION_REJECT),
            shadowOf(context).broadcastIntents.map { it.action },
        )
    }

    @Test
    fun folderProblemIsExplainedBelowTheSummary() {
        val text = headsUp(post("폴더를 확인해 주세요.")).text(R.id.notification_text).text.toString()

        assertEquals("Galaxy Tab S9에서 5개 파일 (63.8 MB)\n폴더를 확인해 주세요.", text)
    }

    @Test
    @Suppress("DEPRECATION")
    fun expandedNotificationKeepsTheWholeFolderExplanation() {
        val notification = post("폴더를 확인해 주세요.")

        assertEquals(3, headsUp(notification).text(R.id.notification_text).maxLines)
        val expanded = notification.bigContentView.apply(context, FrameLayout(context))
        assertEquals(10, expanded.text(R.id.notification_text).maxLines)
    }

    @Test
    @Config(sdk = [30])
    fun olderAndroidDrawsTheSameContentWithoutDuplicatedActions() {
        val notification = post()

        assertEquals("직접 전송 도착", headsUp(notification).text(R.id.notification_title).text.toString())
        assertNull(notification.actions)
        assertEquals(
            listOf("수신", "거절"),
            NotificationCompat.WearableExtender(notification).actions.map { it.title.toString() },
        )
    }
}
