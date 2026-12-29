package com.arieldrop.app.core.direct

import com.arieldrop.app.core.contracts.ArielBackendClient
import com.arieldrop.app.core.model.ArielApiException
import com.arieldrop.app.core.model.DownloadedCacheFile
import com.arieldrop.app.core.model.SavedFileResult
import com.arieldrop.app.core.model.SnsExtractResponse
import com.arieldrop.app.core.model.SnsStagedFileDto
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.io.IOException
import java.lang.reflect.Proxy
import java.nio.file.Files

class SnsMediaSaveExecutorTest {
    private val cacheDir = Files.createTempDirectory("ariel-sns-save").toFile()
    private val events = mutableListOf<String>()

    @After
    fun tearDown() {
        cacheDir.deleteRecursively()
    }

    private fun file(id: String, order: Int) =
        SnsStagedFileDto(id, "$id.jpg", "image/jpeg", 3L, "sha-$id", sortOrder = order)

    private inner class Backend(
        private val extractFailure: Exception? = null,
        private val downloadFailure: Exception? = null,
    ) : ArielBackendClient by unused() {
        override suspend fun extractSnsMedia(serverUrl: String, deviceId: String, url: String): SnsExtractResponse {
            extractFailure?.let { throw it }
            return SnsExtractResponse("job-1", "x", url, expiresAt = 1L, files = listOf(file("b", 1), file("a", 0)))
        }

        override suspend fun downloadSnsStagedFile(
            serverUrl: String,
            deviceId: String,
            jobId: String,
            fileId: String,
            outputFile: File,
            expectedSha256: String?,
            onProgress: (Long) -> Unit,
        ): DownloadedCacheFile {
            events += "download $fileId $expectedSha256"
            if (fileId == "b") downloadFailure?.let { throw it }
            outputFile.writeText("abc")
            return DownloadedCacheFile(outputFile, expectedSha256.orEmpty(), 3L)
        }

        override suspend fun deleteSnsJob(serverUrl: String, deviceId: String, jobId: String) {
            events += "delete $jobId"
        }
    }

    private fun saver(failOn: String? = null) = object : DirectFileSaver {
        override val locationDescription = "Download/ArielDrop"
        override suspend fun saveFile(suggestedFileName: String, mimeType: String, sourceFile: File): SavedFileResult {
            if (suggestedFileName == failOn) throw IOException("full")
            events += "save $suggestedFileName"
            return SavedFileResult(suggestedFileName, locationDescription)
        }
    }

    private suspend fun run(backend: Backend, saver: DirectFileSaver = saver()) =
        SnsMediaSaveExecutor(backend, cacheDir, saver)
            .execute("https://drop.example.test", "dev-1", "https://x.com/a/status/1") { service, number, total ->
                events += "progress $service $number/$total"
            }

    private fun leftovers() = cacheDir.walk().filter { it.isFile }.toList()

    @Test
    fun savesEverythingInOrderAfterItArrivedAndCleansUp() = runTest {
        val result = run(Backend())

        assertEquals(SnsSaveResult.Saved("X", 2, "Download/ArielDrop"), result)
        assertEquals(
            listOf(
                "progress X 1/2", "download a sha-a",
                "progress X 2/2", "download b sha-b",
                "save a.jpg", "save b.jpg",
                "delete job-1",
            ),
            events,
        )
        assertTrue(leftovers().isEmpty())
    }

    @Test
    fun aBrokenConnectionSavesNothingAndCanBeRetried() = runTest {
        val result = run(Backend(downloadFailure = IOException("reset"))) as SnsSaveResult.Failed

        assertTrue(result.retryable)
        assertFalse(events.any { it.startsWith("save") })
        assertEquals("delete job-1", events.last())
        assertTrue(leftovers().isEmpty())
    }

    @Test
    fun aMissingOrExpiredLoginIsNotRetriedAndLeadsToTheSettings() = runTest {
        for (code in listOf("SNS_AUTH_REQUIRED", "SNS_AUTH_EXPIRED")) {
            val result = run(Backend(extractFailure = ArielApiException(401, code, "no"))) as SnsSaveResult.Failed
            assertFalse(result.retryable)
            assertTrue(result.needsSettings)
            assertTrue(result.message.contains("X 로그인"))
        }
        for (code in listOf("SNS_IP_BLOCKED", "SNS_NO_MEDIA", "SNS_UNSUPPORTED_URL")) {
            val result = run(Backend(extractFailure = ArielApiException(502, code, "no"))) as SnsSaveResult.Failed
            assertFalse(code, result.retryable)
        }
        val gateway = run(Backend(extractFailure = ArielApiException(502, "HTTP_502", "no"))) as SnsSaveResult.Failed
        assertTrue(gateway.retryable)
    }

    @Test
    fun aFailureWhileSavingIsNotRetriedSoThatNothingIsSavedTwice() = runTest {
        val result = run(Backend(), saver(failOn = "b.jpg")) as SnsSaveResult.Failed

        assertFalse(result.retryable)
        assertEquals("X 미디어 2개 중 1개만 저장했어요", result.message)
        assertTrue(leftovers().isEmpty())
    }

    private fun unused(): ArielBackendClient = Proxy.newProxyInstance(
        ArielBackendClient::class.java.classLoader,
        arrayOf(ArielBackendClient::class.java),
    ) { _, method, _ -> error("unused: ${method.name}") } as ArielBackendClient
}
