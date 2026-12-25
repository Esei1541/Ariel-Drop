package com.arieldrop.app.core.network

import com.arieldrop.app.core.contracts.UploadSourceReader
import com.arieldrop.app.core.crypto.JvmTestDeviceKeyStore
import com.arieldrop.app.core.crypto.RequestSigner
import com.arieldrop.app.core.model.ArielApiException
import com.arieldrop.app.core.model.DirectTransferFileDto
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.ui.components.isDocumentFile
import com.arieldrop.app.ui.components.toLightboxDocument
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit

class DocumentClientTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val server = MockWebServer()
    private val keyStore = JvmTestDeviceKeyStore()
    private val backend = OkHttpArielBackendClient(keyStore, clockSeconds = { 1_700_000_000L })
    private val path = "/api/v1/files/f1/document"
    private val pdf = "%PDF-1.7 content".toByteArray()

    @Before
    fun setUp() = server.start()

    @After
    fun tearDown() {
        backend.apiClient.connectionPool.evictAll()
        server.shutdown()
    }

    private val url get() = server.url("/").toString()
    private fun take(): RecordedRequest = checkNotNull(server.takeRequest(5, TimeUnit.SECONDS))
    private fun pdfResponse() = MockResponse().setHeader("Content-Type", "application/pdf").setBody(Buffer().write(pdf))
    private fun errorResponse(status: Int, code: String) =
        MockResponse().setResponseCode(status).setBody("""{"error":{"code":"$code","message":"m"}}""")

    private fun assertSigned(request: RecordedRequest, bodySha256: String = RequestSigner.EMPTY_BODY_SHA256) {
        assertEquals("device-1", request.getHeader(RequestSigner.HEADER_DEVICE_ID))
        val canonical = RequestSigner.canonicalSigningString(
            method = checkNotNull(request.method),
            urlPathAndQuery = checkNotNull(request.path),
            timestampSec = checkNotNull(request.getHeader(RequestSigner.HEADER_TIMESTAMP)).toLong(),
            nonce = checkNotNull(request.getHeader(RequestSigner.HEADER_NONCE)),
            bodySha256 = bodySha256,
        )
        assertTrue(keyStore.verify(canonical, checkNotNull(request.getHeader(RequestSigner.HEADER_SIGNATURE))))
    }

    private fun failureOf(code: suspend () -> Unit): ArielApiException =
        assertThrows(ArielApiException::class.java) { runBlocking { code() } }

    private fun download(to: File = folder.newFile()) = runBlocking { backend.downloadDocument(url, "device-1", path, to) }

    @Test
    fun aDocumentIsSavedAndSigned() {
        val file = folder.newFile()
        server.enqueue(pdfResponse())
        download(file)
        assertArrayEquals(pdf, file.readBytes())
        val request = take()
        assertEquals("GET", request.method)
        assertEquals(path, request.path)
        assertSigned(request)
    }

    @Test
    fun aConversionGetsMoreTimeThanTheServerTakes() {
        assertEquals(150_000, backend.documentClient.readTimeoutMillis)
        assertEquals("Other requests keep their limit", 30_000, backend.apiClient.readTimeoutMillis)
    }

    @Test
    fun aBrokenConnectionIsTriedTwiceMoreWithNewSignatures() {
        val file = folder.newFile()
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        server.enqueue(pdfResponse().setHeader("Content-Length", "100").setSocketPolicy(SocketPolicy.DISCONNECT_AT_END))
        server.enqueue(pdfResponse())
        download(file)
        assertArrayEquals("What came before the break does not stay", pdf, file.readBytes())
        val requests = List(3) { take() }
        requests.forEach { assertSigned(it) }
        assertEquals(3, requests.map { it.getHeader(RequestSigner.HEADER_NONCE) }.distinct().size)

        repeat(3) { server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)) }
        assertThrows(IOException::class.java) { download() }
        assertEquals(6, server.requestCount)
    }

    @Test
    fun anAnswerOfTheServerIsNotAskedForAgain() {
        listOf(
            423 to "DOCUMENT_PASSWORD_REQUIRED",
            422 to "DOCUMENT_UNREADABLE",
            503 to "DOCUMENT_CONVERSION_UNAVAILABLE",
            404 to "FILE_NOT_FOUND",
        ).forEachIndexed { index, (status, code) ->
            server.enqueue(errorResponse(status, code))
            val failure = failureOf { backend.downloadDocument(url, "device-1", path, folder.newFile()) }
            assertEquals(status, failure.statusCode)
            assertEquals(code, failure.code)
            assertEquals(index + 1, server.requestCount)
        }
    }

    @Test
    fun aTextIsReadInParts() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(206).setHeader("Content-Range", "bytes 10-14/20").setBody("abcde"))
        val part = backend.readDocument(url, "device-1", path, 10, 5)
        assertEquals("abcde", String(part.bytes))
        assertFalse(part.isLast)
        take().let {
            assertEquals("bytes=10-14", it.getHeader("Range"))
            assertSigned(it)
        }

        server.enqueue(MockResponse().setResponseCode(206).setHeader("Content-Range", "bytes 15-19/20").setBody("fghij"))
        assertTrue(backend.readDocument(url, "device-1", path, 15, 100).isLast)

        // An empty file has no part to ask for.
        server.enqueue(MockResponse().setResponseCode(200))
        val empty = backend.readDocument(url, "device-1", path, 0, 100)
        assertEquals(0, empty.bytes.size)
        assertTrue(empty.isLast)
    }

    @Test
    fun anUnlockedDocumentIsAskedForOnce() {
        val file = folder.newFile()
        server.enqueue(pdfResponse())
        runBlocking { backend.unlockDocument(url, "device-1", path, "비밀 \"1\"", file) }
        assertArrayEquals(pdf, file.readBytes())
        val request = take()
        assertEquals("POST", request.method)
        assertEquals("$path/unlock", request.path)
        val body = request.body.readByteArray()
        assertEquals("""{"password":"비밀 \"1\""}""", String(body))
        assertSigned(request, RequestSigner.sha256Hex(body))

        server.enqueue(errorResponse(422, "DOCUMENT_PASSWORD_WRONG"))
        assertEquals("DOCUMENT_PASSWORD_WRONG", failureOf { backend.unlockDocument(url, "device-1", path, "x", file) }.code)

        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        assertThrows(IOException::class.java) { runBlocking { backend.unlockDocument(url, "device-1", path, "x", file) } }
        assertEquals(3, server.requestCount)
    }

    @Test
    fun aPickedFileIsSentWithItsPasswordFirst() {
        val draft = UploadFileDraft("content://a/1", "회의록.hwp", "application/octet-stream", 4L)
        val reader = object : UploadSourceReader {
            override fun openInputStream(draft: UploadFileDraft) = ByteArrayInputStream("HWP!".toByteArray())
        }
        val file = folder.newFile()
        server.enqueue(pdfResponse())
        runBlocking { backend.convertDocument(url, "device-1", draft, reader, "ariel", file) }
        assertArrayEquals(pdf, file.readBytes())
        val request = take()
        assertEquals("/api/v1/documents/convert", request.path)
        assertSigned(request, RequestSigner.UNSIGNED_PAYLOAD_MARKER)
        val body = request.body.readUtf8()
        assertTrue(body.indexOf("name=\"password\"") in 0 until body.indexOf("name=\"file\"; filename=\"회의록.hwp\""))
        assertTrue("ariel" in body && "HWP!" in body)

        server.enqueue(pdfResponse())
        runBlocking { backend.convertDocument(url, "device-1", draft, reader, null, file) }
        assertFalse("password" in take().body.readUtf8())
    }

    @Test
    fun aDocumentOutsideTheServerIsRefused() {
        listOf("https://example.test/api/v1/files/f1/document", "/other", "//example.test/api/v1/x").forEach { outside ->
            val failure = failureOf { backend.downloadDocument(url, "device-1", outside, folder.newFile()) }
            assertEquals("INVALID_DOCUMENT_URL", failure.code)
        }
        assertEquals(0, server.requestCount)
    }

    @Test
    fun filesOfAnOlderServerAreNoDocuments() {
        val json = Json { ignoreUnknownKeys = true }
        val fields = """"id":"f1","originalName":"a.pdf","mimeType":"application/pdf","size":1,"sha256":"s","hasThumbnail":false,
            "sortOrder":0,"createdAt":0,"downloadUrl":"/d""""
        val old = json.decodeFromString(FileDto.serializer(), """{"bundleId":"b",$fields}""")
        assertNull(old.documentUrl)
        assertFalse(old.isDocumentFile())
        val current = json.decodeFromString(
            FileDto.serializer(),
            """{"bundleId":"b",$fields,"documentKind":"pdf","documentUrl":"$path"}""",
        )
        assertTrue(current.isDocumentFile())
        val transfer = json.decodeFromString(
            DirectTransferFileDto.serializer(),
            """{"transferId":"t",$fields,"documentKind":"office","documentUrl":"/api/v1/direct-transfers/t/files/f1/document"}""",
        )
        assertEquals("office", transfer.toFileDto().toLightboxDocument()!!.kind.id)
    }
}
