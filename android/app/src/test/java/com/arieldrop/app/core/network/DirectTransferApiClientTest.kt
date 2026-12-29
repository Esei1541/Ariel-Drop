package com.arieldrop.app.core.network

import com.arieldrop.app.core.contracts.DeviceKeyStore
import com.arieldrop.app.core.contracts.UploadSourceReader
import com.arieldrop.app.core.crypto.RequestSigner
import com.arieldrop.app.core.model.DirectTransferStatus
import com.arieldrop.app.core.model.PublicKeyInfo
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.core.model.VerifiedFileHash
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File
import java.nio.file.Files

class DirectTransferApiClientTest {
    private lateinit var server: MockWebServer
    private lateinit var client: OkHttpArielBackendClient
    private lateinit var tempDir: File

    private val fakeKeyStore = object : DeviceKeyStore {
        override fun getOrCreatePublicKey(): PublicKeyInfo = PublicKeyInfo("pub", "fp")
        override fun sign(data: ByteArray): String = "ZmFrZS1zaWc="
    }

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        client = OkHttpArielBackendClient(keyStore = fakeKeyStore, clockSeconds = { 1_700_000_000L })
        tempDir = Files.createTempDirectory("ariel-direct-api-test").toFile()
    }

    @After
    fun tearDown() {
        server.shutdown()
        tempDir.deleteRecursively()
    }

    @Test
    fun updateDevicePreferencesOmitsUnspecifiedKeys() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """
                {
                  "device": {
                    "id": "dev-1",
                    "name": "Pixel",
                    "model": "Pixel 9",
                    "fingerprint": "fp",
                    "status": "APPROVED",
                    "directReceiveEnabled": true,
                    "hasFcmToken": true,
                    "createdAt": 1700000000000
                  }
                }
                """.trimIndent(),
            ),
        )

        val updated = client.updateDevicePreferences(
            serverUrl = server.url("/").toString(),
            deviceId = "dev-1",
            directReceiveEnabled = true,
            fcmToken = "fcm-token-123",
            includeFcmToken = true,
        )

        assertTrue(updated.directReceiveEnabled)
        assertTrue(updated.hasFcmToken)

        val req = server.takeRequest()
        assertEquals("PATCH", req.method)
        assertEquals("/api/v1/devices/me", req.path)
        val body = req.body.readUtf8()
        assertFalse("Should not include name key when null", body.contains("\"name\""))
        assertTrue(body.contains("\"directReceiveEnabled\":true"))
        assertTrue(body.contains("\"fcmToken\":\"fcm-token-123\""))
    }

    @Test
    fun createDirectTransferSignsWithUnsignedPayloadAndStreamsMultipart() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(201).setBody(
                """
                {
                  "transfer": {
                    "id": "tr-1",
                    "senderDeviceId": "dev-1",
                    "senderName": "Pixel",
                    "targetDeviceId": "dev-2",
                    "targetDeviceName": "Galaxy Tab S9",
                    "status": "PENDING",
                    "totalSize": 5,
                    "fileCount": 1,
                    "createdAt": 1700000000000,
                    "expiresAt": 1700259200000,
                    "files": []
                  },
                  "pushStatus": "sent",
                  "directStorage": {
                    "usedBytes": 5,
                    "maxBytes": 10737418240,
                    "availableBytes": 10737418235,
                    "pendingCount": 1,
                    "ttlSec": 259200
                  }
                }
                """.trimIndent(),
            ),
        )

        val payloadBytes = "hello".toByteArray()
        val draft = UploadFileDraft("content://test/1", "note.txt", "text/plain", payloadBytes.size.toLong())
        val response = client.createDirectTransfer(
            serverUrl = server.url("/").toString(),
            deviceId = "dev-1",
            targetDeviceId = "dev-2",
            files = listOf(draft),
            sourceReader = object : UploadSourceReader {
                override fun openInputStream(draft: UploadFileDraft) = ByteArrayInputStream(payloadBytes)
            },
            onProgress = {},
        )

        assertEquals("tr-1", response.transfer.id)
        assertEquals("sent", response.pushStatus)

        val req = server.takeRequest()
        assertEquals("POST", req.method)
        assertEquals("/api/v1/direct-transfers", req.path)
        assertEquals("dev-1", req.getHeader("X-Device-Id"))
        val rawBody = req.body.readUtf8()
        assertTrue(rawBody.contains("name=\"targetDeviceId\""))
        assertTrue(rawBody.contains("dev-2"))
        assertTrue(rawBody.contains("filename=\"note.txt\""))
        assertTrue(rawBody.contains("hello"))
    }

    @Test
    fun createDirectTransferSupportsSourceBundleFileIdsWithoutLocalFiles() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(201).setBody(
                """
                {
                  "transfer": {
                    "id": "tr-bundle",
                    "senderDeviceId": "dev-1",
                    "senderName": "Pixel",
                    "targetDeviceId": "dev-2",
                    "targetDeviceName": "Galaxy Tab S9",
                    "status": "PENDING",
                    "totalSize": 100,
                    "fileCount": 2,
                    "createdAt": 1700000000000,
                    "expiresAt": 1700259200000,
                    "files": []
                  },
                  "pushStatus": "sent",
                  "directStorage": {
                    "usedBytes": 100,
                    "maxBytes": 10737418240,
                    "availableBytes": 10737418140,
                    "pendingCount": 1,
                    "ttlSec": 259200
                  }
                }
                """.trimIndent(),
            ),
        )

        val response = client.createDirectTransfer(
            serverUrl = server.url("/").toString(),
            deviceId = "dev-1",
            targetDeviceId = "dev-2",
            files = emptyList(),
            sourceReader = object : UploadSourceReader {
                override fun openInputStream(draft: UploadFileDraft) = error("no local files")
            },
            onProgress = {},
            sourceBundleId = "bundle-42",
            sourceFileIds = listOf("f-1", "f-2"),
        )

        assertEquals("tr-bundle", response.transfer.id)
        val req = server.takeRequest()
        val rawBody = req.body.readUtf8()
        assertTrue(rawBody.contains("name=\"sourceBundleId\""))
        assertTrue(rawBody.contains("bundle-42"))
        assertTrue(rawBody.contains("name=\"sourceFileIds\""))
        assertTrue(rawBody.contains("[\"f-1\",\"f-2\"]"))
    }

    @Test
    fun inboxIsSignedAndAcceptsATransferWithoutTargetName() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """
                {
                  "pending": [{
                    "id": "tr-1",
                    "senderDeviceId": "dev-1",
                    "senderName": "Pixel",
                    "targetDeviceId": "dev-2",
                    "targetDeviceName": null,
                    "status": "PENDING",
                    "totalSize": 5,
                    "fileCount": 1,
                    "createdAt": 1700000000000,
                    "expiresAt": 1700259200000,
                    "completedAt": null,
                    "files": []
                  }],
                  "history": [{
                    "id": "tr-0",
                    "senderDeviceId": null,
                    "senderName": "MacBook",
                    "targetDeviceId": "dev-2",
                    "targetDeviceName": "Galaxy Tab S9",
                    "status": "EXPIRED",
                    "totalSize": 7,
                    "fileCount": 1,
                    "createdAt": 1600000000000,
                    "expiresAt": 1600259200000,
                    "completedAt": 1600259200001,
                    "files": []
                  }],
                  "historyLimit": 50
                }
                """.trimIndent(),
            ),
        )

        val inbox = client.getDirectTransferInbox(server.url("/").toString(), "dev-2")

        assertEquals(listOf("tr-1"), inbox.pending.map { it.id })
        assertEquals(null, inbox.pending.single().targetDeviceName)
        assertEquals(null, inbox.pending.single().completedAt)
        val finished = inbox.history.single()
        assertEquals(DirectTransferStatus.EXPIRED, finished.status)
        assertEquals("Galaxy Tab S9", finished.targetDeviceName)
        assertEquals(1600259200001L, finished.completedAt)
        assertEquals(50, inbox.historyLimit)

        val req = server.takeRequest()
        assertEquals("GET", req.method)
        assertEquals("/api/v1/direct-transfers/inbox", req.path)
        assertEquals("dev-2", req.getHeader("X-Device-Id"))
        assertEquals("ZmFrZS1zaWc=", req.getHeader("X-Signature"))
    }

    @Test
    fun downloadDirectTransferFileComputesSha256AndAckRejectWork() = runTest {
        val bytes = "direct-payload-data".toByteArray()
        val expectedSha = RequestSigner.sha256Hex(bytes)

        server.enqueue(MockResponse().setBody(okio.Buffer().write(bytes)))
        server.enqueue(MockResponse().setBody("""{"status":"RECEIVED","alreadyCompleted":false}"""))
        server.enqueue(MockResponse().setBody("""{"status":"REJECTED","alreadyCompleted":false}"""))

        val targetFile = File(tempDir, "file.bin")
        val downloaded = client.downloadDirectTransferFileToCache(
            serverUrl = server.url("/").toString(),
            deviceId = "dev-2",
            transferId = "tr-1",
            fileId = "f-1",
            expectedSize = bytes.size.toLong(),
            destinationFile = targetFile,
        )
        assertEquals(expectedSha, downloaded.sha256)
        assertEquals(bytes.size.toLong(), downloaded.sizeBytes)
        assertEquals("direct-payload-data", targetFile.readText())

        val ack = client.ackDirectTransfer(
            serverUrl = server.url("/").toString(),
            deviceId = "dev-2",
            transferId = "tr-1",
            verifiedFiles = listOf(VerifiedFileHash("f-1", expectedSha)),
        )
        assertEquals(DirectTransferStatus.RECEIVED, ack.status)

        val reject = client.rejectDirectTransfer(
            serverUrl = server.url("/").toString(),
            deviceId = "dev-2",
            transferId = "tr-2",
        )
        assertEquals(DirectTransferStatus.REJECTED, reject.status)
    }
}
