package com.arieldrop.app.core.direct

import android.app.Application
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import com.arieldrop.app.core.contracts.ArielBackendClient
import com.arieldrop.app.core.crypto.RequestSigner
import com.arieldrop.app.core.model.DirectTransferActionResponse
import com.arieldrop.app.core.model.DirectTransferDto
import com.arieldrop.app.core.model.DirectTransferFileDto
import com.arieldrop.app.core.model.DirectTransferStatus
import com.arieldrop.app.core.model.DownloadedCacheFile
import com.arieldrop.app.core.model.SavedFileRef
import com.arieldrop.app.core.model.SavedFileResult
import com.arieldrop.app.core.model.SnsExtractResponse
import com.arieldrop.app.core.model.SnsStagedFileDto
import com.arieldrop.app.core.model.VerifiedFileHash
import com.arieldrop.app.core.storage.SharedPrefsDevicePreferencesStore
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.io.IOException
import java.lang.reflect.Proxy

/** The first saved file and its folder reach the results that the completion notifications are made from. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class SavedLocationTest {
    private val context: Application = ApplicationProvider.getApplicationContext()
    private val preferences = SharedPrefsDevicePreferencesStore(context)
    private val tree = Uri.parse("content://com.android.externalstorage.documents/tree/primary%3ADrop")
    private val payload = "bytes".toByteArray()
    private val sha = RequestSigner.sha256Hex(payload)

    private fun uriOf(name: String) = Uri.parse("content://com.example.files/$name")

    private val saver = object : DirectFileSaver {
        override val locationDescription = "Drop"
        override val folderTreeUri = tree
        override suspend fun saveFile(suggestedFileName: String, mimeType: String, sourceFile: File) =
            SavedFileResult(suggestedFileName, "Drop", SavedFileRef(uriOf(suggestedFileName), mimeType))
    }

    private var isAckFailing = false

    private val backend = object : ArielBackendClient by unused() {
        override suspend fun getDirectTransfer(serverUrl: String, deviceId: String, transferId: String) =
            DirectTransferDto(
                id = transferId,
                senderName = "Tab",
                targetDeviceId = deviceId,
                totalSize = payload.size * 2L,
                fileCount = 2,
                createdAt = 1L,
                expiresAt = 2L,
                files = listOf(
                    DirectTransferFileDto("f2", transferId, "b.png", "image/png", payload.size.toLong(), sha, sortOrder = 1),
                    DirectTransferFileDto("f1", transferId, "a.jpg", "image/jpeg", payload.size.toLong(), sha, sortOrder = 0),
                ),
            )

        override suspend fun downloadDirectTransferFileToCache(
            serverUrl: String,
            deviceId: String,
            transferId: String,
            fileId: String,
            expectedSize: Long,
            destinationFile: File,
            onProgress: (Long) -> Unit,
        ): DownloadedCacheFile {
            destinationFile.writeBytes(payload)
            return DownloadedCacheFile(destinationFile, sha, payload.size.toLong())
        }

        override suspend fun ackDirectTransfer(
            serverUrl: String,
            deviceId: String,
            transferId: String,
            verifiedFiles: List<VerifiedFileHash>,
        ): DirectTransferActionResponse {
            if (isAckFailing) throw IOException("offline")
            return DirectTransferActionResponse(DirectTransferStatus.RECEIVED)
        }

        override suspend fun extractSnsMedia(serverUrl: String, deviceId: String, url: String) =
            SnsExtractResponse(
                "job-1", "x", url, expiresAt = 1L,
                files = listOf(
                    SnsStagedFileDto("b", "b.mp4", "video/mp4", 5L, sha, sortOrder = 1),
                    SnsStagedFileDto("a", "a.jpg", "image/jpeg", 5L, sha, sortOrder = 0),
                ),
            )

        override suspend fun downloadSnsStagedFile(
            serverUrl: String,
            deviceId: String,
            jobId: String,
            fileId: String,
            outputFile: File,
            expectedSha256: String?,
            onProgress: (Long) -> Unit,
        ): DownloadedCacheFile {
            outputFile.writeBytes(payload)
            return DownloadedCacheFile(outputFile, sha, payload.size.toLong())
        }

        override suspend fun deleteSnsJob(serverUrl: String, deviceId: String, jobId: String) = Unit
    }

    private fun unused(): ArielBackendClient = Proxy.newProxyInstance(
        ArielBackendClient::class.java.classLoader,
        arrayOf(ArielBackendClient::class.java),
    ) { _, method, _ -> error("Unused backend call ${method.name}") } as ArielBackendClient

    private suspend fun receive() = DirectTransferReceiveExecutor(backend, preferences, context.cacheDir) { saver }
        .execute("https://drop.example.com", "dev-1", "tr-location", isAutoReceive = true)

    private fun assertFirstFile(result: DirectTransferReceiveResult) {
        val completed = result as DirectTransferReceiveResult.Completed
        assertEquals(SavedFileRef(uriOf("a.jpg"), "image/jpeg"), completed.firstFile)
        assertEquals(tree, completed.folderTreeUri)
    }

    @Test
    fun aReceiveReportsItsFirstFileAndFolder() = runTest {
        assertFirstFile(receive())
        assertNull(preferences.getPendingAckSavedLocation("tr-location"))
    }

    @Test
    fun aReceiveConfirmedOnRetryStillReportsThem() = runTest {
        isAckFailing = true
        receive()

        isAckFailing = false
        assertFirstFile(receive())
        assertNull(preferences.getPendingAckSavedLocation("tr-location"))
    }

    @Test
    fun aMediaSaveReportsItsFirstFileAndFolder() = runTest {
        val result = SnsMediaSaveExecutor(backend, context.cacheDir, saver)
            .execute("https://drop.example.com", "dev-1", "https://x.com/a/status/1")

        val saved = result as SnsSaveResult.Saved
        assertEquals(2, saved.count)
        assertEquals(SavedFileRef(uriOf("a.jpg"), "image/jpeg"), saved.firstFile)
        assertEquals(tree, saved.folderTreeUri)
    }
}
