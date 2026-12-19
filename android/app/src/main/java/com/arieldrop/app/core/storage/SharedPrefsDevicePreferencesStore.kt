package com.arieldrop.app.core.storage

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import com.arieldrop.app.BuildConfig
import com.arieldrop.app.core.contracts.DevicePreferencesStore
import com.arieldrop.app.core.crypto.RequestSigner
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.PendingAppUpdateInstall
import com.arieldrop.app.core.model.StoredDeviceRegistration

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

    override fun clearAllDeviceRegistrations() {
        val editor = prefs.edit()
        for (key in prefs.all.keys) {
            if (key != KEY_SERVER_URL && key != KEY_DEVICE_NAME) {
                editor.remove(key)
            }
        }
        editor.apply()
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

    private fun keyPrefix(serverUrl: String): String =
        RequestSigner.sha256Hex(normalizeServerUrl(serverUrl).toByteArray(Charsets.UTF_8)) + "."

    private fun normalizeServerUrl(url: String): String = url.trim().trimEnd('/').trim()

    private companion object {
        const val PREFS_NAME = "arieldrop_device_prefs"
        const val KEY_SERVER_URL = "server_url"
        const val KEY_DEVICE_NAME = "device_name"
        const val FIELD_DEVICE_ID = "deviceId"
        const val FIELD_DEVICE_NAME = "deviceName"
        const val FIELD_FINGERPRINT = "fingerprint"
        const val FIELD_STATUS = "status"
        const val KEY_PENDING_UPDATE_CODE = "pending_update_version_code"
        const val KEY_PENDING_UPDATE_NAME = "pending_update_version_name"
        const val KEY_PENDING_UPDATE_SHA = "pending_update_sha256"
    }
}
