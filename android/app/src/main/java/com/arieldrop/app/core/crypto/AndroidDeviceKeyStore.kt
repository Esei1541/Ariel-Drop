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
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64

class AndroidDeviceKeyStore(context: Context) : DeviceKeyStore {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val lock = Any()

    override fun getOrCreatePublicKey(): PublicKeyInfo = synchronized(lock) {
        val alias = currentAlias()
        val keyStore = loadKeyStore()
        val existing = if (keyStore.containsAlias(alias)) keyStore.getCertificate(alias)?.publicKey else null
        publicKeyInfoOf(existing ?: generateKeyPair(alias))
    }

    override fun sign(data: ByteArray): String = synchronized(lock) {
        val privateKey = loadKeyStore().getKey(currentAlias(), null) as? PrivateKey
            ?: throw IllegalStateException("기기 서명 키를 찾을 수 없습니다")
        signToBase64(privateKey, data)
    }

    /** Versions up to 1.7.0 could replace the key and store its alias here, so the stored alias still wins. */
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
