package com.arieldrop.app

import android.content.Intent
import android.os.Bundle
import android.util.Log
import android.widget.Toast
import androidx.activity.ComponentActivity
import com.arieldrop.app.core.contracts.ArielDependenciesRegistry
import com.arieldrop.app.core.createArielCoreDependencies
import com.arieldrop.app.core.direct.DirectTransferNotifier
import com.arieldrop.app.core.direct.SnsMediaSaveWorker
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.sns.SnsUrlParser
import com.arieldrop.app.ui.state.ArielViewModel

/**
 * The share sheet entry that saves the media of a link. It shows nothing but a toast and closes right away,
 * so the user stays in the app that shared.
 */
class SnsMediaSaveActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) save(intent)
        finish()
    }

    private fun save(intent: Intent) {
        if (intent.action != Intent.ACTION_SEND) return
        val url = SnsUrlParser.extractFirstSupportedUrl(intent.getCharSequenceExtra(Intent.EXTRA_TEXT))
        if (url == null) {
            toast("지원하지 않는 SNS 링크예요")
            return
        }
        val preferences = try {
            (ArielDependenciesRegistry.factory ?: ::createArielCoreDependencies)(applicationContext).preferencesStore
        } catch (e: Exception) {
            Log.e(TAG, "Failed to create app dependencies", e)
            toast("앱을 시작할 수 없습니다")
            return
        }
        val stored = preferences.getServerUrl().ifBlank { BuildConfig.DEFAULT_SERVER_URL }
        val serverUrl = ArielViewModel.normalizeServerUrl(stored, BuildConfig.DEBUG) ?: stored
        val registration = if (serverUrl.isBlank()) null else preferences.getDeviceRegistration(serverUrl)
        if (registration?.status != DeviceStatus.APPROVED) {
            toast("기기 승인 후 사용할 수 있어요")
            return
        }
        SnsMediaSaveWorker.enqueue(applicationContext, serverUrl, registration.deviceId, url)
        if (!DirectTransferNotifier.hasNotificationPermission(applicationContext)) {
            toast("저장을 시작했어요. 알림 권한이 없어 진행 상황은 보이지 않아요")
        }
    }

    private fun toast(message: String) {
        Toast.makeText(applicationContext, message, Toast.LENGTH_SHORT).show()
    }

    private companion object {
        const val TAG = "ArielDrop"
    }
}
