package com.arieldrop.app.core.direct

import com.arieldrop.app.core.contracts.ArielBackendClient
import com.arieldrop.app.core.contracts.DevicePreferencesStore
import com.arieldrop.app.core.contracts.DownloadDestination
import com.arieldrop.app.core.contracts.UploadSourceReader
import com.arieldrop.app.core.crypto.RequestSigner
import com.arieldrop.app.core.model.BatchDeleteBundlesResponse
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.BundleListResponse
import com.arieldrop.app.core.model.CreateStorageResponse
import com.arieldrop.app.core.model.DeleteBundleResponse
import com.arieldrop.app.core.model.DirectTransferActionResponse
import com.arieldrop.app.core.model.DirectTransferDto
import com.arieldrop.app.core.model.DirectTransferFileDto
import com.arieldrop.app.core.model.DirectTransferInboxResponse
import com.arieldrop.app.core.model.DirectTransferStatus
import com.arieldrop.app.core.model.DownloadedCacheFile
import com.arieldrop.app.core.model.EvictionDto
import com.arieldrop.app.core.model.PublicDeviceDto
import com.arieldrop.app.core.model.SaveAllReport
import com.arieldrop.app.core.model.SavedFileResult
import com.arieldrop.app.core.model.StorageListResponse
import com.arieldrop.app.core.model.StoredDeviceRegistration
import com.arieldrop.app.core.model.ToggleBookmarkResponse
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.core.model.UpdateStorageResponse
import com.arieldrop.app.core.model.UploadBundleResponse
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.core.model.VerifiedFileHash
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.io.IOException
import java.nio.file.Files

class DirectTransferReceiveExecutorTest {
    private lateinit var cacheDir: File

    @Before
    fun setUp() {
        cacheDir = Files.createTempDirectory("ariel-direct-exec-test").toFile()
    }

    @After
    fun tearDown() {
        cacheDir.deleteRecursively()
    }

    private fun makePrefs(): DevicePreferencesStore = object : DevicePreferencesStore {
        private val pending = mutableMapOf<String, List<VerifiedFileHash>>()
        private val pendingSenders = mutableMapOf<String, String>()
        override fun getServerUrl(): String = "https://drop.example.test"
        override fun setServerUrl(url: String) = Unit
        override fun getDeviceName(): String = "Pixel"
        override fun setDeviceName(name: String) = Unit
        override fun getDeviceRegistration(serverUrl: String): StoredDeviceRegistration? = null
        override fun saveDeviceRegistration(serverUrl: String, registration: StoredDeviceRegistration) = Unit
        override fun clearDeviceRegistration(serverUrl: String) = Unit
        override fun getPendingAckVerifiedFiles(transferId: String): List<VerifiedFileHash>? = pending[transferId]
        override fun savePendingAckVerifiedFiles(transferId: String, files: List<VerifiedFileHash>) {
            pending[transferId] = files
        }
        override fun getPendingAckSenderName(transferId: String): String? = pendingSenders[transferId]
        override fun savePendingAckSenderName(transferId: String, senderName: String) {
            pendingSenders[transferId] = senderName
        }
        override fun clearPendingAck(transferId: String) {
            pending.remove(transferId)
            pendingSenders.remove(transferId)
        }
    }

    private open class StubBackendClient : ArielBackendClient {
        override suspend fun registerDevice(serverUrl: String, deviceName: String, model: String?, publicKeyBase64: String): PublicDeviceDto = error("unused")
        override suspend fun getDeviceMe(serverUrl: String, deviceId: String): PublicDeviceDto = error("unused")
        override suspend fun getDirectTransferInbox(serverUrl: String, deviceId: String): DirectTransferInboxResponse = error("unused")
        override suspend fun listStorages(serverUrl: String, deviceId: String): StorageListResponse = error("unused")
        override suspend fun createStorage(serverUrl: String, deviceId: String, name: String, maxBytes: Long): CreateStorageResponse = error("unused")
        override suspend fun updateStorage(serverUrl: String, deviceId: String, storageId: String, name: String?, maxBytes: Long?, confirmEviction: Boolean): UpdateStorageResponse = error("unused")
        override suspend fun deleteStorage(serverUrl: String, deviceId: String, storageId: String) = error("unused")
        override suspend fun getEvictions(serverUrl: String, deviceId: String, storageId: String, addBytes: Long, bundleId: String?): EvictionDto = error("unused")
        override suspend fun markStorageSeen(serverUrl: String, deviceId: String, storageId: String) = error("unused")
        override suspend fun listBundles(serverUrl: String, deviceId: String, storageId: String?, limit: Int, offset: Int): BundleListResponse = error("unused")
        override suspend fun getBundle(serverUrl: String, deviceId: String, bundleId: String): BundleDto = error("unused")
        override suspend fun uploadBundle(serverUrl: String, deviceId: String, storageId: String?, title: String?, memo: String?, files: List<UploadFileDraft>, sourceReader: UploadSourceReader, tags: List<String>, snsSources: List<com.arieldrop.app.core.model.SnsSourceRef>, itemOrder: List<com.arieldrop.app.core.model.UploadItemOrderEntry>, onProgress: (TransferProgress) -> Unit): UploadBundleResponse = error("unused")
        override suspend fun updateBundle(serverUrl: String, deviceId: String, storageId: String?, bundleId: String, title: String, memo: String, tags: List<String>, keepFileIds: List<String>, newFiles: List<UploadFileDraft>, sourceReader: UploadSourceReader, onProgress: (TransferProgress) -> Unit): UploadBundleResponse = error("unused")
        override suspend fun setBundleBookmark(serverUrl: String, deviceId: String, bundleId: String, bookmarked: Boolean): ToggleBookmarkResponse = error("unused")
        override suspend fun batchDeleteBundles(serverUrl: String, deviceId: String, storageId: String?, bundleIds: List<String>): BatchDeleteBundlesResponse = error("unused")
        override suspend fun deleteBundle(serverUrl: String, deviceId: String, bundleId: String): DeleteBundleResponse = error("unused")
        override suspend fun downloadFile(serverUrl: String, deviceId: String, fileId: String, fallbackFileName: String, fallbackMimeType: String, expectedSize: Long, destination: DownloadDestination, onProgress: (TransferProgress) -> Unit): SavedFileResult = error("unused")
        override suspend fun downloadArchive(serverUrl: String, deviceId: String, bundle: BundleDto, destination: DownloadDestination, onProgress: (TransferProgress) -> Unit): SavedFileResult = error("unused")
        override suspend fun downloadAllFiles(serverUrl: String, deviceId: String, bundle: BundleDto, destination: DownloadDestination, onProgress: (TransferProgress) -> Unit): SaveAllReport = error("unused")
        override suspend fun fetchThumbnailBytes(serverUrl: String, deviceId: String, fileId: String): ByteArray? = null
    }

    @Test
    fun sha256MismatchDeletesCacheAndNeverCallsAck() = runTest {
        val prefs = makePrefs()
        var ackCalled = false
        var savedCount = 0
        val expectedSha = RequestSigner.sha256Hex("valid-content".toByteArray())
        val transfer = DirectTransferDto(
            id = "tr-bad",
            senderName = "Tab",
            targetDeviceId = "dev-2",
            totalSize = 13,
            fileCount = 1,
            createdAt = 1L,
            expiresAt = 2L,
            files = listOf(
                DirectTransferFileDto("f1", "tr-bad", "doc.txt", "text/plain", 13, expectedSha),
            ),
        )
        val backend = object : StubBackendClient() {
            override suspend fun getDirectTransfer(serverUrl: String, deviceId: String, transferId: String) = transfer
            override suspend fun downloadDirectTransferFileToCache(
                serverUrl: String,
                deviceId: String,
                transferId: String,
                fileId: String,
                expectedSize: Long,
                destinationFile: File,
                onProgress: (Long) -> Unit,
            ): DownloadedCacheFile {
                val corrupted = "corrupted-xxx".toByteArray()
                destinationFile.writeBytes(corrupted)
                return DownloadedCacheFile(destinationFile, RequestSigner.sha256Hex(corrupted), corrupted.size.toLong())
            }
            override suspend fun ackDirectTransfer(serverUrl: String, deviceId: String, transferId: String, verifiedFiles: List<VerifiedFileHash>): DirectTransferActionResponse {
                ackCalled = true
                return DirectTransferActionResponse(DirectTransferStatus.RECEIVED)
            }
        }

        val executor = DirectTransferReceiveExecutor(
            backendClient = backend,
            preferencesStore = prefs,
            cacheRootDir = cacheDir,
            resolveFileSaver = {
                object : DirectFileSaver {
                    override val locationDescription = "Test"
                    override suspend fun saveFile(suggestedFileName: String, mimeType: String, sourceFile: File): SavedFileResult {
                        savedCount++
                        return SavedFileResult(suggestedFileName, "Test")
                    }
                }
            },
        )

        val result = executor.execute("https://drop.example.test", "dev-2", "tr-bad", isAutoReceive = true)
        assertTrue(result is DirectTransferReceiveResult.RetryableFailure)
        assertEquals(0, savedCount)
        assertEquals(false, ackCalled)
        assertNull(prefs.getPendingAckVerifiedFiles("tr-bad"))
        assertEquals(false, File(cacheDir, "direct_receive/tr-bad").exists())
    }

    @Test
    fun ackFailureRetryDoesNotDuplicateSavedFiles() = runTest {
        val prefs = makePrefs()
        val payload = "perfect-file-bytes".toByteArray()
        val sha = RequestSigner.sha256Hex(payload)
        var downloadCalls = 0
        var saveCalls = 0
        var ackCalls = 0
        var shouldFailAck = true

        val transfer = DirectTransferDto(
            id = "tr-retry",
            senderName = "Tab",
            targetDeviceId = "dev-2",
            totalSize = payload.size.toLong(),
            fileCount = 1,
            createdAt = 1L,
            expiresAt = 2L,
            files = listOf(
                DirectTransferFileDto("f1", "tr-retry", "photo.jpg", "image/jpeg", payload.size.toLong(), sha),
            ),
        )
        val backend = object : StubBackendClient() {
            override suspend fun getDirectTransfer(serverUrl: String, deviceId: String, transferId: String) = transfer
            override suspend fun downloadDirectTransferFileToCache(
                serverUrl: String,
                deviceId: String,
                transferId: String,
                fileId: String,
                expectedSize: Long,
                destinationFile: File,
                onProgress: (Long) -> Unit,
            ): DownloadedCacheFile {
                downloadCalls++
                destinationFile.writeBytes(payload)
                return DownloadedCacheFile(destinationFile, sha, payload.size.toLong())
            }
            override suspend fun ackDirectTransfer(serverUrl: String, deviceId: String, transferId: String, verifiedFiles: List<VerifiedFileHash>): DirectTransferActionResponse {
                ackCalls++
                if (shouldFailAck) throw IOException("temporary network error")
                return DirectTransferActionResponse(DirectTransferStatus.RECEIVED)
            }
        }
        val executor = DirectTransferReceiveExecutor(
            backendClient = backend,
            preferencesStore = prefs,
            cacheRootDir = cacheDir,
            resolveFileSaver = {
                object : DirectFileSaver {
                    override val locationDescription = "Test"
                    override suspend fun saveFile(suggestedFileName: String, mimeType: String, sourceFile: File): SavedFileResult {
                        saveCalls++
                        return SavedFileResult(suggestedFileName, "Test")
                    }
                }
            },
        )

        val first = executor.execute("https://drop.example.test", "dev-2", "tr-retry", isAutoReceive = true)
        assertTrue(first is DirectTransferReceiveResult.RetryableFailure)
        assertEquals(1, downloadCalls)
        assertEquals(1, saveCalls)
        assertEquals(1, ackCalls)
        assertEquals(1, prefs.getPendingAckVerifiedFiles("tr-retry")?.size)

        shouldFailAck = false
        val second = executor.execute("https://drop.example.test", "dev-2", "tr-retry", isAutoReceive = true)
        assertTrue(second is DirectTransferReceiveResult.Completed)
        assertEquals("Tab", (second as DirectTransferReceiveResult.Completed).senderName)
        // Must NOT re-download or save a duplicate file!
        assertEquals(1, downloadCalls)
        assertEquals(1, saveCalls)
        assertEquals(2, ackCalls)
        assertNull(prefs.getPendingAckVerifiedFiles("tr-retry"))
    }

    @Test
    fun foregroundNotificationIdDoesNotCollideWithResultNotificationId() {
        listOf("tr-1", "tr-alpha", "tr-99999", "").forEach { id ->
            assertNotEquals(
                DirectTransferNotifier.notificationIdFor(id),
                DirectTransferNotifier.foregroundNotificationIdFor(id),
            )
        }
    }

    @Test
    fun concurrentExecuteForSameTransferIdSerializesAndSavesOnlyOnce() = runTest {
        val prefs = makePrefs()
        val payload = "concurrent-bytes".toByteArray()
        val sha = RequestSigner.sha256Hex(payload)
        var status = DirectTransferStatus.PENDING
        var downloadCalls = 0
        var saveCalls = 0
        var ackCalls = 0

        val backend = object : StubBackendClient() {
            override suspend fun getDirectTransfer(serverUrl: String, deviceId: String, transferId: String) =
                DirectTransferDto(
                    id = transferId,
                    senderName = "Galaxy Tab S9",
                    targetDeviceId = "dev-2",
                    status = status,
                    totalSize = payload.size.toLong(),
                    fileCount = 1,
                    createdAt = 1L,
                    expiresAt = 2L,
                    files = listOf(
                        DirectTransferFileDto("f1", transferId, "clip.bin", "application/octet-stream", payload.size.toLong(), sha),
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
                downloadCalls++
                delay(50)
                destinationFile.writeBytes(payload)
                return DownloadedCacheFile(destinationFile, sha, payload.size.toLong())
            }

            override suspend fun ackDirectTransfer(
                serverUrl: String,
                deviceId: String,
                transferId: String,
                verifiedFiles: List<VerifiedFileHash>,
            ): DirectTransferActionResponse {
                ackCalls++
                status = DirectTransferStatus.RECEIVED
                return DirectTransferActionResponse(DirectTransferStatus.RECEIVED)
            }
        }

        val executor = DirectTransferReceiveExecutor(
            backendClient = backend,
            preferencesStore = prefs,
            cacheRootDir = cacheDir,
            resolveFileSaver = {
                object : DirectFileSaver {
                    override val locationDescription = "Test"
                    override suspend fun saveFile(suggestedFileName: String, mimeType: String, sourceFile: File): SavedFileResult {
                        saveCalls++
                        return SavedFileResult(suggestedFileName, "Test")
                    }
                }
            },
        )

        val results = listOf(
            async { executor.execute("https://drop.example.test", "dev-2", "tr-race", isAutoReceive = true) },
            async { executor.execute("https://drop.example.test", "dev-2", "tr-race", isAutoReceive = false) },
        ).awaitAll()

        assertEquals(1, downloadCalls)
        assertEquals(1, saveCalls)
        assertEquals(1, ackCalls)
        assertEquals(1, results.count { it is DirectTransferReceiveResult.Completed })
        assertEquals(1, results.count { it is DirectTransferReceiveResult.AlreadyFinished })
    }
}
