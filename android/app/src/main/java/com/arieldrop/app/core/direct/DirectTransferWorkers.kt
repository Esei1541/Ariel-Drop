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
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.arieldrop.app.core.contracts.ArielDependenciesRegistry
import com.arieldrop.app.core.contracts.DirectTransferWorkScheduler
import com.arieldrop.app.core.createArielCoreDependencies
import com.arieldrop.app.core.model.DeviceStatus

private const val WORK_TAG = "DirectTransferWorker"

class DirectTransferReceiveWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun getForegroundInfo(): ForegroundInfo {
        val transferId = inputData.getString(KEY_TRANSFER_ID).orEmpty()
        return DirectTransferNotifier.buildForegroundInfo(
            context = applicationContext,
            transferId = transferId,
            title = "직접 전송 수신 중",
            content = "파일을 내려받고 무결성을 확인하고 있어요",
        )
    }

    override suspend fun doWork(): Result {
        val transferId = inputData.getString(KEY_TRANSFER_ID)?.takeIf { it.isNotBlank() }
            ?: return Result.failure()
        val isAutoReceive = inputData.getBoolean(KEY_AUTO_RECEIVE, false)
        val fallbackSenderName = inputData.getString(KEY_SENDER_NAME)?.takeIf { it.isNotBlank() } ?: "다른 기기"

        runCatching { setForeground(getForegroundInfo()) }
            .onFailure { Log.w(WORK_TAG, "Foreground promotion skipped; continuing in background", it) }

        val deps = runCatching {
            (ArielDependenciesRegistry.factory ?: ::createArielCoreDependencies)(applicationContext)
        }.getOrElse {
            return Result.failure()
        }

        val serverUrl = deps.preferencesStore.getServerUrl()
        val registration = deps.preferencesStore.getDeviceRegistration(serverUrl)
        if (serverUrl.isBlank() || registration == null || registration.status != DeviceStatus.APPROVED) {
            return Result.failure()
        }

        val executor = DirectTransferReceiveExecutor(
            backendClient = deps.backendClient,
            preferencesStore = deps.preferencesStore,
            cacheRootDir = applicationContext.cacheDir,
            resolveFileSaver = { auto ->
                val treeUriStr = deps.preferencesStore.getDirectReceiveTreeUri()
                val folderLabel = deps.preferencesStore.getDirectReceiveFolderLabel() ?: "지정 폴더"
                if (DirectTransferSafHelper.hasValidPersistedTreePermission(applicationContext, treeUriStr)) {
                    SafFolderDirectFileSaver(applicationContext, Uri.parse(treeUriStr!!), folderLabel)
                } else if (!auto) {
                    val hasLegacyWrite = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ||
                        ContextCompat.checkSelfPermission(
                            applicationContext,
                            Manifest.permission.WRITE_EXTERNAL_STORAGE,
                        ) == PackageManager.PERMISSION_GRANTED
                    if (hasLegacyWrite) {
                        MediaStoreDirectFileSaver(deps.downloadDestination)
                    } else {
                        null
                    }
                } else {
                    null
                }
            },
        )

        return when (
            val result = executor.execute(
                serverUrl = serverUrl,
                deviceId = registration.deviceId,
                transferId = transferId,
                isAutoReceive = isAutoReceive,
                fallbackSenderName = fallbackSenderName,
            )
        ) {
            is DirectTransferReceiveResult.Completed -> {
                DirectTransferNotifier.showCompletedNotification(
                    context = applicationContext,
                    transferId = transferId,
                    senderName = result.senderName,
                    fileCount = result.fileCount,
                    firstFile = result.firstFile,
                    folderTreeUri = result.folderTreeUri,
                )
                Result.success()
            }
            is DirectTransferReceiveResult.AlreadyFinished -> {
                DirectTransferNotifier.cancelNotification(applicationContext, transferId)
                Result.success()
            }
            is DirectTransferReceiveResult.FolderPermissionRequired -> {
                DirectTransferNotifier.showIncomingRequestNotification(
                    context = applicationContext,
                    transferId = result.transferId,
                    senderName = result.senderName,
                    fileCount = result.fileCount,
                    totalSize = result.totalSize,
                    folderAttentionNote = "자동 저장 폴더 권한을 다시 확인하거나 직접 수신해 주세요.",
                )
                Result.success()
            }
            is DirectTransferReceiveResult.RetryableFailure -> {
                if (runAttemptCount < MAX_RETRIES) {
                    Result.retry()
                } else {
                    DirectTransferNotifier.showFailureNotification(
                        context = applicationContext,
                        transferId = transferId,
                        message = result.reason,
                    )
                    Result.failure()
                }
            }
            is DirectTransferReceiveResult.PermanentFailure -> {
                DirectTransferNotifier.cancelNotification(applicationContext, transferId)
                Result.failure()
            }
        }
    }

    companion object {
        const val KEY_TRANSFER_ID = "transfer_id"
        const val KEY_AUTO_RECEIVE = "auto_receive"
        const val KEY_SENDER_NAME = "sender_name"
        private const val MAX_RETRIES = 3

        fun enqueue(
            context: Context,
            transferId: String,
            isAutoReceive: Boolean,
            senderName: String? = null,
        ) {
            val request = OneTimeWorkRequestBuilder<DirectTransferReceiveWorker>()
                .setInputData(
                    workDataOf(
                        KEY_TRANSFER_ID to transferId,
                        KEY_AUTO_RECEIVE to isAutoReceive,
                        KEY_SENDER_NAME to senderName,
                    ),
                )
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build(),
                )
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .build()

            WorkManager.getInstance(context.applicationContext).enqueueUniqueWork(
                "direct-receive-$transferId",
                ExistingWorkPolicy.KEEP,
                request,
            )
        }
    }
}

class DirectTransferRejectWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val transferId = inputData.getString(KEY_TRANSFER_ID)?.takeIf { it.isNotBlank() }
            ?: return Result.failure()
        val deps = runCatching {
            (ArielDependenciesRegistry.factory ?: ::createArielCoreDependencies)(applicationContext)
        }.getOrElse {
            return Result.failure()
        }
        val serverUrl = deps.preferencesStore.getServerUrl()
        val registration = deps.preferencesStore.getDeviceRegistration(serverUrl)
        if (serverUrl.isBlank() || registration == null || registration.status != DeviceStatus.APPROVED) {
            return Result.failure()
        }
        return try {
            deps.backendClient.rejectDirectTransfer(serverUrl, registration.deviceId, transferId)
            deps.preferencesStore.clearPendingAck(transferId)
            DirectTransferNotifier.cancelNotification(applicationContext, transferId)
            Result.success()
        } catch (e: Exception) {
            if (runAttemptCount < 2) Result.retry() else Result.failure()
        }
    }

    companion object {
        const val KEY_TRANSFER_ID = "transfer_id"

        fun enqueue(context: Context, transferId: String) {
            val request = OneTimeWorkRequestBuilder<DirectTransferRejectWorker>()
                .setInputData(workDataOf(KEY_TRANSFER_ID to transferId))
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build(),
                )
                .build()
            WorkManager.getInstance(context.applicationContext).enqueueUniqueWork(
                "direct-reject-$transferId",
                ExistingWorkPolicy.KEEP,
                request,
            )
        }
    }
}

class FcmTokenSyncWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val token = inputData.getString(KEY_FCM_TOKEN)?.takeIf { it.isNotBlank() } ?: return Result.success()
        val deps = runCatching {
            (ArielDependenciesRegistry.factory ?: ::createArielCoreDependencies)(applicationContext)
        }.getOrElse {
            return Result.failure()
        }
        val serverUrl = deps.preferencesStore.getServerUrl()
        val registration = deps.preferencesStore.getDeviceRegistration(serverUrl)
        if (serverUrl.isBlank() || registration == null || registration.status != DeviceStatus.APPROVED) {
            return Result.success()
        }
        return try {
            val localEnabled = deps.preferencesStore.isDirectReceiveEnabled()
            deps.backendClient.updateDevicePreferences(
                serverUrl = serverUrl,
                deviceId = registration.deviceId,
                directReceiveEnabled = localEnabled,
                fcmToken = token,
                includeFcmToken = true,
            )
            deps.preferencesStore.setLastSyncedFcmToken(serverUrl, token)
            deps.preferencesStore.setLastSyncedDirectReceiveEnabled(serverUrl, localEnabled)
            Result.success()
        } catch (e: Exception) {
            if (runAttemptCount < 3) Result.retry() else Result.failure()
        }
    }

    companion object {
        const val KEY_FCM_TOKEN = "fcm_token"

        fun enqueue(context: Context, token: String) {
            val request = OneTimeWorkRequestBuilder<FcmTokenSyncWorker>()
                .setInputData(workDataOf(KEY_FCM_TOKEN to token))
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build(),
                )
                .build()
            WorkManager.getInstance(context.applicationContext).enqueueUniqueWork(
                "fcm-token-sync",
                ExistingWorkPolicy.REPLACE,
                request,
            )
        }
    }
}

class AndroidDirectTransferWorkScheduler(context: Context) : DirectTransferWorkScheduler {
    private val appContext = context.applicationContext ?: context

    override fun enqueueAutoReceive(transferId: String) {
        DirectTransferReceiveWorker.enqueue(
            context = appContext,
            transferId = transferId,
            isAutoReceive = true,
        )
    }

    override fun hasValidDirectReceiveFolder(treeUri: String?): Boolean =
        DirectTransferSafHelper.hasValidPersistedTreePermission(appContext, treeUri)

    override fun cancelIncomingNotification(transferId: String) {
        DirectTransferNotifier.cancelNotification(appContext, transferId)
    }
}
