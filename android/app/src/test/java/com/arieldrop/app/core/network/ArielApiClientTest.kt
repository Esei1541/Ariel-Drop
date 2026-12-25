package com.arieldrop.app.core.network

import com.arieldrop.app.core.contracts.DownloadDestination
import com.arieldrop.app.core.contracts.UploadSourceReader
import com.arieldrop.app.core.crypto.JvmTestDeviceKeyStore
import com.arieldrop.app.core.crypto.RequestSigner
import com.arieldrop.app.core.model.ArielApiException
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.EvictionDto
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.SavedFileResult
import com.arieldrop.app.core.model.ServerCapacityDto
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.core.model.UploadFileDraft
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import okio.Buffer
import okio.BufferedSink
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.TimeUnit

class ArielApiClientTest {
    private lateinit var server: MockWebServer
    private lateinit var keyStore: JvmTestDeviceKeyStore
    private lateinit var client: OkHttpArielBackendClient
    private lateinit var baseUrl: String

    private val deviceId = "device-123"
    private val fixedTimestamp = 1_700_000_000L

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        keyStore = JvmTestDeviceKeyStore()
        client = OkHttpArielBackendClient(keyStore, clockSeconds = { fixedTimestamp })
        baseUrl = server.url("/").toString()
    }

    @After
    fun tearDown() {
        client.apiClient.connectionPool.evictAll()
        server.shutdown()
    }

    @Test
    fun clientConfigurationSeparatesTimeoutsAndSharesPipeline() {
        val api = client.apiClient
        val transfer = client.transferClient
        assertFalse(api.retryOnConnectionFailure)
        assertFalse(transfer.retryOnConnectionFailure)
        assertFalse(api.followRedirects)
        assertEquals(15_000, api.connectTimeoutMillis)
        assertEquals(30_000, api.readTimeoutMillis)
        assertEquals(30_000, api.writeTimeoutMillis)
        assertEquals(600_000, transfer.readTimeoutMillis)
        assertEquals(600_000, transfer.writeTimeoutMillis)
        assertEquals(0, transfer.callTimeoutMillis)
        assertSame(api.connectionPool, transfer.connectionPool)
        assertEquals(api.networkInterceptors, transfer.networkInterceptors)
        assertTrue(api.networkInterceptors.any { it is DeviceSigningInterceptor })
        assertFalse(api.interceptors.any { it is DeviceSigningInterceptor })
    }

    @Test
    fun registerDeviceSendsNoSignatureHeaders() = runBlocking {
        server.enqueue(
            json("""{"device":${deviceJson("PENDING")},"alreadyRegistered":false}""").setResponseCode(201),
        )
        val device = client.registerDevice(baseUrl, "Pixel", "Pixel 10", "spki-base64")
        assertEquals(DeviceStatus.PENDING, device.status)

        val recorded = take()
        assertEquals("POST", recorded.method)
        assertEquals("/api/v1/devices/register", recorded.path)
        assertNoSignatureHeaders(recorded)
        assertEquals(
            """{"name":"Pixel","model":"Pixel 10","publicKey":"spki-base64"}""",
            recorded.body.readUtf8(),
        )
    }

    @Test
    fun registerPathStaysUnsignedEvenWhenTagged() {
        server.enqueue(MockResponse())
        val request = Request.Builder()
            .url(server.url("/api/v1/devices/register"))
            .post(stringBody("{}"))
            .tag(DeviceAuthTag::class.java, DeviceAuthTag(deviceId))
            .build()
        client.apiClient.newCall(request).execute().close()
        assertNoSignatureHeaders(take())
    }

    @Test
    fun getDeviceMeIsSignedAndParsesEveryServerStatus() = runBlocking {
        for (status in listOf(DeviceStatus.PENDING, DeviceStatus.APPROVED, DeviceStatus.REVOKED)) {
            server.enqueue(json("""{"device":${deviceJson(status.name)}}"""))
            assertEquals(status, client.getDeviceMe(baseUrl, deviceId).status)
            val recorded = take()
            assertEquals("GET", recorded.method)
            assertEquals("/api/v1/devices/me", recorded.path)
            assertSigned(recorded, RequestSigner.EMPTY_BODY_SHA256)
        }
    }

    @Test
    fun updateDeviceNameSendsSignedPatchRequest() = runBlocking {
        server.enqueue(json("""{"device":${deviceJson("APPROVED", name = "내 갤럭시")}}"""))
        val updated = client.updateDeviceName(baseUrl, deviceId, "내 갤럭시")
        assertEquals("내 갤럭시", updated.name)
        assertEquals(DeviceStatus.APPROVED, updated.status)

        val recorded = take()
        assertEquals("PATCH", recorded.method)
        assertEquals("/api/v1/devices/me", recorded.path)
        val rawBody = recorded.body.clone().readUtf8()
        assertEquals("""{"name":"내 갤럭시"}""", rawBody)
        assertSigned(recorded, RequestSigner.sha256Hex(rawBody.toByteArray(Charsets.UTF_8)))
    }

    @Test
    fun probeExternalListenerAcceptsOnlyExternalHealthz() = runBlocking {
        server.enqueue(json("""{"ok":true,"listener":"external"}"""))
        assertTrue(client.probeExternalListener(baseUrl))
        val first = take()
        assertEquals("GET", first.method)
        assertEquals("/healthz", first.path)
        assertNoSignatureHeaders(first)

        server.enqueue(json("""{"ok":true,"listener":"internal"}"""))
        assertFalse(client.probeExternalListener(baseUrl))
        take()

        server.enqueue(json("""{"ok":false,"listener":"external"}"""))
        assertFalse(client.probeExternalListener(baseUrl))
        take()

        server.enqueue(MockResponse().setBody("<html>Other Service</html>"))
        assertFalse(client.probeExternalListener(baseUrl))
        take()

        server.enqueue(MockResponse().setResponseCode(404).setBody("""{"error":{"code":"NOT_FOUND","message":"Not Found"}}"""))
        assertFalse(client.probeExternalListener(baseUrl))
        take()

        server.enqueue(MockResponse().setBody("<html>" + "x".repeat(128 * 1024) + "</html>"))
        assertFalse(client.probeExternalListener(baseUrl))
        take()
        Unit
    }

    @Test
    fun revokedErrorEnvelopeIsParsed() = runBlocking {
        server.enqueue(error(403, "DEVICE_REVOKED", "Device has been revoked"))
        val failure = apiFailure { client.getDeviceMe(baseUrl, deviceId) }
        assertEquals(403, failure.statusCode)
        assertEquals("DEVICE_REVOKED", failure.code)
        assertEquals("Device has been revoked", failure.message)
    }

    @Test
    fun nonJsonErrorBodyFallsBackToHttpStatusCode() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(502).setBody("<html>Bad Gateway</html>"))
        val failure = apiFailure { client.listStorages(baseUrl, deviceId) }
        assertEquals(502, failure.statusCode)
        assertEquals("HTTP_502", failure.code)
    }

    @Test
    fun malformedSuccessBodyBecomesInvalidResponse() = runBlocking {
        server.enqueue(MockResponse().setBody("not json"))
        val failure = apiFailure { client.listStorages(baseUrl, deviceId) }
        assertEquals("INVALID_RESPONSE", failure.code)
    }

    @Test
    fun invalidServerUrlIsRejected() = runBlocking {
        val failure = apiFailure { client.listStorages("not a url", deviceId) }
        assertEquals("INVALID_SERVER_URL", failure.code)
        assertEquals(0, server.requestCount)
    }

    @Test
    fun redirectIsNotFollowed() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", "/elsewhere"))
        val failure = apiFailure { client.listStorages(baseUrl, deviceId) }
        assertEquals(302, failure.statusCode)
        assertEquals(1, server.requestCount)
    }

    @Test
    fun listStoragesParsesEveryStorageAndTheServer() = runBlocking {
        server.enqueue(json(STORAGES_JSON))
        val list = client.listStorages(baseUrl, deviceId)
        assertEquals(listOf("s1", "s2"), list.items.map { it.id })
        val work = list.items[1]
        assertEquals("업무", work.name)
        assertEquals(10L, work.usedBytes)
        assertEquals(100L, work.maxBytes)
        assertEquals(3, work.unseenCount)
        assertEquals(120L, work.limitBytes)
        assertEquals(ServerCapacityDto(1_000L, 700L, 50L, 20L), list.server)
        val recorded = take()
        assertEquals("GET", recorded.method)
        assertEquals("/api/v1/storages", recorded.path)
        assertSigned(recorded, RequestSigner.EMPTY_BODY_SHA256)
    }

    @Test
    fun listBundlesSignsPathIncludingQuery() = runBlocking {
        server.enqueue(json("""{"items":[],"total":0,"limit":20,"offset":40}"""))
        val result = client.listBundles(baseUrl, deviceId, "s2", limit = 20, offset = 40)
        assertEquals(20, result.limit)
        assertEquals(40, result.offset)

        val recorded = take()
        assertEquals("/api/v1/bundles?storageId=s2&limit=20&offset=40", recorded.path)
        assertSigned(recorded, RequestSigner.EMPTY_BODY_SHA256)
        assertFalse(
            keyStore.verify(
                canonical(recorded, "/api/v1/bundles", RequestSigner.EMPTY_BODY_SHA256),
                recorded.getHeader("X-Signature")!!,
            ),
        )
    }

    private fun assertJsonRequest(method: String, path: String, body: String) {
        val recorded = take()
        assertEquals(method, recorded.method)
        assertEquals(path, recorded.path)
        val rawBody = recorded.body.clone().readUtf8()
        assertEquals(body, rawBody)
        assertSigned(recorded, RequestSigner.sha256Hex(rawBody.toByteArray(Charsets.UTF_8)))
    }

    @Test
    fun bundleRequestsWithoutAStorageLeaveItOut() = runBlocking {
        server.enqueue(json("""{"items":[],"total":0,"limit":50,"offset":0}"""))
        client.listBundles(baseUrl, deviceId, storageId = null)
        assertEquals("/api/v1/bundles?limit=50&offset=0", take().path)
    }

    @Test
    fun storagesAreCreatedChangedAndDeleted() = runBlocking {
        server.enqueue(json("""{"storage":$STORAGE_WITH_LIMIT_JSON}""").setResponseCode(201))
        assertEquals("s2", client.createStorage(baseUrl, deviceId, "업무", 100L).storage.id)
        assertJsonRequest("POST", "/api/v1/storages", """{"name":"업무","maxBytes":100}""")

        server.enqueue(json("""{"storage":$STORAGE_WITH_LIMIT_JSON,"evictedBundleIds":["old"]}"""))
        val response = client.updateStorage(baseUrl, deviceId, "s2", "업무", 100L, confirmEviction = true)
        assertEquals(listOf("old"), response.evictedBundleIds)
        assertJsonRequest(
            "PATCH", "/api/v1/storages/s2", """{"name":"업무","maxBytes":100,"confirmEviction":true}""",
        )

        // What stays as it is is left out.
        server.enqueue(json("""{"storage":$STORAGE_WITH_LIMIT_JSON,"evictedBundleIds":[]}"""))
        client.updateStorage(baseUrl, deviceId, "s2", "업무", null, confirmEviction = false)
        assertJsonRequest("PATCH", "/api/v1/storages/s2", """{"name":"업무"}""")

        server.enqueue(json("""{"deleted":true,"id":"s2"}"""))
        client.deleteStorage(baseUrl, deviceId, "s2")
        val deletion = take()
        assertEquals("DELETE", deletion.method)
        assertEquals("/api/v1/storages/s2", deletion.path)
        assertSigned(deletion, RequestSigner.EMPTY_BODY_SHA256)
    }

    @Test
    fun evictionsAreAskedForAnUploadAndForAnEditedBundle() = runBlocking {
        repeat(2) { server.enqueue(json("""{"bundleCount":2,"totalBytes":1288490189}""")) }
        assertEquals(EvictionDto(2, 1_288_490_189L), client.getEvictions(baseUrl, deviceId, "s2", 500L))
        client.getEvictions(baseUrl, deviceId, "s2", 500L, bundleId = "b-1")
        val upload = take()
        assertEquals("/api/v1/storages/s2/evictions?addBytes=500", upload.path)
        assertSigned(upload, RequestSigner.EMPTY_BODY_SHA256)
        assertEquals("/api/v1/storages/s2/evictions?addBytes=500&bundleId=b-1", take().path)
    }

    @Test
    fun seenIsReportedWithAnEmptyObject() = runBlocking {
        server.enqueue(json("""{"id":"s2","unseenCount":0}"""))
        client.markStorageSeen(baseUrl, deviceId, "s2")
        assertJsonRequest("POST", "/api/v1/storages/s2/seen", "{}")
    }

    @Test
    fun storageErrorsAreExplainedAndKeepTheirDetails() = runBlocking {
        server.enqueue(
            json(
                """{"error":{"code":"EVICTION_CONFIRMATION_REQUIRED","message":"confirm",""" +
                    """"details":{"bundleCount":3,"totalBytes":900}}}""",
            ).setResponseCode(409),
        )
        val refusal = apiFailure { client.updateStorage(baseUrl, deviceId, "s2", null, 10L, confirmEviction = false) }
        assertEquals(409, refusal.statusCode)
        assertEquals(EvictionDto(3, 900L), refusal.requiredEviction())

        for ((status, code, message) in listOf(
            Triple(404, "STORAGE_NOT_FOUND", "스토리지를 찾을 수 없습니다"),
            Triple(409, "LAST_STORAGE", "마지막 스토리지는 삭제할 수 없습니다"),
            Triple(400, "INVALID_STORAGE_NAME", "별명은 1자 이상 10자 이하로 입력해 주세요"),
            Triple(400, "INVALID_STORAGE_CAPACITY", "용량은 1 GB 단위로 입력해 주세요"),
            Triple(409, "STORAGE_EXCEEDS_DISK", "서버 용량보다 크게 저장할 수 없습니다"),
            Triple(409, "STORAGE_BELOW_BOOKMARKS", "북마크된 묶음보다 작게 줄일 수 없습니다"),
        )) {
            server.enqueue(error(status, code, "english"))
            val failure = apiFailure { client.deleteStorage(baseUrl, deviceId, "s2") }
            assertEquals(code, failure.code)
            assertEquals(message, failure.message)
            assertNull(failure.requiredEviction())
        }
    }

    @Test
    fun eachRequestGetsFreshNonce() = runBlocking {
        repeat(2) { server.enqueue(json(STORAGES_JSON)) }
        client.listStorages(baseUrl, deviceId)
        client.listStorages(baseUrl, deviceId)
        assertFalse(take().getHeader("X-Nonce") == take().getHeader("X-Nonce"))
    }

    @Test
    fun getBundleUnwrapsEnvelope() = runBlocking {
        server.enqueue(json("""{"bundle":${bundleJson("b-1")}}"""))
        assertEquals("b-1", client.getBundle(baseUrl, deviceId, "b-1").id)
        val recorded = take()
        assertEquals("/api/v1/bundles/b-1", recorded.path)
        assertSigned(recorded, RequestSigner.EMPTY_BODY_SHA256)
    }

    @Test
    fun deleteBundleSignsEmptyBodyHash() = runBlocking {
        server.enqueue(json("""{"deleted":true,"id":"b-1","storage":$STORAGE_JSON}"""))
        assertTrue(client.deleteBundle(baseUrl, deviceId, "b-1").deleted)
        val recorded = take()
        assertEquals("DELETE", recorded.method)
        assertEquals("/api/v1/bundles/b-1", recorded.path)
        assertEquals(0L, recorded.bodySize)
        assertSigned(recorded, RequestSigner.EMPTY_BODY_SHA256)
    }

    @Test
    fun setBundleBookmarkSignsJsonPatchAndParsesResponse() = runBlocking {
        server.enqueue(
            json(
                """{"bundle":{"id":"b-1","totalSize":0,"fileCount":0,"createdAt":1,"archiveUrl":"/a","bookmarked":true,""" +
                    """"tags":["여행"]},"storage":{"id":"s2","name":"업무","usedBytes":10,"maxBytes":100,"availableBytes":90,"bundleCount":1,""" +
                    """"fileCount":2,"bookmarkedBytes":7,"bookmarkedBundleCount":1}}""",
            ),
        )
        val response = client.setBundleBookmark(baseUrl, deviceId, "b-1", bookmarked = true)
        assertTrue(response.bundle.bookmarked)
        assertEquals(listOf("여행"), response.bundle.tags)
        assertEquals(7L, response.storage.bookmarkedBytes)
        assertEquals(1, response.storage.bookmarkedBundleCount)

        val recorded = take()
        assertEquals("PATCH", recorded.method)
        assertEquals("/api/v1/bundles/b-1/bookmark", recorded.path)
        val rawBody = recorded.body.clone().readUtf8()
        assertEquals("""{"bookmarked":true}""", rawBody)
        assertSigned(recorded, RequestSigner.sha256Hex(rawBody.toByteArray(Charsets.UTF_8)))
    }

    @Test
    fun removingBookmarkSendsExplicitFalse() = runBlocking {
        server.enqueue(json("""{"bundle":${bundleJson("b-1")},"storage":$STORAGE_JSON}"""))
        assertFalse(client.setBundleBookmark(baseUrl, deviceId, "b-1", bookmarked = false).bundle.bookmarked)
        assertEquals("""{"bookmarked":false}""", take().body.readUtf8())
    }

    @Test
    fun batchDeleteBundlesSignsJsonPostAndParsesResponse() = runBlocking {
        server.enqueue(json("""{"deletedIds":["b-1","b-2"],"deletedCount":2,"storage":$STORAGE_JSON}"""))
        val response = client.batchDeleteBundles(baseUrl, deviceId, "s2", listOf("b-1", "b-2"))
        assertEquals(listOf("b-1", "b-2"), response.deletedIds)
        assertEquals(2, response.deletedCount)
        assertEquals(10L, response.storage.usedBytes)

        val recorded = take()
        assertEquals("POST", recorded.method)
        assertEquals("/api/v1/bundles/batch-delete?storageId=s2", recorded.path)
        val rawBody = recorded.body.clone().readUtf8()
        assertEquals("""{"ids":["b-1","b-2"]}""", rawBody)
        assertSigned(recorded, RequestSigner.sha256Hex(rawBody.toByteArray(Charsets.UTF_8)))
    }

    @Test
    fun uploadSendsTagsAsJsonArray() = runBlocking {
        server.enqueue(uploadSuccess())
        client.uploadBundle(
            baseUrl, deviceId, "s2", null, null,
            listOf(draft("a", "a.txt", 1L)), readerOf(mapOf("a" to byteArrayOf(1))),
            tags = listOf("여행", "따옴표\"포함"),
        ) {}
        val recorded = take()
        assertSigned(recorded, "UNSIGNED-PAYLOAD")
        val text = recorded.body.clone().readUtf8()
        assertTrue(text.contains("name=\"tags\""))
        assertTrue(text.contains("\r\n\r\n[\"여행\",\"따옴표\\\"포함\"]\r\n"))
    }

    @Test
    fun bookmarkAndTagRefusalsAreExplainedInKorean() = runBlocking {
        val expected = mapOf(
            (413 to "BOOKMARK_STORAGE_FULL") to "북마크된 묶음으로 저장 공간이 가득 차 업로드할 수 없습니다",
            (400 to "TAG_TOO_LONG") to "태그는 50자까지 입력할 수 있습니다",
            (400 to "TAG_CONTAINS_WHITESPACE") to "태그에는 띄어쓰기를 넣을 수 없습니다",
            (400 to "TOO_MANY_TAGS") to "태그는 20개까지 추가할 수 있습니다",
            (400 to "INVALID_TAGS") to "태그 형식이 올바르지 않습니다",
        )
        for ((refusal, message) in expected) {
            val (status, code) = refusal
            server.enqueue(error(status, code, "server text"))
            val failure = apiFailure {
                client.uploadBundle(
                    baseUrl, deviceId, "s2", null, null,
                    listOf(draft("a", "a.txt", 1L)), readerOf(mapOf("a" to byteArrayOf(1))),
                ) {}
            }
            assertEquals(status, failure.statusCode)
            assertEquals(code, failure.code)
            assertEquals(message, failure.message)
        }
    }

    @Test
    fun deleteWithJsonBodyHashesExactBytesAndTransmitsThem() {
        server.enqueue(MockResponse())
        val payload = """{ "reason" : "정리" }"""
        val request = Request.Builder()
            .url(server.url("/api/v1/bundles/b-1"))
            .delete(stringBody(payload))
            .tag(DeviceAuthTag::class.java, DeviceAuthTag(deviceId))
            .build()
        client.apiClient.newCall(request).execute().close()

        val recorded = take()
        assertEquals(payload, recorded.body.clone().readUtf8())
        assertSigned(recorded, RequestSigner.sha256Hex(payload.toByteArray(Charsets.UTF_8)))
    }

    @Test
    fun oneShotBodyIsNotDamagedByHashing() {
        server.enqueue(MockResponse())
        val payload = "one-shot-payload"
        val body = object : RequestBody() {
            private var used = false
            override fun contentType(): MediaType = "text/plain".toMediaType()
            override fun contentLength(): Long = payload.length.toLong()
            override fun isOneShot(): Boolean = true
            override fun writeTo(sink: BufferedSink) {
                check(!used) { "body written twice" }
                used = true
                sink.writeUtf8(payload)
            }
        }
        val request = Request.Builder()
            .url(server.url("/api/v1/other"))
            .post(body)
            .tag(DeviceAuthTag::class.java, DeviceAuthTag(deviceId))
            .build()
        client.apiClient.newCall(request).execute().close()

        val recorded = take()
        assertEquals(payload, recorded.body.clone().readUtf8())
        assertSigned(recorded, RequestSigner.sha256Hex(payload.toByteArray()))
    }

    @Test
    fun multipartOnAnotherPathIsNotUnsigned() {
        server.enqueue(MockResponse())
        val payload = "--x--\r\n"
        val body = object : RequestBody() {
            override fun contentType(): MediaType = "multipart/form-data; boundary=x".toMediaType()
            override fun writeTo(sink: BufferedSink) {
                sink.writeUtf8(payload)
            }
        }
        val request = Request.Builder()
            .url(server.url("/api/v1/other"))
            .post(body)
            .tag(DeviceAuthTag::class.java, DeviceAuthTag(deviceId))
            .build()
        client.apiClient.newCall(request).execute().close()
        assertSigned(take(), RequestSigner.sha256Hex(payload.toByteArray()))
    }

    @Test
    fun uploadBundleStreamsMultipartWithUnsignedPayloadAndProgress() = runBlocking {
        server.enqueue(uploadSuccess())
        val first = ByteArray(150_000) { (it % 251).toByte() }
        val second = "두 번째 파일".toByteArray(Charsets.UTF_8)
        val drafts = listOf(
            draft("first", "사진.bin", first.size.toLong()),
            draft("second", "메모.txt", second.size.toLong(), "text/plain"),
        )
        val events = mutableListOf<TransferProgress>()

        val response = client.uploadBundle(
            baseUrl, deviceId, "s2", "  여행  ", "  메모 내용  ", drafts,
            readerOf(mapOf("first" to first, "second" to second)),
        ) { events += it }
        assertEquals("b-up", response.bundle.id)

        val recorded = take()
        assertEquals("POST", recorded.method)
        assertEquals("/api/v1/bundles?storageId=s2", recorded.path)
        assertTrue(recorded.getHeader("Content-Type")!!.startsWith("multipart/form-data; boundary="))
        assertSigned(recorded, "UNSIGNED-PAYLOAD")

        val raw = recorded.body.clone().readByteString()
        val text = raw.utf8()
        assertTrue(text.contains("name=\"title\""))
        assertTrue(text.contains("\r\n\r\n여행\r\n"))
        assertTrue(text.contains("name=\"memo\""))
        assertTrue(text.contains("\r\n\r\n메모 내용\r\n"))
        assertTrue(text.contains("filename=\"사진.bin\""))
        assertTrue(text.contains("filename=\"메모.txt\""))
        assertTrue(text.contains("두 번째 파일"))
        assertTrue(raw.indexOf(first) >= 0)

        val total = (first.size + second.size).toLong()
        assertTrue(events.size >= 4)
        assertTrue(events.all { it.totalBytes == total })
        assertTrue(events.zipWithNext().all { (a, b) -> a.bytesTransferred <= b.bytesTransferred })
        assertTrue(events.any { it.bytesTransferred in 1 until first.size.toLong() })
        assertEquals(total, events.last().bytesTransferred)
    }

    @Test
    fun uploadBundleWithPathPrefixUsesUnsignedPayload() = runBlocking {
        server.enqueue(uploadSuccess())
        val prefixUrl = server.url("/base/").toString()
        val payload = "prefixed-upload".toByteArray(Charsets.UTF_8)
        client.uploadBundle(
            prefixUrl, deviceId, "s2", "제목", null,
            listOf(draft("a", "a.txt", payload.size.toLong(), "text/plain")),
            readerOf(mapOf("a" to payload)),
        ) {}

        val recorded = take()
        assertEquals("/base/api/v1/bundles?storageId=s2", recorded.path)
        assertSigned(recorded, "UNSIGNED-PAYLOAD")
    }

    @Test
    fun uploadWithUnknownSizeUsesChunkedTransfer() = runBlocking {
        server.enqueue(uploadSuccess())
        val content = "unknown length".toByteArray()
        val events = mutableListOf<TransferProgress>()
        client.uploadBundle(
            baseUrl, deviceId, "s2", null, null, listOf(draft("u", "u.txt", -1L)), readerOf(mapOf("u" to content)),
        ) { events += it }

        val recorded = take()
        assertEquals("chunked", recorded.getHeader("Transfer-Encoding"))
        assertTrue(recorded.body.clone().readUtf8().contains("unknown length"))
        assertTrue(events.all { it.totalBytes == -1L })
        assertEquals(content.size.toLong(), events.last().bytesTransferred)
    }

    @Test
    fun uploadOmitsBlankTitleAndMemo() = runBlocking {
        server.enqueue(uploadSuccess())
        client.uploadBundle(
            baseUrl, deviceId, "s2", "   ", "", listOf(draft("a", "a.txt", 1L)), readerOf(mapOf("a" to byteArrayOf(1))),
        ) {}
        val text = take().body.readUtf8()
        assertFalse(text.contains("name=\"title\""))
        assertFalse(text.contains("name=\"memo\""))
        assertFalse(text.contains("name=\"tags\""))
    }

    @Test
    fun uploadReplacesQuotesAndControlCharactersInFilename() = runBlocking {
        server.enqueue(uploadSuccess())
        client.uploadBundle(
            baseUrl, deviceId, "s2", null, null,
            listOf(draft("a", "a\"b\r\nc\\d.txt", 1L)), readerOf(mapOf("a" to byteArrayOf(1))),
        ) {}
        assertTrue(take().body.readUtf8().contains("filename=\"a_b__c_d.txt\""))
    }

    @Test
    fun uploadFailsWith413WithoutRetry() = runBlocking {
        server.enqueue(error(413, "BUNDLE_EXCEEDS_MAX_STORAGE", "Upload exceeds the maximum storage size"))
        server.enqueue(uploadSuccess())
        val failure = apiFailure {
            client.uploadBundle(
                baseUrl, deviceId, "s2", null, null,
                listOf(draft("a", "a.txt", 3L)), readerOf(mapOf("a" to byteArrayOf(1, 2, 3))),
            ) {}
        }
        assertEquals(413, failure.statusCode)
        assertEquals("BUNDLE_EXCEEDS_MAX_STORAGE", failure.code)
        assertEquals(1, server.requestCount)
    }

    @Test
    fun uploadIsNotRetriedAfterDisconnect() = runBlocking {
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        server.enqueue(uploadSuccess())
        try {
            client.uploadBundle(
                baseUrl, deviceId, "s2", null, null,
                listOf(draft("a", "a.txt", 3L)), readerOf(mapOf("a" to byteArrayOf(1, 2, 3))),
            ) {}
            fail("IOException expected")
        } catch (_: IOException) {
        }
        assertEquals(1, server.requestCount)
    }

    @Test
    fun uploadFailsWhenSourceIsShorterThanDeclared() = runBlocking {
        server.enqueue(uploadSuccess())
        try {
            client.uploadBundle(
                baseUrl, deviceId, "s2", null, null,
                listOf(draft("a", "a.txt", 10L)), readerOf(mapOf("a" to byteArrayOf(1, 2, 3))),
            ) {}
            fail("IOException expected")
        } catch (failure: IOException) {
            assertTrue(failure.message.orEmpty().isNotEmpty())
        }
    }

    @Test
    fun uploadValidatesTitleAndMemoLengthsBeforeSending() = runBlocking {
        val drafts = listOf(draft("a", "a.txt", 1L))
        val reader = readerOf(mapOf("a" to byteArrayOf(1)))
        val title = apiFailure { client.uploadBundle(baseUrl, deviceId, "s2", "a".repeat(201), null, drafts, reader) {} }
        assertEquals("TITLE_TOO_LONG", title.code)
        val memo = apiFailure { client.uploadBundle(baseUrl, deviceId, "s2", null, "a".repeat(4001), drafts, reader) {} }
        assertEquals("MEMO_TOO_LONG", memo.code)
        assertEquals(0, server.requestCount)
    }

    @Test
    fun uploadAcceptsExactLengthLimitsAfterTrimming() = runBlocking {
        server.enqueue(uploadSuccess())
        client.uploadBundle(
            baseUrl, deviceId, "s2", " ${"t".repeat(200)} ", " ${"m".repeat(4000)} ",
            listOf(draft("a", "a.txt", 1L)), readerOf(mapOf("a" to byteArrayOf(1))),
        ) {}
        assertEquals(1, server.requestCount)
    }

    @Test
    fun uploadRejectsEmptyFileListBeforeSending() = runBlocking {
        val failure = apiFailure {
            client.uploadBundle(baseUrl, deviceId, "s2", null, null, emptyList(), readerOf(emptyMap())) {}
        }
        assertEquals("EMPTY_BUNDLE", failure.code)
        assertEquals(0, server.requestCount)
    }

    private suspend fun update(
        title: String = "제목",
        memo: String = "",
        tags: List<String> = emptyList(),
        keepFileIds: List<String> = listOf("f1"),
        newFiles: List<UploadFileDraft> = emptyList(),
        contents: Map<String, ByteArray> = emptyMap(),
        onProgress: (TransferProgress) -> Unit = {},
    ) = client.updateBundle(
        baseUrl, deviceId, "s2", "b-1", title, memo, tags, keepFileIds, newFiles, readerOf(contents), onProgress,
    )

    private fun part(text: String, name: String): String {
        val header = text.indexOf("name=\"$name\"")
        assertTrue("part $name is missing", header >= 0)
        return text.substring(text.indexOf("\r\n\r\n", header) + 4).substringBefore("\r\n--")
    }

    @Test
    fun updateBundleStreamsPatchMultipartWithUnsignedPayloadAndProgress() = runBlocking {
        server.enqueue(
            json("""{"bundle":${bundleJson("b-1")},"evictedBundleIds":["old"],"storage":$STORAGE_JSON}"""),
        )
        val content = ByteArray(150_000) { (it % 251).toByte() }
        val events = mutableListOf<TransferProgress>()
        val response = update(
            title = "  여행  ",
            memo = " 메모 내용 ",
            tags = listOf("여행", "따옴표\"포함"),
            keepFileIds = listOf("f1", "f2"),
            newFiles = listOf(draft("new", "사진.bin", content.size.toLong())),
            contents = mapOf("new" to content),
        ) { events += it }
        assertEquals("b-1", response.bundle.id)
        assertEquals(listOf("old"), response.evictedBundleIds)

        val recorded = take()
        assertEquals("PATCH", recorded.method)
        assertEquals("/api/v1/bundles/b-1?storageId=s2", recorded.path)
        assertTrue(recorded.getHeader("Content-Type")!!.startsWith("multipart/form-data; boundary="))
        assertSigned(recorded, "UNSIGNED-PAYLOAD")

        val raw = recorded.body.clone().readByteString()
        val text = raw.utf8()
        assertEquals("여행", part(text, "title"))
        assertEquals("메모 내용", part(text, "memo"))
        assertEquals("[\"여행\",\"따옴표\\\"포함\"]", part(text, "tags"))
        assertEquals("[\"f1\",\"f2\"]", part(text, "keepFileIds"))
        assertTrue(text.contains("name=\"files\"; filename=\"사진.bin\""))
        assertTrue(raw.indexOf(content) >= 0)

        assertTrue(events.all { it.totalBytes == content.size.toLong() })
        assertTrue(events.any { it.bytesTransferred in 1 until content.size.toLong() })
        assertEquals(content.size.toLong(), events.last().bytesTransferred)
    }

    @Test
    fun updateBundleAlwaysSendsEmptyFields() = runBlocking {
        server.enqueue(uploadSuccess().setResponseCode(200))
        update(title = "   ", memo = "", tags = emptyList(), keepFileIds = listOf("f1"))
        val cleared = take()
        assertSigned(cleared, "UNSIGNED-PAYLOAD")
        val text = cleared.body.clone().readUtf8()
        assertEquals("", part(text, "title"))
        assertEquals("", part(text, "memo"))
        assertEquals("[]", part(text, "tags"))
        assertEquals("[\"f1\"]", part(text, "keepFileIds"))
        assertFalse(text.contains("name=\"files\""))

        server.enqueue(uploadSuccess().setResponseCode(200))
        update(
            keepFileIds = emptyList(),
            newFiles = listOf(draft("a", "a.txt", 1L)),
            contents = mapOf("a" to byteArrayOf(1)),
        )
        assertEquals("[]", part(take().body.readUtf8(), "keepFileIds"))
    }

    @Test
    fun updateBundleRefusalsAreExplainedForSaving() = runBlocking {
        val expected = mapOf(
            (413 to "BOOKMARK_STORAGE_FULL") to "북마크된 묶음으로 저장 공간이 가득 차 저장할 수 없습니다",
            (413 to "BUNDLE_EXCEEDS_MAX_STORAGE") to "단일 묶음 상한을 초과했습니다 (413)",
            (400 to "INVALID_KEEP_FILES") to "파일 목록이 서버와 다릅니다. 새로고침한 뒤 다시 수정해 주세요",
            (404 to "BUNDLE_NOT_FOUND") to "수정할 묶음을 찾을 수 없습니다 (404)",
            (400 to "TOO_MANY_TAGS") to "태그는 20개까지 추가할 수 있습니다",
        )
        for ((refusal, message) in expected) {
            val (status, code) = refusal
            server.enqueue(error(status, code, "server text"))
            val failure = apiFailure { update() }
            assertEquals(status, failure.statusCode)
            assertEquals(code, failure.code)
            assertEquals(message, failure.message)
        }
    }

    @Test
    fun updateBundleValidatesBeforeSending() = runBlocking {
        assertEquals("TITLE_TOO_LONG", apiFailure { update(title = "a".repeat(201)) }.code)
        assertEquals("MEMO_TOO_LONG", apiFailure { update(memo = "a".repeat(4001)) }.code)
        assertEquals("EMPTY_BUNDLE", apiFailure { update(keepFileIds = emptyList()) }.code)
        assertEquals(0, server.requestCount)
    }

    @Test
    fun downloadFileDecodesUtf8ContentDisposition() = runBlocking {
        val bytes = "file-content".toByteArray()
        server.enqueue(
            fileResponse(
                bytes,
                """attachment; filename="__ 1.txt"; filename*=UTF-8''%EB%B3%B4%EA%B3%A0%201.txt""",
            ),
        )
        val destination = RecordingDestination()
        val events = mutableListOf<TransferProgress>()
        val saved = client.downloadFile(
            baseUrl, deviceId, "f-1", "fallback.txt", "text/plain", bytes.size.toLong(), destination,
        ) { events += it }

        assertEquals("보고 1.txt", saved.fileName)
        val record = destination.records.single()
        assertArrayEquals(bytes, record.bytes)
        assertEquals(bytes.size.toLong(), record.contentLength)
        assertEquals(bytes.size.toLong(), events.last().bytesTransferred)
        assertEquals(bytes.size.toLong(), events.last().totalBytes)

        val recorded = take()
        assertEquals("/api/v1/files/f-1/download", recorded.path)
        assertEquals("identity", recorded.getHeader("Accept-Encoding"))
        assertSigned(recorded, RequestSigner.EMPTY_BODY_SHA256)
    }

    @Test
    fun downloadFileUsesSanitizedFallbackWithoutContentDisposition() = runBlocking {
        server.enqueue(MockResponse().setBody("x"))
        val saved = client.downloadFile(
            baseUrl, deviceId, "f-1", "../../safe.txt", "text/plain", 1L, RecordingDestination(),
        ) {}
        assertEquals("safe.txt", saved.fileName)
    }

    @Test
    fun downloadArchivePassesUnknownLengthThrough() = runBlocking {
        val bytes = "chunked-zip-bytes".toByteArray()
        server.enqueue(
            MockResponse()
                .setHeader("Content-Type", "application/zip")
                .setHeader("Content-Disposition", "attachment; filename*=UTF-8''%EB%AC%B6%EC%9D%8C.zip")
                .setChunkedBody(Buffer().write(bytes), 4),
        )
        val destination = RecordingDestination()
        val events = mutableListOf<TransferProgress>()
        val saved = client.downloadArchive(baseUrl, deviceId, bundle("b-1"), destination) { events += it }

        assertEquals("묶음.zip", saved.fileName)
        val record = destination.records.single()
        assertEquals(-1L, record.contentLength)
        assertEquals("application/zip", record.mimeType)
        assertArrayEquals(bytes, record.bytes)
        assertTrue(events.all { it.totalBytes == -1L })

        val recorded = take()
        assertEquals("/api/v1/bundles/b-1/archive", recorded.path)
        assertSigned(recorded, RequestSigner.EMPTY_BODY_SHA256)
    }

    @Test
    fun downloadAllFilesReportsPartialFailures() = runBlocking {
        server.enqueue(fileResponse("one".toByteArray(), "attachment; filename=\"one.txt\""))
        server.enqueue(error(404, "FILE_NOT_FOUND", "File not found"))
        server.enqueue(fileResponse("three".toByteArray(), "attachment; filename=\"three.txt\""))
        server.enqueue(fileResponse("four".toByteArray(), "attachment; filename=\"four.txt\""))
        val bundle = bundle(
            "b-1",
            listOf(
                file("f-1", "one.txt", 3L, 0),
                file("f-2", "two.txt", 3L, 1),
                file("f-3", "three.txt", 5L, 2),
                file("f-4", "four.txt", 4L, 3),
            ),
        )
        val destination = RecordingDestination(
            failureFor = { name -> if (name == "three.txt") IOException("disk full") else null },
        )
        val events = mutableListOf<TransferProgress>()

        val report = client.downloadAllFiles(baseUrl, deviceId, bundle, destination) { events += it }

        assertEquals(4, report.totalCount)
        assertEquals(2, report.savedCount)
        assertEquals(listOf("one.txt", "four.txt"), report.savedNames)
        assertEquals(listOf("two.txt" to "File not found", "three.txt" to "disk full"), report.failedFiles)
        assertEquals(4, server.requestCount)
        assertTrue(events.zipWithNext().all { (a, b) -> a.bytesTransferred <= b.bytesTransferred })
        assertEquals(15L, events.last().bytesTransferred)
    }

    @Test
    fun downloadAllFilesFollowsSortOrder() = runBlocking {
        repeat(2) { server.enqueue(MockResponse().setBody("x")) }
        val bundle = bundle("b-1", listOf(file("late", "b.txt", 1L, 1), file("early", "a.txt", 1L, 0)))
        client.downloadAllFiles(baseUrl, deviceId, bundle, RecordingDestination()) {}
        assertEquals("/api/v1/files/early/download", take().path)
        assertEquals("/api/v1/files/late/download", take().path)
    }

    @Test
    fun downloadAllFilesStopsWhenDeviceIsRevoked() = assertBatchStops(403, "DEVICE_REVOKED")

    @Test
    fun downloadAllFilesStopsWhenDeviceIsPending() = assertBatchStops(403, "DEVICE_PENDING")

    @Test
    fun downloadAllFilesStopsWhenBundleIsGone() = assertBatchStops(404, "BUNDLE_NOT_FOUND")

    @Test
    fun downloadAllFilesStopsOnUnauthorized() = assertBatchStops(401, "TIMESTAMP_EXPIRED")

    @Test
    fun downloadAllFilesStopsOnRateLimit() = assertBatchStops(429, "RATE_LIMIT_EXCEEDED")

    @Test
    fun downloadAllFilesStopsOnRouteNotFoundForPortFallback() = assertBatchStops(404, "NOT_FOUND")

    @Test
    fun downloadAllFilesRethrowsCancellation() = runBlocking {
        repeat(2) { server.enqueue(MockResponse().setBody("x")) }
        val bundle = bundle("b-1", listOf(file("f-1", "a.txt", 1L, 0), file("f-2", "b.txt", 1L, 1)))
        val destination = RecordingDestination(failureFor = { CancellationException("cancelled by test") })
        try {
            client.downloadAllFiles(baseUrl, deviceId, bundle, destination) {}
            fail("CancellationException expected")
        } catch (_: CancellationException) {
        }
        assertEquals(1, server.requestCount)
    }

    @Test
    fun fetchThumbnailReturnsBytesWithSignedRequest() = runBlocking {
        val bytes = byteArrayOf(1, 2, 3, 4)
        server.enqueue(MockResponse().setHeader("Content-Type", "image/webp").setBody(Buffer().write(bytes)))
        assertArrayEquals(bytes, client.fetchThumbnailBytes(baseUrl, deviceId, "f-1"))
        val recorded = take()
        assertEquals("/api/v1/files/f-1/thumb", recorded.path)
        assertSigned(recorded, RequestSigner.EMPTY_BODY_SHA256)
    }

    @Test
    fun fetchThumbnailReturnsNullOn404() = runBlocking {
        server.enqueue(error(404, "THUMBNAIL_NOT_FOUND", "Thumbnail not found"))
        assertNull(client.fetchThumbnailBytes(baseUrl, deviceId, "f-1"))
    }

    @Test
    fun fetchThumbnailThrowsOnOtherErrors() = runBlocking {
        server.enqueue(error(403, "DEVICE_PENDING", "Device is awaiting approval"))
        val failure = apiFailure { client.fetchThumbnailBytes(baseUrl, deviceId, "f-1") }
        assertEquals("DEVICE_PENDING", failure.code)
    }

    @Test
    fun fetchFilePreviewRequestsPreviewEndpointFirst() = runBlocking {
        val bytes = byteArrayOf(10, 20, 30, 40)
        server.enqueue(MockResponse().setHeader("Content-Type", "image/webp").setBody(Buffer().write(bytes)))
        assertArrayEquals(bytes, client.fetchFilePreviewBytes(baseUrl, deviceId, "f-1", 1024L))
        val recorded = take()
        assertEquals("/api/v1/files/f-1/preview", recorded.path)
        assertSigned(recorded, RequestSigner.EMPTY_BODY_SHA256)
    }

    @Test
    fun fetchFilePreviewFallsBackToDownloadWhenPreviewReturns404() = runBlocking {
        val bytes = byteArrayOf(5, 6, 7)
        server.enqueue(error(404, "NOT_FOUND", "Not found"))
        server.enqueue(MockResponse().setHeader("Content-Type", "image/png").setBody(Buffer().write(bytes)))
        assertArrayEquals(bytes, client.fetchFilePreviewBytes(baseUrl, deviceId, "f-1", 1024L))
        assertEquals("/api/v1/files/f-1/preview", take().path)
        val fallback = take()
        assertEquals("/api/v1/files/f-1/download", fallback.path)
        assertSigned(fallback, RequestSigner.EMPTY_BODY_SHA256)
    }

    @Test
    fun fetchFilePreviewDoesNotFallbackWhenPreviewExceedsMaxBytes() = runBlocking {
        val oversized = ByteArray(2048) { 1 }
        server.enqueue(MockResponse().setHeader("Content-Type", "image/gif").setBody(Buffer().write(oversized)))
        assertNull(client.fetchFilePreviewBytes(baseUrl, deviceId, "f-1", 1024L))
        assertEquals("/api/v1/files/f-1/preview", take().path)
        assertEquals(1, server.requestCount)
    }

    private fun assertBatchStops(status: Int, code: String): Unit = runBlocking {
        server.enqueue(MockResponse().setBody("x"))
        server.enqueue(error(status, code, "stop"))
        server.enqueue(MockResponse().setBody("x"))
        val bundle = bundle(
            "b-1",
            listOf(file("f-1", "a.txt", 1L, 0), file("f-2", "b.txt", 1L, 1), file("f-3", "c.txt", 1L, 2)),
        )
        val failure = apiFailure {
            client.downloadAllFiles(baseUrl, deviceId, bundle, RecordingDestination()) {}
        }
        assertEquals(status, failure.statusCode)
        assertEquals(code, failure.code)
        assertEquals(2, server.requestCount)
    }

    private suspend fun apiFailure(block: suspend () -> Unit): ArielApiException {
        try {
            block()
        } catch (failure: ArielApiException) {
            return failure
        }
        throw AssertionError("ArielApiException expected")
    }

    private fun take(): RecordedRequest =
        server.takeRequest(5, TimeUnit.SECONDS) ?: throw AssertionError("no request recorded")

    private fun assertNoSignatureHeaders(recorded: RecordedRequest) {
        for (name in listOf("X-Device-Id", "X-Timestamp", "X-Nonce", "X-Signature")) {
            assertNull(recorded.getHeader(name))
        }
    }

    private fun assertSigned(recorded: RecordedRequest, bodySha256: String) {
        assertEquals(listOf(deviceId), recorded.headers.values("X-Device-Id"))
        assertEquals(listOf(fixedTimestamp.toString()), recorded.headers.values("X-Timestamp"))
        assertEquals(1, recorded.headers.values("X-Nonce").size)
        assertEquals(1, recorded.headers.values("X-Signature").size)
        assertTrue(
            keyStore.verify(
                canonical(recorded, recorded.path!!, bodySha256),
                recorded.getHeader("X-Signature")!!,
            ),
        )
    }

    private fun canonical(recorded: RecordedRequest, path: String, bodySha256: String): String =
        RequestSigner.canonicalSigningString(
            recorded.method!!, path, fixedTimestamp, recorded.getHeader("X-Nonce")!!, bodySha256,
        )

    private fun stringBody(value: String): RequestBody = object : RequestBody() {
        private val bytes = value.toByteArray(Charsets.UTF_8)
        override fun contentType(): MediaType = "application/json; charset=utf-8".toMediaType()
        override fun contentLength(): Long = bytes.size.toLong()
        override fun writeTo(sink: BufferedSink) {
            sink.write(bytes)
        }
    }

    private fun json(body: String): MockResponse =
        MockResponse().setHeader("Content-Type", "application/json; charset=utf-8").setBody(body)

    private fun error(status: Int, code: String, message: String): MockResponse =
        json("""{"error":{"code":"$code","message":"$message"}}""").setResponseCode(status)

    private fun fileResponse(bytes: ByteArray, disposition: String): MockResponse =
        MockResponse()
            .setHeader("Content-Type", "text/plain")
            .setHeader("Content-Disposition", disposition)
            .setBody(Buffer().write(bytes))

    private fun uploadSuccess(): MockResponse =
        json("""{"bundle":${bundleJson("b-up")},"evictedBundleIds":[],"storage":$STORAGE_JSON}""")
            .setResponseCode(201)

    private fun deviceJson(status: String, name: String = "Pixel"): String =
        """{"id":"$deviceId","name":"$name","fingerprint":"abc","status":"$status","createdAt":1}"""

    private fun bundleJson(id: String): String =
        """{"id":"$id","totalSize":0,"fileCount":0,"createdAt":1,"archiveUrl":"/api/v1/bundles/$id/archive"}"""

    private fun bundle(id: String, files: List<FileDto> = emptyList()): BundleDto = BundleDto(
        id = id,
        totalSize = files.sumOf { it.size },
        fileCount = files.size,
        createdAt = 1L,
        archiveUrl = "/api/v1/bundles/$id/archive",
        files = files,
    )

    private fun file(id: String, name: String, size: Long, order: Int): FileDto = FileDto(
        id = id,
        bundleId = "b-1",
        originalName = name,
        mimeType = "text/plain",
        size = size,
        sha256 = "0".repeat(64),
        hasThumbnail = false,
        sortOrder = order,
        createdAt = 1L,
        downloadUrl = "/api/v1/files/$id/download",
    )

    private fun draft(
        key: String,
        name: String,
        size: Long,
        mimeType: String = "application/octet-stream",
    ) = UploadFileDraft(uriString = key, displayName = name, mimeType = mimeType, sizeBytes = size)

    private fun readerOf(contents: Map<String, ByteArray>): UploadSourceReader = object : UploadSourceReader {
        override fun openInputStream(draft: UploadFileDraft): InputStream =
            ByteArrayInputStream(contents.getValue(draft.uriString))
    }

    private class SavedRecord(val mimeType: String, val contentLength: Long, val bytes: ByteArray)

    private class RecordingDestination(
        private val failureFor: (String) -> Exception? = { null },
    ) : DownloadDestination {
        val records = mutableListOf<SavedRecord>()

        override suspend fun saveStream(
            suggestedFileName: String,
            mimeType: String,
            contentLength: Long,
            source: InputStream,
            onProgress: (Long) -> Unit,
        ): SavedFileResult {
            failureFor(suggestedFileName)?.let { throw it }
            val bytes = source.readBytes()
            onProgress(bytes.size.toLong())
            records += SavedRecord(mimeType, contentLength, bytes)
            return SavedFileResult(suggestedFileName, "test/$suggestedFileName")
        }
    }

    private companion object {
        const val STORAGE_JSON =
            """{"id":"s2","name":"업무","usedBytes":10,"maxBytes":100,"availableBytes":90,"bundleCount":1,"fileCount":2}"""

        const val STORAGE_WITH_LIMIT_JSON =
            """{"id":"s2","name":"업무","usedBytes":10,"maxBytes":100,"availableBytes":90,"bundleCount":1,""" +
                """"fileCount":2,"bookmarkedBytes":4,"bookmarkedBundleCount":1,"unseenCount":3,"limitBytes":120}"""

        const val STORAGES_JSON =
            """{"items":[{"id":"s1","name":"기본","usedBytes":0,"maxBytes":50,"availableBytes":50,"bundleCount":0,""" +
                """"fileCount":0,"bookmarkedBytes":0,"bookmarkedBundleCount":0,"unseenCount":0,"limitBytes":70},""" +
                """$STORAGE_WITH_LIMIT_JSON],""" +
                """"server":{"totalBytes":1000,"freeBytes":700,"otherBytes":50,"assignableBytes":20}}"""
    }
}
