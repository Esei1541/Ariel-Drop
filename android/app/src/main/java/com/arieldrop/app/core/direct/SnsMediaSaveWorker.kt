package com.arieldrop.app.core.direct

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequest
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.arieldrop.app.core.contracts.ArielDependenciesRegistry
import com.arieldrop.app.core.contracts.DownloadDestination
import com.arieldrop.app.core.contracts.DevicePreferencesStore
import com.arieldrop.app.core.createArielCoreDependencies
import com.arieldrop.app.core.crypto.RequestSigner
import com.arieldrop.app.core.model.DeviceStatus

private const val WORK_TAG = "SnsMediaSaveWorker"

/** Saves the media of a shared link without opening the app. */
class SnsMediaSaveWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    private val url: String get() = inputData.getString(KEY_URL).orEmpty()

    override suspend fun getForegroundInfo(): ForegroundInfo = SnsSaveNotifier.foregroundInfo(
        url,
        SnsSaveNotifier.progress(applicationContext, SnsSaveNotifier.LOADING_TEXT),
    )

    override suspend fun doWork(): Result {
        val url = url.takeIf { it.isNotBlank() } ?: return Result.failure()
        val deviceId = inputData.getString(KEY_DEVICE_ID)?.takeIf { it.isNotBlank() } ?: return Result.failure()
        val sharedServerUrl = inputData.getString(KEY_SERVER_URL)?.takeIf { it.isNotBlank() } ?: return Result.failure()
        val deps = runCatching {
            (ArielDependenciesRegistry.factory ?: ::createArielCoreDependencies)(applicationContext)
        }.getOrElse {
            return Result.failure()
        }
        val serverUrl = currentServerUrl(deps.preferencesStore, deviceId) ?: sharedServerUrl
        val registration = deps.preferencesStore.getDeviceRegistration(serverUrl)
        if (registration?.deviceId != deviceId || registration.status != DeviceStatus.APPROVED) {
            SnsSaveNotifier.showFailed(applicationContext, url, "기기 승인 후 사용할 수 있어요", openSettings = false)
            return Result.failure()
        }
        val saver = fileSaver(deps.preferencesStore, deps.downloadDestination)
        if (saver == null) {
            SnsSaveNotifier.showFailed(
                applicationContext,
                url,
                "저장 권한이 없어요. 설정에서 저장 폴더를 지정해 주세요",
                openSettings = true,
            )
            return Result.failure()
        }

        var isForeground = runCatching { setForeground(getForegroundInfo()) }
            .onFailure { Log.w(WORK_TAG, "Foreground promotion skipped; continuing in background", it) }
            .isSuccess
        if (!isForeground) publish(url, SnsSaveNotifier.progress(applicationContext, SnsSaveNotifier.LOADING_TEXT))

        val result = try {
            SnsMediaSaveExecutor(deps.backendClient, applicationContext.cacheDir, saver)
                .execute(serverUrl, deviceId, url) { service, number, total ->
                    val notification = SnsSaveNotifier.progress(
                        applicationContext,
                        "$service 미디어 ${total}개 중 ${number}개 저장 중...",
                        number,
                        total,
                    )
                    if (isForeground) {
                        isForeground = runCatching {
                            setForeground(SnsSaveNotifier.foregroundInfo(url, notification))
                        }.isSuccess
                    }
                    if (!isForeground) publish(url, notification)
                }
        } finally {
            SnsSaveNotifier.cancel(applicationContext, SnsSaveNotifier.progressIdFor(url))
        }

        return when (result) {
            is SnsSaveResult.Saved -> {
                SnsSaveNotifier.showCompleted(applicationContext, url, result)
                Result.success()
            }
            is SnsSaveResult.Failed -> if (result.retryable && runAttemptCount < MAX_RETRIES) {
                Result.retry()
            } else {
                SnsSaveNotifier.showFailed(applicationContext, url, result.message, result.needsSettings)
                Result.failure()
            }
        }
    }

    private fun publish(url: String, notification: android.app.Notification) {
        SnsSaveNotifier.notify(applicationContext, SnsSaveNotifier.progressIdFor(url), notification)
    }

    /** The port of the server may have changed since the link was shared. */
    private fun currentServerUrl(preferences: DevicePreferencesStore, deviceId: String): String? =
        preferences.getServerUrl().takeIf {
            it.isNotBlank() && preferences.getDeviceRegistration(it)?.deviceId == deviceId
        }

    /** The folder of the direct transfers, else `Download/ArielDrop`. Null without the right to write there. */
    private fun fileSaver(preferences: DevicePreferencesStore, destination: DownloadDestination): DirectFileSaver? {
        val treeUri = preferences.getDirectReceiveTreeUri()
        if (DirectTransferSafHelper.hasValidPersistedTreePermission(applicationContext, treeUri)) {
            return SafFolderDirectFileSaver(
                applicationContext,
                Uri.parse(treeUri!!),
                preferences.getDirectReceiveFolderLabel() ?: "지정 폴더",
            )
        }
        val canWrite = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ||
            ContextCompat.checkSelfPermission(applicationContext, Manifest.permission.WRITE_EXTERNAL_STORAGE) ==
            PackageManager.PERMISSION_GRANTED
        return if (canWrite) MediaStoreDirectFileSaver(destination) else null
    }

    companion object {
        const val KEY_SERVER_URL = "server_url"
        const val KEY_DEVICE_ID = "device_id"
        const val KEY_URL = "url"
        private const val MAX_RETRIES = 3

        fun request(serverUrl: String, deviceId: String, url: String): OneTimeWorkRequest =
            OneTimeWorkRequestBuilder<SnsMediaSaveWorker>()
                .setInputData(
                    workDataOf(KEY_SERVER_URL to serverUrl, KEY_DEVICE_ID to deviceId, KEY_URL to url),
                )
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build(),
                )
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .build()

        /** A link that is being saved already is not started again. */
        fun uniqueName(url: String): String = "sns-save-${RequestSigner.sha256Hex(url.toByteArray())}"

        fun enqueue(context: Context, serverUrl: String, deviceId: String, url: String) {
            WorkManager.getInstance(context.applicationContext).enqueueUniqueWork(
                uniqueName(url),
                ExistingWorkPolicy.KEEP,
                request(serverUrl, deviceId, url),
            )
        }
    }
}
