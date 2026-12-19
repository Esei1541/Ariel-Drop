package com.arieldrop.app.core.network

import com.arieldrop.app.core.crypto.JvmTestDeviceKeyStore
import com.arieldrop.app.core.crypto.RequestSigner
import com.arieldrop.app.core.model.ArielApiException
import com.arieldrop.app.core.model.TransferProgress
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import java.io.File
import java.io.IOException
import java.nio.file.Files

class AppUpdateApiClientTest {
    private lateinit var server: MockWebServer
    private lateinit var keyStore: JvmTestDeviceKeyStore
    private lateinit var client: OkHttpArielBackendClient
    private lateinit var baseUrl: String
    private lateinit var tempDir: File

    private val deviceId = "device-update-1"
    private val fixedTimestamp = 1_766_000_000L

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        keyStore = JvmTestDeviceKeyStore()
        client = OkHttpArielBackendClient(keyStore, clockSeconds = { fixedTimestamp })
        baseUrl = server.url("/").toString()
        tempDir = Files.createTempDirectory("ariel-update-client-test").toFile()
    }

    @After
    fun tearDown() {
        client.apiClient.connectionPool.evictAll()
        server.shutdown()
        tempDir.deleteRecursively()
    }

    @Test
    fun checkAppUpdateSendsSignedHeadersAndParsesRelease() = runBlocking {
        val sha = "a".repeat(64)
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setHeader("Content-Type", "application/json; charset=utf-8")
                .setBody(
                    """
                    {
                      "available": true,
                      "release": {
                        "versionCode": 4,
                        "versionName": "1.3.0",
                        "fileName": "arieldrop-v4-1.3.0.apk",
                        "sha256": "$sha",
                        "size": 5242880,
                        "changelog": "자동 업데이트 지원",
                        "publishedAt": 1766000000000
                      }
                    }
                    """.trimIndent(),
                ),
        )

        val response = client.checkAppUpdate(baseUrl, deviceId)
        assertTrue(response.available)
        val release = response.release
        assertNotNull(release)
        assertEquals(4, release!!.versionCode)
        assertEquals("1.3.0", release.versionName)
        assertEquals("arieldrop-v4-1.3.0.apk", release.fileName)
        assertEquals(sha, release.sha256)
        assertEquals(5242880L, release.size)
        assertEquals("자동 업데이트 지원", release.changelog)

        val recorded = server.takeRequest()
        assertEquals("GET", recorded.method)
        assertEquals("/api/v1/app/update", recorded.path)
        assertEquals(deviceId, recorded.getHeader("X-Device-Id"))
        assertEquals(fixedTimestamp.toString(), recorded.getHeader("X-Timestamp"))
        assertFalse(recorded.getHeader("X-Nonce").isNullOrBlank())
        assertFalse(recorded.getHeader("X-Signature").isNullOrBlank())
    }

    @Test
    fun checkAppUpdateHandlesUnavailableState() = runBlocking {
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setHeader("Content-Type", "application/json")
                .setBody("""{"available":false,"release":null}"""),
        )

        val response = client.checkAppUpdate(baseUrl, deviceId)
        assertFalse(response.available)
        assertNull(response.release)
    }

    @Test
    fun downloadAppUpdateApkStreamsVerifiesSha256AndReportsProgress() = runBlocking {
        val payload = ("PK\u0003\u0004" + "x".repeat(80_000)).toByteArray()
        val expectedSha = RequestSigner.sha256Hex(payload)
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setHeader("Content-Type", "application/vnd.android.package-archive")
                .setBody(Buffer().write(payload)),
        )

        val target = File(tempDir, "updates/arieldrop-v2.apk")
        val progressList = mutableListOf<TransferProgress>()
        val result = client.downloadAppUpdateApk(
            serverUrl = baseUrl,
            deviceId = deviceId,
            expectedSha256 = expectedSha.uppercase(),
            expectedSize = payload.size.toLong(),
            destinationFile = target,
            onProgress = { progressList += it },
        )

        assertEquals(target, result)
        assertTrue(target.isFile)
        assertFalse(File(target.parentFile, "${target.name}.part").exists())
        assertArrayEquals(payload, target.readBytes())
        assertTrue(progressList.isNotEmpty())
        assertEquals(payload.size.toLong(), progressList.last().bytesTransferred)
        assertEquals(payload.size.toLong(), progressList.last().totalBytes)

        val recorded = server.takeRequest()
        assertEquals("/api/v1/app/update/apk", recorded.path)
        assertEquals("identity", recorded.getHeader("Accept-Encoding"))
        assertEquals(deviceId, recorded.getHeader("X-Device-Id"))
    }

    @Test
    fun downloadAppUpdateApkDeletesPartFileOnSha256Mismatch() = runBlocking {
        val payload = "tampered-apk-bytes".toByteArray()
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(Buffer().write(payload)),
        )

        val target = File(tempDir, "updates/arieldrop-v2.apk")
        try {
            client.downloadAppUpdateApk(
                serverUrl = baseUrl,
                deviceId = deviceId,
                expectedSha256 = "0".repeat(64),
                expectedSize = payload.size.toLong(),
                destinationFile = target,
                onProgress = {},
            )
            fail("Expected IOException for SHA-256 mismatch")
        } catch (e: IOException) {
            assertTrue(e.message.orEmpty().contains("무결성"))
        }

        assertFalse(target.exists())
        assertFalse(File(target.parentFile, "${target.name}.part").exists())
    }

    @Test
    fun downloadAppUpdateApkDeletesPartFileOnSizeMismatch() = runBlocking {
        val payload = "short-bytes".toByteArray()
        val sha = RequestSigner.sha256Hex(payload)
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(Buffer().write(payload)),
        )

        val target = File(tempDir, "updates/arieldrop-v3.apk")
        try {
            client.downloadAppUpdateApk(
                serverUrl = baseUrl,
                deviceId = deviceId,
                expectedSha256 = sha,
                expectedSize = payload.size.toLong() + 10L,
                destinationFile = target,
                onProgress = {},
            )
            fail("Expected IOException for size mismatch")
        } catch (e: IOException) {
            assertTrue(e.message.orEmpty().contains("크기"))
        }

        assertFalse(target.exists())
        assertFalse(File(target.parentFile, "${target.name}.part").exists())
    }

    @Test
    fun downloadAppUpdateApkPropagatesHttpErrors() = runBlocking {
        server.enqueue(
            MockResponse()
                .setResponseCode(404)
                .setHeader("Content-Type", "application/json")
                .setBody("""{"error":{"code":"APP_UPDATE_NOT_FOUND","message":"No app update APK is available"}}"""),
        )

        val target = File(tempDir, "updates/arieldrop-v9.apk")
        try {
            client.downloadAppUpdateApk(
                serverUrl = baseUrl,
                deviceId = deviceId,
                expectedSha256 = "b".repeat(64),
                expectedSize = 123L,
                destinationFile = target,
                onProgress = {},
            )
            fail("Expected ArielApiException")
        } catch (e: ArielApiException) {
            assertEquals(404, e.statusCode)
            assertEquals("APP_UPDATE_NOT_FOUND", e.code)
        }
        assertFalse(target.exists())
    }
}
