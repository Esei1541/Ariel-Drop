package com.arieldrop.app.ui.state

import android.os.Build
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.arieldrop.app.BuildConfig
import com.arieldrop.app.core.contracts.AppUpdateInstaller
import com.arieldrop.app.core.contracts.ArielAppDependencies
import com.arieldrop.app.core.contracts.ArielBackendClient
import com.arieldrop.app.core.contracts.DeviceKeyStore
import com.arieldrop.app.core.contracts.DevicePreferencesStore
import com.arieldrop.app.core.contracts.DialogueEnginePort
import com.arieldrop.app.core.contracts.DownloadDestination
import com.arieldrop.app.core.contracts.NoOpAppUpdateInstaller
import com.arieldrop.app.core.contracts.UploadSourceReader
import com.arieldrop.app.core.model.AppReleaseDto
import com.arieldrop.app.core.model.ArielApiException
import com.arieldrop.app.core.model.ArielExpression
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DialogueAction
import com.arieldrop.app.core.model.DialogueLine
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.PendingAppUpdateInstall
import com.arieldrop.app.core.model.PublicDeviceDto
import com.arieldrop.app.core.model.StoredDeviceRegistration
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.core.storage.DownloadFilenameHelper
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.FileNotFoundException
import java.io.IOException
import java.net.URI
import java.net.URISyntaxException
import java.util.Locale

class ArielViewModel(
    private val keyStore: DeviceKeyStore,
    private val preferencesStore: DevicePreferencesStore,
    private val backendClient: ArielBackendClient,
    private val dialogueEngine: DialogueEnginePort,
    private val uploadSourceReader: UploadSourceReader,
    private val downloadDestination: DownloadDestination,
    private val needsLegacyStoragePermission: () -> Boolean = { false },
    private val safDocumentDestinationFactory: ((String) -> DownloadDestination)? = null,
    private val safTreeDestinationFactory: ((String) -> DownloadDestination)? = null,
    private val allowInsecureHttp: Boolean = BuildConfig.DEBUG,
    private val deviceModel: String? = Build.MODEL,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val appUpdateInstaller: AppUpdateInstaller = NoOpAppUpdateInstaller,
    private val currentVersionCode: Int = BuildConfig.VERSION_CODE,
    private val currentVersionName: String = BuildConfig.VERSION_NAME,
    private val fallbackPorts: List<Int> = DEFAULT_FALLBACK_PORTS,
    private val defaultServerUrl: String = BuildConfig.DEFAULT_SERVER_URL,
    private val hasDefaultServerUrl: Boolean = defaultServerUrl.isNotBlank(),
) : ViewModel() {

    private sealed interface DownloadRequest {
        data class One(val file: FileDto) : DownloadRequest
        data class All(val bundle: BundleDto) : DownloadRequest
        data class Zip(val bundle: BundleDto) : DownloadRequest
    }

    private val _state: MutableStateFlow<ArielUiState>
    val state: StateFlow<ArielUiState>

    private val effectChannel = Channel<ArielEffect>(Channel.BUFFERED)
    val effects: Flow<ArielEffect> = effectChannel.receiveAsFlow()

    private val statusMutex = Mutex()
    private val portFallbackMutex = Mutex()
    private var pollJob: Job? = null
    private var loadJob: Job? = null
    private var uploadJob: Job? = null
    private var updateCheckJob: Job? = null
    private var updateDownloadJob: Job? = null
    private var statusDialogueRevertJob: Job? = null
    private var fallbackDialogue: DialogueLine? = null
    private var uploadToken = 0L
    private var loadGeneration = 0L
    private var downloadToken = 0L
    private var updateCheckGeneration = 0L
    private var updateDownloadToken = 0L
    private var autoUpdateCheckedKey: String? = null
    private var pendingDownload: DownloadRequest? = null
    private var hostActive = true

    init {
        val storedUrl = preferencesStore.getServerUrl().ifBlank { defaultServerUrl }
        val serverUrl = if (storedUrl.isBlank()) {
            ""
        } else {
            normalizeServerUrl(storedUrl, allowInsecureHttp) ?: storedUrl
        }
        val registration = if (serverUrl.isBlank()) null else preferencesStore.getDeviceRegistration(serverUrl)
        _state = MutableStateFlow(
            ArielUiState(
                route = if (registration?.status == DeviceStatus.APPROVED) ScreenRoute.LOBBY else ScreenRoute.CONNECTION,
                dialogue = if (registration?.status == DeviceStatus.PENDING) {
                    dialogueEngine.actionLine(DialogueAction.ANDROID_PENDING)
                } else {
                    dialogueEngine.nextTapLine()
                },
                serverUrl = serverUrl,
                serverUrlInput = serverUrl,
                hasDefaultServerUrl = hasDefaultServerUrl,
                deviceNameInput = registration?.deviceName
                    ?: preferencesStore.getDeviceName().ifBlank { deviceModel?.takeIf { it.isNotBlank() } ?: "Android" },
                registeredDeviceName = registration?.deviceName,
                deviceStatus = registration?.status ?: DeviceStatus.UNREGISTERED,
                deviceId = registration?.deviceId,
                fingerprint = registration?.fingerprint,
                appUpdate = AppUpdateUiState(
                    currentVersionCode = currentVersionCode,
                    currentVersionName = currentVersionName,
                ),
            ),
        )
        state = _state.asStateFlow()
        updatePolling()
        resumePendingInstallIfNeeded()
        if (registration != null) {
            viewModelScope.launch {
                val statusBefore = _state.value.deviceStatus
                statusMutex.lock()
                val refreshed = try {
                    refreshDeviceStatusLocked()
                } finally {
                    statusMutex.unlock()
                }
                // A transition into APPROVED already loads data from applyDevice.
                if (refreshed && statusBefore == DeviceStatus.APPROVED &&
                    _state.value.deviceStatus == DeviceStatus.APPROVED
                ) {
                    loadData(allowStorageHighLine = true)
                    maybeAutoCheckAppUpdate()
                }
            }
        }
    }

    fun onIntent(intent: ArielIntent) {
        when (intent) {
            is ArielIntent.Navigate -> navigate(intent.route)
            ArielIntent.GoHome -> goHome()
            ArielIntent.TapCharacter -> {
                clearStatusDialogueRevert()
                _state.update { it.copy(dialogue = dialogueEngine.nextTapLine()) }
            }
            ArielIntent.AutoRotateLobbyDialogue -> {
                if (hostActive && _state.value.route == ScreenRoute.LOBBY && statusDialogueRevertJob == null) {
                    _state.update { it.copy(dialogue = dialogueEngine.nextTapLine()) }
                }
            }
            ArielIntent.HostStarted -> {
                hostActive = true
                updatePolling()
            }
            ArielIntent.HostStopped -> {
                hostActive = false
                updatePolling()
            }
            is ArielIntent.ServerUrlChanged -> _state.update { it.copy(serverUrlInput = intent.value) }
            is ArielIntent.DeviceNameChanged -> _state.update { it.copy(deviceNameInput = intent.value) }
            ArielIntent.RegisterDevice -> register()
            ArielIntent.RenameDevice -> renameDevice()
            ArielIntent.RefreshConnection -> refreshConnection()
            ArielIntent.RequestKeyRotation -> _state.update { it.copy(showKeyRotationConfirm = true) }
            ArielIntent.DismissKeyRotation -> _state.update { it.copy(showKeyRotationConfirm = false) }
            ArielIntent.ConfirmKeyRotation -> rotateKeyAndRegister()
            ArielIntent.PickFiles -> {
                if (!_state.value.isUploading) effectChannel.trySend(ArielEffect.OpenFilePicker)
            }
            ArielIntent.PickMedia -> {
                if (!_state.value.isUploading) effectChannel.trySend(ArielEffect.OpenMediaPicker)
            }
            is ArielIntent.FilesPicked -> onFilesPicked(intent.files)
            is ArielIntent.OnSharedFilesReceived -> onSharedFilesReceived(intent.files)
            is ArielIntent.RemoveFile -> _state.update { current ->
                if (current.isUploading) {
                    current
                } else {
                    current.copy(
                        uploadFiles = current.uploadFiles.filterNot { it.uriString == intent.uriString },
                        emptyUploadWarning = false,
                        confirmingFifoUpload = false,
                        errorMessage = null,
                    )
                }
            }
            ArielIntent.ClearUploadFiles -> _state.update { current ->
                if (current.isUploading) {
                    current
                } else {
                    current.copy(
                        uploadFiles = emptyList(),
                        emptyUploadWarning = false,
                        confirmingFifoUpload = false,
                        errorMessage = null,
                    )
                }
            }
            is ArielIntent.TitleChanged -> _state.update {
                it.copy(titleInput = limitTrimmed(intent.value, TITLE_MAX_LENGTH))
            }
            is ArielIntent.MemoChanged -> _state.update {
                it.copy(memoInput = limitTrimmed(intent.value, MEMO_MAX_LENGTH))
            }
            ArielIntent.SubmitUpload -> submitUpload(bypassFifoConfirm = false)
            ArielIntent.CancelFifoUpload -> _state.update { it.copy(confirmingFifoUpload = false) }
            ArielIntent.ConfirmFifoUpload -> submitUpload(bypassFifoConfirm = true)
            ArielIntent.CancelUpload -> cancelUpload()
            is ArielIntent.DownloadZip -> requestDownload(DownloadRequest.Zip(intent.bundle))
            is ArielIntent.DownloadAll -> requestDownload(DownloadRequest.All(intent.bundle))
            is ArielIntent.DownloadOne -> requestDownload(DownloadRequest.One(intent.file))
            ArielIntent.RefreshDownloads -> refreshDownloads()
            is ArielIntent.LegacyStoragePermissionResult -> onLegacyPermissionResult(intent.granted)
            is ArielIntent.SafCreateDocumentResult -> onSafCreateDocumentResult(intent.uriString)
            is ArielIntent.SafOpenTreeResult -> onSafOpenTreeResult(intent.treeUriString)
            is ArielIntent.AskDelete -> askDelete(intent.bundle)
            ArielIntent.CancelDelete -> cancelDelete()
            ArielIntent.ConfirmDelete -> confirmDelete()
            ArielIntent.CheckForAppUpdate -> checkAppUpdate(manual = true)
            ArielIntent.StartAppUpdate -> startAppUpdate()
            ArielIntent.CancelAppUpdate -> cancelAppUpdate()
            ArielIntent.DismissUpdateBanner -> _state.update {
                it.copy(appUpdate = it.appUpdate.copy(bannerDismissed = true))
            }
            ArielIntent.InstallPermissionResult -> onInstallPermissionResult()
            ArielIntent.ApkInstallerLaunchFailed -> onApkInstallerLaunchFailed()
        }
    }

    fun onSharedFilesReceived(files: List<UploadFileDraft>) {
        if (files.isEmpty()) return
        if (_state.value.deviceStatus == DeviceStatus.APPROVED) {
            clearStatusDialogueRevert()
            _state.update {
                val merged = mergeDrafts(it.uploadFiles, files)
                val isStorageHigh = it.storage != null &&
                    it.storage.maxBytes > 0L &&
                    it.storage.usageRatio >= STORAGE_HIGH_RATIO
                it.copy(
                    uploadFiles = merged,
                    emptyUploadWarning = false,
                    confirmingFifoUpload = false,
                    dialogue = line(
                        when {
                            merged.size >= MANY_FILES_THRESHOLD -> DialogueAction.MANY_FILES
                            isStorageHigh -> DialogueAction.STORAGE_HIGH
                            else -> DialogueAction.ENTER_UPLOAD
                        },
                    ),
                    errorMessage = null,
                    noticeMessage = null,
                )
            }
            setRoute(ScreenRoute.UPLOAD)
        } else {
            _state.update { it.copy(pendingSharedFiles = mergeDrafts(it.pendingSharedFiles, files)) }
            setRoute(ScreenRoute.CONNECTION)
        }
    }

    suspend fun loadThumbnail(fileId: String): ByteArray? {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return null
        if (snapshot.deviceStatus != DeviceStatus.APPROVED) return null
        return try {
            withContext(ioDispatcher) {
                backendClient.fetchThumbnailBytes(snapshot.serverUrl, deviceId, fileId)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // A failed thumbnail falls back to the file type icon; only revocation changes app state.
            if (isCurrent(snapshot.serverUrl, deviceId)) handleRevoked(e)
            null
        }
    }

    suspend fun loadPreviewImage(file: FileDto): ByteArray? {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return null
        if (snapshot.deviceStatus != DeviceStatus.APPROVED) return null
        return try {
            withContext(ioDispatcher) {
                backendClient.fetchFilePreviewBytes(snapshot.serverUrl, deviceId, file.id)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (isCurrent(snapshot.serverUrl, deviceId)) handleRevoked(e)
            null
        }
    }

    private fun line(action: DialogueAction) = dialogueEngine.actionLine(action)

    private fun clearStatusDialogueRevert() {
        statusDialogueRevertJob?.cancel()
        statusDialogueRevertJob = null
        fallbackDialogue = null
    }

    private fun showTemporaryStatusDialogue(
        text: String,
        expr: ArielExpression = ArielExpression.SMILE,
        restoreTo: DialogueLine? = null,
    ) {
        val base = restoreTo ?: fallbackDialogue ?: _state.value.dialogue
        fallbackDialogue = base
        statusDialogueRevertJob?.cancel()
        _state.update { it.copy(dialogue = DialogueLine(expr, text), noticeMessage = null) }
        statusDialogueRevertJob = viewModelScope.launch {
            delay(STATUS_DIALOGUE_DURATION_MS)
            val restore = fallbackDialogue
            fallbackDialogue = null
            statusDialogueRevertJob = null
            if (restore != null) {
                _state.update { it.copy(dialogue = restore) }
            }
        }
    }

    private fun setRoute(route: ScreenRoute) {
        _state.update { it.copy(route = route) }
        updatePolling()
    }

    private fun isCurrent(serverUrl: String, deviceId: String?): Boolean {
        val current = _state.value
        return current.serverUrl == serverUrl && current.deviceId == deviceId
    }

    private fun navigate(route: ScreenRoute) {
        if (route == ScreenRoute.LOBBY) {
            goHome()
            return
        }
        clearStatusDialogueRevert()
        _state.update {
            val isStorageHigh = it.storage != null &&
                it.storage.maxBytes > 0L &&
                it.storage.usageRatio >= STORAGE_HIGH_RATIO
            it.copy(
                dialogue = when (route) {
                    ScreenRoute.UPLOAD -> line(
                        if (isStorageHigh) DialogueAction.STORAGE_HIGH else DialogueAction.ENTER_UPLOAD,
                    )
                    ScreenRoute.DOWNLOAD -> line(DialogueAction.ENTER_DOWNLOAD)
                    else -> it.dialogue
                },
                emptyUploadWarning = false,
                confirmingFifoUpload = false,
                errorMessage = null,
                noticeMessage = null,
            )
        }
        setRoute(route)
        if (route == ScreenRoute.DOWNLOAD && _state.value.deviceStatus == DeviceStatus.APPROVED) {
            loadData(allowStorageHighLine = false)
        }
    }

    private fun goHome() {
        clearStatusDialogueRevert()
        _state.update {
            it.copy(
                dialogue = line(DialogueAction.RETURN_HOME),
                deleteTarget = if (it.isDeleting) it.deleteTarget else null,
                showKeyRotationConfirm = false,
                emptyUploadWarning = false,
                confirmingFifoUpload = false,
                errorMessage = null,
                noticeMessage = null,
            )
        }
        setRoute(ScreenRoute.LOBBY)
        if (_state.value.deviceStatus == DeviceStatus.APPROVED) {
            loadData(allowStorageHighLine = false)
        }
    }

    private fun updatePolling() {
        val current = _state.value
        val shouldPoll = hostActive &&
            current.route == ScreenRoute.CONNECTION &&
            current.deviceStatus == DeviceStatus.PENDING &&
            current.deviceId != null &&
            !current.isRegistering
        if (!shouldPoll) {
            pollJob?.cancel()
            pollJob = null
            return
        }
        if (pollJob?.isActive == true) return
        pollJob = viewModelScope.launch {
            while (isActive) {
                delay(POLL_INTERVAL_MS)
                if (statusMutex.tryLock()) {
                    try {
                        refreshDeviceStatusLocked()
                    } finally {
                        statusMutex.unlock()
                    }
                }
            }
        }
    }

    /** Must be called while holding [statusMutex]. Returns true when a fresh status was applied. */
    private suspend fun refreshDeviceStatusLocked(): Boolean {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return false
        var activeUrl = snapshot.serverUrl
        return try {
            val (resolvedUrl, device) = executeWithPortFallback(
                initialUrl = activeUrl,
                onSwitched = { activeUrl = it },
            ) { url ->
                withContext(ioDispatcher) { backendClient.getDeviceMe(url, deviceId) }
            }
            activeUrl = resolvedUrl
            if (!isCurrent(activeUrl, deviceId)) return false
            applyDevice(activeUrl, device)
            true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (isCurrent(activeUrl, deviceId) && !handleRevoked(e)) {
                _state.update { it.copy(errorMessage = describeError(e)) }
            }
            false
        }
    }

    private fun applyDevice(serverUrl: String, device: PublicDeviceDto, announcePending: Boolean = false) {
        val previous = _state.value.deviceStatus
        val previousRegisteredName = _state.value.registeredDeviceName
        preferencesStore.saveDeviceRegistration(
            serverUrl,
            StoredDeviceRegistration(device.id, device.name, device.fingerprint, device.status),
        )
        _state.update {
            val shouldSyncInput = previousRegisteredName == null || it.deviceNameInput == previousRegisteredName
            it.copy(
                deviceId = device.id,
                deviceStatus = device.status,
                fingerprint = device.fingerprint,
                registeredDeviceName = device.name,
                deviceNameInput = if (shouldSyncInput) device.name else it.deviceNameInput,
                errorMessage = null,
            )
        }
        when (device.status) {
            DeviceStatus.REVOKED -> enterRevoked()
            DeviceStatus.APPROVED -> if (previous != DeviceStatus.APPROVED) onApproved()
            DeviceStatus.PENDING -> if (announcePending || previous != DeviceStatus.PENDING) {
                clearStatusDialogueRevert()
                _state.update { it.copy(dialogue = line(DialogueAction.ANDROID_PENDING)) }
            }
            DeviceStatus.UNREGISTERED -> Unit
        }
        updatePolling()
    }

    private fun onApproved() {
        clearStatusDialogueRevert()
        val hasShared = _state.value.pendingSharedFiles.isNotEmpty()
        _state.update {
            it.copy(
                dialogue = line(DialogueAction.ANDROID_APPROVED),
                uploadFiles = mergeDrafts(it.uploadFiles, it.pendingSharedFiles),
                pendingSharedFiles = emptyList(),
            )
        }
        if (hasShared) setRoute(ScreenRoute.UPLOAD)
        loadData(allowStorageHighLine = false)
        maybeAutoCheckAppUpdate()
    }

    private fun handleRevoked(error: Throwable): Boolean {
        if (error is ArielApiException && error.statusCode == 403 && error.code == "DEVICE_REVOKED") {
            enterRevoked()
            return true
        }
        return false
    }

    private fun handlePendingForbidden(error: Throwable): Boolean {
        if (error is ArielApiException && error.statusCode == 403 && error.code == "DEVICE_PENDING") {
            val serverUrl = _state.value.serverUrl
            preferencesStore.getDeviceRegistration(serverUrl)?.let {
                if (it.status != DeviceStatus.PENDING) {
                    preferencesStore.saveDeviceRegistration(serverUrl, it.copy(status = DeviceStatus.PENDING))
                }
            }
            _state.update { it.copy(deviceStatus = DeviceStatus.PENDING) }
            updatePolling()
            return true
        }
        return false
    }

    private fun refreshDownloads() {
        val current = _state.value
        if (current.deviceStatus == DeviceStatus.APPROVED) {
            _state.update { it.copy(errorMessage = null, noticeMessage = null) }
            loadData(allowStorageHighLine = false)
        } else {
            refreshConnection()
        }
    }

    private fun enterRevoked() {
        val serverUrl = _state.value.serverUrl
        preferencesStore.getDeviceRegistration(serverUrl)?.let {
            if (it.status != DeviceStatus.REVOKED) {
                preferencesStore.saveDeviceRegistration(serverUrl, it.copy(status = DeviceStatus.REVOKED))
            }
        }
        loadJob?.cancel()
        loadGeneration++
        pendingDownload = null
        clearStatusDialogueRevert()
        resetAppUpdate()
        _state.update {
            it.copy(
                deviceStatus = DeviceStatus.REVOKED,
                storage = null,
                bundles = emptyList(),
                bundleTotal = 0,
                isLoadingData = false,
                deleteTarget = null,
                errorMessage = null,
                noticeMessage = null,
            )
        }
        setRoute(ScreenRoute.CONNECTION)
    }

    private fun loadData(allowStorageHighLine: Boolean) {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return
        val initialUrl = snapshot.serverUrl
        loadJob?.cancel()
        val generation = ++loadGeneration
        _state.update { it.copy(isLoadingData = true) }
        loadJob = viewModelScope.launch {
            var activeUrl = initialUrl
            try {
                val (resolvedUrl, loaded) = executeWithPortFallback(
                    initialUrl = activeUrl,
                    onSwitched = { activeUrl = it },
                ) { url ->
                    val stats = withContext(ioDispatcher) { backendClient.getStorageStats(url, deviceId) }
                    val bundlesPair = withContext(ioDispatcher) { fetchAllBundles(url, deviceId) }
                    stats to bundlesPair
                }
                activeUrl = resolvedUrl
                val (stats, bundlesPair) = loaded
                val (bundles, total) = bundlesPair
                if (generation != loadGeneration || !isCurrent(activeUrl, deviceId)) return@launch
                _state.update {
                    it.copy(
                        storage = stats,
                        bundles = bundles,
                        bundleTotal = total,
                        dialogue = if (allowStorageHighLine &&
                            it.route == ScreenRoute.LOBBY &&
                            stats.usageRatio >= STORAGE_HIGH_RATIO
                        ) {
                            line(DialogueAction.STORAGE_HIGH)
                        } else {
                            it.dialogue
                        },
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (generation == loadGeneration && isCurrent(activeUrl, deviceId) && !handleRevoked(e)) {
                    handlePendingForbidden(e)
                    _state.update { it.copy(errorMessage = describeError(e)) }
                }
            } finally {
                if (generation == loadGeneration) _state.update { it.copy(isLoadingData = false) }
            }
        }
    }

    private suspend fun fetchAllBundles(serverUrl: String, deviceId: String): Pair<List<BundleDto>, Int> {
        val collected = LinkedHashMap<String, BundleDto>()
        var offset = 0
        while (true) {
            val page = backendClient.listBundles(serverUrl, deviceId, limit = PAGE_SIZE, offset = offset)
            page.items.forEach { collected[it.id] = it }
            offset += page.items.size
            if (page.items.isEmpty() || offset >= page.total) {
                return collected.values.toList() to page.total
            }
        }
    }

    private fun validatedServerUrl(): String? {
        val url = normalizeServerUrl(_state.value.serverUrlInput, allowInsecureHttp)
        if (url == null) {
            _state.update {
                it.copy(
                    errorMessage = if (allowInsecureHttp) {
                        "http:// 또는 https:// 주소를 입력하세요"
                    } else {
                        "https:// 주소를 입력하세요"
                    },
                    noticeMessage = null,
                )
            }
        }
        return url
    }

    private fun validatedDeviceName(): String? {
        val name = _state.value.deviceNameInput.trim()
        if (name.length !in 1..DEVICE_NAME_MAX_LENGTH) {
            _state.update { it.copy(errorMessage = "기기 이름은 1자 이상 100자 이하입니다", noticeMessage = null) }
            return null
        }
        return name
    }

    private fun switchServer(serverUrl: String) {
        preferencesStore.setServerUrl(serverUrl)
        if (serverUrl == _state.value.serverUrl) {
            _state.update { it.copy(serverUrlInput = serverUrl) }
            return
        }
        loadJob?.cancel()
        loadGeneration++
        pendingDownload = null
        clearStatusDialogueRevert()
        resetAppUpdate()
        val registration = preferencesStore.getDeviceRegistration(serverUrl)
        _state.update {
            it.copy(
                serverUrl = serverUrl,
                serverUrlInput = serverUrl,
                deviceId = registration?.deviceId,
                deviceStatus = registration?.status ?: DeviceStatus.UNREGISTERED,
                fingerprint = registration?.fingerprint,
                registeredDeviceName = registration?.deviceName,
                storage = null,
                bundles = emptyList(),
                bundleTotal = 0,
                isLoadingData = false,
                deleteTarget = null,
            )
        }
        updatePolling()
    }

    private fun shouldAttemptPortFallback(error: Throwable): Boolean = when (error) {
        is FileNotFoundException -> false
        is com.arieldrop.app.core.network.DestinationIOException -> false
        is IOException -> true
        is ArielApiException -> when {
            error.code == "INVALID_RESPONSE" -> true
            error.statusCode in 300..399 -> true
            error.statusCode == 404 && (error.code == "NOT_FOUND" || error.code == "HTTP_404") -> true
            error.statusCode == 405 && error.code == "HTTP_405" -> true
            error.statusCode in listOf(502, 503, 504) && error.code != "AUTH_CAPACITY_EXCEEDED" -> true
            else -> false
        }
        else -> false
    }

    private suspend fun tryFallbackServerPort(failedUrl: String, error: Throwable): String? {
        if (fallbackPorts.isEmpty() || !shouldAttemptPortFallback(error)) return null
        val candidates = candidateFallbackUrls(failedUrl, fallbackPorts)
        if (candidates.isEmpty()) return null

        return portFallbackMutex.withLock {
            val currentUrl = _state.value.serverUrl
            if (currentUrl != failedUrl) {
                return@withLock if (isSameHttpsOriginHostAndPath(failedUrl, currentUrl)) currentUrl else null
            }
            for (candidate in candidates) {
                val reachable = withContext(ioDispatcher) { backendClient.probeExternalListener(candidate) }
                if (reachable) {
                    val latestUrl = _state.value.serverUrl
                    if (latestUrl != failedUrl) {
                        return@withLock if (isSameHttpsOriginHostAndPath(failedUrl, latestUrl)) latestUrl else null
                    }
                    migrateServerPort(fromUrl = failedUrl, toUrl = candidate)
                    return@withLock candidate
                }
            }
            null
        }
    }

    private fun migrateServerPort(fromUrl: String, toUrl: String) {
        val current = _state.value
        val existingFrom = preferencesStore.getDeviceRegistration(fromUrl)
            ?: current.deviceId?.let { id ->
                StoredDeviceRegistration(
                    deviceId = id,
                    deviceName = current.registeredDeviceName
                        ?: current.deviceNameInput.trim().ifEmpty { "Android" },
                    fingerprint = current.fingerprint.orEmpty(),
                    status = current.deviceStatus,
                )
            }
        val existingTo = preferencesStore.getDeviceRegistration(toUrl)
        if (existingFrom != null &&
            (existingTo == null ||
                existingTo.deviceId != existingFrom.deviceId ||
                existingTo.status != existingFrom.status ||
                existingTo.deviceName != existingFrom.deviceName)
        ) {
            preferencesStore.saveDeviceRegistration(toUrl, existingFrom)
        }
        preferencesStore.setServerUrl(toUrl)
        _state.update { state ->
            val inputNormalized = normalizeServerUrl(state.serverUrlInput, allowInsecureHttp)
                ?: state.serverUrlInput.trim().trimEnd('/')
            val updatedInput = if (inputNormalized == fromUrl) toUrl else state.serverUrlInput
            state.copy(
                serverUrl = toUrl,
                serverUrlInput = updatedInput,
                deviceId = existingFrom?.deviceId ?: state.deviceId,
                deviceStatus = existingFrom?.status ?: state.deviceStatus,
                fingerprint = existingFrom?.fingerprint?.takeIf { it.isNotEmpty() } ?: state.fingerprint,
                registeredDeviceName = existingFrom?.deviceName ?: state.registeredDeviceName,
            )
        }
    }

    private suspend fun <T> executeWithPortFallback(
        initialUrl: String,
        onSwitched: (String) -> Unit = {},
        block: suspend (String) -> T,
    ): Pair<String, T> {
        var activeUrl = initialUrl
        return try {
            activeUrl to block(activeUrl)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val fallback = tryFallbackServerPort(activeUrl, e) ?: throw e
            activeUrl = fallback
            onSwitched(fallback)
            fallback to block(fallback)
        }
    }

    private fun register() {
        if (_state.value.isRegistering || _state.value.isRotatingKey || _state.value.isRenamingDevice) return
        val serverUrl = validatedServerUrl() ?: return
        val name = validatedDeviceName() ?: return
        switchServer(serverUrl)
        if (_state.value.deviceStatus == DeviceStatus.REVOKED) return
        _state.update { it.copy(isRegistering = true, errorMessage = null, noticeMessage = null) }
        updatePolling()
        viewModelScope.launch {
            performRegistration(serverUrl, name)
        }
    }

    private fun renameDevice() {
        val current = _state.value
        if (current.isRenamingDevice || current.isRegistering || current.isRefreshing || current.isRotatingKey) return
        val serverUrl = validatedServerUrl() ?: return
        if (serverUrl != current.serverUrl) return
        val deviceId = current.deviceId ?: return
        if (current.deviceStatus != DeviceStatus.APPROVED) return
        val name = validatedDeviceName() ?: return
        if (name == current.registeredDeviceName) return
        _state.update { it.copy(isRenamingDevice = true, errorMessage = null, noticeMessage = null) }
        viewModelScope.launch {
            var activeUrl = serverUrl
            try {
                val (resolvedUrl, device) = executeWithPortFallback(
                    initialUrl = activeUrl,
                    onSwitched = { activeUrl = it },
                ) { url ->
                    withContext(ioDispatcher) { backendClient.updateDeviceName(url, deviceId, name) }
                }
                activeUrl = resolvedUrl
                if (isCurrent(activeUrl, deviceId)) {
                    preferencesStore.setDeviceName(device.name)
                    applyDevice(activeUrl, device)
                    _state.update {
                        it.copy(
                            deviceNameInput = device.name,
                            registeredDeviceName = device.name,
                            errorMessage = null,
                            noticeMessage = null,
                        )
                    }
                    showTemporaryStatusDialogue("기기 이름을 변경했어요.", ArielExpression.SMILE)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (isCurrent(activeUrl, deviceId) && !handleRevoked(e)) {
                    handlePendingForbidden(e)
                    _state.update { it.copy(errorMessage = describeError(e), noticeMessage = null) }
                }
            } finally {
                _state.update { it.copy(isRenamingDevice = false) }
            }
        }
    }

    private suspend fun performRegistration(serverUrl: String, name: String) {
        var activeUrl = serverUrl
        try {
            preferencesStore.setDeviceName(name)
            val key = withContext(ioDispatcher) { keyStore.getOrCreatePublicKey() }
            val (resolvedUrl, device) = executeWithPortFallback(
                initialUrl = activeUrl,
                onSwitched = { activeUrl = it },
            ) { url ->
                withContext(ioDispatcher) {
                    backendClient.registerDevice(url, name, deviceModel, key.spkiBase64)
                }
            }
            activeUrl = resolvedUrl
            _state.update { it.copy(isRegistering = false) }
            if (_state.value.serverUrl == activeUrl) {
                applyDevice(activeUrl, device, announcePending = true)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (_state.value.serverUrl == activeUrl && !handleRevoked(e)) {
                _state.update { it.copy(errorMessage = describeError(e)) }
            }
        } finally {
            _state.update { it.copy(isRegistering = false) }
            updatePolling()
        }
    }

    private fun refreshConnection() {
        if (_state.value.isRefreshing || _state.value.isRegistering || _state.value.isRotatingKey || _state.value.isRenamingDevice) return
        val serverUrl = validatedServerUrl() ?: return
        switchServer(serverUrl)
        if (_state.value.deviceId == null) {
            _state.update { it.copy(errorMessage = "등록된 기기가 없습니다", noticeMessage = null) }
            return
        }
        _state.update { it.copy(isRefreshing = true, errorMessage = null, noticeMessage = null) }
        viewModelScope.launch {
            try {
                // An in-flight poll holds the mutex; wait for it so two status requests never overlap.
                statusMutex.lock()
                try {
                    val statusBefore = _state.value.deviceStatus
                    val refreshed = refreshDeviceStatusLocked()
                    if (refreshed && statusBefore == DeviceStatus.APPROVED &&
                        _state.value.deviceStatus == DeviceStatus.APPROVED
                    ) {
                        loadData(allowStorageHighLine = false)
                        maybeAutoCheckAppUpdate()
                    }
                } finally {
                    statusMutex.unlock()
                }
            } finally {
                _state.update { it.copy(isRefreshing = false) }
            }
        }
    }

    private fun rotateKeyAndRegister() {
        if (_state.value.isRotatingKey || _state.value.isRegistering || _state.value.isRenamingDevice) return
        _state.update { it.copy(showKeyRotationConfirm = false) }
        val serverUrl = validatedServerUrl() ?: return
        val name = validatedDeviceName() ?: return
        _state.update { it.copy(isRotatingKey = true, errorMessage = null, noticeMessage = null) }
        viewModelScope.launch {
            try {
                withContext(ioDispatcher) { keyStore.rotateKeyPair() }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(isRotatingKey = false, errorMessage = "새 키를 발급하지 못했습니다") }
                return@launch
            }
            // 전역 키를 교체하면 다른 서버의 기존 등록도 더 이상 서명할 수 없으므로 함께 비운다.
            preferencesStore.clearAllDeviceRegistrations()
            switchServer(serverUrl)
            resetAppUpdate()
            _state.update {
                it.copy(
                    deviceId = null,
                    deviceStatus = DeviceStatus.UNREGISTERED,
                    fingerprint = null,
                    registeredDeviceName = null,
                    isRotatingKey = false,
                    isRegistering = true,
                )
            }
            updatePolling()
            performRegistration(serverUrl, name)
        }
    }

    private fun onFilesPicked(files: List<UploadFileDraft>) {
        if (files.isEmpty()) return
        val current = _state.value
        val merged = mergeDrafts(current.uploadFiles, files)
        val shouldSpeakMany = merged.size > current.uploadFiles.size && merged.size >= MANY_FILES_THRESHOLD
        if (shouldSpeakMany) clearStatusDialogueRevert()
        _state.update {
            it.copy(
                uploadFiles = merged,
                emptyUploadWarning = false,
                confirmingFifoUpload = false,
                dialogue = if (shouldSpeakMany) {
                    line(DialogueAction.MANY_FILES)
                } else {
                    it.dialogue
                },
                errorMessage = null,
                noticeMessage = null,
            )
        }
    }

    private fun cancelUpload() {
        if (!_state.value.isUploading) return
        uploadToken++
        val jobToCancel = uploadJob
        uploadJob = null
        jobToCancel?.cancel()
        _state.update {
            it.copy(
                isUploading = false,
                uploadProgress = null,
                confirmingFifoUpload = false,
                noticeMessage = null,
                errorMessage = null,
            )
        }
        showTemporaryStatusDialogue(
            text = "업로드를 취소했어요.",
            expr = ArielExpression.DEFAULT,
            restoreTo = line(DialogueAction.RETURN_HOME),
        )
    }

    private fun submitUpload(bypassFifoConfirm: Boolean) {
        val snapshot = _state.value
        if (snapshot.isUploading) return
        val files = snapshot.uploadFiles
        if (files.isEmpty()) {
            clearStatusDialogueRevert()
            _state.update {
                it.copy(
                    emptyUploadWarning = true,
                    confirmingFifoUpload = false,
                    dialogue = line(DialogueAction.EMPTY_UPLOAD),
                )
            }
            return
        }
        val deviceId = snapshot.deviceId
        if (deviceId == null || snapshot.deviceStatus != DeviceStatus.APPROVED) {
            clearStatusDialogueRevert()
            _state.update {
                it.copy(
                    confirmingFifoUpload = false,
                    dialogue = line(DialogueAction.UPLOAD_FAIL),
                    errorMessage = "기기 승인이 필요합니다",
                    noticeMessage = null,
                )
            }
            return
        }
        val knownSum = files.filter { it.sizeBytes >= 0L }.sumOf { it.sizeBytes }
        val hasUnknownSize = files.any { it.sizeBytes < 0L }
        val storage = snapshot.storage
        if (storage != null && storage.maxBytes > 0L) {
            if (knownSum > storage.maxBytes) {
                clearStatusDialogueRevert()
                _state.update {
                    it.copy(
                        confirmingFifoUpload = false,
                        dialogue = line(DialogueAction.UPLOAD_FAIL),
                        errorMessage = "단일 묶음 상한을 초과했습니다 (413)",
                        noticeMessage = null,
                    )
                }
                return
            }
            if (!bypassFifoConfirm && !hasUnknownSize && storage.usedBytes + knownSum > storage.maxBytes) {
                _state.update {
                    it.copy(
                        confirmingFifoUpload = true,
                        errorMessage = null,
                        noticeMessage = null,
                    )
                }
                return
            }
        }
        val serverUrl = snapshot.serverUrl
        val title = snapshot.titleInput.trim().ifEmpty { null }
        val memo = snapshot.memoInput.trim().ifEmpty { null }
        val knownTotal = if (hasUnknownSize) -1L else knownSum
        val token = ++uploadToken
        _state.update {
            it.copy(
                isUploading = true,
                confirmingFifoUpload = false,
                emptyUploadWarning = false,
                uploadProgress = TransferProgress("업로드", 0L, knownTotal),
                errorMessage = null,
                noticeMessage = null,
            )
        }
        uploadJob = viewModelScope.launch {
            var activeUrl = serverUrl
            var bytesSent = 0L
            try {
                val uploadAction: suspend (String) -> com.arieldrop.app.core.model.UploadBundleResponse = { url ->
                    withContext(ioDispatcher) {
                        backendClient.uploadBundle(url, deviceId, title, memo, files, uploadSourceReader) { progress ->
                            bytesSent = maxOf(bytesSent, progress.bytesTransferred)
                            _state.update {
                                if (it.isUploading && uploadToken == token) it.copy(uploadProgress = progress) else it
                            }
                        }
                    }
                }
                val response = try {
                    uploadAction(activeUrl)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    // Only retry upload on another port when no payload bytes were written yet.
                    if (bytesSent == 0L) {
                        val fallback = tryFallbackServerPort(activeUrl, e) ?: throw e
                        activeUrl = fallback
                        uploadAction(fallback)
                    } else {
                        throw e
                    }
                }
                if (uploadToken != token) return@launch
                val uploadedUris = files.mapTo(HashSet()) { it.uriString }
                val stillCurrent = isCurrent(activeUrl, deviceId)
                if (stillCurrent) {
                    // Invalidate a list request that started before this upload finished.
                    loadJob?.cancel()
                    loadGeneration++
                }
                _state.update {
                    val cleared = it.copy(
                        uploadFiles = it.uploadFiles.filterNot { draft -> draft.uriString in uploadedUris },
                        titleInput = "",
                        memoInput = "",
                        isUploading = false,
                        uploadProgress = null,
                        confirmingFifoUpload = false,
                    )
                    if (!stillCurrent) {
                        cleared
                    } else {
                        val removed = response.evictedBundleIds.toSet() + response.bundle.id
                        cleared.copy(
                            storage = response.storage,
                            bundles = listOf(response.bundle) + it.bundles.filterNot { b -> b.id in removed },
                            bundleTotal = response.storage.bundleCount,
                            isLoadingData = false,
                            noticeMessage = null,
                        )
                    }
                }
                if (stillCurrent) {
                    val statusText = if (response.evictedBundleIds.isNotEmpty()) {
                        "업로드를 마쳤어요. 오래된 묶음 ${response.evictedBundleIds.size}개를 정리했어요."
                    } else {
                        "업로드를 마쳤어요."
                    }
                    showTemporaryStatusDialogue(
                        text = statusText,
                        expr = ArielExpression.SMILE,
                        restoreTo = line(DialogueAction.UPLOAD_SUCCESS),
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (uploadToken == token && isCurrent(activeUrl, deviceId)) {
                    val revoked = handleRevoked(e)
                    val pending = !revoked && handlePendingForbidden(e)
                    if (!revoked) {
                        clearStatusDialogueRevert()
                        _state.update {
                            it.copy(
                                dialogue = line(DialogueAction.UPLOAD_FAIL),
                                errorMessage = if (pending) "기기 승인이 필요합니다 (403)" else describeError(e, FailureContext.UPLOAD),
                                noticeMessage = null,
                            )
                        }
                    }
                }
            } finally {
                if (uploadToken == token) {
                    uploadJob = null
                    _state.update { it.copy(isUploading = false, uploadProgress = null) }
                }
            }
        }
    }

    private fun requestDownload(request: DownloadRequest) {
        if (_state.value.activeDownload != null) return
        if (needsLegacyStoragePermission()) {
            pendingDownload = request
            effectChannel.trySend(ArielEffect.RequestLegacyStoragePermission)
            return
        }
        runDownload(request, downloadDestination)
    }

    private fun onLegacyPermissionResult(granted: Boolean) {
        val request = pendingDownload ?: return
        if (granted) {
            pendingDownload = null
            if (_state.value.activeDownload == null) runDownload(request, downloadDestination)
            return
        }
        val canFallbackSaf = when (request) {
            is DownloadRequest.One, is DownloadRequest.Zip -> safDocumentDestinationFactory != null
            is DownloadRequest.All -> safTreeDestinationFactory != null
        }
        if (!canFallbackSaf) {
            pendingDownload = null
            _state.update { it.copy(errorMessage = "저장 권한이 필요합니다", noticeMessage = null) }
            return
        }
        when (request) {
            is DownloadRequest.One -> effectChannel.trySend(
                ArielEffect.LaunchSafCreateDocument(
                    DownloadFilenameHelper.sanitizeDownloadFilename(request.file.originalName),
                ),
            )
            is DownloadRequest.Zip -> {
                val baseName = request.bundle.title?.trim()?.takeIf { it.isNotEmpty() }
                    ?: "bundle-${request.bundle.id.take(8)}"
                val zipName = if (baseName.endsWith(".zip", ignoreCase = true)) baseName else "$baseName.zip"
                effectChannel.trySend(
                    ArielEffect.LaunchSafCreateDocument(
                        DownloadFilenameHelper.sanitizeDownloadFilename(zipName),
                    ),
                )
            }
            is DownloadRequest.All -> effectChannel.trySend(ArielEffect.LaunchSafOpenDocumentTree)
        }
    }

    private fun onSafCreateDocumentResult(uriString: String?) {
        val request = pendingDownload ?: return
        if (request is DownloadRequest.All) return
        pendingDownload = null
        if (uriString.isNullOrBlank()) {
            _state.update { it.copy(errorMessage = null, noticeMessage = null) }
            showTemporaryStatusDialogue("다운로드를 취소했어요.", ArielExpression.DEFAULT)
            return
        }
        val factory = safDocumentDestinationFactory ?: return
        if (_state.value.activeDownload == null) {
            runDownload(request, factory(uriString))
        }
    }

    private fun onSafOpenTreeResult(treeUriString: String?) {
        val request = pendingDownload ?: return
        if (request !is DownloadRequest.All) return
        pendingDownload = null
        if (treeUriString.isNullOrBlank()) {
            _state.update { it.copy(errorMessage = null, noticeMessage = null) }
            showTemporaryStatusDialogue("다운로드를 취소했어요.", ArielExpression.DEFAULT)
            return
        }
        val factory = safTreeDestinationFactory ?: return
        if (_state.value.activeDownload == null) {
            runDownload(request, factory(treeUriString))
        }
    }

    private fun runDownload(request: DownloadRequest, targetDestination: DownloadDestination) {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId
        if (deviceId == null || snapshot.deviceStatus != DeviceStatus.APPROVED) {
            viewModelScope.launch(ioDispatcher) { targetDestination.cleanupOnFailure() }
            _state.update { it.copy(errorMessage = "기기 승인이 필요합니다", noticeMessage = null) }
            return
        }
        val serverUrl = snapshot.serverUrl
        val token = ++downloadToken
        val (bundleId, initial, action) = when (request) {
            is DownloadRequest.One -> Triple(
                request.file.bundleId,
                TransferProgress(request.file.originalName, 0L, request.file.size),
                DialogueAction.DL_ONE,
            )
            is DownloadRequest.All -> Triple(
                request.bundle.id,
                TransferProgress("한 번에 다운로드", 0L, request.bundle.totalSize),
                DialogueAction.DL_ALL,
            )
            is DownloadRequest.Zip -> Triple(
                request.bundle.id,
                TransferProgress("ZIP으로 다운로드", 0L, -1L),
                DialogueAction.DL_ZIP,
            )
        }
        clearStatusDialogueRevert()
        _state.update {
            it.copy(
                activeDownload = ActiveDownload(token, bundleId, initial),
                deleteTarget = if (it.deleteTarget?.id == bundleId) null else it.deleteTarget,
                dialogue = line(action),
                errorMessage = null,
                noticeMessage = null,
            )
        }
        var bytesWritten = 0L
        val onProgress: (TransferProgress) -> Unit = { progress ->
            bytesWritten = maxOf(bytesWritten, progress.bytesTransferred)
            _state.update {
                val active = it.activeDownload
                if (active?.token == token) it.copy(activeDownload = active.copy(progress = progress)) else it
            }
        }
        viewModelScope.launch {
            var activeUrl = serverUrl
            suspend fun performDownload(url: String): Pair<String?, String?> = withContext(ioDispatcher) {
                var statusAnnouncement: String? = null
                var failure: String? = null
                when (request) {
                    is DownloadRequest.One -> {
                        val file = request.file
                        val saved = backendClient.downloadFile(
                            url, deviceId, file.id, file.originalName, file.mimeType,
                            file.size, targetDestination, onProgress,
                        )
                        statusAnnouncement = "${saved.fileName} 다운로드를 마쳤어요."
                    }
                    is DownloadRequest.Zip -> {
                        val saved = backendClient.downloadArchive(
                            url, deviceId, request.bundle, targetDestination, onProgress,
                        )
                        statusAnnouncement = "${saved.fileName} 다운로드를 마쳤어요."
                    }
                    is DownloadRequest.All -> {
                        val report = backendClient.downloadAllFiles(
                            url, deviceId, request.bundle, targetDestination, onProgress,
                        )
                        if (report.failedFiles.isEmpty()) {
                            statusAnnouncement = "${report.savedCount}개의 파일을 다운로드했어요."
                        } else {
                            failure = "${report.totalCount}개 중 ${report.savedCount}개 다운로드\n실패: " +
                                report.failedFiles.joinToString(", ") { "${it.first} (${it.second})" }
                        }
                    }
                }
                statusAnnouncement to failure
            }

            try {
                val (statusAnnouncement, failure) = try {
                    performDownload(activeUrl)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    // Retry on a discovered port only before any bytes have been written to the destination.
                    if (bytesWritten == 0L) {
                        val fallback = tryFallbackServerPort(activeUrl, e) ?: throw e
                        activeUrl = fallback
                        performDownload(fallback)
                    } else {
                        throw e
                    }
                }
                if (isCurrent(activeUrl, deviceId)) {
                    _state.update { it.copy(noticeMessage = null, errorMessage = failure) }
                    val announcement = statusAnnouncement
                    if (announcement != null) {
                        showTemporaryStatusDialogue(announcement, ArielExpression.SMILE)
                    }
                }
            } catch (e: CancellationException) {
                withContext(ioDispatcher + NonCancellable) { targetDestination.cleanupOnFailure() }
                throw e
            } catch (e: Exception) {
                withContext(ioDispatcher + NonCancellable) { targetDestination.cleanupOnFailure() }
                if (isCurrent(activeUrl, deviceId) && !handleRevoked(e)) {
                    handlePendingForbidden(e)
                    _state.update {
                        it.copy(errorMessage = describeError(e, FailureContext.DOWNLOAD), noticeMessage = null)
                    }
                }
            } finally {
                _state.update {
                    if (it.activeDownload?.token == token) it.copy(activeDownload = null) else it
                }
            }
        }
    }

    private fun askDelete(bundle: BundleDto) {
        val current = _state.value
        if (current.isDeleting || current.activeDownload?.bundleId == bundle.id) return
        clearStatusDialogueRevert()
        _state.update {
            it.copy(
                deleteTarget = bundle,
                dialogue = line(DialogueAction.ASK_DELETE),
                errorMessage = null,
                noticeMessage = null,
            )
        }
    }

    private fun cancelDelete() {
        val current = _state.value
        if (current.deleteTarget == null || current.isDeleting) return
        clearStatusDialogueRevert()
        _state.update { it.copy(deleteTarget = null, dialogue = line(DialogueAction.CANCEL_DELETE)) }
    }

    private fun confirmDelete() {
        val snapshot = _state.value
        val target = snapshot.deleteTarget ?: return
        if (snapshot.isDeleting || snapshot.activeDownload?.bundleId == target.id) return
        val deviceId = snapshot.deviceId
        if (deviceId == null || snapshot.deviceStatus != DeviceStatus.APPROVED) {
            _state.update { it.copy(deleteTarget = null, errorMessage = "기기 승인이 필요합니다") }
            return
        }
        val serverUrl = snapshot.serverUrl
        _state.update { it.copy(isDeleting = true) }
        viewModelScope.launch {
            var activeUrl = serverUrl
            try {
                val (resolvedUrl, response) = executeWithPortFallback(
                    initialUrl = activeUrl,
                    onSwitched = { activeUrl = it },
                ) { url ->
                    withContext(ioDispatcher) { backendClient.deleteBundle(url, deviceId, target.id) }
                }
                activeUrl = resolvedUrl
                if (isCurrent(activeUrl, deviceId)) {
                    loadJob?.cancel()
                    loadGeneration++
                    _state.update {
                        it.copy(
                            bundles = it.bundles.filterNot { b -> b.id == response.id },
                            bundleTotal = response.storage.bundleCount,
                            storage = response.storage,
                            isLoadingData = false,
                            noticeMessage = null,
                            errorMessage = null,
                        )
                    }
                    showTemporaryStatusDialogue(
                        text = "묶음을 삭제했어요.",
                        expr = ArielExpression.SMILE,
                        restoreTo = line(DialogueAction.DONE_DELETE),
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (isCurrent(activeUrl, deviceId) && !handleRevoked(e)) {
                    _state.update { it.copy(errorMessage = describeError(e), noticeMessage = null) }
                }
            } finally {
                _state.update { it.copy(deleteTarget = null, isDeleting = false) }
            }
        }
    }

    private fun resetAppUpdate() {
        updateCheckJob?.cancel()
        updateCheckJob = null
        updateCheckGeneration++
        updateDownloadJob?.cancel()
        updateDownloadJob = null
        updateDownloadToken++
        autoUpdateCheckedKey = null
        preferencesStore.clearPendingAppUpdateInstall()
        _state.update {
            it.copy(
                appUpdate = AppUpdateUiState(
                    currentVersionCode = currentVersionCode,
                    currentVersionName = currentVersionName,
                ),
            )
        }
    }

    private fun resumePendingInstallIfNeeded() {
        val pending = preferencesStore.getPendingAppUpdateInstall() ?: return
        if (pending.versionCode <= currentVersionCode) {
            preferencesStore.clearPendingAppUpdateInstall()
            return
        }
        if (_state.value.deviceStatus != DeviceStatus.APPROVED) return
        viewModelScope.launch {
            val verifiedPath = withContext(ioDispatcher) {
                if (appUpdateInstaller.canRequestPackageInstalls() &&
                    appUpdateInstaller.hasVerifiedApk(pending.versionCode, pending.sha256)
                ) {
                    appUpdateInstaller.apkFileFor(pending.versionCode).absolutePath
                } else {
                    null
                }
            }
            preferencesStore.clearPendingAppUpdateInstall()
            if (verifiedPath != null) {
                _state.update {
                    it.copy(
                        appUpdate = it.appUpdate.copy(
                            readyApkPath = verifiedPath,
                            readyVersionCode = pending.versionCode,
                            awaitingInstallPermission = false,
                            statusMessage = "v${pending.versionName} 설치 창을 열었습니다",
                            errorMessage = null,
                        ),
                    )
                }
                effectChannel.trySend(ArielEffect.LaunchApkInstaller(verifiedPath))
            }
        }
    }

    private fun maybeAutoCheckAppUpdate() {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return
        if (snapshot.deviceStatus != DeviceStatus.APPROVED) return
        val key = "${snapshot.serverUrl}|$deviceId"
        if (autoUpdateCheckedKey == key) return
        autoUpdateCheckedKey = key
        checkAppUpdate(manual = false)
    }

    private fun checkAppUpdate(manual: Boolean) {
        val snapshot = _state.value
        if (snapshot.appUpdate.isDownloading) return
        val deviceId = snapshot.deviceId
        if (deviceId == null || snapshot.deviceStatus != DeviceStatus.APPROVED) {
            if (manual) {
                _state.update {
                    it.copy(
                        appUpdate = it.appUpdate.copy(
                            statusMessage = null,
                            errorMessage = "기기 승인 후 업데이트를 확인할 수 있습니다",
                        ),
                    )
                }
            }
            return
        }

        val serverUrl = snapshot.serverUrl
        updateCheckJob?.cancel()
        val generation = ++updateCheckGeneration
        _state.update {
            it.copy(
                appUpdate = it.appUpdate.copy(
                    isChecking = true,
                    errorMessage = if (manual) null else it.appUpdate.errorMessage,
                    statusMessage = if (manual) null else it.appUpdate.statusMessage,
                ),
            )
        }

        updateCheckJob = viewModelScope.launch {
            var activeUrl = serverUrl
            try {
                val (resolvedUrl, response) = executeWithPortFallback(
                    initialUrl = activeUrl,
                    onSwitched = { activeUrl = it },
                ) { url ->
                    withContext(ioDispatcher) {
                        backendClient.checkAppUpdate(url, deviceId)
                    }
                }
                activeUrl = resolvedUrl
                if (generation != updateCheckGeneration || !isCurrent(activeUrl, deviceId)) return@launch

                val release = response.release?.takeIf { response.available && it.versionCode > currentVersionCode }
                if (release != null) {
                    val cachedPath = withContext(ioDispatcher) {
                        appUpdateInstaller.cleanupStaleApks(keepVersionCode = release.versionCode)
                        if (appUpdateInstaller.hasVerifiedApk(release.versionCode, release.sha256)) {
                            appUpdateInstaller.apkFileFor(release.versionCode).absolutePath
                        } else {
                            null
                        }
                    }
                    if (generation != updateCheckGeneration || !isCurrent(activeUrl, deviceId)) return@launch
                    _state.update { current ->
                        val prev = current.appUpdate
                        val keepDismissed = !manual &&
                            prev.availableRelease?.versionCode == release.versionCode &&
                            prev.bannerDismissed
                        current.copy(
                            appUpdate = prev.copy(
                                isChecking = false,
                                checkedOnce = true,
                                availableRelease = release,
                                bannerDismissed = keepDismissed,
                                readyApkPath = cachedPath,
                                readyVersionCode = if (cachedPath != null) release.versionCode else null,
                                statusMessage = "새 버전 v${release.versionName} (${release.versionCode})이 있습니다",
                                errorMessage = null,
                            ),
                        )
                    }
                } else {
                    withContext(ioDispatcher) { appUpdateInstaller.cleanupStaleApks(keepVersionCode = null) }
                    if (generation != updateCheckGeneration || !isCurrent(activeUrl, deviceId)) return@launch
                    _state.update { current ->
                        current.copy(
                            appUpdate = current.appUpdate.copy(
                                isChecking = false,
                                checkedOnce = true,
                                availableRelease = null,
                                bannerDismissed = false,
                                readyApkPath = null,
                                readyVersionCode = null,
                                awaitingInstallPermission = false,
                                statusMessage = if (manual) {
                                    if (response.available) "이미 최신 버전입니다" else "등록된 업데이트가 없습니다"
                                } else {
                                    null
                                },
                                errorMessage = null,
                            ),
                        )
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (generation != updateCheckGeneration || !isCurrent(activeUrl, deviceId)) return@launch
                if (handleRevoked(e)) return@launch
                handlePendingForbidden(e)
                _state.update { current ->
                    current.copy(
                        appUpdate = current.appUpdate.copy(
                            isChecking = false,
                            checkedOnce = if (manual) true else current.appUpdate.checkedOnce,
                            statusMessage = if (manual) null else current.appUpdate.statusMessage,
                            errorMessage = if (manual) describeUpdateError(e, isDownload = false) else current.appUpdate.errorMessage,
                        ),
                    )
                }
            } finally {
                if (generation == updateCheckGeneration) {
                    _state.update { it.copy(appUpdate = it.appUpdate.copy(isChecking = false)) }
                }
            }
        }
    }

    private fun startAppUpdate() {
        val snapshot = _state.value
        val update = snapshot.appUpdate
        val initialRelease = update.availableRelease ?: return
        if (update.isDownloading) return
        val deviceId = snapshot.deviceId
        if (deviceId == null || snapshot.deviceStatus != DeviceStatus.APPROVED) {
            _state.update {
                it.copy(
                    appUpdate = it.appUpdate.copy(
                        errorMessage = "기기 승인 후 업데이트할 수 있습니다",
                        statusMessage = null,
                    ),
                )
            }
            return
        }

        // Cancel any in-flight update check so cleanupStaleApks cannot race with the active .part file.
        updateCheckJob?.cancel()
        updateCheckJob = null
        updateCheckGeneration++

        val serverUrl = snapshot.serverUrl
        val token = ++updateDownloadToken
        _state.update {
            it.copy(
                appUpdate = it.appUpdate.copy(
                    isChecking = false,
                    isDownloading = true,
                    bannerDismissed = false,
                    downloadProgress = TransferProgress(initialRelease.fileName, 0L, initialRelease.size),
                    errorMessage = null,
                    statusMessage = "업데이트 APK를 준비하는 중입니다",
                ),
            )
        }

        updateDownloadJob = viewModelScope.launch {
            var activeUrl = serverUrl
            try {
                // Re-fetch latest metadata before downloading so a newly published APK does not fail hash checks.
                val (resolvedUrl, latestResponse) = executeWithPortFallback(
                    initialUrl = activeUrl,
                    onSwitched = { activeUrl = it },
                ) { url ->
                    withContext(ioDispatcher) {
                        backendClient.checkAppUpdate(url, deviceId)
                    }
                }
                activeUrl = resolvedUrl
                if (updateDownloadToken != token || !isCurrent(activeUrl, deviceId)) return@launch

                val release = latestResponse.release?.takeIf {
                    latestResponse.available && it.versionCode > currentVersionCode
                }
                if (release == null) {
                    withContext(ioDispatcher) { appUpdateInstaller.cleanupStaleApks(keepVersionCode = null) }
                    if (updateDownloadToken != token || !isCurrent(activeUrl, deviceId)) return@launch
                    preferencesStore.clearPendingAppUpdateInstall()
                    _state.update { current ->
                        current.copy(
                            appUpdate = current.appUpdate.copy(
                                isDownloading = false,
                                downloadProgress = null,
                                availableRelease = null,
                                readyApkPath = null,
                                readyVersionCode = null,
                                awaitingInstallPermission = false,
                                statusMessage = if (latestResponse.available) "이미 최신 버전입니다" else "등록된 업데이트가 없습니다",
                                errorMessage = null,
                            ),
                        )
                    }
                    return@launch
                }

                if (release != initialRelease) {
                    _state.update { current ->
                        if (updateDownloadToken == token) {
                            current.copy(
                                appUpdate = current.appUpdate.copy(
                                    availableRelease = release,
                                    downloadProgress = TransferProgress(release.fileName, 0L, release.size),
                                ),
                            )
                        } else {
                            current
                        }
                    }
                }

                val apkFile = withContext(ioDispatcher) {
                    if (appUpdateInstaller.hasVerifiedApk(release.versionCode, release.sha256)) {
                        appUpdateInstaller.apkFileFor(release.versionCode)
                    } else {
                        val target = appUpdateInstaller.apkFileFor(release.versionCode)
                        val downloaded = backendClient.downloadAppUpdateApk(
                            serverUrl = activeUrl,
                            deviceId = deviceId,
                            expectedSha256 = release.sha256,
                            expectedSize = release.size,
                            destinationFile = target,
                            onProgress = { progress ->
                                _state.update { current ->
                                    if (updateDownloadToken == token && current.appUpdate.isDownloading) {
                                        current.copy(
                                            appUpdate = current.appUpdate.copy(
                                                downloadProgress = progress,
                                                statusMessage = "업데이트 APK를 내려받는 중입니다",
                                            ),
                                        )
                                    } else {
                                        current
                                    }
                                }
                            },
                        )
                        appUpdateInstaller.cleanupStaleApks(keepVersionCode = release.versionCode)
                        downloaded
                    }
                }
                if (updateDownloadToken != token || !isCurrent(activeUrl, deviceId)) return@launch
                deliverInstallOrRequestPermission(apkFile.absolutePath, release)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (updateDownloadToken != token || !isCurrent(activeUrl, deviceId)) return@launch
                if (handleRevoked(e)) return@launch
                handlePendingForbidden(e)
                _state.update { current ->
                    current.copy(
                        appUpdate = current.appUpdate.copy(
                            isDownloading = false,
                            downloadProgress = null,
                            statusMessage = null,
                            errorMessage = describeUpdateError(e, isDownload = true),
                        ),
                    )
                }
            } finally {
                if (updateDownloadToken == token) {
                    _state.update { current ->
                        current.copy(
                            appUpdate = current.appUpdate.copy(
                                isDownloading = false,
                                downloadProgress = null,
                            ),
                        )
                    }
                }
            }
        }
    }

    private fun deliverInstallOrRequestPermission(apkPath: String, release: AppReleaseDto) {
        if (appUpdateInstaller.canRequestPackageInstalls()) {
            preferencesStore.clearPendingAppUpdateInstall()
            _state.update {
                it.copy(
                    appUpdate = it.appUpdate.copy(
                        isDownloading = false,
                        downloadProgress = null,
                        readyApkPath = apkPath,
                        readyVersionCode = release.versionCode,
                        awaitingInstallPermission = false,
                        statusMessage = "v${release.versionName} 설치 창을 열었습니다",
                        errorMessage = null,
                    ),
                )
            }
            effectChannel.trySend(ArielEffect.LaunchApkInstaller(apkPath))
        } else {
            preferencesStore.savePendingAppUpdateInstall(
                PendingAppUpdateInstall(
                    versionCode = release.versionCode,
                    versionName = release.versionName,
                    sha256 = release.sha256,
                ),
            )
            _state.update {
                it.copy(
                    appUpdate = it.appUpdate.copy(
                        isDownloading = false,
                        downloadProgress = null,
                        readyApkPath = apkPath,
                        readyVersionCode = release.versionCode,
                        awaitingInstallPermission = true,
                        statusMessage = "알 수 없는 앱 설치 권한을 허용하면 설치를 이어갑니다",
                        errorMessage = null,
                    ),
                )
            }
            effectChannel.trySend(ArielEffect.RequestInstallPackagesPermission)
        }
    }

    private fun cancelAppUpdate() {
        if (!_state.value.appUpdate.isDownloading) return
        updateDownloadToken++
        updateDownloadJob?.cancel()
        updateDownloadJob = null
        preferencesStore.clearPendingAppUpdateInstall()
        _state.update {
            it.copy(
                appUpdate = it.appUpdate.copy(
                    isDownloading = false,
                    downloadProgress = null,
                    statusMessage = "업데이트 다운로드를 취소했습니다",
                    errorMessage = null,
                ),
            )
        }
    }

    private fun onInstallPermissionResult() {
        val update = _state.value.appUpdate
        if (!update.awaitingInstallPermission) return
        val release = update.availableRelease
        val apkPath = update.readyApkPath
        if (release != null && apkPath != null && appUpdateInstaller.canRequestPackageInstalls()) {
            viewModelScope.launch {
                val stillValid = withContext(ioDispatcher) {
                    appUpdateInstaller.hasVerifiedApk(release.versionCode, release.sha256)
                }
                preferencesStore.clearPendingAppUpdateInstall()
                if (stillValid) {
                    _state.update {
                        it.copy(
                            appUpdate = it.appUpdate.copy(
                                awaitingInstallPermission = false,
                                statusMessage = "v${release.versionName} 설치 창을 열었습니다",
                                errorMessage = null,
                            ),
                        )
                    }
                    effectChannel.trySend(ArielEffect.LaunchApkInstaller(apkPath))
                } else {
                    _state.update {
                        it.copy(
                            appUpdate = it.appUpdate.copy(
                                awaitingInstallPermission = false,
                                readyApkPath = null,
                                readyVersionCode = null,
                                statusMessage = null,
                                errorMessage = null,
                            ),
                        )
                    }
                    startAppUpdate()
                }
            }
        } else {
            preferencesStore.clearPendingAppUpdateInstall()
            _state.update {
                it.copy(
                    appUpdate = it.appUpdate.copy(
                        awaitingInstallPermission = false,
                        statusMessage = null,
                        errorMessage = "알 수 없는 앱 설치 권한이 허용되지 않았습니다",
                    ),
                )
            }
        }
    }

    private fun onApkInstallerLaunchFailed() {
        _state.update {
            it.copy(
                appUpdate = it.appUpdate.copy(
                    statusMessage = null,
                    errorMessage = "설치 창을 열지 못했습니다",
                ),
            )
        }
    }

    private fun describeUpdateError(error: Throwable, isDownload: Boolean): String = when {
        error is ArielApiException && error.statusCode == 404 -> "서버에 등록된 업데이트가 없습니다"
        error is ArielApiException -> describeError(error)
        error is IOException && !error.message.isNullOrBlank() &&
            (error.message!!.contains("무결성") || error.message!!.contains("크기") || error.message!!.contains("해시")) ->
            error.message!!
        error is IOException && isDownload -> "업데이트 APK를 내려받지 못했습니다"
        error is IOException -> "업데이트 정보를 확인하지 못했습니다"
        else -> "업데이트 처리 중 오류가 발생했습니다"
    }

    private enum class FailureContext {
        GENERAL,
        UPLOAD,
        DOWNLOAD,
    }

    private fun describeError(error: Throwable, context: FailureContext = FailureContext.GENERAL): String = when {
        error is ArielApiException -> when (error.statusCode) {
            401 -> if (error.code == "TIMESTAMP_EXPIRED") {
                "기기 시간이 서버와 60초 이상 차이 나 인증이 만료됐습니다 (401)"
            } else {
                "기기 인증에 실패했습니다 (401)"
            }
            403 -> if (error.code == "DEVICE_PENDING") "기기 승인이 필요합니다 (403)" else "접근 권한이 없습니다 (403)"
            404 -> "대상을 찾을 수 없습니다 (404)"
            413 -> "용량 제한을 초과했습니다 (413)"
            429 -> "요청이 너무 많습니다. 잠시 후 다시 시도하세요 (429)"
            else -> "서버 오류가 발생했습니다 (${error.statusCode})"
        }
        error is SecurityException -> "파일 접근 권한이 없습니다"
        error is FileNotFoundException && context == FailureContext.UPLOAD -> "선택한 파일을 읽을 수 없습니다"
        error is FileNotFoundException && context == FailureContext.DOWNLOAD -> "저장 위치에 접근할 수 없습니다"
        error is IOException && context == FailureContext.DOWNLOAD -> "네트워크 또는 저장 공간 오류가 발생했습니다"
        error is IOException -> "네트워크 오류가 발생했습니다"
        else -> "요청을 처리하지 못했습니다"
    }

    companion object {
        const val POLL_INTERVAL_MS = 5_000L
        const val STATUS_DIALOGUE_DURATION_MS = 4_000L
        const val TITLE_MAX_LENGTH = 200
        const val MEMO_MAX_LENGTH = 4000
        const val DEVICE_NAME_MAX_LENGTH = 100
        const val MANY_FILES_THRESHOLD = 10
        const val STORAGE_HIGH_RATIO = 0.85f
        val DEFAULT_FALLBACK_PORTS = listOf(10000, 8443, 443)
        private const val PAGE_SIZE = 50

        fun factory(
            dependencies: ArielAppDependencies,
            needsLegacyStoragePermission: () -> Boolean,
            safDocumentDestinationFactory: ((String) -> DownloadDestination)? = null,
            safTreeDestinationFactory: ((String) -> DownloadDestination)? = null,
        ): ViewModelProvider.Factory = viewModelFactory {
            initializer {
                ArielViewModel(
                    keyStore = dependencies.keyStore,
                    preferencesStore = dependencies.preferencesStore,
                    backendClient = dependencies.backendClient,
                    dialogueEngine = dependencies.dialogueEngine,
                    uploadSourceReader = dependencies.uploadSourceReader,
                    downloadDestination = dependencies.downloadDestination,
                    needsLegacyStoragePermission = needsLegacyStoragePermission,
                    safDocumentDestinationFactory = safDocumentDestinationFactory,
                    safTreeDestinationFactory = safTreeDestinationFactory,
                    appUpdateInstaller = dependencies.appUpdateInstaller,
                )
            }
        }

        fun normalizeServerUrl(input: String, allowInsecureHttp: Boolean): String? {
            val uri = try {
                URI(input.trim())
            } catch (e: URISyntaxException) {
                return null
            }
            val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return null
            if (scheme != "https" && !(allowInsecureHttp && scheme == "http")) return null
            val host = uri.host?.takeIf { it.isNotBlank() }?.lowercase(Locale.ROOT) ?: return null
            if (uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null) return null
            if (uri.port == 0 || uri.port > 65535) return null
            val defaultPort = if (scheme == "https") 443 else 80
            val port = if (uri.port == -1 || uri.port == defaultPort) "" else ":${uri.port}"
            val path = uri.rawPath.orEmpty().trimEnd('/')
            return "$scheme://$host$port$path"
        }

        internal fun candidateFallbackUrls(
            serverUrl: String,
            ports: List<Int> = DEFAULT_FALLBACK_PORTS,
        ): List<String> {
            val uri = try {
                URI(serverUrl.trim())
            } catch (_: URISyntaxException) {
                return emptyList()
            }
            val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return emptyList()
            if (scheme != "https") return emptyList()
            val host = uri.host?.takeIf { it.isNotBlank() }?.lowercase(Locale.ROOT) ?: return emptyList()
            if (uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null) return emptyList()
            val currentPort = if (uri.port == -1) 443 else uri.port
            val path = uri.rawPath.orEmpty().trimEnd('/')
            return ports
                .filter { it in 1..65535 && it != currentPort }
                .distinct()
                .map { port ->
                    val portSuffix = if (port == 443) "" else ":$port"
                    "https://$host$portSuffix$path"
                }
        }

        internal fun isSameHttpsOriginHostAndPath(firstUrl: String, secondUrl: String): Boolean {
            return try {
                val a = URI(firstUrl.trim())
                val b = URI(secondUrl.trim())
                a.scheme.equals("https", ignoreCase = true) &&
                    b.scheme.equals("https", ignoreCase = true) &&
                    a.host.equals(b.host, ignoreCase = true) &&
                    a.rawPath.orEmpty().trimEnd('/') == b.rawPath.orEmpty().trimEnd('/')
            } catch (_: URISyntaxException) {
                false
            }
        }

        internal fun limitTrimmed(value: String, maxLength: Int): String {
            if (value.trim().length <= maxLength) return value
            val trimmed = value.trim()
            var end = maxLength
            if (Character.isHighSurrogate(trimmed[end - 1])) end--
            return trimmed.substring(0, end)
        }

        internal fun mergeDrafts(
            existing: List<UploadFileDraft>,
            incoming: List<UploadFileDraft>,
        ): List<UploadFileDraft> = (existing + incoming).distinctBy { it.uriString }
    }
}
