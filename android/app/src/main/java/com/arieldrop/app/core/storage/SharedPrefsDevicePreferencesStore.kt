package com.arieldrop.app.core.storage

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import com.arieldrop.app.BuildConfig
import com.arieldrop.app.core.contracts.DevicePreferencesStore
import com.arieldrop.app.core.crypto.RequestSigner
import com.arieldrop.app.core.model.SavedLocation
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.PendingAppUpdateInstall
import com.arieldrop.app.core.model.StoredDeviceRegistration
import com.arieldrop.app.core.model.VerifiedFileHash
import com.arieldrop.app.core.video.StreamQualityPreference
import com.arieldrop.app.core.video.VideoNetworkType
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json

class SharedPrefsDevicePreferencesStore(context: Context) : DevicePreferencesStore {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    override fun getServerUrl(): String =
        prefs.getString(KEY_SERVER_URL, null)
            ?.let(::normalizeServerUrl)
            ?.takeIf { it.isNotEmpty() }
            ?: normalizeServerUrl(BuildConfig.DEFAULT_SERVER_URL)

    override fun setServerUrl(url: String) {
        val normalized = normalizeServerUrl(url)
        prefs.edit().apply {
            if (normalized.isEmpty()) remove(KEY_SERVER_URL) else putString(KEY_SERVER_URL, normalized)
        }.apply()
    }

    override fun getDeviceName(): String =
        prefs.getString(KEY_DEVICE_NAME, null)?.trim()?.takeIf { it.isNotEmpty() }?.take(100)
            ?: Build.MODEL?.trim()?.takeIf { it.isNotEmpty() }?.take(100)
            ?: "Android"

    override fun setDeviceName(name: String) {
        val normalized = name.trim().take(100)
        prefs.edit().apply {
            if (normalized.isEmpty()) remove(KEY_DEVICE_NAME) else putString(KEY_DEVICE_NAME, normalized)
        }.apply()
    }

    override fun getDeviceRegistration(serverUrl: String): StoredDeviceRegistration? {
        if (normalizeServerUrl(serverUrl).isEmpty()) return null
        val prefix = keyPrefix(serverUrl)
        val deviceId = prefs.getString(prefix + FIELD_DEVICE_ID, null) ?: return null
        val deviceName = prefs.getString(prefix + FIELD_DEVICE_NAME, null) ?: return null
        val fingerprint = prefs.getString(prefix + FIELD_FINGERPRINT, null) ?: return null
        val statusName = prefs.getString(prefix + FIELD_STATUS, null) ?: return null
        val status = DeviceStatus.entries.firstOrNull { it.name == statusName } ?: return null
        return StoredDeviceRegistration(deviceId, deviceName, fingerprint, status)
    }

    override fun saveDeviceRegistration(serverUrl: String, registration: StoredDeviceRegistration) {
        if (normalizeServerUrl(serverUrl).isEmpty()) return
        val prefix = keyPrefix(serverUrl)
        prefs.edit()
            .putString(prefix + FIELD_DEVICE_ID, registration.deviceId)
            .putString(prefix + FIELD_DEVICE_NAME, registration.deviceName)
            .putString(prefix + FIELD_FINGERPRINT, registration.fingerprint)
            .putString(prefix + FIELD_STATUS, registration.status.name)
            .apply()
    }

    override fun clearDeviceRegistration(serverUrl: String) {
        val prefix = keyPrefix(serverUrl)
        prefs.edit()
            .remove(prefix + FIELD_DEVICE_ID)
            .remove(prefix + FIELD_DEVICE_NAME)
            .remove(prefix + FIELD_FINGERPRINT)
            .remove(prefix + FIELD_STATUS)
            .apply()
    }

    override fun getPendingAppUpdateInstall(): PendingAppUpdateInstall? {
        val versionCode = prefs.getInt(KEY_PENDING_UPDATE_CODE, -1)
        val versionName = prefs.getString(KEY_PENDING_UPDATE_NAME, null)
        val sha256 = prefs.getString(KEY_PENDING_UPDATE_SHA, null)
        if (versionCode <= 0 || versionName.isNullOrBlank() || sha256.isNullOrBlank()) return null
        return PendingAppUpdateInstall(versionCode, versionName, sha256)
    }

    override fun savePendingAppUpdateInstall(pending: PendingAppUpdateInstall) {
        prefs.edit()
            .putInt(KEY_PENDING_UPDATE_CODE, pending.versionCode)
            .putString(KEY_PENDING_UPDATE_NAME, pending.versionName)
            .putString(KEY_PENDING_UPDATE_SHA, pending.sha256)
            .apply()
    }

    override fun clearPendingAppUpdateInstall() {
        prefs.edit()
            .remove(KEY_PENDING_UPDATE_CODE)
            .remove(KEY_PENDING_UPDATE_NAME)
            .remove(KEY_PENDING_UPDATE_SHA)
            .apply()
    }

    override fun isDirectReceiveEnabled(): Boolean =
        prefs.getBoolean(KEY_DIRECT_RECEIVE_ENABLED, false)

    override fun setDirectReceiveEnabled(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_DIRECT_RECEIVE_ENABLED, enabled).apply()
    }

    override fun getDirectReceiveTreeUri(): String? =
        prefs.getString(KEY_DIRECT_RECEIVE_TREE_URI, null)?.takeIf { it.isNotBlank() }

    override fun getDirectReceiveFolderLabel(): String? =
        prefs.getString(KEY_DIRECT_RECEIVE_FOLDER_LABEL, null)?.takeIf { it.isNotBlank() }

    override fun setDirectReceiveFolder(treeUri: String?, label: String?) {
        prefs.edit().apply {
            if (treeUri.isNullOrBlank()) {
                remove(KEY_DIRECT_RECEIVE_TREE_URI)
                remove(KEY_DIRECT_RECEIVE_FOLDER_LABEL)
            } else {
                putString(KEY_DIRECT_RECEIVE_TREE_URI, treeUri)
                if (label.isNullOrBlank()) {
                    remove(KEY_DIRECT_RECEIVE_FOLDER_LABEL)
                } else {
                    putString(KEY_DIRECT_RECEIVE_FOLDER_LABEL, label.trim())
                }
            }
        }.apply()
    }

    override fun getLastSyncedFcmToken(serverUrl: String): String? {
        if (normalizeServerUrl(serverUrl).isEmpty()) return null
        return prefs.getString(keyPrefix(serverUrl) + FIELD_SYNCED_FCM_TOKEN, null)?.takeIf { it.isNotBlank() }
    }

    override fun setLastSyncedFcmToken(serverUrl: String, token: String?) {
        if (normalizeServerUrl(serverUrl).isEmpty()) return
        val key = keyPrefix(serverUrl) + FIELD_SYNCED_FCM_TOKEN
        prefs.edit().apply {
            if (token.isNullOrBlank()) remove(key) else putString(key, token)
        }.apply()
    }

    override fun getLastSyncedDirectReceiveEnabled(serverUrl: String): Boolean? {
        if (normalizeServerUrl(serverUrl).isEmpty()) return null
        val key = keyPrefix(serverUrl) + FIELD_SYNCED_DIRECT_RECEIVE
        if (!prefs.contains(key)) return null
        return prefs.getBoolean(key, false)
    }

    override fun setLastSyncedDirectReceiveEnabled(serverUrl: String, enabled: Boolean?) {
        if (normalizeServerUrl(serverUrl).isEmpty()) return
        val key = keyPrefix(serverUrl) + FIELD_SYNCED_DIRECT_RECEIVE
        prefs.edit().apply {
            if (enabled == null) remove(key) else putBoolean(key, enabled)
        }.apply()
    }

    override fun getPendingAckVerifiedFiles(transferId: String): List<VerifiedFileHash>? {
        val raw = prefs.getString(PENDING_ACK_PREFIX + transferId, null)?.takeIf { it.isNotBlank() } ?: return null
        return runCatching {
            prefsJson.decodeFromString(ListSerializer(VerifiedFileHash.serializer()), raw)
        }.getOrNull()?.takeIf { it.isNotEmpty() }
    }

    override fun savePendingAckVerifiedFiles(transferId: String, files: List<VerifiedFileHash>) {
        val raw = prefsJson.encodeToString(ListSerializer(VerifiedFileHash.serializer()), files)
        prefs.edit().putString(PENDING_ACK_PREFIX + transferId, raw).apply()
    }

    override fun getPendingAckSenderName(transferId: String): String? =
        prefs.getString(PENDING_ACK_SENDER_PREFIX + transferId, null)?.takeIf { it.isNotBlank() }

    override fun savePendingAckSenderName(transferId: String, senderName: String) {
        if (senderName.isBlank()) return
        prefs.edit().putString(PENDING_ACK_SENDER_PREFIX + transferId, senderName).apply()
    }

    override fun getPendingAckSavedLocation(transferId: String): SavedLocation? {
        val raw = prefs.getString(PENDING_ACK_LOCATION_PREFIX + transferId, null) ?: return null
        return runCatching { prefsJson.decodeFromString(SavedLocation.serializer(), raw) }.getOrNull()
    }

    override fun savePendingAckSavedLocation(transferId: String, location: SavedLocation) {
        val raw = prefsJson.encodeToString(SavedLocation.serializer(), location)
        prefs.edit().putString(PENDING_ACK_LOCATION_PREFIX + transferId, raw).apply()
    }

    override fun clearPendingAck(transferId: String) {
        prefs.edit()
            .remove(PENDING_ACK_PREFIX + transferId)
            .remove(PENDING_ACK_SENDER_PREFIX + transferId)
            .remove(PENDING_ACK_LOCATION_PREFIX + transferId)
            .apply()
    }

    override fun getSelectedStorageId(serverUrl: String): String? {
        if (normalizeServerUrl(serverUrl).isEmpty()) return null
        return prefs.getString(keyPrefix(serverUrl) + FIELD_SELECTED_STORAGE, null)?.takeIf { it.isNotBlank() }
    }

    override fun setSelectedStorageId(serverUrl: String, storageId: String) {
        if (normalizeServerUrl(serverUrl).isEmpty()) return
        prefs.edit().putString(keyPrefix(serverUrl) + FIELD_SELECTED_STORAGE, storageId).apply()
    }

    override fun getStreamQuality(network: VideoNetworkType): StreamQualityPreference =
        StreamQualityPreference.fromId(prefs.getString(streamQualityKey(network), null)) ?: network.defaultQuality

    override fun setStreamQuality(network: VideoNetworkType, quality: StreamQualityPreference) {
        prefs.edit().putString(streamQualityKey(network), quality.id).apply()
    }

    private fun streamQualityKey(network: VideoNetworkType): String = when (network) {
        VideoNetworkType.WIFI -> KEY_STREAM_QUALITY_WIFI
        VideoNetworkType.CELLULAR -> KEY_STREAM_QUALITY_CELLULAR
    }

    private fun keyPrefix(serverUrl: String): String =
        RequestSigner.sha256Hex(normalizeServerUrl(serverUrl).toByteArray(Charsets.UTF_8)) + "."

    private fun normalizeServerUrl(url: String): String = url.trim().trimEnd('/').trim()

    private companion object {
        val prefsJson = Json { ignoreUnknownKeys = true }
        const val PREFS_NAME = "arieldrop_device_prefs"
        const val KEY_SERVER_URL = "server_url"
        const val KEY_DEVICE_NAME = "device_name"
        const val KEY_DIRECT_RECEIVE_ENABLED = "direct_receive_enabled"
        const val KEY_DIRECT_RECEIVE_TREE_URI = "direct_receive_tree_uri"
        const val KEY_DIRECT_RECEIVE_FOLDER_LABEL = "direct_receive_folder_label"
        const val KEY_STREAM_QUALITY_WIFI = "stream_quality_wifi"
        const val KEY_STREAM_QUALITY_CELLULAR = "stream_quality_cellular"
        const val FIELD_DEVICE_ID = "deviceId"
        const val FIELD_DEVICE_NAME = "deviceName"
        const val FIELD_FINGERPRINT = "fingerprint"
        const val FIELD_STATUS = "status"
        const val FIELD_SYNCED_FCM_TOKEN = "syncedFcmToken"
        const val FIELD_SYNCED_DIRECT_RECEIVE = "syncedDirectReceive"
        const val FIELD_SELECTED_STORAGE = "selectedStorage"
        const val PENDING_ACK_PREFIX = "direct_pending_ack."
        const val PENDING_ACK_SENDER_PREFIX = "direct_pending_ack_sender."
        const val PENDING_ACK_LOCATION_PREFIX = "pending_ack_location_"
        const val KEY_PENDING_UPDATE_CODE = "pending_update_version_code"
        const val KEY_PENDING_UPDATE_NAME = "pending_update_version_name"
        const val KEY_PENDING_UPDATE_SHA = "pending_update_sha256"
    }
}
