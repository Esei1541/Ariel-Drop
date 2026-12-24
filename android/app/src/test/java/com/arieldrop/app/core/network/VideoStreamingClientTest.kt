package com.arieldrop.app.core.network

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.okhttp.OkHttpDataSource
import com.arieldrop.app.core.crypto.JvmTestDeviceKeyStore
import com.arieldrop.app.core.crypto.RequestSigner
import com.arieldrop.app.core.model.ArielApiException
import com.arieldrop.app.core.video.ChunkedRangeDataSource
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.TimeUnit

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class VideoStreamingClientTest {
    private val server = MockWebServer()
    private val otherServer = MockWebServer()
    private val keyStore = JvmTestDeviceKeyStore()
    private val backend = OkHttpArielBackendClient(keyStore, clockSeconds = { 1_700_000_000L })
    private lateinit var videoClient: OkHttpClient

    @Before
    fun setUp() {
        server.start()
        otherServer.start()
        videoClient = backend.createVideoHttpClient(server.url("/").toString().trimEnd('/'), "device-123")
    }

    @After
    fun tearDown() {
        backend.apiClient.connectionPool.evictAll()
        server.shutdown()
        otherServer.shutdown()
    }

    private fun MockWebServer.take(): RecordedRequest = checkNotNull(takeRequest(5, TimeUnit.SECONDS))

    private fun get(url: HttpUrl): Int =
        videoClient.newCall(Request.Builder().url(url).build()).execute().use { it.code }

    private fun assertSigned(request: RecordedRequest) {
        assertEquals("device-123", request.getHeader(RequestSigner.HEADER_DEVICE_ID))
        val canonical = RequestSigner.canonicalSigningString(
            method = "GET",
            urlPathAndQuery = checkNotNull(request.path),
            timestampSec = checkNotNull(request.getHeader(RequestSigner.HEADER_TIMESTAMP)).toLong(),
            nonce = checkNotNull(request.getHeader(RequestSigner.HEADER_NONCE)),
            bodySha256 = RequestSigner.EMPTY_BODY_SHA256,
        )
        assertTrue(keyStore.verify(canonical, checkNotNull(request.getHeader(RequestSigner.HEADER_SIGNATURE))))
    }

    private fun assertUnsigned(request: RecordedRequest) {
        listOf(
            RequestSigner.HEADER_DEVICE_ID,
            RequestSigner.HEADER_TIMESTAMP,
            RequestSigner.HEADER_NONCE,
            RequestSigner.HEADER_SIGNATURE,
        ).forEach { assertNull(it, request.getHeader(it)) }
    }

    @Test
    fun manifestIsSignedAndParsed() = runBlocking {
        server.enqueue(
            MockResponse().setBody(
                """{"fileId":"v1","originalName":"clip.mp4","mimeType":"video/mp4","durationSec":225.5,"width":1920,
                "height":1080,"hasAudio":true,"videoCodec":"h264","canStreamOriginal":true,"transcodingAvailable":true,
                "sourceQualityLabel":"1080p","qualities":[
                {"id":"original","label":"원본","height":1080,"bitrateKbps":null,"mode":"direct","status":"ready",
                "url":"/api/v1/files/v1/video/stream"},
                {"id":"720p","label":"720p","height":720,"bitrateKbps":2800,"mode":"hls","status":"encoding",
                "url":"/api/v1/files/v1/video/hls/720p/index.m3u8"}]}""",
            ),
        )
        val manifest = backend.fetchVideoManifest(
            server.url("/").toString(),
            "device-123",
            "/api/v1/files/v1/video/manifest",
            "720p",
        )
        val request = server.take()
        assertEquals("/api/v1/files/v1/video/manifest?prefer=720p", request.path)
        assertSigned(request)
        assertEquals(225.5, manifest.durationSec!!, 0.0)
        assertEquals("1080p", manifest.sourceQualityLabel)
        assertEquals(listOf("original", "720p"), manifest.qualities.map { it.id })
        assertEquals(listOf("direct", "hls"), manifest.qualities.map { it.mode })
        assertEquals("encoding", manifest.qualities[1].status)
        assertEquals(2800, manifest.qualities[1].bitrateKbps)
    }

    @Test
    fun manifestOfAnUnreadableVideoKeepsTheDefaults() = runBlocking {
        server.enqueue(
            MockResponse().setBody(
                """{"fileId":"v1","durationSec":null,"width":null,"height":null,"hasAudio":null,
                "sourceQualityLabel":null,"qualities":[]}""",
            ),
        )
        val manifest = backend.fetchVideoManifest(server.url("/").toString(), "device-123", "/api/v1/files/v1/video/manifest")
        assertEquals("/api/v1/files/v1/video/manifest", server.take().path)
        assertTrue(manifest.hasAudio)
        assertNull(manifest.durationSec)
        assertTrue(manifest.qualities.isEmpty())
    }

    @Test
    fun manifestAddressOutsideTheServerIsRefused() = runBlocking {
        listOf(otherServer.url("/api/v1/files/v1/video/manifest").toString(), "/other/manifest", "//example.test/api/v1/x")
            .forEach { path ->
                try {
                    backend.fetchVideoManifest(server.url("/").toString(), "device-123", path)
                    fail("Expected $path to be refused")
                } catch (expected: ArielApiException) {
                    assertEquals("INVALID_VIDEO_URL", expected.code)
                }
            }
        assertEquals(0, server.requestCount)
        assertEquals(0, otherServer.requestCount)
    }

    @Test
    fun everyStreamRequestGetsItsOwnSignature() {
        repeat(2) { server.enqueue(MockResponse().setBody("x")) }
        val url = server.url("/api/v1/files/v1/video/hls/720p/00001.ts?part=1")
        repeat(2) { assertEquals(200, get(url)) }
        val requests = List(2) { server.take() }
        requests.forEach(::assertSigned)
        assertNotEquals(
            requests[0].getHeader(RequestSigner.HEADER_NONCE),
            requests[1].getHeader(RequestSigner.HEADER_NONCE),
        )
    }

    @Test
    fun otherOriginsAndPathsNeverSeeTheDevice() {
        otherServer.enqueue(MockResponse().setBody("x"))
        server.enqueue(MockResponse().setBody("x"))
        server.enqueue(MockResponse().setBody("x"))
        get(otherServer.url("/api/v1/files/v1/video/stream"))
        get(server.url("/healthz"))
        get(server.url("/api/v10/files"))
        assertUnsigned(otherServer.take())
        repeat(2) { assertUnsigned(server.take()) }
    }

    @Test
    fun redirectsAreNotFollowed() {
        server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", otherServer.url("/api/v1/x")))
        assertEquals(302, get(server.url("/api/v1/files/v1/video/stream")))
        assertEquals(0, otherServer.requestCount)
        assertFalse(videoClient.followRedirects)
        assertFalse(videoClient.followSslRedirects)
        assertTrue(videoClient.networkInterceptors.single() is VideoSigningInterceptor)
        assertTrue(videoClient.interceptors.isEmpty())
    }

    @Test
    fun rangeAnswersInChunksReadAsOneStream() {
        val file = ByteArray(1_000) { it.toByte() }
        val ranges = mutableListOf<String?>()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val range = request.getHeader("Range")
                ranges += range
                if (range == null) return MockResponse().setBody(Buffer().write(file))
                val (from, to) = range.removePrefix("bytes=").split('-')
                val start = from.toInt()
                val end = minOf(to.toIntOrNull() ?: file.lastIndex, file.lastIndex, start + 299)
                return MockResponse().setResponseCode(206)
                    .setHeader("Content-Range", "bytes $start-$end/${file.size}")
                    .setBody(Buffer().write(file, start, end - start + 1))
            }
        }
        val source = ChunkedRangeDataSource.Factory(OkHttpDataSource.Factory(videoClient)).createDataSource()
        val uri = Uri.parse(server.url("/api/v1/files/v1/video/stream").toString())
        fun readFrom(spec: DataSpec): Pair<Long, ByteArray> {
            val length = source.open(spec)
            val output = java.io.ByteArrayOutputStream()
            val buffer = ByteArray(128)
            while (true) {
                val read = source.read(buffer, 0, buffer.size)
                if (read == C.RESULT_END_OF_INPUT) break
                output.write(buffer, 0, read)
            }
            source.close()
            return length to output.toByteArray()
        }

        val (length, bytes) = readFrom(DataSpec.Builder().setUri(uri).setPosition(150L).build())
        assertEquals(850L, length)
        assertArrayEquals(file.copyOfRange(150, 1_000), bytes)
        assertEquals(listOf("bytes=150-", "bytes=450-", "bytes=750-"), ranges.toList())

        ranges.clear()
        val (partLength, part) = readFrom(DataSpec.Builder().setUri(uri).setPosition(10L).setLength(400L).build())
        assertEquals(400L, partLength)
        assertArrayEquals(file.copyOfRange(10, 410), part)
        assertEquals(listOf("bytes=10-409", "bytes=310-409"), ranges.toList())

        ranges.clear()
        val (clampedLength, clamped) = readFrom(DataSpec.Builder().setUri(uri).setPosition(800L).setLength(400L).build())
        assertEquals(200L, clampedLength)
        assertArrayEquals(file.copyOfRange(800, 1_000), clamped)
        assertEquals(listOf("bytes=800-1199"), ranges.toList())

        ranges.clear()
        assertArrayEquals(file, readFrom(DataSpec(uri)).second)
        assertEquals(listOf<String?>(null), ranges.toList())
    }
}
