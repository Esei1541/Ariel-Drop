package com.arieldrop.app.core.crypto

import com.arieldrop.app.core.contracts.DeviceKeyStore
import com.arieldrop.app.core.model.PublicKeyInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.PublicKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64

/** JDK P-256 키를 쓰는 테스트용 키 저장소. 인코딩과 서명은 운영 코드의 함수를 그대로 사용한다. */
internal class JvmTestDeviceKeyStore : DeviceKeyStore {
    private var keyPair: KeyPair = generate()

    val publicKey: PublicKey
        get() = keyPair.public

    override fun getOrCreatePublicKey(): PublicKeyInfo =
        AndroidDeviceKeyStore.publicKeyInfoOf(keyPair.public)

    override fun rotateKeyPair(): PublicKeyInfo {
        keyPair = generate()
        return getOrCreatePublicKey()
    }

    override fun sign(data: ByteArray): String =
        AndroidDeviceKeyStore.signToBase64(keyPair.private, data)

    fun verify(canonical: String, signatureBase64: String): Boolean =
        Signature.getInstance("SHA256withECDSA").run {
            initVerify(keyPair.public)
            update(canonical.toByteArray(Charsets.UTF_8))
            verify(Base64.getDecoder().decode(signatureBase64))
        }

    private fun generate(): KeyPair = KeyPairGenerator.getInstance("EC").run {
        initialize(ECGenParameterSpec("secp256r1"))
        generateKeyPair()
    }
}

class RequestSignerTest {
    private val keyStore = JvmTestDeviceKeyStore()

    @Test
    fun publicKeyIsSingleLineSpkiDerBase64() {
        val info = keyStore.getOrCreatePublicKey()
        assertFalse(info.spkiBase64.contains('\n'))
        assertFalse(info.spkiBase64.contains('\r'))

        val der = Base64.getDecoder().decode(info.spkiBase64)
        val parsed = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(der)) as ECPublicKey
        assertEquals(256, parsed.params.curve.field.fieldSize)
        assertEquals(91, der.size)
        assertTrue(der.contentEquals(keyStore.publicKey.encoded))
    }

    @Test
    fun fingerprintIsLowercaseSha256OfSpkiDer() {
        val info = keyStore.getOrCreatePublicKey()
        val expected = MessageDigest.getInstance("SHA-256")
            .digest(Base64.getDecoder().decode(info.spkiBase64))
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        assertEquals(expected, info.fingerprintHex)
        assertTrue(Regex("^[0-9a-f]{64}$").matches(info.fingerprintHex))
    }

    @Test
    fun rotationChangesKeyAndFingerprint() {
        val before = keyStore.getOrCreatePublicKey()
        val after = keyStore.rotateKeyPair()
        assertNotEquals(before.spkiBase64, after.spkiBase64)
        assertNotEquals(before.fingerprintHex, after.fingerprintHex)
    }

    @Test
    fun sha256HexMatchesKnownVectors() {
        assertEquals(RequestSigner.EMPTY_BODY_SHA256, RequestSigner.sha256Hex(ByteArray(0)))
        assertEquals(
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            RequestSigner.sha256Hex("abc".toByteArray()),
        )
    }

    @Test
    fun canonicalStringWithoutQuery() {
        assertEquals(
            "GET\n/api/v1/devices/me\n1700000000\nnonce-123\n${RequestSigner.EMPTY_BODY_SHA256}",
            RequestSigner.canonicalSigningString(
                "get", "/api/v1/devices/me", 1700000000L, "nonce-123", RequestSigner.EMPTY_BODY_SHA256,
            ),
        )
    }

    @Test
    fun canonicalStringPreservesQueryVerbatim() {
        assertEquals(
            "GET\n/api/v1/bundles?limit=20&offset=40&q=a%20b\n1\nabcdefgh\nhash",
            RequestSigner.canonicalSigningString(
                "GET", "/api/v1/bundles?limit=20&offset=40&q=a%20b", 1L, "abcdefgh", "hash",
            ),
        )
    }

    @Test
    fun signedHeadersVerifyAgainstPublicKey() {
        val headers = RequestSigner.signRequestHeaders(
            method = "GET",
            urlPathAndQuery = "/api/v1/bundles?limit=50&offset=0",
            bodySha256 = RequestSigner.EMPTY_BODY_SHA256,
            deviceId = "device-1",
            keyStore = keyStore,
            timestampSec = 1700000000L,
            nonce = "nonce-0001",
        )
        assertEquals(setOf("X-Device-Id", "X-Timestamp", "X-Nonce", "X-Signature"), headers.keys)
        assertEquals("device-1", headers["X-Device-Id"])
        assertEquals("1700000000", headers["X-Timestamp"])
        assertEquals("nonce-0001", headers["X-Nonce"])

        val canonical = "GET\n/api/v1/bundles?limit=50&offset=0\n1700000000\nnonce-0001\n" +
            RequestSigner.EMPTY_BODY_SHA256
        assertTrue(keyStore.verify(canonical, headers.getValue("X-Signature")))
    }

    @Test
    fun signatureIsAsn1DerSequence() {
        val der = Base64.getDecoder().decode(keyStore.sign("payload".toByteArray()))
        assertEquals(0x30, der[0].toInt() and 0xff)
        assertEquals(der.size - 2, der[1].toInt() and 0xff)
    }

    @Test
    fun signatureIsBoundToQueryString() {
        val headers = sign("/api/v1/bundles?limit=50&offset=0", RequestSigner.EMPTY_BODY_SHA256)
        val signature = headers.getValue("X-Signature")
        assertFalse(keyStore.verify(canonical("/api/v1/bundles"), signature))
        assertFalse(keyStore.verify(canonical("/api/v1/bundles?limit=50&offset=1"), signature))
        assertTrue(keyStore.verify(canonical("/api/v1/bundles?limit=50&offset=0"), signature))
    }

    @Test
    fun unsignedPayloadMarkerAndEmptyHashAreNotInterchangeable() {
        assertEquals("UNSIGNED-PAYLOAD", RequestSigner.UNSIGNED_PAYLOAD_MARKER)
        val headers = sign("/api/v1/bundles", RequestSigner.UNSIGNED_PAYLOAD_MARKER)
        val signature = headers.getValue("X-Signature")
        assertTrue(
            keyStore.verify(canonical("/api/v1/bundles", RequestSigner.UNSIGNED_PAYLOAD_MARKER), signature),
        )
        assertFalse(
            keyStore.verify(canonical("/api/v1/bundles", RequestSigner.EMPTY_BODY_SHA256), signature),
        )
    }

    @Test
    fun defaultNonceIsValidAndUnique() {
        val nonces = (1..50).map {
            RequestSigner.signRequestHeaders(
                "GET", "/x", RequestSigner.EMPTY_BODY_SHA256, "device", keyStore,
            ).getValue("X-Nonce")
        }
        assertEquals(50, nonces.toSet().size)
        assertTrue(nonces.all { Regex("^[\\x21-\\x7e]{8,128}$").matches(it) })
    }

    @Test
    fun nonceBoundariesAreEnforced() {
        for (valid in listOf("a".repeat(8), "a".repeat(128))) {
            assertEquals(valid, sign("/x", "hash", valid)["X-Nonce"])
        }
        for (invalid in listOf("a".repeat(7), "a".repeat(129), "has space", "newline\nhere", "한글한글한글한글")) {
            assertThrows(IllegalArgumentException::class.java) { sign("/x", "hash", invalid) }
        }
    }

    private fun sign(path: String, bodyHash: String, nonce: String = "nonce-0001") =
        RequestSigner.signRequestHeaders("GET", path, bodyHash, "device-1", keyStore, 1700000000L, nonce)

    private fun canonical(path: String, bodyHash: String = RequestSigner.EMPTY_BODY_SHA256) =
        "GET\n$path\n1700000000\nnonce-0001\n$bodyHash"
}
