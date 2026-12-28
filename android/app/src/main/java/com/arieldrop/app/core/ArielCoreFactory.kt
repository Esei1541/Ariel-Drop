package com.arieldrop.app.core

import android.content.Context
import com.arieldrop.app.core.contracts.ArielAppDependencies
import com.arieldrop.app.core.contracts.VideoHttpClientFactory
import com.arieldrop.app.core.crypto.AndroidDeviceKeyStore
import com.arieldrop.app.core.dialogue.ArielDialogueEngine
import com.arieldrop.app.core.dialogue.AssetDialogueRepository
import com.arieldrop.app.core.direct.AndroidDirectTransferWorkScheduler
import com.arieldrop.app.core.direct.DirectShareShortcutManager
import com.arieldrop.app.core.direct.FirebaseFcmTokenProvider
import com.arieldrop.app.core.network.OkHttpArielBackendClient
import com.arieldrop.app.core.storage.ContentResolverUploadSourceReader
import com.arieldrop.app.core.storage.MediaStoreDownloadDestination
import com.arieldrop.app.core.storage.SharedPrefsDevicePreferencesStore
import com.arieldrop.app.core.update.AndroidAppUpdateInstaller

fun createArielCoreDependencies(context: Context): ArielAppDependencies {
    val appContext = context.applicationContext
    val keyStore = AndroidDeviceKeyStore(appContext)
    val backendClient = OkHttpArielBackendClient(keyStore)
    return ArielAppDependencies(
        keyStore = keyStore,
        preferencesStore = SharedPrefsDevicePreferencesStore(appContext),
        backendClient = backendClient,
        dialogueEngine = ArielDialogueEngine(AssetDialogueRepository(appContext).load()),
        uploadSourceReader = ContentResolverUploadSourceReader(appContext),
        downloadDestination = MediaStoreDownloadDestination(appContext),
        appUpdateInstaller = AndroidAppUpdateInstaller(appContext),
        fcmTokenProvider = FirebaseFcmTokenProvider(appContext),
        directTransferScheduler = AndroidDirectTransferWorkScheduler(appContext),
        videoHttpClientFactory = VideoHttpClientFactory(backendClient::createVideoHttpClient),
        directShareShortcuts = DirectShareShortcutManager(appContext),
    )
}
