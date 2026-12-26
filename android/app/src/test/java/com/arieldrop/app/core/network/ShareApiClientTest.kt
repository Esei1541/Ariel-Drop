package com.arieldrop.app.core.network

import com.arieldrop.app.core.contracts.DeviceKeyStore
import com.arieldrop.app.core.model.ArielApiException
import com.arieldrop.app.core.model.NewValue
import com.arieldrop.app.core.model.PublicKeyInfo
import com.arieldrop.app.core.model.ShareAddressMode
import com.arieldrop.app.core.model.ShareChange
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class ShareApiClientTest {
    private val server = MockWebServer()
    private val client = OkHttpArielBackendClient(
        keyStore = object : DeviceKeyStore {
            override fun getOrCreatePublicKey(): PublicKeyInfo = PublicKeyInfo("pub", "fp")
            override fun sign(data: ByteArray): String = "ZmFrZS1zaWc="
        },
        clockSeconds = { 1_700_000_000L },
    )
    private val url get() = server.url("/").toString()

    @Before
    fun setUp() = server.start()

    @After
    fun tearDown() = server.shutdown()

    private fun assertSent(method: String, path: String, body: String?): RecordedRequest {
        val request = server.takeRequest()
        assertEquals(method, request.method)
        assertEquals(path, request.path)
        assertEquals("dev-1", request.getHeader("X-Device-Id"))
        assertNotNull(request.getHeader("X-Signature"))
        val sent = request.body.readUtf8()
        if (body == null) {
            assertEquals("", sent)
        } else {
            assertEquals(Json.parseToJsonElement(body), Json.parseToJsonElement(sent))
        }
        return request
    }

    private suspend fun refusal(request: suspend () -> Unit): ArielApiException {
        try {
            request()
        } catch (e: ArielApiException) {
            return e
        }
        throw AssertionError("The server refused the request")
    }

    @Test
    fun listsLinksWithTheClockOfTheServer() = runTest {
        server.enqueue(MockResponse().setBody("""{"items":[$LIMITED,$UNLIMITED],"now":1798186800000}"""))

        val response = client.listShares(url, "dev-1")

        assertSent("GET", "/api/v1/shares", null)
        assertEquals(1_798_186_800_000L, response.now)
        val (limited, unlimited) = response.items
        assertEquals("https://files.example.com/share/7Kq2xV9mTb", limited.url)
        assertEquals(4, limited.remainingDownloads)
        assertNull(unlimited.url)
        assertNull(unlimited.title)
        assertNull(unlimited.remainingDownloads)
        assertTrue(unlimited.hasPassword)
    }

    @Test
    fun createsLinksWithExplicitNulls() = runTest {
        repeat(2) { server.enqueue(MockResponse().setResponseCode(201).setBody("""{"share":$LIMITED}""")) }

        val created = client.createShare(url, "dev-1", "b1", 3_600L, maxDownloads = null, password = null)
        assertEquals("sh1", created.id)
        assertSent(
            "POST",
            "/api/v1/bundles/b1/shares",
            """{"expiresInSec":3600,"maxDownloads":null,"password":null}""",
        )

        client.createShare(url, "dev-1", "b1", 86_400L, maxDownloads = 5, password = "1225")
        assertSent(
            "POST",
            "/api/v1/bundles/b1/shares",
            """{"expiresInSec":86400,"maxDownloads":5,"password":"1225"}""",
        )
    }

    @Test
    fun updatesOnlyWhatChanges() = runTest {
        repeat(2) { server.enqueue(MockResponse().setBody("""{"share":$LIMITED}""")) }

        client.updateShare(url, "dev-1", "sh1", ShareChange(expiresInSec = 7_200L))
        assertSent("PATCH", "/api/v1/shares/sh1", """{"expiresInSec":7200}""")

        client.updateShare(
            url,
            "dev-1",
            "sh1",
            ShareChange(maxDownloads = NewValue(null), password = NewValue(null), resetDownloads = true),
        )
        assertSent("PATCH", "/api/v1/shares/sh1", """{"maxDownloads":null,"password":null,"resetDownloads":true}""")
    }

    @Test
    fun revokesLinks() = runTest {
        server.enqueue(MockResponse().setBody("""{"deleted":true,"id":"sh1"}"""))
        client.deleteShare(url, "dev-1", "sh1")
        assertSent("DELETE", "/api/v1/shares/sh1", null)

        server.enqueue(MockResponse().setResponseCode(404).setBody(error("SHARE_NOT_FOUND")))
        assertEquals("SHARE_NOT_FOUND", refusal { client.deleteShare(url, "dev-1", "sh1") }.code)
    }

    @Test
    fun readsAndChangesTheAddress() = runTest {
        server.enqueue(MockResponse().setBody(address(mode = "default", customUrl = null, verified = false)))
        val initial = client.getShareAddress(url, "dev-1")
        assertSent("GET", "/api/v1/share-address", null)
        assertEquals(ShareAddressMode.DEFAULT, initial.mode)
        assertNull(initial.customUrl)
        assertEquals("http://127.0.0.1:8781", initial.connectTarget)

        repeat(4) { server.enqueue(MockResponse().setBody(address("custom", DOMAIN, verified = true))) }
        client.useDefaultShareAddress(url, "dev-1", forgetCustom = false)
        assertSent("PATCH", "/api/v1/share-address", """{"mode":"default"}""")
        client.useDefaultShareAddress(url, "dev-1", forgetCustom = true)
        assertSent("PATCH", "/api/v1/share-address", """{"mode":"default","forgetCustom":true}""")
        val custom = client.useCustomShareAddress(url, "dev-1", DOMAIN, checkId = "check-1")
        assertSent("PATCH", "/api/v1/share-address", """{"mode":"custom","url":"$DOMAIN","checkId":"check-1"}""")
        assertEquals(ShareAddressMode.CUSTOM, custom.mode)
        assertTrue(custom.verified)
        client.useCustomShareAddress(url, "dev-1", DOMAIN, checkId = null)
        assertSent("PATCH", "/api/v1/share-address", """{"mode":"custom","url":"$DOMAIN"}""")
    }

    @Test
    fun checksAnAddressAndTellsWhyItFails() = runTest {
        server.enqueue(MockResponse().setBody("""{"url":"$DOMAIN","checkId":"check-1"}"""))
        assertEquals("check-1", client.checkShareAddress(url, "dev-1", "$DOMAIN/").checkId)
        assertSent("POST", "/api/v1/share-address/check", """{"url":"$DOMAIN/"}""")

        val stored = address("custom", DOMAIN, verified = false)
        server.enqueue(
            MockResponse().setResponseCode(422)
                .setBody(error("SHARE_ADDRESS_UNREACHABLE", """{"reason":"private","address":$stored}""")),
        )
        val failure = refusal { client.checkShareAddress(url, "dev-1", DOMAIN) }.shareAddressFailure()
        assertEquals("private", failure?.reason)
        assertFalse(failure!!.address.verified)

        server.enqueue(MockResponse().setResponseCode(429).setBody(error("SHARE_ADDRESS_CHECK_LIMIT")))
        assertNull(refusal { client.checkShareAddress(url, "dev-1", DOMAIN) }.shareAddressFailure())
    }

    @Test
    fun waitsLongerThanTheServerChecks() {
        assertTrue(client.apiClient.readTimeoutMillis >= 20_000)
        assertEquals("No limit for the whole call", 0, client.apiClient.callTimeoutMillis)
    }

    private fun error(code: String, details: String = "null") =
        """{"error":{"code":"$code","message":"refused","details":$details}}"""

    private fun address(mode: String, customUrl: String?, verified: Boolean) = """
        {
          "defaultUrl": "https://drop.example.com:10000/share",
          "mode": "$mode",
          "customUrl": ${customUrl?.let { "\"$it\"" }},
          "verified": $verified,
          "url": "https://drop.example.com:10000/share",
          "connectTarget": "http://127.0.0.1:8781"
        }
    """.trimIndent()

    private companion object {
        const val DOMAIN = "https://files.example.com/share"
        const val LIMITED = """
            {"id":"sh1","code":"7Kq2xV9mTb","url":"https://files.example.com/share/7Kq2xV9mTb","bundleId":"b1",
             "title":"주말 여행 사진 모음","bundleCreatedAt":1797666000000,"fileCount":6,"totalSize":92694118,
             "createdAt":1798100000000,"expiresAt":1798269600000,"maxDownloads":5,"usedDownloads":1,
             "hasPassword":false}
        """
        const val UNLIMITED = """
            {"id":"sh2","code":"Rw84nHc3Lz","url":null,"bundleId":"b2","title":null,
             "bundleCreatedAt":1797666000000,"fileCount":1,"totalSize":10,"createdAt":1798100000000,
             "expiresAt":1798269600000,"maxDownloads":null,"usedDownloads":2,"hasPassword":true}
        """
    }
}
