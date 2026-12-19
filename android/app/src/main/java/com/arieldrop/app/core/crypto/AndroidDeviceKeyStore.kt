package com.arieldrop.app.core.crypto

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.arieldrop.app.core.contracts.DeviceKeyStore
import com.arieldrop.app.core.model.PublicKeyInfo
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.PublicKey
import java.security.SecureRandom
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64

class AndroidDeviceKeyStore(context: Context) : DeviceKeyStore {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val lock = Any()
    private val random = SecureRandom()

    override fun getOrCreatePublicKey(): PublicKeyInfo = synchronized(lock) {
        val alias = currentAlias()
        val keyStore = loadKeyStore()
        val existing = if (keyStore.containsAlias(alias)) keyStore.getCertificate(alias)?.publicKey else null
        publicKeyInfoOf(existing ?: generateKeyPair(alias))
    }

    override fun rotateKeyPair(): PublicKeyInfo = synchronized(lock) {
        val previousAlias = currentAlias()
        val keyStore = loadKeyStore()

        var newAlias: String
        do {
            newAlias = "${DEFAULT_ALIAS}_${randomHex8()}"
        } while (newAlias == previousAlias || keyStore.containsAlias(newAlias))

        // 새 키 생성과 별칭 저장이 모두 끝난 뒤에 이전 키를 지워 중간 실패 시 기존 키 유실을 막는다.
        val publicKey = generateKeyPair(newAlias)
        if (!prefs.edit().putString(KEY_CURRENT_ALIAS, newAlias).commit()) {
            runCatching { keyStore.deleteEntry(newAlias) }
            throw IllegalStateException("기기 키 별칭을 저장하지 못했습니다")
        }
        if (previousAlias != newAlias && keyStore.containsAlias(previousAlias)) {
            runCatching { keyStore.deleteEntry(previousAlias) }
        }
        publicKeyInfoOf(publicKey)
    }

    override fun sign(data: ByteArray): String = synchronized(lock) {
        val privateKey = loadKeyStore().getKey(currentAlias(), null) as? PrivateKey
            ?: throw IllegalStateException("기기 서명 키를 찾을 수 없습니다")
        signToBase64(privateKey, data)
    }

    private fun currentAlias(): String =
        prefs.getString(KEY_CURRENT_ALIAS, null)?.takeIf { it.isNotBlank() } ?: DEFAULT_ALIAS

    private fun loadKeyStore(): KeyStore = KeyStore.getInstance(PROVIDER).apply { load(null) }

    private fun generateKeyPair(alias: String): PublicKey {
        val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, PROVIDER)
        generator.initialize(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
                .setUserAuthenticationRequired(false)
                .build(),
        )
        return generator.generateKeyPair().public
    }

    private fun randomHex8(): String {
        val bytes = ByteArray(4).also(random::nextBytes)
        return bytes.joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }

    internal companion object {
        const val PREFS_NAME = "arieldrop_keystore_meta"
        const val KEY_CURRENT_ALIAS = "current_alias"
        const val DEFAULT_ALIAS = "arieldrop_device_key"
        const val PROVIDER = "AndroidKeyStore"

        fun publicKeyInfoOf(publicKey: PublicKey): PublicKeyInfo {
            val der = publicKey.encoded ?: throw IllegalStateException("공개 키를 인코딩할 수 없습니다")
            return PublicKeyInfo(
                spkiBase64 = Base64.getEncoder().encodeToString(der),
                fingerprintHex = RequestSigner.sha256Hex(der),
            )
        }

        fun signToBase64(privateKey: PrivateKey, data: ByteArray): String {
            val signature = Signature.getInstance("SHA256withECDSA")
            signature.initSign(privateKey)
            signature.update(data)
            return Base64.getEncoder().encodeToString(signature.sign())
        }
    }
}
