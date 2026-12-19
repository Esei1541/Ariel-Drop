package com.arieldrop.app.core.direct

import android.content.Context
import android.util.Log
import com.arieldrop.app.BuildConfig
import com.arieldrop.app.core.contracts.FcmTokenProvider
import com.arieldrop.app.core.storage.SharedPrefsDevicePreferencesStore
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

class ArielFirebaseMessagingService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        super.onNewToken(token)
        if (token.isNotBlank()) {
            FcmTokenSyncWorker.enqueue(applicationContext, token)
        }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        val data = message.data
        if (data["type"] != "DIRECT_TRANSFER") return
        val transferId = data["transferId"]?.trim()?.takeIf { it.isNotEmpty() } ?: return
        val senderName = data["senderName"]?.trim()?.takeIf { it.isNotEmpty() } ?: "다른 기기"
        val fileCount = data["fileCount"]?.toIntOrNull()?.coerceAtLeast(1) ?: 1
        val totalSize = data["totalSize"]?.toLongOrNull()?.coerceAtLeast(0L) ?: 0L
        val firstFileName = data["firstFileName"]?.trim()?.takeIf { it.isNotEmpty() }

        val prefs = SharedPrefsDevicePreferencesStore(applicationContext)
        val autoEnabled = prefs.isDirectReceiveEnabled()
        val hasValidFolder = DirectTransferSafHelper.hasValidPersistedTreePermission(
            applicationContext,
            prefs.getDirectReceiveTreeUri(),
        )

        if (autoEnabled && hasValidFolder) {
            DirectTransferReceiveWorker.enqueue(
                context = applicationContext,
                transferId = transferId,
                isAutoReceive = true,
                senderName = senderName,
            )
        } else {
            DirectTransferNotifier.showIncomingRequestNotification(
                context = applicationContext,
                transferId = transferId,
                senderName = senderName,
                fileCount = fileCount,
                totalSize = totalSize,
                firstFileName = firstFileName,
                folderAttentionNote = if (autoEnabled) {
                    "자동 저장 폴더 권한을 다시 확인하거나 직접 수신해 주세요."
                } else {
                    null
                },
            )
        }
    }
}

class FirebaseFcmTokenProvider(context: Context) : FcmTokenProvider {
    private val appContext = context.applicationContext ?: context

    override suspend fun getToken(): String? {
        if (!BuildConfig.HAS_FIREBASE_CONFIG) return null
        val hasApp = runCatching { FirebaseApp.getApps(appContext).isNotEmpty() }.getOrDefault(false)
        if (!hasApp) return null
        return try {
            suspendCancellableCoroutine { cont ->
                FirebaseMessaging.getInstance().token
                    .addOnSuccessListener { token ->
                        if (cont.isActive) cont.resume(token?.takeIf { it.isNotBlank() })
                    }
                    .addOnFailureListener { err ->
                        Log.w(TAG, "Failed to retrieve FCM token", err)
                        if (cont.isActive) cont.resume(null)
                    }
            }
        } catch (err: Throwable) {
            Log.w(TAG, "FCM token retrieval unavailable", err)
            null
        }
    }

    private companion object {
        const val TAG = "ArielFcmToken"
    }
}
