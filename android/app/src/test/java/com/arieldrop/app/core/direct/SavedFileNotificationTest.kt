package com.arieldrop.app.core.direct

import android.Manifest
import android.app.Application
import android.app.DownloadManager
import android.app.Notification
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.provider.DocumentsContract
import androidx.test.core.app.ApplicationProvider
import com.arieldrop.app.MainActivity
import com.arieldrop.app.core.model.SavedFileRef
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** What a tap on a completed receive or media save opens. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class SavedFileNotificationTest {
    private val context: Application = ApplicationProvider.getApplicationContext()
    private val photo = SavedFileRef(Uri.parse("content://media/external/downloads/7"), "image/jpeg")
    private val tree =
        Uri.parse("content://com.android.externalstorage.documents/tree/primary%3ADocuments%2FDrop")
    private val url = "https://x.com/a/status/1"

    @Before
    fun setUp() {
        shadowOf(context).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
    }

    private fun install(name: String, action: String, mimeType: String? = null) {
        val component = ComponentName("com.example.viewer", "com.example.viewer.$name")
        val packageManager = shadowOf(context.packageManager)
        packageManager.addActivityIfNotPresent(component)
        packageManager.addIntentFilterForActivity(
            component,
            IntentFilter(action).apply {
                addCategory(Intent.CATEGORY_DEFAULT)
                if (mimeType != null) {
                    addDataScheme("content")
                    addDataType(mimeType)
                }
            },
        )
    }

    private fun installImageViewer() = install("Image", Intent.ACTION_VIEW, "image/*")

    private fun installDownloads() = install("Downloads", DownloadManager.ACTION_VIEW_DOWNLOADS)

    private fun installFolders() = install("Folders", Intent.ACTION_VIEW, DocumentsContract.Document.MIME_TYPE_DIR)

    private fun posted(id: Int): Notification =
        shadowOf(context.getSystemService(NotificationManager::class.java)).getNotification(id)

    private fun direct(count: Int, file: SavedFileRef? = photo, folder: Uri? = null): Notification {
        DirectTransferNotifier.showCompletedNotification(context, "tr-1", "Tab", count, file, folder)
        return posted(DirectTransferNotifier.notificationIdFor("tr-1"))
    }

    private fun sns(count: Int, file: SavedFileRef? = photo, folder: Uri? = null): Notification {
        val result = SnsSaveResult.Saved("X", count, "Download/ArielDrop", file, folder)
        SnsSaveNotifier.showCompleted(context, url, result)
        return posted(SnsSaveNotifier.resultIdFor(url))
    }

    private fun Notification.tapped(): Intent = shadowOf(contentIntent).savedIntent

    private fun Notification.folderAction(): Intent {
        val action = actions.single()
        assertEquals("폴더 열기", action.title.toString())
        return shadowOf(action.actionIntent).savedIntent
    }

    private fun Intent.grantsRead() = flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0

    private fun assertOpensPhoto(intent: Intent) {
        assertEquals(Intent.ACTION_VIEW, intent.action)
        assertEquals(photo.uri, intent.data)
        assertEquals("image/jpeg", intent.type)
        assertTrue(intent.grantsRead())
        assertTrue(intent.flags and Intent.FLAG_ACTIVITY_NEW_TASK != 0)
    }

    private fun assertOpensTree(intent: Intent) {
        assertEquals(Intent.ACTION_VIEW, intent.action)
        assertEquals(
            DocumentsContract.buildDocumentUriUsingTree(tree, "primary:Documents/Drop"),
            intent.data,
        )
        assertEquals(DocumentsContract.Document.MIME_TYPE_DIR, intent.type)
        assertTrue(intent.grantsRead())
    }

    private fun assertOpensApp(intent: Intent) {
        assertEquals(MainActivity::class.java.name, intent.component?.className)
    }

    @Test
    fun aSingleReceivedFileOpensOnTapWithoutAnAction() {
        installImageViewer()
        installDownloads()

        val notification = direct(1)

        assertOpensPhoto(notification.tapped())
        assertNull(notification.actions)
    }

    @Test
    fun aSingleSavedMediaFileOpensOnTapWithoutAnAction() {
        installImageViewer()
        installDownloads()

        val notification = sns(1)

        assertOpensPhoto(notification.tapped())
        assertNull(notification.actions)
    }

    @Test
    fun severalFilesOpenTheFirstOneAndOfferTheFolder() {
        installImageViewer()
        installDownloads()

        for (notification in listOf(direct(3), sns(3))) {
            assertOpensPhoto(notification.tapped())
            assertEquals(DownloadManager.ACTION_VIEW_DOWNLOADS, notification.folderAction().action)
        }
    }

    @Test
    fun aPickedFolderIsOpenedAsADocumentDirectory() {
        installImageViewer()
        installFolders()

        for (notification in listOf(direct(2, folder = tree), sns(2, folder = tree))) {
            assertOpensPhoto(notification.tapped())
            assertOpensTree(notification.folderAction())
        }
    }

    @Test
    fun aFileNoAppCanOpenFallsBackToItsFolder() {
        installDownloads()
        installFolders()

        assertEquals(DownloadManager.ACTION_VIEW_DOWNLOADS, direct(1).tapped().action)
        assertEquals(DownloadManager.ACTION_VIEW_DOWNLOADS, sns(1).tapped().action)
        assertOpensTree(direct(1, folder = tree).tapped())
        assertOpensTree(sns(1, folder = tree).tapped())
    }

    @Test
    fun withoutAnyAppForFileOrFolderTheTapOpensArielDrop() {
        for (notification in listOf(direct(2, folder = tree), sns(2, folder = tree))) {
            assertOpensApp(notification.tapped())
            assertNull(notification.actions)
        }
    }

    @Test
    fun failureNotificationsStillOpenArielDrop() {
        installDownloads()
        SnsSaveNotifier.showFailed(context, url, "실패", openSettings = true)
        val media = posted(SnsSaveNotifier.resultIdFor(url)).tapped()
        assertOpensApp(media)
        assertTrue(media.getBooleanExtra(SnsSaveNotifier.EXTRA_OPEN_SNS_SETTINGS, false))

        DirectTransferNotifier.showFailureNotification(context, "tr-1", "실패")
        val receive = posted(DirectTransferNotifier.notificationIdFor("tr-1")).tapped()
        assertOpensApp(receive)
        assertEquals("tr-1", receive.getStringExtra(DirectTransferNotifier.EXTRA_INCOMING_TRANSFER_ID))
        assertFalse(receive.hasExtra(SnsSaveNotifier.EXTRA_OPEN_SNS_SETTINGS))
    }
}
