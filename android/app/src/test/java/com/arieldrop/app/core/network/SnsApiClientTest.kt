package com.arieldrop.app.core.network

import com.arieldrop.app.core.contracts.DeviceKeyStore
import com.arieldrop.app.core.contracts.UploadSourceReader
import com.arieldrop.app.core.crypto.RequestSigner
import com.arieldrop.app.core.model.ArielApiException
import com.arieldrop.app.core.model.PublicKeyInfo
import com.arieldrop.app.core.model.SnsSessionSaveRequest
import com.arieldrop.app.core.model.SnsSourceRef
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.core.model.UploadItemOrderEntry
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.nio.file.Files

class SnsApiClientTest {
    private lateinit var server: MockWebServer
    private lateinit var client: OkHttpArielBackendClient
    private lateinit var tempDir: File
    private val signed = mutableListOf<String>()

    private val keyStore = object : DeviceKeyStore {
        override fun getOrCreatePublicKey(): PublicKeyInfo = PublicKeyInfo("pub", "fp")
        override fun sign(data: ByteArray): String {
            signed += String(data)
            return "ZmFrZS1zaWc="
        }
    }

    private val url get() = server.url("/").toString()

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        client = OkHttpArielBackendClient(keyStore = keyStore, clockSeconds = { 1_700_000_000L })
        tempDir = Files.createTempDirectory("ariel-sns-api-test").toFile()
    }

    @After
    fun tearDown() {
        server.shutdown()
        tempDir.deleteRecursively()
    }

    private fun RecordedRequest.text() = body.readUtf8()

    private val jobJson = """
        {"jobId":"job-1","provider":"x","sourceUrl":"https://x.com/i/status/1","title":null,"author":"a",
         "expiresAt":5,"files":[{"id":"f1","originalName":"x_a_1_01.jpg","mimeType":"image/jpeg","size":3,
         "sha256":"abc","width":null,"height":null,"durationSec":null,"hasThumbnail":true,"sortOrder":0}]}
    """.trimIndent()

    @Test
    fun extractionSendsTheLinkAndWaitsLongerThanOtherRequests() = runTest {
        server.enqueue(MockResponse().setResponseCode(201).setBody(jobJson))

        val job = client.extractSnsMedia(url, "dev-1", "https://x.com/a/status/1")

        assertEquals("job-1", job.jobId)
        assertEquals("x_a_1_01.jpg", job.files.single().originalName)
        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/v1/sns/extract", request.path)
        assertEquals("""{"url":"https://x.com/a/status/1"}""", request.text())
        assertEquals(150_000, client.snsClient.readTimeoutMillis)
        assertEquals(30_000, client.apiClient.readTimeoutMillis)
    }

    @Test
    fun anSnsLoginFailureKeepsItsCodeBesideTheStatus() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(401).setBody(
                """{"error":{"code":"SNS_AUTH_EXPIRED","message":"expired","details":{"provider":"x"}}}""",
            ),
        )

        val failure = runCatching { client.extractSnsMedia(url, "dev-1", "https://x.com/a/status/1") }
            .exceptionOrNull() as ArielApiException

        assertEquals(401, failure.statusCode)
        assertEquals("SNS_AUTH_EXPIRED", failure.code)
        assertTrue(failure.message.contains("만료"))
    }

    @Test
    fun deletionsHaveNoBodyAndAreSignedAsEmpty() = runTest {
        server.enqueue(MockResponse().setBody("""{"deleted":true}"""))
        server.enqueue(
            MockResponse().setBody(
                """{"x":{"connected":false,"accountHint":null,"updatedAt":null},
                    "pixiv":{"connected":true,"accountHint":"user_1","updatedAt":7}}""",
            ),
        )

        client.deleteSnsJob(url, "dev-1", "job-1")
        val sessions = client.deleteSnsSession(url, "dev-1", "x")

        assertTrue(sessions.pixiv.connected)
        for (path in listOf("/api/v1/sns/jobs/job-1", "/api/v1/sns/sessions/x")) {
            val request = server.takeRequest()
            assertEquals("DELETE", request.method)
            assertEquals(path, request.path)
            assertEquals(0L, request.bodySize)
        }
        assertTrue(signed.all { it.contains(RequestSigner.EMPTY_BODY_SHA256) })
    }

    @Test
    fun aSessionIsPutWithoutTheFieldsOfTheOtherService() = runTest {
        server.enqueue(MockResponse().setBody("""{"x":{"connected":false},"pixiv":{"connected":true}}"""))

        client.saveSnsSession(url, "dev-1", "pixiv", SnsSessionSaveRequest(phpSessId = "1_abcdefgh"))

        val request = server.takeRequest()
        assertEquals("PUT", request.method)
        assertEquals("/api/v1/sns/sessions/pixiv", request.path)
        assertEquals("""{"phpSessId":"1_abcdefgh"}""", request.text())
    }

    @Test
    fun aStagedFileIsCheckedAgainstItsHash() = runTest {
        val payload = "media"
        val sha = RequestSigner.sha256Hex(payload.toByteArray())
        server.enqueue(MockResponse().setHeader("X-File-Sha256", sha).setBody(payload))
        server.enqueue(MockResponse().setHeader("X-File-Sha256", "0".repeat(64)).setBody(payload))

        val target = File(tempDir, "a.tmp")
        val saved = client.downloadSnsStagedFile(url, "dev-1", "job-1", "f1", target, sha)
        assertEquals(sha, saved.sha256)
        assertEquals(payload, target.readText())
        assertEquals("/api/v1/sns/jobs/job-1/files/f1/download", server.takeRequest().path)

        val broken = File(tempDir, "b.tmp")
        val failure = runCatching { client.downloadSnsStagedFile(url, "dev-1", "job-1", "f1", broken) }
        assertTrue(failure.exceptionOrNull() is IOException)
        assertFalse(broken.exists())
    }

    @Test
    fun extractedMediaGoBeforeThePickedFilesOfAnUpload() = runTest {
        server.enqueue(MockResponse().setResponseCode(500))
        server.enqueue(MockResponse().setResponseCode(500))
        val reader = object : UploadSourceReader {
            override fun openInputStream(draft: UploadFileDraft) = ByteArrayInputStream("abc".toByteArray())
        }
        val sources = listOf(SnsSourceRef("job-1", listOf("f1")))
        val order = listOf(UploadItemOrderEntry.sns("job-1", "f1"), UploadItemOrderEntry.local(0))

        runCatching {
            client.uploadBundle(
                url, "dev-1", "s1", null, null,
                listOf(UploadFileDraft("content://a/1", "local.txt", "text/plain", 3L)),
                reader, emptyList(), sources, order,
            ) {}
        }
        // Without any picked file the extracted media are enough for a transfer.
        runCatching {
            client.createDirectTransfer(
                url, "dev-1", "dev-2", emptyList(), reader, {}, snsSources = sources,
                itemOrder = listOf(UploadItemOrderEntry.sns("job-1", "f1")),
            )
        }

        val upload = server.takeRequest().text()
        assertTrue(upload.contains("""[{"jobId":"job-1","fileIds":["f1"]}]"""))
        assertTrue(upload.contains("""[{"kind":"sns","jobId":"job-1","fileId":"f1"},{"kind":"local","index":0}]"""))
        assertTrue(upload.indexOf("name=\"snsSources\"") < upload.indexOf("local.txt"))
        assertTrue(upload.indexOf("name=\"itemOrder\"") < upload.indexOf("local.txt"))
        val direct = server.takeRequest().text()
        assertTrue(direct.contains("name=\"snsSources\""))
        assertFalse(direct.contains("name=\"files\""))
    }
}
