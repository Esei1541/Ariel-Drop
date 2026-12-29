package com.arieldrop.app

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContract
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewModelScope
import com.arieldrop.app.core.contracts.ArielAppDependencies
import com.arieldrop.app.core.createArielCoreDependencies
import com.arieldrop.app.core.contracts.ArielDependenciesRegistry
import com.arieldrop.app.core.direct.DirectShareShortcutManager
import com.arieldrop.app.core.direct.DirectTransferNotifier
import com.arieldrop.app.core.direct.DirectTransferSafHelper
import com.arieldrop.app.core.direct.MediaStoreDirectFileSaver
import com.arieldrop.app.core.direct.SafFolderDirectFileSaver
import com.arieldrop.app.core.direct.SnsSaveNotifier
import com.arieldrop.app.core.document.DocumentFiles
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.core.sns.SnsUrlParser
import com.arieldrop.app.core.storage.SafDownloadDestination
import com.arieldrop.app.core.update.AndroidAppUpdateInstaller
import com.arieldrop.app.ui.components.ArielBackground
import com.arieldrop.app.ui.screens.ArielAppRoot
import com.arieldrop.app.ui.state.ArielEffect
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielViewModel
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

class MainActivity : ComponentActivity() {
    private var viewModel: ArielViewModel? = null

    private val openDocuments =
        registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
            val vm = viewModel ?: return@registerForActivityResult
            resolveDrafts(vm, uris) { vm.onIntent(ArielIntent.FilesPicked(it)) }
        }

    private val pickVisualMedia =
        registerForActivityResult(GetMultipleMediaContentContract()) { uris ->
            val vm = viewModel ?: return@registerForActivityResult
            resolveDrafts(vm, uris) { vm.onIntent(ArielIntent.FilesPicked(it)) }
        }

    private val openDirectDocuments =
        registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
            val vm = viewModel ?: return@registerForActivityResult
            resolveDrafts(vm, uris) { vm.onIntent(ArielIntent.DirectFilesPicked(it)) }
        }

    private val pickDirectVisualMedia =
        registerForActivityResult(GetMultipleMediaContentContract()) { uris ->
            val vm = viewModel ?: return@registerForActivityResult
            resolveDrafts(vm, uris) { vm.onIntent(ArielIntent.DirectFilesPicked(it)) }
        }

    private val directReceiveFolderPicker =
        registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
            val vm = viewModel ?: return@registerForActivityResult
            if (uri == null) {
                vm.onIntent(ArielIntent.DirectReceiveFolderPicked(null, null))
                return@registerForActivityResult
            }
            val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            runCatching { contentResolver.takePersistableUriPermission(uri, flags) }
                .onFailure { Log.w(TAG, "Could not persist SAF tree URI permission", it) }
            val label = DirectTransferSafHelper.resolveFolderLabel(applicationContext, uri)
            vm.onIntent(ArielIntent.DirectReceiveFolderPicked(uri.toString(), label))
        }

    private val notificationPermission =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            viewModel?.onIntent(ArielIntent.NotificationPermissionResult(granted))
        }

    private val storagePermission =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            viewModel?.onIntent(ArielIntent.LegacyStoragePermissionResult(granted))
        }

    private val safCreateDocument =
        registerForActivityResult(ActivityResultContracts.CreateDocument("*/*")) { uri ->
            viewModel?.onIntent(ArielIntent.SafCreateDocumentResult(uri?.toString()))
        }

    private val safOpenTree =
        registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
            viewModel?.onIntent(ArielIntent.SafOpenTreeResult(uri?.toString()))
        }

    private val unknownSourcesSettings =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
            viewModel?.onIntent(ArielIntent.InstallPermissionResult)
        }

    private val snsLogin =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val error = result.data?.getStringExtra(SnsLoginActivity.EXTRA_ERROR)
            viewModel?.onIntent(ArielIntent.SnsLoginFinished(error))
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.light(
                scrim = android.graphics.Color.TRANSPARENT,
                darkScrim = android.graphics.Color.TRANSPARENT,
            ),
            navigationBarStyle = SystemBarStyle.light(
                scrim = android.graphics.Color.TRANSPARENT,
                darkScrim = android.graphics.Color.TRANSPARENT,
            ),
        )
        // The screens paint behind the navigation bar, so the system must not tint it again.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isNavigationBarContrastEnforced = false
        }

        val dependencies = createDependencies()
        if (dependencies == null) {
            setContent { StartupFailure() }
            return
        }

        val appContext = applicationContext
        DocumentFiles.deleteLeftovers(appContext)
        val vm = ViewModelProvider(
            this,
            ArielViewModel.factory(
                dependencies = dependencies,
                needsLegacyStoragePermission = { needsLegacyStoragePermission(appContext) },
                safDocumentDestinationFactory = { uriStr ->
                    SafDownloadDestination(appContext, Uri.parse(uriStr), isTree = false)
                },
                safTreeDestinationFactory = { uriStr ->
                    SafDownloadDestination(appContext, Uri.parse(uriStr), isTree = true)
                },
                directReceiveCacheDir = appContext.cacheDir,
                directReceiveFileSaverFactory = { isAuto, treeUriStr, folderLabel ->
                    if (DirectTransferSafHelper.hasValidPersistedTreePermission(appContext, treeUriStr)) {
                        SafFolderDirectFileSaver(appContext, Uri.parse(treeUriStr!!), folderLabel ?: "지정 폴더")
                    } else if (!isAuto) {
                        MediaStoreDirectFileSaver(dependencies.downloadDestination)
                    } else {
                        null
                    }
                },
                needsNotificationPermission = { !DirectTransferNotifier.hasNotificationPermission(appContext) },
            ),
        )[ArielViewModel::class.java]
        viewModel = vm

        setContent {
            val state by vm.state.collectAsStateWithLifecycle()
            ArielAppRoot(
                state = state,
                onIntent = vm::onIntent,
                loadThumbnail = vm::loadThumbnail,
                loadPreview = vm::loadPreviewImage,
                loadDirectThumbnail = vm::loadDirectThumbnail,
                loadDirectPreview = vm::loadDirectPreviewImage,
                loadVideoManifest = vm::loadVideoManifest,
                videoHttpClientFactory = dependencies.videoHttpClientFactory,
                documentLoader = vm.documentLoader,
                loadSnsThumbnail = vm::loadSnsThumbnail,
                loadSnsPreview = vm::loadSnsPreviewImage,
            )
        }

        val updateInstaller =
            (dependencies.appUpdateInstaller as? AndroidAppUpdateInstaller)
                ?: AndroidAppUpdateInstaller(appContext)

        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                vm.effects.collect { effect ->
                    when (effect) {
                        ArielEffect.OpenFilePicker -> openDocuments.launch(arrayOf("*/*"))
                        ArielEffect.OpenMediaPicker -> {
                            launchMediaPicker(pickVisualMedia, openDocuments)
                        }
                        ArielEffect.OpenDirectFilePicker -> openDirectDocuments.launch(arrayOf("*/*"))
                        ArielEffect.OpenDirectMediaPicker -> {
                            launchMediaPicker(pickDirectVisualMedia, openDirectDocuments)
                        }
                        ArielEffect.RequestLegacyStoragePermission ->
                            storagePermission.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                        is ArielEffect.LaunchSafCreateDocument ->
                            safCreateDocument.launch(effect.suggestedName)
                        ArielEffect.LaunchSafOpenDocumentTree ->
                            safOpenTree.launch(null)
                        ArielEffect.LaunchDirectReceiveFolderPicker ->
                            directReceiveFolderPicker.launch(null)
                        ArielEffect.RequestNotificationPermission -> {
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                            }
                        }
                        ArielEffect.RequestInstallPackagesPermission -> {
                            try {
                                unknownSourcesSettings.launch(updateInstaller.createUnknownSourcesSettingsIntent())
                            } catch (e: Exception) {
                                Log.e(TAG, "Failed to open unknown app sources settings", e)
                                vm.onIntent(ArielIntent.InstallPermissionResult)
                            }
                        }
                        is ArielEffect.LaunchSnsLogin ->
                            snsLogin.launch(SnsLoginActivity.createIntent(this@MainActivity, effect.provider))
                        is ArielEffect.LaunchApkInstaller -> {
                            try {
                                startActivity(updateInstaller.createInstallIntent(File(effect.apkPath)))
                            } catch (e: Exception) {
                                Log.e(TAG, "Failed to launch APK installer", e)
                                vm.onIntent(ArielIntent.ApkInstallerLaunchFailed)
                            }
                        }
                    }
                }
            }
        }

        val replayedFromHistory = intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
        if (savedInstanceState == null && !replayedFromHistory) {
            handleIncomingIntent(intent)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent)
    }

    private fun launchMediaPicker(
        mediaLauncher: androidx.activity.result.ActivityResultLauncher<Unit>,
        docLauncher: androidx.activity.result.ActivityResultLauncher<Array<String>>,
    ) {
        val canHandle = GetMultipleMediaContentContract.hasMediaContentHandler(packageManager)
        if (canHandle) {
            try {
                mediaLauncher.launch(Unit)
            } catch (e: ActivityNotFoundException) {
                Log.w(TAG, "Media chooser unavailable; falling back to OpenMultipleDocuments", e)
                docLauncher.launch(MEDIA_MIME_TYPES)
            }
        } else {
            Log.w(TAG, "No ACTION_GET_CONTENT handler found; falling back to OpenMultipleDocuments")
            docLauncher.launch(MEDIA_MIME_TYPES)
        }
    }

    private fun handleIncomingIntent(intent: Intent) {
        val transferId = intent.getStringExtra(DirectTransferNotifier.EXTRA_INCOMING_TRANSFER_ID)
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
        if (transferId != null) {
            intent.removeExtra(DirectTransferNotifier.EXTRA_INCOMING_TRANSFER_ID)
            viewModel?.onIntent(ArielIntent.OpenIncomingDirectTransfer(transferId))
            return
        }
        if (intent.getBooleanExtra(SnsSaveNotifier.EXTRA_OPEN_SNS_SETTINGS, false)) {
            intent.removeExtra(SnsSaveNotifier.EXTRA_OPEN_SNS_SETTINGS)
            viewModel?.onIntent(ArielIntent.OpenSnsSettings)
            return
        }
        handleShareIntent(intent)
    }

    override fun onStart() {
        super.onStart()
        viewModel?.onIntent(ArielIntent.HostStarted)
    }

    override fun onStop() {
        viewModel?.onIntent(ArielIntent.HostStopped)
        super.onStop()
    }

    private fun createDependencies(): ArielAppDependencies? {
        val factory = ArielDependenciesRegistry.factory ?: ::createArielCoreDependencies
        return try {
            factory(applicationContext)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to create app dependencies", e)
            null
        }
    }

    private fun handleShareIntent(intent: Intent) {
        val vm = viewModel ?: return
        val uris: List<Uri> = when (intent.action) {
            Intent.ACTION_SEND -> listOfNotNull(
                IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java),
            )
            Intent.ACTION_SEND_MULTIPLE ->
                IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
            else -> return
        }
        // Only content from other apps' providers is accepted. A file:// URI or our own
        // authority could point this app at its private data and stage it for upload.
        val external = uris.filter { isExternalContentUri(it) }
        val shortcutId = intent.getStringExtra(ShortcutManagerCompat.EXTRA_SHORTCUT_ID)
        val targetDeviceId = shortcutId
            ?.takeIf { it.startsWith(DirectShareShortcutManager.SHORTCUT_ID_PREFIX) }
            ?.removePrefix(DirectShareShortcutManager.SHORTCUT_ID_PREFIX)
        val isDirectShare = targetDeviceId != null ||
            intent.component?.className == DirectShareShortcutManager.SHARE_ACTIVITY_CLASS
        // A shared link comes as text, without any file.
        if (uris.isEmpty() && intent.action == Intent.ACTION_SEND) {
            val url = SnsUrlParser.extractFirstSupportedUrl(intent.getCharSequenceExtra(Intent.EXTRA_TEXT))
                ?: return
            vm.onIntent(
                if (isDirectShare) {
                    ArielIntent.OnDirectSharedSnsUrlReceived(url, targetDeviceId?.takeIf { it.isNotEmpty() })
                } else {
                    ArielIntent.OnSharedSnsUrlReceived(url)
                },
            )
            return
        }
        resolveDrafts(vm, external) { drafts ->
            if (isDirectShare) {
                val target = targetDeviceId?.takeIf { it.isNotEmpty() }
                vm.onIntent(ArielIntent.OnDirectSharedFilesReceived(drafts, target))
            } else {
                vm.onSharedFilesReceived(drafts)
            }
        }
    }

    private fun isExternalContentUri(uri: Uri): Boolean {
        if (uri.scheme != ContentResolver.SCHEME_CONTENT) return false
        val authority = uri.authority?.substringAfterLast('@') ?: return false
        return authority != packageName && !authority.startsWith("$packageName.")
    }

    private fun resolveDrafts(
        vm: ArielViewModel,
        uris: List<Uri>,
        deliver: (List<UploadFileDraft>) -> Unit,
    ) {
        if (uris.isEmpty()) return
        val resolver = applicationContext.contentResolver
        vm.viewModelScope.launch {
            val drafts = withContext(Dispatchers.IO) {
                uris.mapNotNull { resolveDraft(resolver, it) }
            }
            if (drafts.isNotEmpty()) deliver(drafts)
        }
    }

    private fun resolveDraft(resolver: ContentResolver, uri: Uri): UploadFileDraft? {
        return try {
            var name: String? = null
            var size = -1L
            resolver.query(
                uri,
                arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                null,
                null,
                null,
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (nameIndex >= 0 && !cursor.isNull(nameIndex)) name = cursor.getString(nameIndex)
                    val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) size = cursor.getLong(sizeIndex)
                }
            }
            if (size < 0L) {
                size = resolver.openAssetFileDescriptor(uri, "r")?.use { it.length } ?: -1L
            }
            UploadFileDraft(
                uriString = uri.toString(),
                displayName = name?.takeIf { it.isNotBlank() }
                    ?: uri.lastPathSegment?.substringAfterLast('/')?.takeIf { it.isNotBlank() }
                    ?: "file",
                mimeType = resolver.getType(uri) ?: "application/octet-stream",
                sizeBytes = size,
            )
        } catch (e: Exception) {
            Log.w(TAG, "Could not read metadata of a selected file", e)
            null
        }
    }

    private fun needsLegacyStoragePermission(context: Context): Boolean =
        Build.VERSION.SDK_INT <= Build.VERSION_CODES.P &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.WRITE_EXTERNAL_STORAGE) !=
            PackageManager.PERMISSION_GRANTED

    private companion object {
        const val TAG = "ArielDrop"
        val MEDIA_MIME_TYPES = arrayOf("image/*", "video/*")
    }
}

internal class GetMultipleMediaContentContract : ActivityResultContract<Unit, List<Uri>>() {
    override fun createIntent(context: Context, input: Unit): Intent {
        return Intent.createChooser(buildGetContentIntent(), "사진 선택")
    }

    override fun parseResult(resultCode: Int, intent: Intent?): List<Uri> {
        if (resultCode != Activity.RESULT_OK || intent == null) return emptyList()
        val result = LinkedHashSet<Uri>()
        intent.data?.let(result::add)
        intent.clipData?.let { clip ->
            for (index in 0 until clip.itemCount) {
                clip.getItemAt(index)?.uri?.let(result::add)
            }
        }
        return result.toList()
    }

    companion object {
        fun buildGetContentIntent(): Intent = Intent(Intent.ACTION_GET_CONTENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("image/*", "video/*"))
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        }

        fun hasMediaContentHandler(packageManager: PackageManager): Boolean =
            buildGetContentIntent().resolveActivity(packageManager) != null
    }
}

@Composable
private fun StartupFailure() {
    ArielTheme {
        ArielBackground {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text(
                    text = "앱을 시작할 수 없습니다",
                    color = ArielColors.Ink,
                    modifier = Modifier.testTag("startup_failure"),
                )
            }
        }
    }
}
