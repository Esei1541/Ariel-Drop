package com.arieldrop.app.core.crypto

import com.arieldrop.app.core.contracts.DeviceKeyStore
import java.security.MessageDigest
import java.util.UUID

object RequestSigner {
    const val EMPTY_BODY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    const val UNSIGNED_PAYLOAD_MARKER = "UNSIGNED-PAYLOAD"

    const val HEADER_DEVICE_ID = "X-Device-Id"
    const val HEADER_TIMESTAMP = "X-Timestamp"
    const val HEADER_NONCE = "X-Nonce"
    const val HEADER_SIGNATURE = "X-Signature"

    private val NONCE_PATTERN = Regex("^[\\x21-\\x7e]{8,128}$")
    private const val HEX_DIGITS = "0123456789abcdef"

    fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return buildString(digest.size * 2) {
            for (byte in digest) {
                val value = byte.toInt() and 0xff
                append(HEX_DIGITS[value ushr 4])
                append(HEX_DIGITS[value and 0x0f])
            }
        }
    }

    fun canonicalSigningString(
        method: String,
        urlPathAndQuery: String,
        timestampSec: Long,
        nonce: String,
        bodySha256: String,
    ): String = "${method.uppercase()}\n$urlPathAndQuery\n$timestampSec\n$nonce\n$bodySha256"

    fun signRequestHeaders(
        method: String,
        urlPathAndQuery: String,
        bodySha256: String,
        deviceId: String,
        keyStore: DeviceKeyStore,
        timestampSec: Long = System.currentTimeMillis() / 1000L,
        nonce: String = UUID.randomUUID().toString(),
    ): Map<String, String> {
        require(deviceId.isNotEmpty()) { "deviceId must not be empty" }
        require(timestampSec >= 0L) { "timestampSec must not be negative" }
        require(NONCE_PATTERN.matches(nonce)) { "nonce must be 8 to 128 visible ASCII characters" }

        val canonical = canonicalSigningString(method, urlPathAndQuery, timestampSec, nonce, bodySha256)
        return linkedMapOf(
            HEADER_DEVICE_ID to deviceId,
            HEADER_TIMESTAMP to timestampSec.toString(),
            HEADER_NONCE to nonce,
            HEADER_SIGNATURE to keyStore.sign(canonical.toByteArray(Charsets.UTF_8)),
        )
    }
}
