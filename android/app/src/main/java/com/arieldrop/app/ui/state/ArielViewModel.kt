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
import com.arieldrop.app.core.contracts.DirectShareShortcuts
import com.arieldrop.app.core.contracts.DirectTransferWorkScheduler
import com.arieldrop.app.core.contracts.DocumentLoader
import com.arieldrop.app.core.contracts.DownloadDestination
import com.arieldrop.app.core.contracts.FcmTokenProvider
import com.arieldrop.app.core.contracts.NoOpAppUpdateInstaller
import com.arieldrop.app.core.contracts.NoOpDirectShareShortcuts
import com.arieldrop.app.core.contracts.NoOpDirectTransferWorkScheduler
import com.arieldrop.app.core.contracts.NoOpFcmTokenProvider
import com.arieldrop.app.core.contracts.UploadSourceReader
import com.arieldrop.app.core.direct.DirectFileSaver
import com.arieldrop.app.core.direct.DirectTransferReceiveExecutor
import com.arieldrop.app.core.direct.DirectTransferReceiveResult
import com.arieldrop.app.core.direct.MediaStoreDirectFileSaver
import com.arieldrop.app.core.model.AppReleaseDto
import com.arieldrop.app.core.model.ArielApiException
import com.arieldrop.app.core.model.ArielExpression
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.BundleSearchCategory
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DialogueAction
import com.arieldrop.app.core.model.DialogueLine
import com.arieldrop.app.core.model.DirectTransferStatus
import com.arieldrop.app.core.model.DirectTransferTargetDto
import com.arieldrop.app.core.model.EvictionDto
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.PendingAppUpdateInstall
import com.arieldrop.app.core.model.PublicDeviceDto
import com.arieldrop.app.core.model.ShareAddressDto
import com.arieldrop.app.core.model.ShareAddressMode
import com.arieldrop.app.core.model.ShareDto
import com.arieldrop.app.core.model.StorageDto
import com.arieldrop.app.core.model.StorageListResponse
import com.arieldrop.app.core.model.StorageStatsDto
import com.arieldrop.app.core.model.StoredDeviceRegistration
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.core.network.snsErrorMessage
import com.arieldrop.app.core.sns.SnsLoginProvider
import com.arieldrop.app.core.sns.SnsService
import com.arieldrop.app.core.sns.SnsUrlParser
import com.arieldrop.app.core.model.VideoManifestDto
import com.arieldrop.app.core.model.formatWithKoreanRo
import java.io.File
import com.arieldrop.app.core.network.SHARE_ADDRESS_MISSING
import com.arieldrop.app.core.network.SHARE_LIMIT_BELOW_USED
import com.arieldrop.app.core.network.SHARE_NOT_FOUND
import com.arieldrop.app.core.network.STORAGE_NOT_FOUND
import com.arieldrop.app.core.network.apiErrorMessage
import com.arieldrop.app.core.network.bundleEditErrorMessage
import com.arieldrop.app.core.network.requiredEviction
import com.arieldrop.app.core.network.shareAddressFailure
import com.arieldrop.app.core.storage.DownloadFilenameHelper
import com.arieldrop.app.core.video.VideoNetworkType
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
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.flow.updateAndGet
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.FileNotFoundException
import java.io.IOException
import java.net.URI
import java.io.InterruptedIOException
import java.net.ConnectException
import java.net.URISyntaxException
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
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
    private val fcmTokenProvider: FcmTokenProvider = NoOpFcmTokenProvider,
    private val directTransferScheduler: DirectTransferWorkScheduler = NoOpDirectTransferWorkScheduler,
    private val directReceiveCacheDir: File = File(System.getProperty("java.io.tmpdir", "."), "ariel_direct_cache"),
    private val directReceiveFileSaverFactory: ((isAutoReceive: Boolean, treeUri: String?, folderLabel: String?) -> DirectFileSaver?)? = null,
    private val needsNotificationPermission: () -> Boolean = { false },
    private val directShareShortcuts: DirectShareShortcuts = NoOpDirectShareShortcuts,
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
    private val bookmarkMutex = Mutex()
    private var pollJob: Job? = null
    private var loadJob: Job? = null
    private var seenJob: Job? = null
    private var evictionJob: Job? = null
    private var storageChangeJob: Job? = null
    private var uploadJob: Job? = null
    private var editSaveJob: Job? = null
    private var updateCheckJob: Job? = null
    private var updateDownloadJob: Job? = null
    private var directTargetsJob: Job? = null
    private var directSendJob: Job? = null
    private var directReceiveJob: Job? = null
    private var directInboxJob: Job? = null
    private var directInboxActionJob: Job? = null
    private var directSyncJob: Job? = null
    private var directReceiveToggleJob: Job? = null
    private var shareListJob: Job? = null
    private var shareAddressJob: Job? = null
    private var shareCheckJob: Job? = null
    private var snsSessionsJob: Job? = null
    private var statusDialogueRevertJob: Job? = null
    private var fallbackDialogue: DialogueLine? = null
    private var uploadToken = 0L
    private var editSaveToken = 0L
    private var directSendToken = 0L
    private var loadGeneration = 0L
    private var downloadToken = 0L
    private var updateCheckGeneration = 0L
    private var updateDownloadToken = 0L
    private var shareAddressVersion = 0L
    private var autoUpdateCheckedKey: String? = null
    private var pendingDownload: DownloadRequest? = null
    private var pendingEnableDirectReceiveAfterFolder = false
    private var pendingLegacyDirectReceive = false
    private var pendingLegacyInboxTransferId: String? = null
    private var pendingAcceptDirectReceiveAfterFolder = false
    private var pendingIncomingTransferIdToOpen: String? = null
    /** Which of the two kinds of shared files that wait for approval came last, and so opens then. */
    private var isLatestPendingShareDirect = false
    /** True when the user picked a specific Direct Share device shortcut whose presence must be verified. */
    private var explicitDirectTargetRequested = false
    private var hostActive = true

    private val uploadSnsQueue = SnsImportQueue(
        scope = viewModelScope,
        onBusyChanged = { busy -> updateUploadSns { it.busy(busy) } },
        onFinished = {},
        load = { url -> importSnsMedia(url, direct = false) },
    )
    private val directSnsQueue = SnsImportQueue(
        scope = viewModelScope,
        onBusyChanged = { busy ->
            _state.update { it.copy(directTransfer = it.directTransfer.copy(sns = it.directTransfer.sns.busy(busy))) }
        },
        onFinished = ::onDirectSnsImportFinished,
        load = { url -> importSnsMedia(url, direct = true) },
    )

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
                deviceModel = deviceModel,
                registeredDeviceName = registration?.deviceName,
                deviceStatus = registration?.status ?: DeviceStatus.UNREGISTERED,
                deviceId = registration?.deviceId,
                fingerprint = registration?.fingerprint,
                selectedStorageId = preferencesStore.getSelectedStorageId(serverUrl),
                appUpdate = AppUpdateUiState(
                    currentVersionCode = currentVersionCode,
                    currentVersionName = currentVersionName,
                ),
                settings = SettingsUiState(
                    directReceiveEnabled = preferencesStore.isDirectReceiveEnabled(),
                    saveFolderTreeUri = preferencesStore.getDirectReceiveTreeUri(),
                    saveFolderLabel = preferencesStore.getDirectReceiveFolderLabel(),
                    wifiStreamQuality = preferencesStore.getStreamQuality(VideoNetworkType.WIFI),
                    cellularStreamQuality = preferencesStore.getStreamQuality(VideoNetworkType.CELLULAR),
                ),
            ),
        )
        state = _state.asStateFlow()
        // The update card has no status line, so its results are spoken by Ariel while settings is open.
        viewModelScope.launch {
            _state.map { it.appUpdate.statusMessage }.distinctUntilChanged().collect { message ->
                if (message != null && _state.value.route == ScreenRoute.SETTINGS) {
                    showTemporaryStatusDialogue(message)
                }
            }
        }
        // A device that may not send must not stay listed in the share sheet.
        viewModelScope.launch {
            _state.map { it.deviceStatus }.distinctUntilChanged().collect { status ->
                if (status != DeviceStatus.APPROVED) directShareShortcuts.clear()
            }
        }
        releaseDroppedSnsJobs()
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
                    syncDirectTransferState()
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
                if (_state.value.deviceStatus == DeviceStatus.APPROVED) {
                    syncDirectTransferState()
                    if (_state.value.route == ScreenRoute.INBOX) refreshTransfers()
                }
            }
            ArielIntent.HostStopped -> {
                hostActive = false
                updatePolling()
            }
            is ArielIntent.ServerUrlChanged -> _state.update { it.copy(serverUrlInput = intent.value) }
            ArielIntent.SaveServerUrl -> saveServerUrl()
            is ArielIntent.DeviceNameChanged -> _state.update { it.copy(deviceNameInput = intent.value) }
            ArielIntent.RegisterDevice -> register()
            ArielIntent.RenameDevice -> renameDevice()
            ArielIntent.RefreshConnection -> refreshConnection()
            ArielIntent.PickFiles -> {
                if (canPickFiles()) effectChannel.trySend(ArielEffect.OpenFilePicker)
            }
            ArielIntent.PickMedia -> {
                if (canPickFiles()) effectChannel.trySend(ArielEffect.OpenMediaPicker)
            }
            is ArielIntent.FilesPicked -> onFilesPicked(intent.files)
            is ArielIntent.OnSharedFilesReceived -> onSharedFilesReceived(intent.files)
            is ArielIntent.OnDirectSharedFilesReceived ->
                onDirectSharedFilesReceived(intent.files, intent.targetDeviceId)
            is ArielIntent.RemoveFile -> removeUploadFiles { it.uriString == intent.uriString }
            ArielIntent.ClearUploadFiles -> {
                removeUploadFiles { true }
                removeUploadSnsFiles { true }
            }
            is ArielIntent.RemoveSnsFile -> removeUploadSnsFiles { it.key == intent.key }
            is ArielIntent.OnSharedSnsUrlReceived -> onSharedSnsUrlReceived(intent.url)
            is ArielIntent.OnDirectSharedSnsUrlReceived ->
                onDirectSharedSnsUrlReceived(intent.url, intent.targetDeviceId)
            ArielIntent.CancelSnsExtract -> uploadSnsQueue.cancel()
            ArielIntent.CancelDirectSnsExtract -> cancelDirectSnsImport()
            is ArielIntent.RemoveDirectSnsFile -> _state.update { current ->
                if (current.directTransfer.isSending) {
                    current
                } else {
                    current.copy(
                        directTransfer = current.directTransfer.copy(
                            sns = current.directTransfer.sns.without { it.key == intent.key },
                            errorMessage = null,
                        ),
                    )
                }
            }
            ArielIntent.OpenSnsSettings -> {
                navigate(ScreenRoute.SETTINGS)
                if (_state.value.route == ScreenRoute.SETTINGS) {
                    selectSettingsTab(SettingsTab.SERVER)
                    updateSnsSettings { it.copy(reveal = true) }
                }
            }
            is ArielIntent.SetSettingsTab -> {
                selectSettingsTab(intent.tab)
                // A later visit to the server tab must not pull up the keyboard again.
                updateShareAddress { it.copy(focusInput = false) }
            }
            ArielIntent.SnsSettingsRevealed -> updateSnsSettings { it.copy(reveal = false) }
            is ArielIntent.OpenSnsLogin -> {
                if (_state.value.deviceStatus == DeviceStatus.APPROVED) {
                    updateSnsSettings { it.copy(errorMessage = null) }
                    effectChannel.trySend(ArielEffect.LaunchSnsLogin(intent.provider))
                }
            }
            is ArielIntent.SnsLoginFinished -> loadSnsSessions(intent.errorMessage)
            is ArielIntent.DisconnectSnsSession -> disconnectSnsSession(intent.provider)
            is ArielIntent.TitleChanged -> _state.update {
                it.copy(titleInput = limitTrimmed(intent.value, TITLE_MAX_LENGTH))
            }
            is ArielIntent.MemoChanged -> _state.update {
                it.copy(memoInput = limitTrimmed(intent.value, MEMO_MAX_LENGTH))
            }
            is ArielIntent.UploadTagInputChanged -> _state.update { current ->
                when {
                    current.isUploading -> current
                    separatorCount(intent.value) > separatorCount(current.uploadTagInput) ->
                        current.withTypedTags(intent.value, keepLast = true)
                    else -> current.copy(uploadTagInput = intent.value, uploadTagError = null)
                }
            }
            ArielIntent.AddUploadTag -> _state.update { current ->
                if (current.isUploading) current else current.withTypedTags(current.uploadTagInput, keepLast = false)
            }
            is ArielIntent.PickUploadTagSuggestion -> _state.update { current ->
                if (current.isUploading) current else current.withPickedTag(intent.tag)
            }
            is ArielIntent.RemoveUploadTag -> _state.update { current ->
                if (current.isUploading) {
                    current
                } else {
                    current.copy(uploadTags = current.uploadTags - intent.tag, uploadTagError = null)
                }
            }
            ArielIntent.SubmitUpload -> submitUpload(evictionConfirmed = false)
            ArielIntent.CancelUploadEviction -> _state.update { it.copy(uploadEviction = null) }
            ArielIntent.ConfirmUploadEviction -> {
                if (_state.value.uploadEviction != null) submitUpload(evictionConfirmed = true)
            }
            ArielIntent.CancelUpload -> cancelUpload()
            is ArielIntent.DownloadZip -> requestDownload(DownloadRequest.Zip(intent.bundle))
            is ArielIntent.DownloadAll -> requestDownload(DownloadRequest.All(intent.bundle))
            is ArielIntent.DownloadOne -> requestDownload(DownloadRequest.One(intent.file))
            ArielIntent.RefreshDownloads -> refreshDownloads()
            is ArielIntent.LegacyStoragePermissionResult -> onLegacyPermissionResult(intent.granted)
            is ArielIntent.SafCreateDocumentResult -> onSafCreateDocumentResult(intent.uriString)
            is ArielIntent.SafOpenTreeResult -> onSafOpenTreeResult(intent.treeUriString)

            // A selection made in delete mode outlives every change of the search.
            is ArielIntent.SearchQueryChanged -> _state.update {
                // The tag category has its own editor.
                if (it.searchCategory == BundleSearchCategory.TAG) {
                    it
                } else {
                    it.copy(searchQuery = intent.query, searchDropdownOpen = false, searchSuggestOpen = false)
                }
            }
            is ArielIntent.SearchCategoryChanged -> _state.update { it.withSearchCategory(intent.category) }
            is ArielIntent.SetSearchDropdownOpen -> _state.update {
                it.copy(
                    searchDropdownOpen = intent.open,
                    searchSuggestOpen = it.searchSuggestOpen && !intent.open,
                )
            }
            is ArielIntent.SetSearchSuggestOpen -> _state.update {
                val open = intent.open && it.searchCategory == BundleSearchCategory.TAG
                it.copy(searchSuggestOpen = open, searchDropdownOpen = it.searchDropdownOpen && !open)
            }
            is ArielIntent.PickTagSuggestion -> _state.update { it.withPickedSearchTag(intent.tag) }
            is ArielIntent.SearchSlotChanged -> _state.update {
                it.withSearchSlotText(intent.slot, intent.text, intent.caret, intent.composing)
            }
            is ArielIntent.SearchSlotFocused -> _state.update {
                if (intent.slot in it.searchSlots.indices) it.copy(searchActiveSlot = intent.slot) else it
            }
            is ArielIntent.MoveSearchCaret -> _state.update { it.withSearchCaret(intent.slot, intent.offset) }
            ArielIntent.CommitSearchSlot -> _state.update { it.withCommittedSearchSlot() }
            is ArielIntent.RemoveSearchTag -> _state.update { it.withoutSearchTag(intent.tag, intent.focus) }
            is ArielIntent.ClickBundleTag -> _state.update {
                if (it.isDeleteMode) it else it.withBundleTagSearch(intent.tag)
            }
            ArielIntent.ClearSearchQuery -> _state.update { it.withClearedSearch() }
            ArielIntent.ResetSearch -> _state.update {
                it.withoutSearchInput().copy(
                    searchCategory = BundleSearchCategory.ALL,
                    searchDropdownOpen = false,
                    searchSuggestOpen = false,
                )
            }
            ArielIntent.ToggleBookmarkFilter -> _state.update { it.copy(bookmarkOnly = !it.bookmarkOnly) }
            ArielIntent.ClearBookmarkFilter -> _state.update { it.copy(bookmarkOnly = false) }
            is ArielIntent.ToggleBundleBookmark -> toggleBundleBookmark(intent.bundleId)

            ArielIntent.EnterDeleteMode -> enterDeleteMode()
            ArielIntent.ExitDeleteMode -> exitDeleteMode()
            is ArielIntent.ToggleBundleSelection -> updateSelection { current ->
                val ids = current.selectedBundleIds
                if (intent.bundleId in ids) ids - intent.bundleId else ids + intent.bundleId
            }
            ArielIntent.ToggleSelectAllVisible -> updateSelection { current ->
                val visibleIds = current.visibleBundles().map { it.id }.toSet()
                if (current.allVisibleSelected()) {
                    current.selectedBundleIds - visibleIds
                } else {
                    current.selectedBundleIds + visibleIds
                }
            }
            ArielIntent.ConfirmBatchDelete -> confirmBatchDelete()

            is ArielIntent.OpenBundleEdit -> openBundleEdit(intent.bundle)
            ArielIntent.CancelBundleEdit -> cancelBundleEdit()
            is ArielIntent.EditTitleChanged -> updateEdit {
                it.copy(titleInput = limitTrimmed(intent.value, TITLE_MAX_LENGTH))
            }
            is ArielIntent.EditMemoChanged -> updateEdit {
                it.copy(memoInput = limitTrimmed(intent.value, MEMO_MAX_LENGTH))
            }
            is ArielIntent.EditTagInputChanged -> updateEdit {
                if (separatorCount(intent.value) > separatorCount(it.tagInput)) {
                    it.withTypedTags(intent.value, keepLast = true)
                } else {
                    it.copy(tagInput = intent.value, tagError = null)
                }
            }
            ArielIntent.CommitEditTagInput -> updateEdit { it.withTypedTags(it.tagInput, keepLast = false) }
            is ArielIntent.PickEditTagSuggestion -> updateEdit { it.withPickedTag(intent.tag) }
            is ArielIntent.RemoveEditTag -> updateEdit { it.copy(tags = it.tags - intent.tag, tagError = null) }
            is ArielIntent.ToggleExistingFileDelete -> updateEditFiles {
                val marked = it.markedForDeleteIds
                it.copy(
                    markedForDeleteIds = when {
                        intent.fileId in marked -> marked - intent.fileId
                        it.existingFiles.any { file -> file.id == intent.fileId } -> marked + intent.fileId
                        else -> marked
                    },
                )
            }
            is ArielIntent.RemoveNewEditFile -> updateEditFiles {
                it.copy(newFiles = it.newFiles.filterNot { draft -> draft.uriString == intent.uriString })
            }
            ArielIntent.ClearEditFiles -> updateEditFiles {
                it.copy(
                    newFiles = emptyList(),
                    markedForDeleteIds = it.existingFiles.mapTo(LinkedHashSet()) { file -> file.id },
                )
            }
            ArielIntent.RestoreAllEditFiles -> updateEditFiles { it.copy(markedForDeleteIds = emptySet()) }
            ArielIntent.RequestSaveBundleEdit -> saveBundleEdit(evictionConfirmed = false)
            ArielIntent.CancelBundleEditEviction -> updateEdit { it.copy(eviction = null) }
            ArielIntent.ConfirmBundleEditEviction -> {
                if (_state.value.bundleEdit.eviction != null) saveBundleEdit(evictionConfirmed = true)
            }
            ArielIntent.CancelActiveBundleEditSave -> cancelActiveBundleEditSave()

            ArielIntent.OpenStoragePicker -> {
                cancelEvictionCheck()
                _state.update { it.copy(storagePickerOpen = it.canPickStorage) }
            }
            ArielIntent.CloseStoragePicker -> _state.update { it.copy(storagePickerOpen = false) }
            is ArielIntent.PickStorage -> pickStorage(intent.storageId)
            is ArielIntent.OpenStorageForm -> openStorageForm(intent.storageId)
            ArielIntent.CloseStorageForm -> updateStorageSettings { it.copy(form = null) }
            is ArielIntent.StorageNameChanged -> updateStorageForm {
                it.copy(name = intent.value.takeWithoutHalfPair(STORAGE_NAME_MAX_LENGTH))
            }
            is ArielIntent.StorageCapacityChanged -> updateStorageForm {
                it.copy(
                    capacity = intent.value.substringBefore('.')
                        .filter { char -> char in '0'..'9' }
                        .take(STORAGE_CAPACITY_MAX_DIGITS),
                )
            }
            ArielIntent.SubmitStorageForm -> submitStorageForm(confirmEviction = false)
            is ArielIntent.AskDeleteStorage -> updateStorageSettings {
                if (_state.value.hasSeveralStorages) {
                    it.copy(form = null, alert = StorageAlert.Delete(intent.storageId))
                } else {
                    it
                }
            }
            ArielIntent.CancelStorageAlert -> updateStorageSettings { it.copy(alert = null) }
            ArielIntent.ConfirmStorageAlert -> when (val alert = _state.value.storageSettings.alert) {
                is StorageAlert.Shrink -> submitStorageForm(confirmEviction = true)
                is StorageAlert.Delete -> deleteStorage(alert.storageId)
                null -> Unit
            }

            ArielIntent.CheckForAppUpdate -> checkAppUpdate(manual = true)
            ArielIntent.StartAppUpdate -> startAppUpdate()
            ArielIntent.CancelAppUpdate -> cancelAppUpdate()
            ArielIntent.DismissUpdateBanner -> _state.update {
                it.copy(appUpdate = it.appUpdate.copy(bannerDismissed = true))
            }
            ArielIntent.InstallPermissionResult -> onInstallPermissionResult()
            ArielIntent.ApkInstallerLaunchFailed -> onApkInstallerLaunchFailed()

            is ArielIntent.ToggleDirectReceive -> toggleDirectReceive(intent.enabled)
            ArielIntent.PickDirectReceiveFolder -> {
                pendingEnableDirectReceiveAfterFolder = false
                effectChannel.trySend(ArielEffect.LaunchDirectReceiveFolderPicker)
            }
            is ArielIntent.DirectReceiveFolderPicked -> onDirectReceiveFolderPicked(intent.treeUriString, intent.label)
            is ArielIntent.SetStreamQuality -> {
                preferencesStore.setStreamQuality(intent.network, intent.quality)
                _state.update { it.copy(settings = it.settings.withStreamQuality(intent.network, intent.quality)) }
            }
            is ArielIntent.NotificationPermissionResult -> Unit

            is ArielIntent.OpenBundleDirectTransfer -> openBundleDirectTransfer(intent.bundle)
            ArielIntent.PickDirectFiles -> {
                if (!_state.value.directTransfer.isSending) effectChannel.trySend(ArielEffect.OpenDirectFilePicker)
            }
            ArielIntent.PickDirectMedia -> {
                if (!_state.value.directTransfer.isSending) effectChannel.trySend(ArielEffect.OpenDirectMediaPicker)
            }
            is ArielIntent.DirectFilesPicked -> onDirectFilesPicked(intent.files)
            is ArielIntent.RemoveDirectBundleFile -> _state.update { current ->
                if (current.directTransfer.isSending) {
                    current
                } else {
                    current.copy(
                        directTransfer = current.directTransfer.copy(
                            bundleFiles = current.directTransfer.bundleFiles.filterNot { it.id == intent.fileId },
                            errorMessage = null,
                        ),
                    )
                }
            }
            is ArielIntent.RemoveDirectFile -> _state.update { current ->
                if (current.directTransfer.isSending) {
                    current
                } else {
                    current.copy(
                        directTransfer = current.directTransfer.copy(
                            files = current.directTransfer.files.filterNot { it.uriString == intent.uriString },
                            errorMessage = null,
                        ),
                    )
                }
            }
            ArielIntent.ClearDirectFiles -> _state.update { current ->
                if (current.directTransfer.isSending) {
                    current
                } else {
                    current.copy(
                        directTransfer = current.directTransfer.copy(
                            bundleFiles = emptyList(),
                            files = emptyList(),
                            sns = current.directTransfer.sns.without { true },
                            errorMessage = null,
                        ),
                    )
                }
            }
            is ArielIntent.SetDirectStep -> {
                if (_state.value.directTransfer.isSending) return
                val targetStep = intent.step.coerceIn(1, 2)
                // The device step stays closed while the media of a link are being read.
                if (targetStep == 2 && _state.value.directTransfer.sns.isExtracting) return
                _state.update { it.copy(directTransfer = it.directTransfer.copy(step = targetStep, errorMessage = null)) }
                if (targetStep == 2) refreshDirectTargets()
            }
            is ArielIntent.SelectDirectTarget -> {
                explicitDirectTargetRequested = false
                _state.update {
                    it.copy(directTransfer = it.directTransfer.copy(selectedTargetId = intent.deviceId, errorMessage = null))
                }
            }
            ArielIntent.SubmitDirectTransfer -> submitDirectTransfer()
            ArielIntent.RetryDirectTransfer -> submitDirectTransfer()
            ArielIntent.CancelDirectTransfer -> cancelDirectTransfer()
            ArielIntent.BackToDirectTargetSelect -> {
                if (_state.value.directTransfer.isSending) return
                _state.update {
                    it.copy(
                        directTransfer = it.directTransfer.copy(
                            phase = DirectTransferPhase.COMPOSE,
                            step = 2,
                            errorMessage = null,
                        ),
                    )
                }
            }
            ArielIntent.LeaveDirectTransfer -> leaveDirectTransfer(resetDraft = false)
            ArielIntent.FinishDirectTransfer -> leaveDirectTransfer(resetDraft = true)
            is ArielIntent.OpenIncomingDirectTransfer -> openIncomingDirectTransfer(intent.transferId)
            ArielIntent.AcceptIncomingDirectTransfer -> acceptIncomingDirectTransfer()
            ArielIntent.RejectIncomingDirectTransfer -> rejectIncomingDirectTransfer()
            ArielIntent.RefreshIncomingDirectTransfer -> {
                _state.value.directReceive.transferId?.let { openIncomingDirectTransfer(it) }
            }
            is ArielIntent.SetTransferTab -> setTransferTab(intent.tab)
            ArielIntent.RefreshTransfers -> refreshTransfers()
            is ArielIntent.AcceptInboxTransfer -> acceptInboxTransfer(intent.transferId)
            is ArielIntent.RejectInboxTransfer -> rejectInboxTransfer(intent.transferId)
            is ArielIntent.ToggleInboxHistoryExpand -> toggleInboxHistoryExpand(intent.transferId)

            is ArielIntent.OpenShareForm -> openShareForm(intent.bundle)
            is ArielIntent.EditShare -> updateShares {
                it.copy(form = it.items.find { share -> share.id == intent.shareId }?.toForm())
            }
            ArielIntent.CloseShareSheet -> updateShares { it.copy(form = null, created = null) }
            is ArielIntent.SetShareExpiry -> updateShareForm { it.copy(expiry = intent.expiry) }
            is ArielIntent.ShareExpiryInputChanged -> updateShareForm {
                it.copy(expiryInput = shareNumber(intent.value))
            }
            is ArielIntent.SetShareExpiryUnit -> updateShareForm { it.copy(expiryUnit = intent.unit) }
            is ArielIntent.SetShareLimit -> updateShareForm { it.copy(limit = intent.limit) }
            is ArielIntent.ShareLimitInputChanged -> updateShareForm { it.copy(limitInput = shareNumber(intent.value)) }
            ArielIntent.ToggleShareReset -> updateShareForm { it.copy(resetDownloads = !it.resetDownloads) }
            is ArielIntent.SetSharePasswordOn -> updateShareForm { it.copy(passwordOn = intent.on) }
            is ArielIntent.SharePasswordChanged -> updateShareForm {
                it.copy(password = intent.value.takeWithoutHalfPair(SHARE_PASSWORD_MAX_LENGTH))
            }
            ArielIntent.SubmitShareForm -> submitShareForm()
            is ArielIntent.AskRevokeShare -> updateShares {
                it.copy(revokeTarget = it.items.find { share -> share.id == intent.shareId })
            }
            ArielIntent.CancelRevokeShare -> updateShares { it.copy(revokeTarget = null) }
            ArielIntent.ConfirmRevokeShare -> revokeShare()
            ArielIntent.CloseShareAddressNotice -> updateShares { it.copy(needsAddress = false) }
            ArielIntent.OpenShareAddressSettings -> {
                navigate(ScreenRoute.SETTINGS)
                if (_state.value.route == ScreenRoute.SETTINGS) {
                    selectSettingsTab(SettingsTab.SERVER)
                    updateShareAddress { it.copy(pickedTab = ShareAddressMode.CUSTOM, focusInput = true) }
                }
            }
            is ArielIntent.SetShareAddressTab -> setShareAddressTab(intent.tab)
            is ArielIntent.ShareAddressInputChanged -> {
                // What was being checked is no longer what is typed.
                shareCheckJob?.cancel()
                updateShareAddress { it.copy(input = intent.value, check = null, focusInput = false, errorMessage = null) }
            }
            ArielIntent.SaveShareAddress -> saveShareAddress()
            ArielIntent.KeepShareAddress -> keepShareAddress()
        }
    }

    private fun isTransferInProgress(state: ArielUiState = _state.value): Boolean =
        state.isUploading || state.bundleEdit.isSaving || state.directTransfer.isSending

    fun onSharedFilesReceived(files: List<UploadFileDraft>) {
        if (files.isEmpty() || _state.value.directTransfer.isSending) return
        if (_state.value.deviceStatus == DeviceStatus.APPROVED) {
            clearStatusDialogueRevert()
            updateShownStorage { it.copy(viewStorageId = null) }
            _state.update {
                val merged = mergeDrafts(it.uploadFiles, files)
                it.copy(
                    uploadFiles = merged,
                    dialogue = line(
                        when {
                            merged.size + it.uploadSns.files.size >= MANY_FILES_THRESHOLD -> DialogueAction.MANY_FILES
                            it.isStorageHigh() -> DialogueAction.STORAGE_HIGH
                            else -> DialogueAction.ENTER_UPLOAD
                        },
                    ),
                    errorMessage = null,
                    noticeMessage = null,
                )
            }
            setRoute(ScreenRoute.UPLOAD)
            loadTagsForUpload()
        } else {
            isLatestPendingShareDirect = false
            _state.update { it.copy(pendingSharedFiles = mergeDrafts(it.pendingSharedFiles, files)) }
            setRoute(ScreenRoute.CONNECTION)
        }
    }

    private fun onDirectSharedFilesReceived(files: List<UploadFileDraft>, targetDeviceId: String?) {
        // A running upload, bundle edit save, or direct transfer must not be interrupted.
        if (files.isEmpty() || isTransferInProgress()) return
        if (_state.value.deviceStatus == DeviceStatus.APPROVED) {
            stageDirectShare(files, targetDeviceId)
            setRoute(ScreenRoute.DIRECT_TRANSFER)
            refreshDirectTargets()
        } else {
            isLatestPendingShareDirect = true
            _state.update {
                it.copy(
                    pendingDirectSharedFiles = mergeDrafts(it.pendingDirectSharedFiles, files),
                    pendingDirectTargetDeviceId = targetDeviceId,
                )
            }
            setRoute(ScreenRoute.CONNECTION)
        }
    }

    /** Attaches shared files to the direct transfer at its device step. A finished transfer is replaced. */
    private fun stageDirectShare(files: List<UploadFileDraft>, targetDeviceId: String?, step: Int = 2) {
        explicitDirectTargetRequested = targetDeviceId != null
        _state.update {
            val held = it.directTransfer
            val draft = if (
                held.phase == DirectTransferPhase.COMPOSE &&
                (!held.returnToDownload || it.route == ScreenRoute.DIRECT_TRANSFER)
            ) {
                held
            } else {
                DirectTransferUiState(targets = held.targets, selectedTargetId = held.selectedTargetId)
            }
            it.copy(
                directTransfer = draft.copy(
                    // The device step stays closed while a link is read, and opens after it where it was wanted:
                    // for shared files, and for a link shared to a picked device.
                    step = if (draft.sns.isExtracting) 1 else step,
                    files = mergeDrafts(draft.files, files),
                    advanceAfterSnsImport = if (step == 2) draft.sns.isExtracting else targetDeviceId != null,
                    selectedTargetId = targetDeviceId ?: draft.selectedTargetId,
                    errorMessage = null,
                ),
            )
        }
    }

    private fun selectSettingsTab(tab: SettingsTab) = _state.update {
        it.copy(settings = it.settings.copy(selectedTab = tab))
    }

    private fun updateUploadSns(change: (SnsPickUiState) -> SnsPickUiState) = _state.update {
        it.copy(uploadSns = change(it.uploadSns))
    }

    private fun updateSnsSettings(change: (SnsSettingsUiState) -> SnsSettingsUiState) = _state.update {
        it.copy(snsSettings = change(it.snsSettings))
    }

    private fun SnsPickUiState.busy(busy: Boolean): SnsPickUiState =
        copy(isExtracting = busy, errorMessage = if (busy) null else errorMessage)

    private fun removeUploadSnsFiles(isRemoved: (SnsStagedItem) -> Boolean) {
        if (_state.value.isUploading) return
        cancelEvictionCheck()
        _state.update {
            it.copy(uploadSns = it.uploadSns.without(isRemoved), uploadEviction = null, errorMessage = null)
        }
    }

    private fun onSharedSnsUrlReceived(url: String) {
        if (_state.value.directTransfer.isSending) return
        if (_state.value.deviceStatus == DeviceStatus.APPROVED) {
            clearStatusDialogueRevert()
            updateShownStorage { it.copy(viewStorageId = null) }
            _state.update {
                it.copy(
                    dialogue = line(if (it.isStorageHigh()) DialogueAction.STORAGE_HIGH else DialogueAction.ENTER_UPLOAD),
                    errorMessage = null,
                    noticeMessage = null,
                )
            }
            setRoute(ScreenRoute.UPLOAD)
            loadTagsForUpload()
            uploadSnsQueue.add(url)
        } else {
            isLatestPendingShareDirect = false
            _state.update { it.copy(pendingSharedSnsUrls = (it.pendingSharedSnsUrls + url).distinct()) }
            setRoute(ScreenRoute.CONNECTION)
        }
    }

    private fun onDirectSharedSnsUrlReceived(url: String, targetDeviceId: String?) {
        if (isTransferInProgress()) return
        if (_state.value.deviceStatus == DeviceStatus.APPROVED) {
            stageDirectShare(emptyList(), targetDeviceId, step = 1)
            setRoute(ScreenRoute.DIRECT_TRANSFER)
            refreshDirectTargets()
            directSnsQueue.add(url)
        } else {
            isLatestPendingShareDirect = true
            _state.update {
                it.copy(
                    pendingDirectSharedSnsUrls = (it.pendingDirectSharedSnsUrls + url).distinct(),
                    pendingDirectTargetDeviceId = targetDeviceId,
                )
            }
            setRoute(ScreenRoute.CONNECTION)
        }
    }

    private fun cancelDirectSnsImport() {
        _state.update { it.copy(directTransfer = it.directTransfer.copy(advanceAfterSnsImport = false)) }
        directSnsQueue.cancel()
    }

    private fun onDirectSnsImportFinished() {
        val dt = _state.value.directTransfer
        if (!dt.advanceAfterSnsImport) return
        _state.update { it.copy(directTransfer = it.directTransfer.copy(advanceAfterSnsImport = false)) }
        if (dt.sns.errorMessage == null && dt.sns.files.isNotEmpty() && _state.value.route == ScreenRoute.DIRECT_TRANSFER) {
            onIntent(ArielIntent.SetDirectStep(2))
        }
    }

    /** Leaving a screen stops what it was reading. */
    private fun leaveSnsScreen(from: ScreenRoute, to: ScreenRoute) {
        if (from == to) return
        when (from) {
            ScreenRoute.UPLOAD -> {
                uploadSnsQueue.cancel()
                updateUploadSns { it.copy(errorMessage = null) }
            }
            ScreenRoute.DIRECT_TRANSFER -> {
                cancelDirectSnsImport()
                _state.update {
                    it.copy(directTransfer = it.directTransfer.copy(sns = it.directTransfer.sns.copy(errorMessage = null)))
                }
            }
            ScreenRoute.SETTINGS -> updateSnsSettings { it.copy(errorMessage = null, reveal = false) }
            else -> Unit
        }
    }

    private fun clearSnsState() {
        uploadSnsQueue.cancel()
        directSnsQueue.cancel()
        snsSessionsJob?.cancel()
        snsSessionsJob = null
        _state.update { it.copy(uploadSns = SnsPickUiState(), snsSettings = SnsSettingsUiState()) }
    }

    private suspend fun importSnsMedia(url: String, direct: Boolean) {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return
        if (snapshot.deviceStatus != DeviceStatus.APPROVED) return
        val held = if (direct) snapshot.directTransfer.sns else snapshot.uploadSns
        if (held.files.any { it.requestUrl == url }) return
        var activeUrl = snapshot.serverUrl
        suspend fun extract(serverUrl: String) =
            withContext(ioDispatcher) { backendClient.extractSnsMedia(serverUrl, deviceId, url) }
        try {
            val job = try {
                extract(activeUrl)
            } catch (e: IOException) {
                // A server that answers with an error, or takes too long, is not looked for on another port.
                if (e is InterruptedIOException) throw e
                activeUrl = tryFallbackServerPort(activeUrl, e) ?: throw e
                extract(activeUrl)
            }
            if (!isCurrent(activeUrl, deviceId)) return
            val items = job.files.sortedBy { it.sortOrder }.map { SnsStagedItem(job.jobId, url, it, job.expiresAt) }
            if (direct) {
                _state.update {
                    val dt = it.directTransfer
                    it.copy(
                        directTransfer = dt.copy(
                            phase = DirectTransferPhase.COMPOSE,
                            sns = dt.sns.with(dt.files, items),
                            errorMessage = null,
                        ),
                    )
                }
            } else {
                cancelEvictionCheck()
                _state.update { it.copy(uploadSns = it.uploadSns.with(it.uploadFiles, items), uploadEviction = null) }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (!isCurrent(activeUrl, deviceId) || handleRevoked(e)) return
            val message = if (handlePendingForbidden(e)) "기기 승인이 필요합니다 (403)" else describeSnsError(e, url)
            if (direct) {
                _state.update {
                    it.copy(directTransfer = it.directTransfer.copy(sns = it.directTransfer.sns.copy(errorMessage = message)))
                }
            } else {
                updateUploadSns { it.copy(errorMessage = message) }
            }
        }
    }

    /** A 401 of an SNS login must not read as a failure of the device. */
    private fun describeSnsError(error: Throwable, url: String): String = when (error) {
        is ArielApiException -> {
            val provider = (error.details as? JsonObject)?.get("provider")?.let { it as? JsonPrimitive }?.content
            val service = SnsService.of(provider) ?: SnsUrlParser.parse(url)?.service
            snsErrorMessage(error.code, service?.label) ?: describeError(error)
        }
        is InterruptedIOException -> "미디어를 불러오는 시간이 너무 오래 걸렸어요"
        else -> describeError(error)
    }

    /** Deletes a job on the server once no file of it is listed any more, however it left the lists. */
    private fun releaseDroppedSnsJobs() {
        viewModelScope.launch {
            var held = emptyMap<String, Pair<String, String>>()
            _state.map { state ->
                val listed = state.uploadSns.files + state.directTransfer.sns.files + state.directTransfer.sentSns.files
                Triple(state.serverUrl, state.deviceId, listed.mapTo(LinkedHashSet()) { it.jobId })
            }.distinctUntilChanged().collect { (serverUrl, deviceId, jobIds) ->
                held.filterKeys { it !in jobIds }.forEach { (jobId, origin) ->
                    launch {
                        try {
                            withContext(ioDispatcher) { backendClient.deleteSnsJob(origin.first, origin.second, jobId) }
                        } catch (e: CancellationException) {
                            throw e
                        } catch (_: Exception) {
                            // The server removes what is left once it expires.
                        }
                    }
                }
                held = if (deviceId == null) emptyMap() else jobIds.associateWith { serverUrl to deviceId }
            }
        }
    }

    private fun loadSnsSessions(loginError: String? = null) {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return
        if (snapshot.deviceStatus != DeviceStatus.APPROVED) return
        snsSessionsJob?.cancel()
        updateSnsSettings { it.copy(busyProvider = null, errorMessage = loginError) }
        snsSessionsJob = viewModelScope.launch {
            try {
                val sessions = withContext(ioDispatcher) { backendClient.getSnsSessions(snapshot.serverUrl, deviceId) }
                if (isCurrent(snapshot.serverUrl, deviceId)) updateSnsSettings { it.copy(sessions = sessions) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (isCurrent(snapshot.serverUrl, deviceId) && !handleRevoked(e)) {
                    updateSnsSettings { it.copy(errorMessage = loginError ?: "SNS 연동 상태를 불러오지 못했어요") }
                }
            }
        }
    }

    private fun disconnectSnsSession(provider: SnsLoginProvider) {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return
        if (snapshot.deviceStatus != DeviceStatus.APPROVED || snapshot.snsSettings.busyProvider != null) return
        snsSessionsJob?.cancel()
        updateSnsSettings { it.copy(busyProvider = provider.id, errorMessage = null) }
        snsSessionsJob = viewModelScope.launch {
            try {
                val sessions = withContext(ioDispatcher) {
                    backendClient.deleteSnsSession(snapshot.serverUrl, deviceId, provider.id)
                }
                if (isCurrent(snapshot.serverUrl, deviceId)) {
                    updateSnsSettings { it.copy(sessions = sessions, busyProvider = null) }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (isCurrent(snapshot.serverUrl, deviceId) && !handleRevoked(e)) {
                    updateSnsSettings { it.copy(busyProvider = null, errorMessage = describeError(e)) }
                }
            }
        }
    }

    private fun findSnsItem(key: String): SnsStagedItem? {
        val state = _state.value
        return (state.uploadSns.files + state.directTransfer.sns.files + state.directTransfer.sentSns.files)
            .firstOrNull { it.key == key }
    }

    suspend fun loadSnsThumbnail(key: String): ByteArray? = loadSnsBytes(key) { serverUrl, deviceId, item ->
        backendClient.fetchSnsThumbnailBytes(serverUrl, deviceId, item.jobId, item.file.id)
    }

    suspend fun loadSnsPreviewImage(file: FileDto): ByteArray? = loadSnsBytes(file.id) { serverUrl, deviceId, item ->
        backendClient.fetchSnsPreviewBytes(serverUrl, deviceId, item.jobId, item.file.id)
    }

    private suspend fun loadSnsBytes(
        key: String,
        load: suspend (serverUrl: String, deviceId: String, item: SnsStagedItem) -> ByteArray?,
    ): ByteArray? {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return null
        if (snapshot.deviceStatus != DeviceStatus.APPROVED) return null
        val item = findSnsItem(key) ?: return null
        return try {
            withContext(ioDispatcher) { load(snapshot.serverUrl, deviceId, item) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (isCurrent(snapshot.serverUrl, deviceId)) handleRevoked(e)
            null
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

    suspend fun loadDirectThumbnail(transferId: String, fileId: String): ByteArray? {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return null
        if (snapshot.deviceStatus != DeviceStatus.APPROVED) return null
        return try {
            withContext(ioDispatcher) {
                backendClient.fetchDirectThumbnailBytes(snapshot.serverUrl, deviceId, transferId, fileId)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (isCurrent(snapshot.serverUrl, deviceId)) handleRevoked(e)
            null
        }
    }

    suspend fun loadDirectPreviewImage(transferId: String, file: FileDto): ByteArray? {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return null
        if (snapshot.deviceStatus != DeviceStatus.APPROVED) return null
        return try {
            withContext(ioDispatcher) {
                backendClient.fetchDirectPreviewBytes(snapshot.serverUrl, deviceId, transferId, file.id)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (isCurrent(snapshot.serverUrl, deviceId)) handleRevoked(e)
            null
        }
    }

    suspend fun loadVideoManifest(manifestPath: String, preferQuality: String?): VideoManifestDto? {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return null
        if (snapshot.deviceStatus != DeviceStatus.APPROVED) return null
        return try {
            withContext(ioDispatcher) {
                backendClient.fetchVideoManifest(snapshot.serverUrl, deviceId, manifestPath, preferQuality)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (isCurrent(snapshot.serverUrl, deviceId)) handleRevoked(e)
            null
        }
    }

    /** Requests of the document viewer, which tells the failures apart itself. */
    val documentLoader: DocumentLoader = object : DocumentLoader {
        override suspend fun download(documentPath: String, destinationFile: File) = request { serverUrl, deviceId ->
            backendClient.downloadDocument(serverUrl, deviceId, documentPath, destinationFile)
        }

        override suspend fun read(documentPath: String, offset: Long, maxBytes: Int) = request { serverUrl, deviceId ->
            backendClient.readDocument(serverUrl, deviceId, documentPath, offset, maxBytes)
        }

        override suspend fun unlock(documentPath: String, password: String, destinationFile: File) =
            request { serverUrl, deviceId ->
                backendClient.unlockDocument(serverUrl, deviceId, documentPath, password, destinationFile)
            }

        override suspend fun convert(draft: UploadFileDraft, password: String?, destinationFile: File) =
            request { serverUrl, deviceId ->
                backendClient.convertDocument(serverUrl, deviceId, draft, uploadSourceReader, password, destinationFile)
            }

        private suspend fun <T> request(send: suspend (serverUrl: String, deviceId: String) -> T): T {
            val snapshot = _state.value
            val deviceId = snapshot.deviceId?.takeIf { snapshot.deviceStatus == DeviceStatus.APPROVED }
                ?: throw IOException("The device is not approved")
            return try {
                withContext(ioDispatcher) { send(snapshot.serverUrl, deviceId) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (isCurrent(snapshot.serverUrl, deviceId)) handleRevoked(e)
                throw e
            }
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

    /** Every way out of the download screen also ends its delete mode. */
    private fun setRoute(route: ScreenRoute) {
        leaveSnsScreen(_state.value.route, route)
        cancelEvictionCheck()
        shareCheckJob?.cancel()
        updateShownStorage {
            val keepViewStorage = route in STORAGE_VIEW_ROUTES ||
                (route == ScreenRoute.DIRECT_TRANSFER && it.directTransfer.returnToDownload)
            it.withoutDeleteMode().withoutStorageOverlays().withoutShareOverlays().copy(
                route = route,
                viewStorageId = it.viewStorageId.takeIf { keepViewStorage },
            )
        }
        updatePolling()
    }

    private fun ArielUiState.isStorageHigh(): Boolean = (storage?.usageRatio ?: 0f) >= STORAGE_HIGH_RATIO

    /** Closes whatever asks for or about a storage. */
    private fun ArielUiState.withoutStorageOverlays(): ArielUiState = copy(
        storagePickerOpen = false,
        storageSettings = storageSettings.copy(form = null, alert = null),
        uploadEviction = null,
        bundleEdit = bundleEdit.copy(eviction = null),
    )

    /** Closes whatever makes or changes a link and forgets an address that is not saved. */
    private fun ArielUiState.withoutShareOverlays(): ArielUiState =
        copy(shares = shares.withoutOverlays(), shareAddress = shareAddress.withoutEdits())

    /** Applies a change that can make another storage the shown one, whose bundles are not loaded yet. */
    private fun updateShownStorage(change: (ArielUiState) -> ArielUiState) {
        val before = _state.value.storage?.id
        val after = _state.updateAndGet {
            val next = change(it)
            if (next.storage?.id == it.storage?.id) {
                next
            } else {
                next.copy(bundles = emptyList(), selectedBundleIds = emptySet(), uploadEviction = null)
            }
        }
        if (after.storage?.id != before) cancelLoad()
    }

    private fun ArielUiState.withStorages(list: StorageListResponse): ArielUiState {
        val ids = list.items.mapTo(HashSet()) { it.id }
        val next = copy(
            storages = list.items,
            serverCapacity = list.server,
            selectedStorageId = selectedStorageId?.takeIf { it in ids } ?: list.items.firstOrNull()?.id,
            viewStorageId = viewStorageId?.takeIf { it in ids },
            storagePickerOpen = storagePickerOpen && ids.size > 1,
            storageSettings = storageSettings.copy(
                form = storageSettings.form?.takeIf { it.original == null || it.original.id in ids },
                alert = storageSettings.alert?.takeIf { it.storageId in ids },
            ),
        )
        if (bundleEdit.bundleId.isEmpty() || bundleEdit.storageId in ids) return next
        return next.copy(
            bundleEdit = bundleEdit.copy(
                storageId = bundleEdit.sourceStorageId?.takeIf { it in ids } ?: next.storage?.id,
                eviction = null,
            ),
        )
    }

    /** The numbers belong to the storage they name, which may not be the shown one. */
    private fun ArielUiState.withStorageStats(stats: StorageStatsDto): ArielUiState =
        copy(storages = storages.map { if (it.id == stats.id) it.withStats(stats) else it })

    /** The pick of the device follows when its storage is gone. */
    private fun storeSelectedStorage() {
        val current = _state.value
        val storageId = current.selectedStorageId ?: return
        if (preferencesStore.getSelectedStorageId(current.serverUrl) != storageId) {
            preferencesStore.setSelectedStorageId(current.serverUrl, storageId)
        }
    }

    private fun ArielUiState.withoutDeleteMode(): ArielUiState = copy(
        isDeleteMode = false,
        selectedBundleIds = emptySet(),
        searchDropdownOpen = false,
        searchSuggestOpen = false,
    )

    /** For another device or server, whose bundles have nothing to do with the ones listed so far. */
    private fun ArielUiState.withoutBundles(): ArielUiState = withoutDeleteMode().withoutSearchInput().copy(
        storages = emptyList(),
        serverCapacity = null,
        viewStorageId = null,
        storagePickerOpen = false,
        storageSettings = StorageSettingsUiState(),
        uploadEviction = null,
        bundles = emptyList(),
        isLoadingData = false,
        searchCategory = BundleSearchCategory.ALL,
        bookmarkOnly = false,
        bundleEdit = BundleEditUiState(),
        shares = SharesUiState(),
        shareAddress = ShareAddressUiState(),
    )

    /** Forgets selected bundles that are no longer stored. */
    private fun ArielUiState.withStoredSelection(): ArielUiState {
        if (selectedBundleIds.isEmpty()) return this
        val storedIds = bundles.mapTo(HashSet()) { it.id }
        return copy(selectedBundleIds = selectedBundleIds.filterTo(LinkedHashSet()) { it in storedIds })
    }

    /** Keeps the numbers the edit is measured against equal to the listed bundle and the storage. */
    private fun ArielUiState.withStoredEditBaseline(): ArielUiState {
        val stored = bundles.find { it.id == bundleEdit.bundleId } ?: return this
        return copy(
            bundleEdit = bundleEdit.copy(
                originalTotalBytes = stored.totalSize,
                originalBookmarked = stored.bookmarked,
            ),
        )
    }

    private fun ArielUiState.withTypedTags(text: String, keepLast: Boolean): ArielUiState {
        val typed = addTypedTags(uploadTags, text, keepLast)
        return copy(uploadTags = typed.tags, uploadTagInput = typed.input, uploadTagError = typed.error)
    }

    private fun ArielUiState.withPickedTag(rawTag: String): ArielUiState {
        val typed = addSingleTag(uploadTags, rawTag)
        return copy(uploadTags = typed.tags, uploadTagInput = typed.input, uploadTagError = typed.error)
    }

    private fun BundleEditUiState.withTypedTags(text: String, keepLast: Boolean): BundleEditUiState {
        val typed = addTypedTags(tags, text, keepLast)
        return copy(tags = typed.tags, tagInput = typed.input, tagError = typed.error)
    }

    private fun BundleEditUiState.withPickedTag(rawTag: String): BundleEditUiState {
        val typed = addSingleTag(tags, rawTag)
        return copy(tags = typed.tags, tagInput = typed.input, tagError = typed.error)
    }

    private fun addSingleTag(current: List<String>, rawTag: String): TypedTags {
        val tag = normalizeTag(rawTag)
        if (tag.isEmpty() || current.hasTag(tag)) return TypedTags(current, input = "", error = null)
        val refusal = when {
            tag.length > TAG_MAX_LENGTH -> "TAG_TOO_LONG"
            current.size >= TAGS_MAX_COUNT -> "TOO_MANY_TAGS"
            else -> null
        }
        return if (refusal != null) {
            TypedTags(current, input = tag, error = apiErrorMessage(refusal))
        } else {
            TypedTags(current + tag, input = "", error = null)
        }
    }

    private class TypedTags(val tags: List<String>, val input: String, val error: String?)

    /**
     * Adds the tags of [text], which end at a space or a comma. With [keepLast] the part after the last
     * separator stays in the field because it is still being typed. A refused tag stays there too, together
     * with everything behind it and the reason.
     */
    private fun addTypedTags(current: List<String>, text: String, keepLast: Boolean): TypedTags {
        var tags = current
        var rest = text
        while (true) {
            val separator = TagSeparator.find(rest)?.range
            if (separator == null && keepLast) return TypedTags(tags, rest, error = null)
            val tag = normalizeTag(if (separator == null) rest else rest.substring(0, separator.first))
            if (tag.isNotEmpty() && !tags.hasTag(tag)) {
                val refusal = when {
                    tag.length > TAG_MAX_LENGTH -> "TAG_TOO_LONG"
                    tags.size >= TAGS_MAX_COUNT -> "TOO_MANY_TAGS"
                    else -> null
                }
                if (refusal != null) return TypedTags(tags, rest, apiErrorMessage(refusal))
                tags = tags + tag
            }
            if (separator == null) return TypedTags(tags, input = "", error = null)
            rest = rest.substring(separator.last + 1)
        }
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
        // Until the server approves the device, only the lobby and the connection screen are open.
        if (route != ScreenRoute.CONNECTION && _state.value.deviceStatus != DeviceStatus.APPROVED) return
        clearStatusDialogueRevert()
        // Settings start on the general tab. Whoever wants the server tab picks it afterwards.
        if (route == ScreenRoute.SETTINGS) selectSettingsTab(SettingsTab.GENERAL)
        if (route == ScreenRoute.INBOX) {
            _state.update {
                it.copy(transferTab = if (it.pendingTransferCount > 0) TransferTab.RECEIVE else TransferTab.SHARE)
            }
        }
        _state.update {
            it.copy(
                dialogue = when (route) {
                    ScreenRoute.UPLOAD -> line(
                        if (it.isStorageHigh()) DialogueAction.STORAGE_HIGH else DialogueAction.ENTER_UPLOAD,
                    )
                    ScreenRoute.DOWNLOAD -> line(DialogueAction.ENTER_DOWNLOAD)
                    ScreenRoute.SETTINGS -> DialogueLine(
                        ArielExpression.DEFAULT,
                        if (it.settings.directReceiveEnabled) {
                            "자동 수신 켜 뒀어요. 파일이 오면 내가 바로 받아 둘게요."
                        } else {
                            "자동 수신 켜 두면 내가 알아서 바로 받아 둘게요."
                        },
                    )
                    ScreenRoute.INBOX -> TransfersLoadingLine
                    else -> it.dialogue
                },
                errorMessage = null,
                noticeMessage = null,
                directTransfer = when {
                    route != ScreenRoute.DIRECT_TRANSFER || it.directTransfer.isSending -> it.directTransfer
                    it.directTransfer.hasUnseenResult -> it.directTransfer.copy(
                        hasUnseenResult = false,
                        returnToDownload = false,
                    )
                    it.directTransfer.returnToDownload -> DirectTransferUiState(
                        targets = it.directTransfer.targets,
                        selectedTargetId = it.directTransfer.selectedTargetId,
                    )
                    it.directTransfer.phase != DirectTransferPhase.COMPOSE -> DirectTransferUiState(
                        targets = it.directTransfer.targets,
                        selectedTargetId = it.directTransfer.selectedTargetId,
                    )
                    else -> it.directTransfer
                },
            )
        }
        setRoute(route)
        // Past the check above, every screen but the connection screen belongs to an approved device.
        when (route) {
            ScreenRoute.DOWNLOAD -> {
                loadData(allowStorageHighLine = false)
                // The share button needs it to know what to open.
                loadShareAddress()
            }
            ScreenRoute.UPLOAD -> loadTagsForUpload()
            ScreenRoute.SETTINGS -> {
                loadData(allowStorageHighLine = false, quiet = true)
                loadSnsSessions()
                loadShareAddress(onFailure = { message ->
                    updateShareAddress { if (it.address == null) it.copy(errorMessage = message) else it }
                })
            }
            ScreenRoute.DIRECT_TRANSFER -> refreshDirectTargets()
            ScreenRoute.INBOX -> {
                loadShares(isRefresh = false)
                loadDirectTransferInbox(isRefresh = false)
            }
            else -> Unit
        }
    }

    private fun goHome() {
        val current = _state.value
        // Only its cancel button leaves a running transfer.
        if (current.route == ScreenRoute.DIRECT_TRANSFER && current.directTransfer.isSending) return
        clearStatusDialogueRevert()
        _state.update {
            it.withoutSearchInput().copy(
                dialogue = line(DialogueAction.RETURN_HOME),
                searchCategory = BundleSearchCategory.ALL,
                bookmarkOnly = false,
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
        if (device.status != previous) closeOverlays()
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
        val sharedUrls = _state.value.pendingSharedSnsUrls
        val directUrls = _state.value.pendingDirectSharedSnsUrls
        val hasShared = _state.value.pendingSharedFiles.isNotEmpty() || sharedUrls.isNotEmpty()
        val directFiles = _state.value.pendingDirectSharedFiles
        val hasDirect = directFiles.isNotEmpty() || directUrls.isNotEmpty()
        val directTargetId = _state.value.pendingDirectTargetDeviceId
        _state.update {
            it.copy(
                dialogue = line(DialogueAction.ANDROID_APPROVED),
                uploadFiles = mergeDrafts(it.uploadFiles, it.pendingSharedFiles),
                pendingSharedFiles = emptyList(),
                pendingDirectSharedFiles = emptyList(),
                pendingDirectTargetDeviceId = null,
                pendingSharedSnsUrls = emptyList(),
                pendingDirectSharedSnsUrls = emptyList(),
            )
        }
        val opensDirect = hasDirect && (isLatestPendingShareDirect || !hasShared)
        if (hasDirect) stageDirectShare(directFiles, directTargetId, step = if (directUrls.isEmpty()) 2 else 1)
        if (opensDirect) {
            setRoute(ScreenRoute.DIRECT_TRANSFER)
            refreshDirectTargets()
        } else if (hasShared) {
            setRoute(ScreenRoute.UPLOAD)
        }
        directUrls.forEach(directSnsQueue::add)
        sharedUrls.forEach(uploadSnsQueue::add)
        loadData(allowStorageHighLine = false)
        maybeAutoCheckAppUpdate()
        syncDirectTransferState()
        val deferredIncoming = pendingIncomingTransferIdToOpen
        if (deferredIncoming != null) {
            pendingIncomingTransferIdToOpen = null
            openIncomingDirectTransfer(deferredIncoming)
        }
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
            closeOverlays()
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
        cancelLoad()
        cancelStorageRequests()
        cancelShareRequests()
        pendingDownload = null
        abortEditSave()
        clearStatusDialogueRevert()
        resetAppUpdate()
        cancelAndClearDirectTransferState()
        clearSnsState()
        _state.update {
            it.withoutBundles().copy(
                deviceStatus = DeviceStatus.REVOKED,
                errorMessage = null,
                noticeMessage = null,
            )
        }
        setRoute(ScreenRoute.CONNECTION)
    }

    private fun cancelAndClearDirectTransferState() {
        directSnsQueue.cancel()
        explicitDirectTargetRequested = false
        directTargetsJob?.cancel()
        directTargetsJob = null
        directSendJob?.cancel()
        directSendJob = null
        directSendToken++
        directReceiveJob?.cancel()
        directReceiveJob = null
        directInboxJob?.cancel()
        directInboxJob = null
        directInboxActionJob?.cancel()
        directInboxActionJob = null
        directSyncJob?.cancel()
        directSyncJob = null
        directReceiveToggleJob?.cancel()
        directReceiveToggleJob = null
        pendingEnableDirectReceiveAfterFolder = false
        pendingLegacyDirectReceive = false
        pendingLegacyInboxTransferId = null
        pendingAcceptDirectReceiveAfterFolder = false
        pendingIncomingTransferIdToOpen = null
        _state.update {
            it.copy(
                directTransfer = DirectTransferUiState(),
                directReceive = DirectReceiveUiState(),
                directInbox = DirectInboxUiState(),
                pendingIncomingTransfers = emptyList(),
                settings = it.settings.copy(isSyncingDirectReceive = false, errorMessage = null),
            )
        }
    }

    private fun closeOverlays() {
        cancelEvictionCheck()
        shareCheckJob?.cancel()
        _state.update { it.withoutStorageOverlays().withoutShareOverlays() }
    }

    private fun cancelEvictionCheck() {
        evictionJob?.cancel()
        evictionJob = null
    }

    /** What was asked about a storage says nothing about the one that takes its place once it is deleted. */
    private fun dropEvictionOfGoneStorage(before: ArielUiState) {
        val now = _state.value
        if (now.storage?.id == before.storage?.id && now.editStorage?.id == before.editStorage?.id) return
        cancelEvictionCheck()
        _state.update { it.copy(uploadEviction = null, bundleEdit = it.bundleEdit.copy(eviction = null)) }
    }

    private fun cancelStorageRequests() {
        cancelEvictionCheck()
        seenJob?.cancel()
        seenJob = null
        storageChangeJob?.cancel()
        storageChangeJob = null
    }

    /** The upload screen suggests the tags of the stored bundles, which may not be loaded yet. */
    private fun loadTagsForUpload() {
        val current = _state.value
        if (current.deviceStatus != DeviceStatus.APPROVED || current.bundles.isNotEmpty() || current.isLoadingData) return
        loadData(allowStorageHighLine = false, quiet = true)
    }

    private fun cancelLoad() {
        loadJob?.cancel()
        loadGeneration++
        _state.update { it.copy(isLoadingData = false) }
    }

    /**
     * Loads the storages and the bundles of the shown one. A [quiet] load was not asked for by the user, so
     * its failure is not reported.
     */
    private fun loadData(allowStorageHighLine: Boolean, quiet: Boolean = false) {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return
        val initialUrl = snapshot.serverUrl
        loadJob?.cancel()
        val generation = ++loadGeneration
        _state.update { it.copy(isLoadingData = true) }
        loadJob = viewModelScope.launch {
            var activeUrl = initialUrl
            try {
                // The server has to know what was seen before it counts what was not.
                seenJob?.join()
                val (resolvedUrl, loaded) = executeWithPortFallback(
                    initialUrl = activeUrl,
                    onSwitched = { activeUrl = it },
                ) { url -> fetchStorages(url, deviceId) }
                activeUrl = resolvedUrl
                if (generation != loadGeneration || !isCurrent(activeUrl, deviceId)) return@launch
                val showsBundles = _state.value.route in setOf(ScreenRoute.DOWNLOAD, ScreenRoute.BUNDLE_EDIT)
                val before = _state.value
                _state.update {
                    val next = it.withStorages(loaded.list)
                    next.copy(
                        storages = if (showsBundles) next.storages.withSeen(loaded.storageId) else next.storages,
                        bundles = loaded.bundles,
                        dialogue = if (allowStorageHighLine &&
                            it.route == ScreenRoute.LOBBY &&
                            next.isStorageHigh()
                        ) {
                            line(DialogueAction.STORAGE_HIGH)
                        } else {
                            it.dialogue
                        },
                    ).withStoredSelection().withStoredEditBaseline()
                }
                dropEvictionOfGoneStorage(before)
                storeSelectedStorage()
                if (showsBundles) reportSeen(activeUrl, deviceId, loaded.storageId)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (generation == loadGeneration && isCurrent(activeUrl, deviceId) && !handleRevoked(e)) {
                    handlePendingForbidden(e)
                    if (!quiet) _state.update { it.copy(errorMessage = describeError(e)) }
                }
            } finally {
                if (generation == loadGeneration) _state.update { it.copy(isLoadingData = false) }
            }
        }
    }

    private class LoadedStorages(
        val list: StorageListResponse,
        /** The shown storage, which [bundles] lie in. */
        val storageId: String,
        val bundles: List<BundleDto>,
    )

    private suspend fun fetchStorages(serverUrl: String, deviceId: String, retry: Boolean = true): LoadedStorages {
        val list = withContext(ioDispatcher) { backendClient.listStorages(serverUrl, deviceId) }
        val storageId = checkNotNull(_state.value.withStorages(list).storage).id
        val bundles = try {
            withContext(ioDispatcher) { fetchAllBundles(serverUrl, deviceId, storageId) }
        } catch (e: ArielApiException) {
            // Another device deleted the storage between the two requests.
            if (!retry || e.code != STORAGE_NOT_FOUND) throw e
            return fetchStorages(serverUrl, deviceId, retry = false)
        }
        return LoadedStorages(list, storageId, bundles)
    }

    private suspend fun fetchAllBundles(serverUrl: String, deviceId: String, storageId: String): List<BundleDto> {
        val collected = LinkedHashMap<String, BundleDto>()
        var offset = 0
        while (true) {
            val page = backendClient.listBundles(serverUrl, deviceId, storageId, limit = PAGE_SIZE, offset = offset)
            page.items.forEach { collected[it.id] = it }
            offset += page.items.size
            if (page.items.isEmpty() || offset >= page.total) return collected.values.toList()
        }
    }

    private fun List<StorageDto>.withSeen(storageId: String): List<StorageDto> =
        map { if (it.id == storageId) it.copy(unseenCount = 0) else it }

    /** The download screen has shown every bundle of the storage. */
    private fun reportSeen(serverUrl: String, deviceId: String, storageId: String) {
        val previous = seenJob
        seenJob = viewModelScope.launch {
            previous?.join()
            try {
                withContext(ioDispatcher) { backendClient.markStorageSeen(serverUrl, deviceId, storageId) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // Without it the bundles only stay unseen, which is not worth a message.
                if (isCurrent(serverUrl, deviceId) && !handleRevoked(e)) {
                    handlePendingForbidden(e)
                    reloadMissingStorage(e)
                }
            }
        }
    }

    /** Another device deleted the storage of a request, so the list is out of date. */
    private fun reloadMissingStorage(error: Throwable) {
        if (error is ArielApiException && error.code == STORAGE_NOT_FOUND) {
            loadData(allowStorageHighLine = false, quiet = true)
        }
    }

    private fun pickStorage(storageId: String) {
        val current = _state.value
        _state.update { it.copy(storagePickerOpen = false) }
        if (!current.canPickStorage || current.findStorage(storageId) == null) return
        if (current.route == ScreenRoute.BUNDLE_EDIT) {
            updateEditFiles { it.copy(storageId = storageId) }
            return
        }
        if (current.storage?.id == storageId) return
        cancelEvictionCheck()
        val isLobby = current.route == ScreenRoute.LOBBY
        updateShownStorage {
            if (isLobby) {
                it.copy(selectedStorageId = storageId, errorMessage = null)
            } else {
                it.copy(viewStorageId = storageId, errorMessage = null)
            }
        }
        if (isLobby) storeSelectedStorage()
        loadData(allowStorageHighLine = false, quiet = current.route == ScreenRoute.UPLOAD)
    }

    /** What is on its way to the server cannot be changed any more. */
    private fun updateStorageSettings(change: (StorageSettingsUiState) -> StorageSettingsUiState) = _state.update {
        if (it.storageSettings.isBusy) it else it.copy(storageSettings = change(it.storageSettings))
    }

    private fun updateStorageForm(change: (StorageFormUiState) -> StorageFormUiState) = updateStorageSettings {
        it.copy(form = it.form?.let(change)?.copy(errorMessage = null))
    }

    private fun openStorageForm(storageId: String?) {
        val current = _state.value
        val form = if (storageId == null) {
            val assignable = (current.serverCapacity?.assignableBytes ?: 0L) / BYTES_PER_GB
            StorageFormUiState(capacity = minOf(DEFAULT_STORAGE_CAPACITY_GB, assignable).toString())
        } else {
            val storage = current.findStorage(storageId) ?: return
            StorageFormUiState(storage, name = storage.name, capacity = capacityInGb(storage.maxBytes))
        }
        updateStorageSettings { it.copy(form = form, alert = null) }
    }

    private fun submitStorageForm(confirmEviction: Boolean) {
        val current = _state.value
        val form = current.storageSettings.form ?: return
        if (!current.canSaveStorageForm) return
        val name = form.name.trim()
        val maxBytes = form.capacityBytes?.takeIf { form.isCapacityChanged }
        val original = form.original
        if (original == null) {
            if (maxBytes == null) return
            changeStorages({ url, deviceId -> backendClient.createStorage(url, deviceId, name, maxBytes) }) { response ->
                _state.update {
                    it.copy(
                        storages = it.storages + response.storage,
                        storageSettings = it.storageSettings.copy(form = null),
                    )
                }
            }
            return
        }
        val changedName = name.takeIf { it != original.name }
        if (changedName == null && maxBytes == null) {
            updateStorageSettings { it.copy(form = null, alert = null) }
            return
        }
        changeStorages(
            { url, deviceId ->
                backendClient.updateStorage(url, deviceId, original.id, changedName, maxBytes, confirmEviction)
            },
        ) { response ->
            val evicted = response.evictedBundleIds.toSet()
            _state.update {
                it.copy(
                    storages = it.storages.map { old -> if (old.id == original.id) response.storage else old },
                    storageSettings = it.storageSettings.copy(form = null),
                    bundles = it.bundles.filterNot { bundle -> bundle.id in evicted },
                )
            }
        }
    }

    private fun deleteStorage(storageId: String) {
        changeStorages({ url, deviceId -> backendClient.deleteStorage(url, deviceId, storageId) }) {
            updateShownStorage {
                val remaining = it.storages.filterNot { storage -> storage.id == storageId }
                it.copy(
                    storages = remaining,
                    selectedStorageId = it.selectedStorageId.takeIf { id -> id != storageId }
                        ?: remaining.firstOrNull()?.id,
                )
            }
            storeSelectedStorage()
        }
    }

    /**
     * Sends one change of the settings screen. It is not repeated on another port, because the first try may
     * have reached the server. Every answer changes what the other storages can be given, so the list is
     * loaded again.
     */
    private fun <T> changeStorages(request: suspend (url: String, deviceId: String) -> T, onSuccess: (T) -> Unit) {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return
        if (snapshot.storageSettings.isBusy || snapshot.deviceStatus != DeviceStatus.APPROVED) return
        val serverUrl = snapshot.serverUrl
        _state.update {
            it.copy(
                storageSettings = it.storageSettings.copy(
                    form = it.storageSettings.form?.copy(errorMessage = null),
                    alert = null,
                    isBusy = true,
                ),
                errorMessage = null,
            )
        }
        storageChangeJob = viewModelScope.launch {
            try {
                val response = withContext(ioDispatcher) { request(serverUrl, deviceId) }
                if (!isCurrent(serverUrl, deviceId)) return@launch
                onSuccess(response)
                loadData(allowStorageHighLine = false, quiet = true)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (isCurrent(serverUrl, deviceId) && !handleRevoked(e) && !handlePendingForbidden(e)) {
                    onStorageChangeFailed(e)
                }
            } finally {
                _state.update { it.copy(storageSettings = it.storageSettings.copy(isBusy = false)) }
            }
        }
    }

    private fun onStorageChangeFailed(error: Exception) {
        val eviction = (error as? ArielApiException)?.requiredEviction()
        _state.update {
            val form = it.storageSettings.form
            when {
                it.route != ScreenRoute.SETTINGS -> it
                eviction != null && form?.original != null -> it.copy(
                    storageSettings = it.storageSettings.copy(
                        alert = StorageAlert.Shrink(form.original.id, form.capacity, eviction),
                    ),
                )
                form == null || (error is ArielApiException && error.code == STORAGE_NOT_FOUND) -> it.copy(
                    storageSettings = it.storageSettings.copy(form = null),
                    errorMessage = describeError(error),
                )
                else -> it.copy(
                    storageSettings = it.storageSettings.copy(form = form.copy(errorMessage = describeError(error))),
                )
            }
        }
        if (eviction == null) loadData(allowStorageHighLine = false, quiet = true)
    }

    /**
     * Asks the server which bundles have to go for [addBytes]. Without any [onRoom] goes on, otherwise
     * [onEviction] asks the user.
     */
    private fun checkEviction(
        storageId: String,
        addBytes: Long,
        bundleId: String?,
        context: FailureContext,
        onRoom: () -> Unit,
        onEviction: (EvictionDto) -> Unit,
        onFailure: (String) -> Unit,
    ) {
        if (evictionJob?.isActive == true) return
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return
        evictionJob = viewModelScope.launch {
            var activeUrl = snapshot.serverUrl
            try {
                val (resolvedUrl, eviction) = executeWithPortFallback(
                    initialUrl = activeUrl,
                    onSwitched = { activeUrl = it },
                ) { url ->
                    withContext(ioDispatcher) {
                        backendClient.getEvictions(url, deviceId, storageId, addBytes, bundleId)
                    }
                }
                activeUrl = resolvedUrl
                if (!isCurrent(activeUrl, deviceId)) return@launch
                if (eviction.bundleCount > 0) onEviction(eviction) else onRoom()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (isCurrent(activeUrl, deviceId) && !handleRevoked(e)) {
                    handlePendingForbidden(e)
                    onFailure(describeError(e, context))
                    reloadMissingStorage(e)
                }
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
        cancelLoad()
        cancelStorageRequests()
        cancelShareRequests()
        pendingDownload = null
        abortEditSave()
        clearStatusDialogueRevert()
        resetAppUpdate()
        cancelAndClearDirectTransferState()
        clearSnsState()
        // The devices of the previous server say nothing about this one.
        directShareShortcuts.clear()
        val registration = preferencesStore.getDeviceRegistration(serverUrl)
        _state.update {
            it.withoutBundles().copy(
                serverUrl = serverUrl,
                serverUrlInput = serverUrl,
                deviceId = registration?.deviceId,
                deviceStatus = registration?.status ?: DeviceStatus.UNREGISTERED,
                fingerprint = registration?.fingerprint,
                registeredDeviceName = registration?.deviceName,
                selectedStorageId = preferencesStore.getSelectedStorageId(serverUrl),
            )
        }
        updatePolling()
    }

    private fun shouldAttemptPortFallback(error: Throwable): Boolean = when (error) {
        is FileNotFoundException -> false
        is com.arieldrop.app.core.network.DestinationIOException -> false
        is IOException -> true
        is ArielApiException -> when {
            error.code.startsWith("SNS_") -> false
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
        current.selectedStorageId?.let { preferencesStore.setSelectedStorageId(toUrl, it) }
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
        if (_state.value.isRegistering || _state.value.isRenamingDevice) return
        // Only an unregistered device takes the typed address; a registered one changes it with "save".
        val serverUrl = if (_state.value.deviceStatus == DeviceStatus.UNREGISTERED) {
            validatedServerUrl() ?: return
        } else {
            _state.value.serverUrl
        }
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
        if (current.isRenamingDevice || current.isRegistering || current.isRefreshing) return
        val serverUrl = current.serverUrl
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

    /** Switches to the typed address and checks the registration stored for it, if there is one. */
    private fun saveServerUrl() {
        val current = _state.value
        if (current.isRefreshing || current.isRegistering || current.isRenamingDevice) return
        val serverUrl = validatedServerUrl() ?: return
        _state.update { it.copy(errorMessage = null, noticeMessage = null) }
        switchServer(serverUrl)
        if (_state.value.deviceId != null) refreshConnection()
    }

    private fun refreshConnection() {
        if (_state.value.isRefreshing || _state.value.isRegistering || _state.value.isRenamingDevice) return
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
                        // Switching to an approved server removed the shortcuts and changes no status.
                        viewModelScope.launch { syncDirectShareShortcuts() }
                    }
                } finally {
                    statusMutex.unlock()
                }
            } finally {
                _state.update { it.copy(isRefreshing = false) }
            }
        }
    }

    /** The edit screen and the upload screen share the pickers, but not what keeps them closed. */
    private fun canPickFiles(): Boolean {
        val current = _state.value
        return if (current.route == ScreenRoute.BUNDLE_EDIT) !current.bundleEdit.isSaving else !current.isUploading
    }

    /** Other files need another amount of storage, so what was asked for the old ones is void. */
    private fun removeUploadFiles(isRemoved: (UploadFileDraft) -> Boolean) {
        if (_state.value.isUploading) return
        cancelEvictionCheck()
        _state.update {
            it.copy(uploadFiles = it.uploadFiles.filterNot(isRemoved), uploadEviction = null, errorMessage = null)
        }
    }

    private fun onFilesPicked(files: List<UploadFileDraft>) {
        if (files.isEmpty()) return
        val current = _state.value
        if (current.route == ScreenRoute.BUNDLE_EDIT) {
            updateEditFiles { it.copy(newFiles = mergeDrafts(it.newFiles, files)) }
            return
        }
        val merged = mergeDrafts(current.uploadFiles, files)
        val shouldSpeakMany = merged.size > current.uploadFiles.size && merged.size >= MANY_FILES_THRESHOLD
        if (shouldSpeakMany) clearStatusDialogueRevert()
        cancelEvictionCheck()
        _state.update {
            it.copy(
                uploadFiles = merged,
                uploadSns = it.uploadSns.copy(errorMessage = null),
                uploadEviction = null,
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
                uploadStorageId = null,
                uploadProgress = null,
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

    private fun submitUpload(evictionConfirmed: Boolean) {
        val snapshot = _state.value
        if (snapshot.isUploading || snapshot.uploadSns.isExtracting) return
        val items = pickedItems(snapshot.uploadFiles, snapshot.uploadSns)
        if (items.isEmpty()) return
        val files = items.filterIsInstance<PickedItem.Local>().map { it.draft }
        val snsSources = snsSourcesOf(items)
        val itemOrder = itemOrderOf(emptyList(), items)
        val deviceId = snapshot.deviceId
        if (deviceId == null || snapshot.deviceStatus != DeviceStatus.APPROVED) {
            failUpload("기기 승인이 필요합니다")
            return
        }
        // The upload screen already says why; automatic deletion could not make enough room.
        if (snapshot.isBlockedByBookmarks) return
        if (snapshot.uploadExceedsMaxStorage) {
            failUpload("단일 묶음 상한을 초과했습니다 (413)")
            return
        }
        // A tag typed without adding it belongs to the bundle too.
        val tagged = _state.updateAndGet {
            it.withTypedTags(it.uploadTagInput, keepLast = false).copy(uploadEviction = null)
        }
        if (tagged.uploadTagError != null) return
        val storage = snapshot.storage
        val knownSum = snapshot.selectedUploadBytes
        if (storage != null && !evictionConfirmed && snapshot.uploadNeedsEviction) {
            _state.update { it.copy(errorMessage = null, noticeMessage = null) }
            checkEviction(
                storageId = storage.id,
                addBytes = knownSum,
                bundleId = null,
                context = FailureContext.UPLOAD,
                onRoom = { submitUpload(evictionConfirmed = true) },
                onEviction = { eviction -> _state.update { it.copy(uploadEviction = eviction) } },
                onFailure = ::failUpload,
            )
            return
        }
        val storageId = storage?.id ?: snapshot.selectedStorageId
        val serverUrl = snapshot.serverUrl
        val title = snapshot.titleInput.trim().ifEmpty { null }
        val memo = snapshot.memoInput.trim().ifEmpty { null }
        val tags = tagged.uploadTags
        // Extracted media are on the server already, so only the picked files are on their way.
        val knownTotal = if (files.isEmpty() || files.any { it.sizeBytes < 0L }) {
            -1L
        } else {
            files.sumOf { it.sizeBytes }
        }
        val token = ++uploadToken
        _state.update {
            it.copy(
                isUploading = true,
                uploadStorageId = storageId,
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
                        backendClient.uploadBundle(
                            url, deviceId, storageId, title, memo, files, uploadSourceReader, tags,
                            snsSources, itemOrder,
                        ) { progress ->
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
                    // Without picked files no byte tells whether the server got the request.
                    if (bytesSent == 0L && (files.isNotEmpty() || e is ConnectException)) {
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
                val beforeUploadDone = _state.value
                val uploadedSnsKeys = items.filterIsInstance<PickedItem.Sns>().mapTo(HashSet()) { it.key }
                val hasRemainingUploadFiles = beforeUploadDone.uploadFiles.any { it.uriString !in uploadedUris } ||
                    beforeUploadDone.uploadSns.files.any { it.key !in uploadedSnsKeys } ||
                    beforeUploadDone.uploadSns.isExtracting
                val shouldOpenDownload =
                    stillCurrent && beforeUploadDone.route == ScreenRoute.UPLOAD && !hasRemainingUploadFiles
                val previousStorageId = beforeUploadDone.storage?.id
                val interruptedLoad = stillCurrent && beforeUploadDone.isLoadingData
                // A list requested before this upload finished does not have the bundle.
                if (stillCurrent) cancelLoad()
                if (shouldOpenDownload) setRoute(ScreenRoute.DOWNLOAD)
                _state.update {
                    val cleared = it.copy(
                        uploadFiles = it.uploadFiles.filterNot { draft -> draft.uriString in uploadedUris },
                        uploadSns = it.uploadSns.without { item -> item.key in uploadedSnsKeys },
                        titleInput = "",
                        memoInput = "",
                        uploadTags = emptyList(),
                        uploadTagInput = "",
                        uploadTagError = null,
                        isUploading = false,
                        uploadStorageId = null,
                        uploadProgress = null,
                    )
                    when {
                        !stillCurrent -> cleared
                        shouldOpenDownload -> {
                            val removed = response.evictedBundleIds.toSet() + response.bundle.id
                            val existing = if (response.storage.id == previousStorageId) {
                                it.bundles.filterNot { b -> b.id in removed }
                            } else {
                                emptyList()
                            }
                            cleared.withoutSearchInput().withStorageStats(response.storage).let { next ->
                                next.copy(
                                    viewStorageId = response.storage.id.takeIf { id -> id != next.selectedStorageId },
                                    bundles = listOf(response.bundle) + existing,
                                    searchCategory = BundleSearchCategory.ALL,
                                    bookmarkOnly = false,
                                    errorMessage = null,
                                    noticeMessage = null,
                                ).withStoredSelection()
                            }
                        }
                        // Another storage was opened while the upload was running.
                        response.storage.id != cleared.storage?.id ->
                            cleared.withStorageStats(response.storage).copy(noticeMessage = null)
                        else -> {
                            val removed = response.evictedBundleIds.toSet() + response.bundle.id
                            cleared.withStorageStats(response.storage).copy(
                                bundles = listOf(response.bundle) + it.bundles.filterNot { b -> b.id in removed },
                                noticeMessage = null,
                            ).withStoredSelection()
                        }
                    }
                }
                if (stillCurrent) {
                    if (shouldOpenDownload || interruptedLoad || _state.value.findStorage(response.storage.id) == null) {
                        loadData(allowStorageHighLine = false, quiet = true)
                    }
                    if (shouldOpenDownload) loadShareAddress()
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
                        val expiredSns = e is ArielApiException && e.code == "SNS_JOB_NOT_FOUND"
                        _state.update {
                            it.copy(
                                uploadSns = if (expiredSns) it.uploadSns.withoutExpired(System.currentTimeMillis()) else it.uploadSns,
                                dialogue = line(DialogueAction.UPLOAD_FAIL),
                                errorMessage = when {
                                    pending -> "기기 승인이 필요합니다 (403)"
                                    expiredSns -> snsErrorMessage("SNS_JOB_NOT_FOUND")
                                    else -> describeError(e, FailureContext.UPLOAD)
                                },
                                noticeMessage = null,
                            )
                        }
                        reloadMissingStorage(e)
                    }
                }
            } finally {
                if (uploadToken == token) {
                    uploadJob = null
                    _state.update { it.copy(isUploading = false, uploadStorageId = null, uploadProgress = null) }
                }
            }
        }
    }

    private fun failUpload(message: String) {
        clearStatusDialogueRevert()
        _state.update {
            it.copy(
                uploadEviction = null,
                dialogue = line(DialogueAction.UPLOAD_FAIL),
                errorMessage = message,
                noticeMessage = null,
            )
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
        if (pendingLegacyInboxTransferId != null) {
            val targetId = pendingLegacyInboxTransferId!!
            pendingLegacyInboxTransferId = null
            if (granted) {
                acceptInboxTransfer(targetId, skipLegacyPermissionCheck = true)
            } else {
                _state.update { cur ->
                    cur.copy(
                        directInbox = cur.directInbox.copy(
                            cardErrors = cur.directInbox.cardErrors + (targetId to "저장 권한이 필요합니다"),
                        ),
                    )
                }
            }
            return
        }
        if (pendingLegacyDirectReceive) {
            pendingLegacyDirectReceive = false
            if (granted) {
                acceptIncomingDirectTransfer(skipLegacyPermissionCheck = true)
            } else {
                pendingAcceptDirectReceiveAfterFolder = true
                effectChannel.trySend(ArielEffect.LaunchDirectReceiveFolderPicker)
            }
            return
        }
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

    private fun toggleBundleBookmark(bundleId: String) {
        val snapshot = _state.value
        val bundle = snapshot.bundles.find { it.id == bundleId } ?: return
        if (snapshot.isDeleteMode || bundleId in snapshot.bookmarkingBundleIds) return
        val deviceId = snapshot.deviceId
        if (deviceId == null || snapshot.deviceStatus != DeviceStatus.APPROVED) {
            _state.update { it.copy(errorMessage = "기기 승인이 필요합니다", noticeMessage = null) }
            return
        }
        val bookmarked = !bundle.bookmarked
        var activeUrl = snapshot.serverUrl
        _state.update {
            it.copy(
                bookmarkingBundleIds = it.bookmarkingBundleIds + bundleId,
                errorMessage = null,
                noticeMessage = null,
            )
        }
        viewModelScope.launch {
            try {
                // One request at a time, so the storage numbers of the last answer are the newest.
                bookmarkMutex.withLock {
                    val (resolvedUrl, response) = executeWithPortFallback(
                        initialUrl = activeUrl,
                        onSwitched = { activeUrl = it },
                    ) { url ->
                        withContext(ioDispatcher) {
                            backendClient.setBundleBookmark(url, deviceId, bundleId, bookmarked)
                        }
                    }
                    activeUrl = resolvedUrl
                    if (!isCurrent(activeUrl, deviceId)) return@withLock
                    val interruptedLoad = _state.value.isLoadingData
                    // A list requested before the change would bring the old bookmark back.
                    cancelLoad()
                    _state.update {
                        it.withStorageStats(response.storage).copy(
                            bundles = it.bundles.map { b -> if (b.id == bundleId) response.bundle else b },
                        ).withStoredEditBaseline()
                    }
                    if (interruptedLoad) loadData(allowStorageHighLine = false)
                    if (!_state.value.isDeleteMode) {
                        showTemporaryStatusDialogue(
                            if (bookmarked) "자동 정리에서 제외해 뒀어요." else "북마크를 해제했어요.",
                        )
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (isCurrent(activeUrl, deviceId) && !handleRevoked(e)) {
                    handlePendingForbidden(e)
                    _state.update { it.copy(errorMessage = describeError(e), noticeMessage = null) }
                }
            } finally {
                _state.update { it.copy(bookmarkingBundleIds = it.bookmarkingBundleIds - bundleId) }
            }
        }
    }

    private fun enterDeleteMode() {
        val current = _state.value
        if (current.isDeleteMode || current.isDeleting || current.bundles.isEmpty()) return
        clearStatusDialogueRevert()
        _state.update {
            it.withoutDeleteMode().copy(
                isDeleteMode = true,
                dialogue = line(DialogueAction.ENTER_DELETE_MODE),
                errorMessage = null,
                noticeMessage = null,
            )
        }
    }

    private fun exitDeleteMode() {
        val current = _state.value
        if (!current.isDeleteMode || current.isDeleting) return
        clearStatusDialogueRevert()
        _state.update {
            it.withoutDeleteMode().copy(
                dialogue = line(DialogueAction.CANCEL_DELETE),
                errorMessage = null,
            )
        }
    }

    private fun updateSelection(select: (ArielUiState) -> Set<String>) = _state.update {
        if (it.isDeleteMode && !it.isDeleting) it.copy(selectedBundleIds = select(it)) else it
    }

    private fun confirmBatchDelete() {
        val snapshot = _state.value
        if (!snapshot.canConfirmBatchDelete) return
        val deviceId = snapshot.deviceId
        if (deviceId == null || snapshot.deviceStatus != DeviceStatus.APPROVED) {
            _state.update { it.copy(errorMessage = "기기 승인이 필요합니다", noticeMessage = null) }
            return
        }
        val storageId = snapshot.storage?.id
        var activeUrl = snapshot.serverUrl
        _state.update { it.copy(isDeleting = true, errorMessage = null, noticeMessage = null) }
        viewModelScope.launch {
            try {
                for (ids in snapshot.selectedBundleIds.chunked(ArielBackendClient.MAX_BATCH_DELETE_IDS)) {
                    val (resolvedUrl, response) = executeWithPortFallback(
                        initialUrl = activeUrl,
                        onSwitched = { activeUrl = it },
                    ) { url ->
                        withContext(ioDispatcher) { backendClient.batchDeleteBundles(url, deviceId, storageId, ids) }
                    }
                    activeUrl = resolvedUrl
                    if (!isCurrent(activeUrl, deviceId)) return@launch
                    cancelLoad()
                    // The server only names bundles it still had, so the others of the request are gone as well.
                    val removed = ids.toSet() + response.deletedIds
                    _state.update {
                        it.withStorageStats(response.storage).copy(
                            bundles = it.bundles.filterNot { b -> b.id in removed },
                            selectedBundleIds = it.selectedBundleIds - removed,
                        )
                    }
                }
                clearStatusDialogueRevert()
                _state.update { it.withoutDeleteMode().copy(dialogue = line(DialogueAction.DONE_DELETE)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (isCurrent(activeUrl, deviceId) && !handleRevoked(e)) {
                    handlePendingForbidden(e)
                    _state.update { it.copy(errorMessage = describeError(e), noticeMessage = null) }
                    reloadMissingStorage(e)
                }
            } finally {
                _state.update { it.copy(isDeleting = false) }
            }
        }
    }

    private fun openBundleEdit(bundle: BundleDto) {
        val current = _state.value
        if (current.isDeleteMode) return
        if (current.bundleEdit.isSaving) {
            // Another screen was opened over a running save, which has to end before the next edit.
            setRoute(ScreenRoute.BUNDLE_EDIT)
            return
        }
        clearStatusDialogueRevert()
        _state.update {
            it.copy(
                bundleEdit = BundleEditUiState(
                    bundleId = bundle.id,
                    sourceStorageId = it.storage?.id,
                    storageId = it.storage?.id,
                    originalTotalBytes = bundle.totalSize,
                    originalBookmarked = bundle.bookmarked,
                    existingFiles = bundle.files.sortedBy { file -> file.sortOrder },
                    titleInput = bundle.title.orEmpty(),
                    memoInput = bundle.memo.orEmpty(),
                    tags = bundle.tags,
                ),
                dialogue = DialogueLine(ArielExpression.DEFAULT, "고칠 내용 정리되면 저장 눌러요. 바로 반영해 둘게요."),
                errorMessage = null,
                noticeMessage = null,
            )
        }
        setRoute(ScreenRoute.BUNDLE_EDIT)
    }

    /** Ends a running save first; without one it drops the edit and shows the list as it was left. */
    private fun cancelBundleEdit() {
        val current = _state.value
        if (current.route != ScreenRoute.BUNDLE_EDIT) return
        if (current.bundleEdit.isSaving) {
            cancelActiveBundleEditSave()
            return
        }
        clearStatusDialogueRevert()
        setRoute(ScreenRoute.DOWNLOAD)
        _state.update {
            it.copy(bundleEdit = BundleEditUiState(), dialogue = line(DialogueAction.ENTER_DOWNLOAD))
        }
    }

    /** The values of a running save are fixed. */
    private fun updateEdit(change: (BundleEditUiState) -> BundleEditUiState) = _state.update {
        if (it.bundleEdit.isSaving) it else it.copy(bundleEdit = change(it.bundleEdit))
    }

    /** Other files or another storage make another check necessary, so what was asked before is void. */
    private fun updateEditFiles(change: (BundleEditUiState) -> BundleEditUiState) {
        cancelEvictionCheck()
        updateEdit { change(it).copy(eviction = null, errorMessage = null) }
    }

    private fun abortEditSave() {
        editSaveToken++
        editSaveJob?.cancel()
        editSaveJob = null
    }

    private fun cancelActiveBundleEditSave() {
        if (!_state.value.bundleEdit.isSaving) return
        abortEditSave()
        _state.update {
            it.copy(
                bundleEdit = it.bundleEdit.copy(
                    isSaving = false,
                    saveProgress = null,
                    errorMessage = null,
                ),
            )
        }
    }

    private fun saveBundleEdit(evictionConfirmed: Boolean) {
        val snapshot = _state.value
        // The edit screen already says why nothing can be saved.
        if (snapshot.bundleEdit.bundleId.isEmpty() || !snapshot.canSaveBundleEdit) return
        val deviceId = snapshot.deviceId
        if (deviceId == null || snapshot.deviceStatus != DeviceStatus.APPROVED) {
            updateEdit { it.copy(eviction = null, errorMessage = "기기 승인이 필요합니다") }
            return
        }
        // A tag typed without adding it belongs to the bundle too.
        val edit = _state.updateAndGet {
            it.copy(bundleEdit = it.bundleEdit.withTypedTags(it.bundleEdit.tagInput, keepLast = false).copy(eviction = null))
        }.bundleEdit
        if (edit.tagError != null) return
        val storage = snapshot.editStorage
        if (storage != null && !evictionConfirmed && snapshot.editNeedsEviction) {
            updateEdit { it.copy(errorMessage = null) }
            checkEviction(
                storageId = storage.id,
                addBytes = edit.finalKnownBytes,
                bundleId = edit.bundleId,
                context = FailureContext.BUNDLE_EDIT,
                onRoom = { saveBundleEdit(evictionConfirmed = true) },
                onEviction = { eviction -> updateEdit { it.copy(eviction = eviction) } },
                onFailure = { message -> updateEdit { it.copy(errorMessage = message) } },
            )
            return
        }
        val newFiles = edit.newFiles
        val keepFileIds = edit.activeExistingFiles.map { it.id }
        val knownTotal = if (newFiles.any { it.sizeBytes < 0L }) -1L else edit.newFilesKnownBytes
        val token = ++editSaveToken
        updateEdit {
            it.copy(
                isSaving = true,
                saveProgress = TransferProgress("저장", 0L, knownTotal),
                errorMessage = null,
            )
        }
        editSaveJob = viewModelScope.launch {
            var activeUrl = snapshot.serverUrl
            var bytesSent = 0L
            suspend fun send(url: String) = withContext(ioDispatcher) {
                backendClient.updateBundle(
                    serverUrl = url,
                    deviceId = deviceId,
                    storageId = edit.storageId,
                    bundleId = edit.bundleId,
                    title = edit.titleInput.trim(),
                    memo = edit.memoInput.trim(),
                    tags = edit.tags,
                    keepFileIds = keepFileIds,
                    newFiles = newFiles,
                    sourceReader = uploadSourceReader,
                ) { progress ->
                    bytesSent = maxOf(bytesSent, progress.bytesTransferred)
                    _state.update {
                        if (it.bundleEdit.isSaving && editSaveToken == token) {
                            it.copy(bundleEdit = it.bundleEdit.copy(saveProgress = progress))
                        } else {
                            it
                        }
                    }
                }
            }
            try {
                val response = try {
                    send(activeUrl)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    // Only retry on another port when no payload bytes were written yet.
                    if (bytesSent > 0L) throw e
                    activeUrl = tryFallbackServerPort(activeUrl, e) ?: throw e
                    send(activeUrl)
                }
                if (editSaveToken != token || !isCurrent(activeUrl, deviceId)) return@launch
                val interruptedLoad = _state.value.isLoadingData
                // A list requested before the save would bring the old bundle back.
                cancelLoad()
                val evicted = response.evictedBundleIds.toSet()
                val onEditScreen = _state.value.route == ScreenRoute.BUNDLE_EDIT
                if (onEditScreen) setRoute(ScreenRoute.DOWNLOAD)
                val gone = if (edit.isMoving) evicted + response.bundle.id else evicted
                _state.update {
                    it.withStorageStats(response.storage).copy(
                        bundles = it.bundles
                            .filterNot { b -> b.id in gone }
                            .map { b -> if (b.id == response.bundle.id) response.bundle else b },
                        bundleEdit = BundleEditUiState(),
                    ).withStoredSelection()
                }
                // The answer only has the numbers of the storage the bundle moved to.
                if (interruptedLoad || edit.isMoving) loadData(allowStorageHighLine = false, quiet = !interruptedLoad)
                val done = if (edit.isMoving) {
                    "${formatWithKoreanRo(response.storage.name)} 옮겨 뒀어요."
                } else {
                    "수정한 내용 반영해 뒀어요."
                }
                showTemporaryStatusDialogue(
                    text = if (evicted.isNotEmpty()) {
                        "$done 오래된 묶음 ${evicted.size}개를 정리했어요."
                    } else {
                        "$done 확인해 봐요."
                    },
                    restoreTo = if (onEditScreen) line(DialogueAction.ENTER_DOWNLOAD) else null,
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (editSaveToken == token && isCurrent(activeUrl, deviceId) && !handleRevoked(e)) {
                    handlePendingForbidden(e)
                    val message = describeError(e, FailureContext.BUNDLE_EDIT)
                    _state.update {
                        it.copy(
                            bundleEdit = it.bundleEdit.copy(errorMessage = message),
                            errorMessage = if (it.route == ScreenRoute.BUNDLE_EDIT) it.errorMessage else message,
                        )
                    }
                    reloadMissingStorage(e)
                }
            } finally {
                if (editSaveToken == token) {
                    editSaveJob = null
                    _state.update {
                        it.copy(bundleEdit = it.bundleEdit.copy(isSaving = false, saveProgress = null))
                    }
                }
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
                            statusMessage = "v${pending.versionName} 설치 창을 열었어요.",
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
                                statusMessage = "새 버전 v${release.versionName}이 나왔어요.",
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
                                    if (response.available) "이미 최신 버전이에요." else "등록된 업데이트가 없어요."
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
                    statusMessage = null,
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
                                statusMessage = if (latestResponse.available) "이미 최신 버전이에요." else "등록된 업데이트가 없어요.",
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
                                                statusMessage = null,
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
                        statusMessage = "v${release.versionName} 설치 창을 열었어요.",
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
                        statusMessage = "알 수 없는 앱 설치 권한을 허용하면 설치를 이어갈게요.",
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
                    statusMessage = "업데이트 다운로드를 취소했어요.",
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
                                statusMessage = "v${release.versionName} 설치 창을 열었어요.",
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
        error is ArielApiException && error.statusCode == 404 -> "서버에 등록된 업데이트가 없어요."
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
        BUNDLE_EDIT,
    }

    private fun describeErrorCode(code: String, context: FailureContext): String? =
        if (context == FailureContext.BUNDLE_EDIT) bundleEditErrorMessage(code) else apiErrorMessage(code)

    private fun describeError(error: Throwable, context: FailureContext = FailureContext.GENERAL): String = when {
        error is ArielApiException -> describeErrorCode(error.code, context) ?: when (error.statusCode) {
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
        error is FileNotFoundException &&
            (context == FailureContext.UPLOAD || context == FailureContext.BUNDLE_EDIT) -> "선택한 파일을 읽을 수 없습니다"
        error is FileNotFoundException && context == FailureContext.DOWNLOAD -> "저장 위치에 접근할 수 없습니다"
        error is IOException && context == FailureContext.DOWNLOAD -> "네트워크 또는 저장 공간 오류가 발생했습니다"
        error is IOException -> "네트워크 오류가 발생했습니다"
        else -> "요청을 처리하지 못했습니다"
    }

    private fun toggleDirectReceive(enabled: Boolean) {
        if (enabled) {
            val treeUri = _state.value.settings.saveFolderTreeUri
            if (treeUri.isNullOrBlank() || !directTransferScheduler.hasValidDirectReceiveFolder(treeUri)) {
                pendingEnableDirectReceiveAfterFolder = true
                effectChannel.trySend(ArielEffect.LaunchDirectReceiveFolderPicker)
                return
            }
            if (needsNotificationPermission()) {
                effectChannel.trySend(ArielEffect.RequestNotificationPermission)
            }
        } else {
            pendingEnableDirectReceiveAfterFolder = false
        }
        applyDirectReceiveEnabled(enabled)
    }

    private fun onDirectReceiveFolderPicked(treeUriString: String?, label: String?) {
        if (treeUriString.isNullOrBlank()) {
            pendingEnableDirectReceiveAfterFolder = false
            pendingAcceptDirectReceiveAfterFolder = false
            return
        }
        val resolvedLabel = label?.trim()?.takeIf { it.isNotEmpty() } ?: "지정 폴더"
        preferencesStore.setDirectReceiveFolder(treeUriString, resolvedLabel)
        _state.update {
            it.copy(
                settings = it.settings.copy(
                    saveFolderTreeUri = treeUriString,
                    saveFolderLabel = resolvedLabel,
                    errorMessage = null,
                ),
                directReceive = it.directReceive.copy(
                    effectiveSaveLocationLabel = resolvedLabel,
                ),
            )
        }
        if (pendingEnableDirectReceiveAfterFolder) {
            pendingEnableDirectReceiveAfterFolder = false
            if (needsNotificationPermission()) {
                effectChannel.trySend(ArielEffect.RequestNotificationPermission)
            }
            applyDirectReceiveEnabled(true)
        } else if (pendingAcceptDirectReceiveAfterFolder) {
            pendingAcceptDirectReceiveAfterFolder = false
            acceptIncomingDirectTransfer(skipLegacyPermissionCheck = true)
        } else {
            showTemporaryStatusDialogue("저장 폴더를 $resolvedLabel 쪽으로 바꿔 뒀어요.", ArielExpression.SMILE)
        }
    }

    private fun resolveEffectiveDirectReceiveLocationLabel(): String {
        val treeUri = preferencesStore.getDirectReceiveTreeUri()
        return if (directTransferScheduler.hasValidDirectReceiveFolder(treeUri)) {
            preferencesStore.getDirectReceiveFolderLabel()?.takeIf { it.isNotBlank() } ?: "지정 폴더"
        } else {
            "Download/ArielDrop"
        }
    }

    private fun applyDirectReceiveEnabled(enabled: Boolean) {
        preferencesStore.setDirectReceiveEnabled(enabled)
        val snapshot = _state.value
        val activeServer = snapshot.serverUrl
        preferencesStore.setLastSyncedDirectReceiveEnabled(activeServer, null)
        _state.update {
            it.copy(
                settings = it.settings.copy(
                    directReceiveEnabled = enabled,
                    isSyncingDirectReceive = it.deviceStatus == DeviceStatus.APPROVED,
                    errorMessage = null,
                ),
            )
        }
        val deviceId = snapshot.deviceId
        if (deviceId == null || snapshot.deviceStatus != DeviceStatus.APPROVED) {
            return
        }
        directReceiveToggleJob?.cancel()
        directReceiveToggleJob = viewModelScope.launch {
            var activeUrl = snapshot.serverUrl
            try {
                val fcmToken = withContext(ioDispatcher) { fcmTokenProvider.getToken() }
                val shouldSendToken = !fcmToken.isNullOrBlank() &&
                    fcmToken != preferencesStore.getLastSyncedFcmToken(activeUrl)
                val (resolvedUrl, _) = executeWithPortFallback(
                    initialUrl = activeUrl,
                    onSwitched = { activeUrl = it },
                ) { url ->
                    withContext(ioDispatcher) {
                        backendClient.updateDevicePreferences(
                            serverUrl = url,
                            deviceId = deviceId,
                            directReceiveEnabled = enabled,
                            fcmToken = if (shouldSendToken) fcmToken else null,
                            includeFcmToken = shouldSendToken,
                        )
                    }
                }
                activeUrl = resolvedUrl
                if (shouldSendToken && !fcmToken.isNullOrBlank()) {
                    preferencesStore.setLastSyncedFcmToken(activeUrl, fcmToken)
                }
                preferencesStore.setLastSyncedDirectReceiveEnabled(activeUrl, enabled)
                if (!isCurrent(activeUrl, deviceId)) return@launch
                _state.update {
                    it.copy(settings = it.settings.copy(isSyncingDirectReceive = false, errorMessage = null))
                }
                showTemporaryStatusDialogue(
                    if (enabled) "자동 수신 켜 뒀어요. 파일이 오면 내가 바로 받아 둘게요." else "자동 수신 꺼 뒀어요. 올 때마다 먼저 물어볼게요.",
                    ArielExpression.SMILE,
                )
                if (enabled) {
                    syncPendingDirectTransfers()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (isCurrent(activeUrl, deviceId) && !handleRevoked(e)) {
                    _state.update {
                        it.copy(
                            settings = it.settings.copy(
                                isSyncingDirectReceive = false,
                                errorMessage = describeError(e),
                            ),
                        )
                    }
                }
            }
        }
    }

    private fun syncDirectTransferState() {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return
        if (snapshot.deviceStatus != DeviceStatus.APPROVED) return
        directSyncJob?.cancel()
        directSyncJob = viewModelScope.launch {
            var activeUrl = snapshot.serverUrl
            try {
                val token = withContext(ioDispatcher) { fcmTokenProvider.getToken() }
                val lastToken = preferencesStore.getLastSyncedFcmToken(activeUrl)
                val shouldUpdateToken = !token.isNullOrBlank() && token != lastToken
                val localAutoEnabled = preferencesStore.isDirectReceiveEnabled()
                val lastSyncedAuto = preferencesStore.getLastSyncedDirectReceiveEnabled(activeUrl)
                val shouldUpdateAuto = lastSyncedAuto != localAutoEnabled
                if (shouldUpdateToken || shouldUpdateAuto) {
                    val (resolvedUrl, _) = executeWithPortFallback(
                        initialUrl = activeUrl,
                        onSwitched = { activeUrl = it },
                    ) { url ->
                        withContext(ioDispatcher) {
                            backendClient.updateDevicePreferences(
                                serverUrl = url,
                                deviceId = deviceId,
                                directReceiveEnabled = localAutoEnabled,
                                fcmToken = if (shouldUpdateToken) token else null,
                                includeFcmToken = shouldUpdateToken,
                            )
                        }
                    }
                    activeUrl = resolvedUrl
                    if (shouldUpdateToken && !token.isNullOrBlank()) {
                        preferencesStore.setLastSyncedFcmToken(activeUrl, token)
                    }
                    preferencesStore.setLastSyncedDirectReceiveEnabled(activeUrl, localAutoEnabled)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Silent best-effort sync; next HostStarted or worker will retry.
            }
            syncPendingDirectTransfers()
            syncDirectShareShortcuts()
        }
    }

    private suspend fun syncDirectShareShortcuts() {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return
        if (snapshot.deviceStatus != DeviceStatus.APPROVED) return
        var activeUrl = snapshot.serverUrl
        try {
            val (resolvedUrl, targets) = executeWithPortFallback(
                initialUrl = activeUrl,
                onSwitched = { activeUrl = it },
            ) { url ->
                withContext(ioDispatcher) { backendClient.listDirectTransferTargets(url, deviceId) }
            }
            activeUrl = resolvedUrl
            publishDirectShareShortcuts(activeUrl, deviceId, targets)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (isCurrent(activeUrl, deviceId)) handleRevoked(e)
        }
    }

    private fun publishDirectShareShortcuts(serverUrl: String, deviceId: String, targets: List<DirectTransferTargetDto>) {
        // The answer may arrive after the server or the approval changed.
        if (!isCurrent(serverUrl, deviceId) || _state.value.deviceStatus != DeviceStatus.APPROVED) return
        directShareShortcuts.publish(targets)
    }

    private suspend fun syncPendingDirectTransfers() {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return
        if (snapshot.deviceStatus != DeviceStatus.APPROVED) return
        var activeUrl = snapshot.serverUrl
        try {
            val (resolvedUrl, items) = executeWithPortFallback(
                initialUrl = activeUrl,
                onSwitched = { activeUrl = it },
            ) { url ->
                withContext(ioDispatcher) { backendClient.listPendingDirectTransfers(url, deviceId) }
            }
            activeUrl = resolvedUrl
            if (!isCurrent(activeUrl, deviceId)) return
            _state.update { it.copy(pendingIncomingTransfers = items) }
            val autoEnabled = preferencesStore.isDirectReceiveEnabled()
            val treeUri = preferencesStore.getDirectReceiveTreeUri()
            if (autoEnabled && directTransferScheduler.hasValidDirectReceiveFolder(treeUri)) {
                items.forEach { transfer ->
                    directTransferScheduler.enqueueAutoReceive(transfer.id)
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (isCurrent(activeUrl, deviceId)) {
                handleRevoked(e)
            }
        }
    }

    private fun onDirectFilesPicked(files: List<UploadFileDraft>) {
        if (files.isEmpty()) return
        _state.update { current ->
            if (current.directTransfer.isSending) {
                current
            } else {
                current.copy(
                    directTransfer = current.directTransfer.copy(
                        phase = DirectTransferPhase.COMPOSE,
                        files = mergeDrafts(current.directTransfer.files, files),
                        errorMessage = null,
                    ),
                )
            }
        }
    }

    private fun refreshDirectTargets() {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return
        if (snapshot.deviceStatus != DeviceStatus.APPROVED) return
        directTargetsJob?.cancel()
        _state.update {
            it.copy(directTransfer = it.directTransfer.copy(isLoadingTargets = true))
        }
        directTargetsJob = viewModelScope.launch {
            var activeUrl = snapshot.serverUrl
            try {
                val (resolvedUrl, targets) = executeWithPortFallback(
                    initialUrl = activeUrl,
                    onSwitched = { activeUrl = it },
                ) { url ->
                    withContext(ioDispatcher) { backendClient.listDirectTransferTargets(url, deviceId) }
                }
                activeUrl = resolvedUrl
                if (!isCurrent(activeUrl, deviceId)) return@launch
                publishDirectShareShortcuts(activeUrl, deviceId, targets)
                _state.update { current ->
                    val existingSelected = current.directTransfer.selectedTargetId
                    val nextSelected = if (existingSelected != null && targets.any { it.id == existingSelected }) {
                        explicitDirectTargetRequested = false
                        existingSelected
                    } else if (explicitDirectTargetRequested) {
                        // Keep unselected across step revisits until the user picks a device explicitly.
                        null
                    } else {
                        targets.firstOrNull()?.id
                    }
                    current.copy(
                        directTransfer = current.directTransfer.copy(
                            targets = targets,
                            selectedTargetId = nextSelected,
                            isLoadingTargets = false,
                            errorMessage = current.directTransfer.failureReasonOr(null),
                        ),
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (isCurrent(activeUrl, deviceId) && !handleRevoked(e)) {
                    _state.update {
                        it.copy(
                            directTransfer = it.directTransfer.copy(
                                isLoadingTargets = false,
                                errorMessage = it.directTransfer.failureReasonOr(describeError(e)),
                            ),
                        )
                    }
                }
            }
        }
    }

    /** A list refresh that ends after a failed transfer must not replace the reason shown for it. */
    private fun DirectTransferUiState.failureReasonOr(message: String?): String? =
        if (phase == DirectTransferPhase.FAILED) errorMessage else message

    private fun openBundleDirectTransfer(bundle: BundleDto) {
        if (_state.value.directTransfer.isSending) return
        clearStatusDialogueRevert()
        directSnsQueue.cancel()
        explicitDirectTargetRequested = false
        _state.update { current ->
            current.copy(
                errorMessage = null,
                noticeMessage = null,
                directTransfer = DirectTransferUiState(
                    step = 2,
                    phase = DirectTransferPhase.COMPOSE,
                    sourceBundleId = bundle.id,
                    bundleFiles = bundle.files.sortedBy { it.sortOrder },
                    returnToDownload = true,
                    targets = current.directTransfer.targets,
                    selectedTargetId = current.directTransfer.selectedTargetId,
                ),
            )
        }
        setRoute(ScreenRoute.DIRECT_TRANSFER)
        if (_state.value.deviceStatus == DeviceStatus.APPROVED) {
            refreshDirectTargets()
        }
    }

    private fun leaveDirectTransfer(resetDraft: Boolean) {
        val current = _state.value
        if (current.directTransfer.isSending) return
        val backToDownload = current.directTransfer.returnToDownload
        if (resetDraft || backToDownload) {
            explicitDirectTargetRequested = false
            _state.update {
                it.copy(
                    directTransfer = DirectTransferUiState(
                        targets = it.directTransfer.targets,
                        selectedTargetId = it.directTransfer.selectedTargetId,
                    ),
                )
            }
        }
        if (backToDownload) {
            clearStatusDialogueRevert()
            _state.update {
                it.copy(
                    dialogue = line(DialogueAction.ENTER_DOWNLOAD),
                    errorMessage = null,
                    noticeMessage = null,
                )
            }
            setRoute(ScreenRoute.DOWNLOAD)
            if (_state.value.deviceStatus == DeviceStatus.APPROVED) {
                loadData(allowStorageHighLine = false, quiet = true)
            }
        } else {
            goHome()
        }
    }

    private fun submitDirectTransfer() {
        val snapshot = _state.value
        val dt = snapshot.directTransfer
        if (dt.isSending || dt.sns.isExtracting) return
        val deviceId = snapshot.deviceId ?: return
        if (snapshot.deviceStatus != DeviceStatus.APPROVED) {
            _state.update { it.copy(directTransfer = it.directTransfer.copy(errorMessage = "기기 승인이 필요합니다")) }
            return
        }
        if (!dt.hasFiles) {
            _state.update {
                it.copy(
                    directTransfer = it.directTransfer.copy(
                        phase = DirectTransferPhase.COMPOSE,
                        step = 1,
                        errorMessage = "전송할 파일을 먼저 선택해 주세요.",
                    ),
                )
            }
            return
        }
        val targetId = dt.selectedTargetId
        val target = dt.targets.firstOrNull { it.id == targetId }
        if (targetId == null || target == null) {
            _state.update {
                it.copy(
                    directTransfer = it.directTransfer.copy(
                        phase = DirectTransferPhase.COMPOSE,
                        step = 2,
                        errorMessage = "파일을 받을 기기를 선택해 주세요.",
                    ),
                )
            }
            return
        }

        val bundleIdSnapshot = dt.sourceBundleId?.takeIf { dt.bundleFiles.isNotEmpty() }
        val bundleFilesSnapshot = dt.bundleFiles
        val itemsSnapshot = pickedItems(dt.files, dt.sns)
        val filesSnapshot = itemsSnapshot.filterIsInstance<PickedItem.Local>().map { it.draft }
        val snsSources = snsSourcesOf(itemsSnapshot)
        val itemOrder = itemOrderOf(bundleFilesSnapshot.map { it.id }.takeIf { bundleIdSnapshot != null }.orEmpty(), itemsSnapshot)
        val snsSnapshot = dt.sns
        val token = ++directSendToken
        directSendJob?.cancel()
        _state.update {
            it.copy(
                directTransfer = it.directTransfer.copy(
                    isSending = true,
                    lastTargetName = target.name,
                    errorMessage = null,
                ),
            )
        }
        directSendJob = viewModelScope.launch {
            var activeUrl = snapshot.serverUrl
            try {
                val (resolvedUrl, response) = executeWithPortFallback(
                    initialUrl = activeUrl,
                    onSwitched = { activeUrl = it },
                ) { url ->
                    withContext(ioDispatcher) {
                        backendClient.createDirectTransfer(
                            serverUrl = url,
                            deviceId = deviceId,
                            targetDeviceId = targetId,
                            files = filesSnapshot,
                            sourceReader = uploadSourceReader,
                            onProgress = {},
                            sourceBundleId = bundleIdSnapshot,
                            sourceFileIds = bundleFilesSnapshot.map { it.id },
                            snsSources = snsSources,
                            itemOrder = itemOrder,
                        )
                    }
                }
                activeUrl = resolvedUrl
                if (token != directSendToken || !isCurrent(activeUrl, deviceId)) return@launch
                _state.update { cur ->
                    cur.copy(
                        directTransfer = cur.directTransfer.copy(
                            phase = DirectTransferPhase.SUCCESS,
                            sentBundleFiles = bundleFilesSnapshot,
                            sentFiles = filesSnapshot,
                            sentSns = snsSnapshot,
                            bundleFiles = emptyList(),
                            files = emptyList(),
                            sns = SnsPickUiState(),
                            lastTargetName = response.transfer.targetDeviceName?.takeIf { it.isNotBlank() } ?: target.name,
                            isSending = false,
                            hasUnseenResult = cur.route != ScreenRoute.DIRECT_TRANSFER,
                            errorMessage = null,
                        ),
                    )
                }
            } catch (e: CancellationException) {
                if (token == directSendToken) {
                    _state.update { cur ->
                        cur.copy(directTransfer = cur.directTransfer.copy(isSending = false))
                    }
                }
                throw e
            } catch (e: Exception) {
                if (token != directSendToken || !isCurrent(activeUrl, deviceId)) return@launch
                if (handleRevoked(e)) return@launch
                handlePendingForbidden(e)
                val expiredSns = e is ArielApiException && e.code == "SNS_JOB_NOT_FOUND"
                if (expiredSns) {
                    val expiredMessage = snsErrorMessage("SNS_JOB_NOT_FOUND")
                    _state.update { cur ->
                        cur.copy(
                            directTransfer = cur.directTransfer.copy(
                                phase = DirectTransferPhase.COMPOSE,
                                step = 1,
                                isSending = false,
                                sns = cur.directTransfer.sns.withoutExpired(System.currentTimeMillis()).copy(errorMessage = expiredMessage),
                                errorMessage = null,
                            ),
                        )
                    }
                    return@launch
                }
                val message = when {
                    e is ArielApiException && e.statusCode == 413 ->
                        "직접 전송 임시 저장소 용량(10GB)이 부족해서 보낼 수 없어요."
                    e is ArielApiException && e.code == "BUNDLE_NOT_FOUND" ->
                        "원본 묶음을 찾을 수 없습니다."
                    e is ArielApiException && e.code == "FILE_NOT_FOUND" ->
                        "원본 파일을 찾을 수 없습니다."
                    e is ArielApiException && (e.statusCode == 400 || e.statusCode == 404) ->
                        e.message
                    else -> describeError(e, FailureContext.UPLOAD)
                }
                _state.update { cur ->
                    cur.copy(
                        directTransfer = cur.directTransfer.copy(
                            phase = DirectTransferPhase.FAILED,
                            isSending = false,
                            hasUnseenResult = cur.route != ScreenRoute.DIRECT_TRANSFER,
                            lastTargetName = target.name,
                            errorMessage = message,
                        ),
                    )
                }
            }
        }
    }

    /** Stops the running transfer and returns to the device step with the picked files and device kept. */
    private fun cancelDirectTransfer() {
        if (!_state.value.directTransfer.isSending) return
        directSendToken++
        directSendJob?.cancel()
        directSendJob = null
        _state.update {
            it.copy(
                directTransfer = it.directTransfer.copy(
                    isSending = false,
                    phase = DirectTransferPhase.COMPOSE,
                    step = 2,
                    errorMessage = null,
                ),
            )
        }
    }

    private fun openIncomingDirectTransfer(transferId: String) {
        val cleaned = transferId.trim()
        if (cleaned.isEmpty()) return
        val snapshot = _state.value
        val deviceId = snapshot.deviceId
        if (deviceId == null || snapshot.deviceStatus != DeviceStatus.APPROVED) {
            pendingIncomingTransferIdToOpen = cleaned
            setRoute(ScreenRoute.CONNECTION)
            return
        }
        clearStatusDialogueRevert()
        _state.update {
            it.copy(
                directReceive = DirectReceiveUiState(
                    transferId = cleaned,
                    effectiveSaveLocationLabel = resolveEffectiveDirectReceiveLocationLabel(),
                    isLoading = true,
                ),
                errorMessage = null,
                noticeMessage = null,
            )
        }
        setRoute(ScreenRoute.DIRECT_RECEIVE)
        directReceiveJob?.cancel()
        directReceiveJob = viewModelScope.launch {
            var activeUrl = snapshot.serverUrl
            try {
                val (resolvedUrl, transfer) = executeWithPortFallback(
                    initialUrl = activeUrl,
                    onSwitched = { activeUrl = it },
                ) { url ->
                    withContext(ioDispatcher) { backendClient.getDirectTransfer(url, deviceId, cleaned) }
                }
                activeUrl = resolvedUrl
                if (!isCurrent(activeUrl, deviceId)) return@launch
                val statusMsg = when (transfer.status) {
                    DirectTransferStatus.PENDING -> null
                    DirectTransferStatus.RECEIVED -> "이미 수신을 마친 전송입니다."
                    DirectTransferStatus.REJECTED -> "이미 거절한 전송입니다."
                    DirectTransferStatus.EXPIRED -> "보관 기간(72시간)이 지나 만료된 전송입니다."
                }
                _state.update { cur ->
                    cur.copy(
                        directReceive = cur.directReceive.copy(
                            transfer = transfer,
                            isLoading = false,
                            statusMessage = statusMsg,
                            errorMessage = null,
                        ),
                        dialogue = if (transfer.status == DirectTransferStatus.PENDING) {
                            DialogueLine(
                                ArielExpression.SURPRISED,
                                "${transfer.senderName}에서 파일이 왔어요. 받을 건가요, 치워 버릴까요?",
                            )
                        } else {
                            DialogueLine(ArielExpression.DEFAULT, statusMsg ?: "이미 끝난 전송이에요.")
                        },
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!isCurrent(activeUrl, deviceId) || handleRevoked(e)) return@launch
                val msg = if (e is ArielApiException && (e.statusCode == 404 || e.statusCode == 410)) {
                    "이미 처리되었거나 만료된 전송입니다."
                } else {
                    describeError(e)
                }
                _state.update { cur ->
                    cur.copy(
                        directReceive = cur.directReceive.copy(
                            isLoading = false,
                            errorMessage = msg,
                        ),
                    )
                }
            }
        }
    }

    private fun acceptIncomingDirectTransfer(skipLegacyPermissionCheck: Boolean = false) {
        val snapshot = _state.value
        val dr = snapshot.directReceive
        val transferId = dr.transferId ?: return
        val deviceId = snapshot.deviceId ?: return
        if (dr.isProcessing || snapshot.deviceStatus != DeviceStatus.APPROVED) return
        val treeUri = preferencesStore.getDirectReceiveTreeUri()
        val hasValidSafFolder = directTransferScheduler.hasValidDirectReceiveFolder(treeUri)
        if (!hasValidSafFolder && !skipLegacyPermissionCheck && needsLegacyStoragePermission()) {
            pendingLegacyDirectReceive = true
            effectChannel.trySend(ArielEffect.RequestLegacyStoragePermission)
            return
        }
        val senderName = dr.transfer?.senderName ?: "다른 기기"

        _state.update {
            it.copy(
                directReceive = it.directReceive.copy(
                    effectiveSaveLocationLabel = resolveEffectiveDirectReceiveLocationLabel(),
                    isProcessing = true,
                    progress = TransferProgress("수신 준비 중", 0L, dr.transfer?.totalSize ?: -1L),
                    errorMessage = null,
                    statusMessage = null,
                ),
            )
        }
        directReceiveJob?.cancel()
        directReceiveJob = viewModelScope.launch {
            val folderLabel = preferencesStore.getDirectReceiveFolderLabel()
            val executor = DirectTransferReceiveExecutor(
                backendClient = backendClient,
                preferencesStore = preferencesStore,
                cacheRootDir = directReceiveCacheDir,
                resolveFileSaver = { isAuto ->
                    directReceiveFileSaverFactory?.invoke(isAuto, treeUri, folderLabel)
                        ?: MediaStoreDirectFileSaver(downloadDestination)
                },
            )
            val result = withContext(ioDispatcher) {
                executor.execute(
                    serverUrl = snapshot.serverUrl,
                    deviceId = deviceId,
                    transferId = transferId,
                    isAutoReceive = false,
                    fallbackSenderName = senderName,
                    onProgress = { progress ->
                        _state.update { cur ->
                            cur.copy(directReceive = cur.directReceive.copy(progress = progress))
                        }
                    },
                )
            }
            when (result) {
                is DirectTransferReceiveResult.Completed -> {
                    directTransferScheduler.cancelIncomingNotification(transferId)
                    _state.update { cur ->
                        cur.copy(
                            pendingIncomingTransfers = cur.pendingIncomingTransfers.filterNot { it.id == transferId },
                            directReceive = DirectReceiveUiState(),
                        )
                    }
                    goHome()
                    showTemporaryStatusDialogue(
                        "${result.fileCount}개 파일 다 받아 뒀어요. 저장 폴더를 확인해 봐요.",
                        ArielExpression.SMILE,
                    )
                }
                is DirectTransferReceiveResult.AlreadyFinished -> {
                    directTransferScheduler.cancelIncomingNotification(transferId)
                    _state.update { cur ->
                        cur.copy(
                            pendingIncomingTransfers = cur.pendingIncomingTransfers.filterNot { it.id == transferId },
                            directReceive = cur.directReceive.copy(
                                isProcessing = false,
                                progress = null,
                                statusMessage = "이미 처리되었거나 만료된 전송입니다.",
                            ),
                        )
                    }
                }
                is DirectTransferReceiveResult.FolderPermissionRequired -> {
                    _state.update { cur ->
                        cur.copy(
                            directReceive = cur.directReceive.copy(
                                isProcessing = false,
                                progress = null,
                                errorMessage = "저장 폴더 권한을 확인할 수 없습니다.",
                            ),
                        )
                    }
                }
                is DirectTransferReceiveResult.RetryableFailure -> {
                    _state.update { cur ->
                        cur.copy(
                            directReceive = cur.directReceive.copy(
                                isProcessing = false,
                                progress = null,
                                errorMessage = result.reason,
                            ),
                        )
                    }
                }
                is DirectTransferReceiveResult.PermanentFailure -> {
                    if (result.cause != null) handleRevoked(result.cause)
                    _state.update { cur ->
                        cur.copy(
                            directReceive = cur.directReceive.copy(
                                isProcessing = false,
                                progress = null,
                                errorMessage = result.reason,
                            ),
                        )
                    }
                }
            }
        }
    }

    private fun rejectIncomingDirectTransfer() {
        val snapshot = _state.value
        val dr = snapshot.directReceive
        val transferId = dr.transferId ?: return
        val deviceId = snapshot.deviceId ?: return
        if (dr.isProcessing || snapshot.deviceStatus != DeviceStatus.APPROVED) return

        _state.update {
            it.copy(directReceive = it.directReceive.copy(isProcessing = true, errorMessage = null))
        }
        directReceiveJob?.cancel()
        directReceiveJob = viewModelScope.launch {
            var activeUrl = snapshot.serverUrl
            try {
                val (resolvedUrl, _) = executeWithPortFallback(
                    initialUrl = activeUrl,
                    onSwitched = { activeUrl = it },
                ) { url ->
                    withContext(ioDispatcher) { backendClient.rejectDirectTransfer(url, deviceId, transferId) }
                }
                activeUrl = resolvedUrl
                if (!isCurrent(activeUrl, deviceId)) return@launch
                preferencesStore.clearPendingAck(transferId)
                directTransferScheduler.cancelIncomingNotification(transferId)
                _state.update { cur ->
                    cur.copy(
                        pendingIncomingTransfers = cur.pendingIncomingTransfers.filterNot { it.id == transferId },
                        directReceive = DirectReceiveUiState(),
                    )
                }
                goHome()
                showTemporaryStatusDialogue("거절하고 서버 임시 파일도 바로 지워 뒀어요.", ArielExpression.SMILE)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!isCurrent(activeUrl, deviceId) || handleRevoked(e)) return@launch
                _state.update { cur ->
                    cur.copy(
                        directReceive = cur.directReceive.copy(
                            isProcessing = false,
                            errorMessage = describeError(e),
                        ),
                    )
                }
            }
        }
    }

    private fun inboxDialogueFor(pendingCount: Int, historyCount: Int): DialogueLine = when {
        pendingCount > 0 -> DialogueLine(
            ArielExpression.SURPRISED,
            "아직 안 받은 파일이 있어요. 여기서 바로 받을 수 있어요.",
        )
        historyCount > 0 -> DialogueLine(
            ArielExpression.DEFAULT,
            "대기 중인 건 없고, 최근 기록만 남아 있어요.",
        )
        else -> DialogueLine(
            ArielExpression.DEFAULT,
            "아직 도착한 직접 전송이 없어요.",
        )
    }

    private fun toggleInboxHistoryExpand(transferId: String) {
        _state.update { cur ->
            val current = cur.directInbox.expandedHistoryIds
            val next = if (transferId in current) current - transferId else current + transferId
            cur.copy(directInbox = cur.directInbox.copy(expandedHistoryIds = next))
        }
    }

    /** What Ariel says about [tab] of the transfer list. */
    private fun transferDialogue(tab: TransferTab, shares: SharesUiState, inbox: DirectInboxUiState): DialogueLine {
        val isShareTab = tab == TransferTab.SHARE
        return when {
            (if (isShareTab) shares.isLoading else inbox.isLoading) -> TransfersLoadingLine
            (if (isShareTab) shares.errorMessage else inbox.errorMessage) != null -> DialogueLine(
                ArielExpression.SURPRISED,
                "전송 목록을 불러오지 못했어요. 잠시 후 다시 시도해 봐요.",
            )
            !isShareTab -> inboxDialogueFor(inbox.pending.size, inbox.history.size)
            shares.items.isNotEmpty() -> DialogueLine(
                ArielExpression.DEFAULT,
                "지금 밖으로 열어 둔 링크예요. 다 썼으면 닫아요.",
            )
            else -> DialogueLine(ArielExpression.DEFAULT, "밖으로 열어 둔 링크가 없어요.")
        }
    }

    /** Says what [tab] shows now, or keeps it for the end of a temporary line. Nothing while the other tab is open. */
    private fun updateTransferDialogue(tab: TransferTab) {
        val current = _state.value
        if (current.route != ScreenRoute.INBOX || current.transferTab != tab) return
        val dialogue = transferDialogue(tab, current.shares, current.directInbox)
        if (statusDialogueRevertJob != null) {
            fallbackDialogue = dialogue
        } else {
            _state.update { it.copy(dialogue = dialogue) }
        }
    }

    private fun setTransferTab(tab: TransferTab) {
        if (_state.value.transferTab == tab) return
        clearStatusDialogueRevert()
        _state.update { it.copy(transferTab = tab) }
        updateTransferDialogue(tab)
    }

    private fun refreshTransfers() {
        loadShares(isRefresh = true)
        loadDirectTransferInbox(isRefresh = true)
    }

    private fun loadDirectTransferInbox(isRefresh: Boolean) {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return
        if (snapshot.deviceStatus != DeviceStatus.APPROVED) return
        val saveLabel = resolveEffectiveDirectReceiveLocationLabel()

        _state.update { cur ->
            cur.copy(
                directInbox = cur.directInbox.copy(
                    effectiveSaveLocationLabel = saveLabel,
                    isLoading = !isRefresh && cur.directInbox.pending.isEmpty() && cur.directInbox.history.isEmpty(),
                    isRefreshing = isRefresh,
                    errorMessage = null,
                ),
            )
        }
        directInboxJob?.cancel()
        directInboxJob = viewModelScope.launch {
            var activeUrl = snapshot.serverUrl
            try {
                val (resolvedUrl, response) = executeWithPortFallback(
                    initialUrl = activeUrl,
                    onSwitched = { activeUrl = it },
                ) { url ->
                    withContext(ioDispatcher) { backendClient.getDirectTransferInbox(url, deviceId) }
                }
                activeUrl = resolvedUrl
                if (!isCurrent(activeUrl, deviceId)) return@launch
                _state.update { cur ->
                    cur.copy(
                        pendingIncomingTransfers = response.pending,
                        directInbox = cur.directInbox.copy(
                            pending = response.pending,
                            history = response.history,
                            effectiveSaveLocationLabel = resolveEffectiveDirectReceiveLocationLabel(),
                            isLoading = false,
                            isRefreshing = false,
                            errorMessage = null,
                        ),
                    )
                }
                updateTransferDialogue(TransferTab.RECEIVE)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!isCurrent(activeUrl, deviceId) || handleRevoked(e)) return@launch
                _state.update { cur ->
                    cur.copy(
                        directInbox = cur.directInbox.copy(
                            isLoading = false,
                            isRefreshing = false,
                            errorMessage = describeError(e),
                        ),
                    )
                }
                updateTransferDialogue(TransferTab.RECEIVE)
            }
        }
    }

    private fun acceptInboxTransfer(transferId: String, skipLegacyPermissionCheck: Boolean = false) {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return
        val inbox = snapshot.directInbox
        if (inbox.activeTransferId != null || snapshot.deviceStatus != DeviceStatus.APPROVED) return
        val transfer = inbox.pending.firstOrNull { it.id == transferId }
        val treeUri = preferencesStore.getDirectReceiveTreeUri()
        val hasValidSafFolder = directTransferScheduler.hasValidDirectReceiveFolder(treeUri)
        if (!hasValidSafFolder && !skipLegacyPermissionCheck && needsLegacyStoragePermission()) {
            pendingLegacyInboxTransferId = transferId
            effectChannel.trySend(ArielEffect.RequestLegacyStoragePermission)
            return
        }
        val senderName = transfer?.senderName ?: "다른 기기"

        _state.update { cur ->
            cur.copy(
                directInbox = cur.directInbox.copy(
                    effectiveSaveLocationLabel = resolveEffectiveDirectReceiveLocationLabel(),
                    activeTransferId = transferId,
                    isAccepting = true,
                    isRejecting = false,
                    progress = TransferProgress("수신 준비 중", 0L, transfer?.totalSize ?: -1L),
                    cardErrors = cur.directInbox.cardErrors - transferId,
                    errorMessage = null,
                ),
            )
        }
        directInboxActionJob?.cancel()
        directInboxActionJob = viewModelScope.launch {
            val folderLabel = preferencesStore.getDirectReceiveFolderLabel()
            val executor = DirectTransferReceiveExecutor(
                backendClient = backendClient,
                preferencesStore = preferencesStore,
                cacheRootDir = directReceiveCacheDir,
                resolveFileSaver = { isAuto ->
                    directReceiveFileSaverFactory?.invoke(isAuto, treeUri, folderLabel)
                        ?: MediaStoreDirectFileSaver(downloadDestination)
                },
            )
            val result = withContext(ioDispatcher) {
                executor.execute(
                    serverUrl = snapshot.serverUrl,
                    deviceId = deviceId,
                    transferId = transferId,
                    isAutoReceive = false,
                    fallbackSenderName = senderName,
                    onProgress = { progress ->
                        _state.update { cur ->
                            if (cur.directInbox.activeTransferId != transferId) {
                                cur
                            } else {
                                cur.copy(directInbox = cur.directInbox.copy(progress = progress))
                            }
                        }
                    },
                )
            }
            when (result) {
                is DirectTransferReceiveResult.Completed -> {
                    directTransferScheduler.cancelIncomingNotification(transferId)
                    _state.update { cur ->
                        cur.copy(
                            pendingIncomingTransfers = cur.pendingIncomingTransfers.filterNot { it.id == transferId },
                            directInbox = cur.directInbox.copy(
                                activeTransferId = null,
                                isAccepting = false,
                                progress = null,
                            ),
                        )
                    }
                    showTemporaryStatusDialogue(
                        "${result.fileCount}개 파일 다 받아 뒀어요. 저장 폴더를 확인해 봐요.",
                        ArielExpression.SMILE,
                    )
                    loadDirectTransferInbox(isRefresh = true)
                }
                is DirectTransferReceiveResult.AlreadyFinished -> {
                    directTransferScheduler.cancelIncomingNotification(transferId)
                    _state.update { cur ->
                        cur.copy(
                            pendingIncomingTransfers = cur.pendingIncomingTransfers.filterNot { it.id == transferId },
                            directInbox = cur.directInbox.copy(
                                activeTransferId = null,
                                isAccepting = false,
                                progress = null,
                            ),
                        )
                    }
                    loadDirectTransferInbox(isRefresh = true)
                }
                is DirectTransferReceiveResult.FolderPermissionRequired -> {
                    _state.update { cur ->
                        cur.copy(
                            directInbox = cur.directInbox.copy(
                                activeTransferId = null,
                                isAccepting = false,
                                progress = null,
                                cardErrors = cur.directInbox.cardErrors + (transferId to "저장 폴더 권한을 확인할 수 없습니다."),
                            ),
                        )
                    }
                }
                is DirectTransferReceiveResult.RetryableFailure -> {
                    _state.update { cur ->
                        cur.copy(
                            directInbox = cur.directInbox.copy(
                                activeTransferId = null,
                                isAccepting = false,
                                progress = null,
                                cardErrors = cur.directInbox.cardErrors + (transferId to result.reason),
                            ),
                        )
                    }
                }
                is DirectTransferReceiveResult.PermanentFailure -> {
                    val cause = result.cause
                    if (cause != null) handleRevoked(cause)
                    val isAlreadyEnded = cause is ArielApiException && (
                        cause.statusCode == 410 ||
                            (cause.statusCode in setOf(404, 409) &&
                                cause.code != "HASH_MISMATCH" &&
                                cause.code != "FILE_NOT_FOUND")
                        )
                    if (isAlreadyEnded) {
                        preferencesStore.clearPendingAck(transferId)
                        directTransferScheduler.cancelIncomingNotification(transferId)
                        _state.update { cur ->
                            cur.copy(
                                pendingIncomingTransfers = cur.pendingIncomingTransfers.filterNot { it.id == transferId },
                                directInbox = cur.directInbox.copy(
                                    activeTransferId = null,
                                    isAccepting = false,
                                    progress = null,
                                ),
                            )
                        }
                        loadDirectTransferInbox(isRefresh = true)
                    } else {
                        _state.update { cur ->
                            cur.copy(
                                directInbox = cur.directInbox.copy(
                                    activeTransferId = null,
                                    isAccepting = false,
                                    progress = null,
                                    cardErrors = cur.directInbox.cardErrors + (transferId to result.reason),
                                ),
                            )
                        }
                    }
                }
            }
        }
    }

    private fun rejectInboxTransfer(transferId: String) {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return
        val inbox = snapshot.directInbox
        if (inbox.activeTransferId != null || snapshot.deviceStatus != DeviceStatus.APPROVED) return

        _state.update { cur ->
            cur.copy(
                directInbox = cur.directInbox.copy(
                    activeTransferId = transferId,
                    isAccepting = false,
                    isRejecting = true,
                    cardErrors = cur.directInbox.cardErrors - transferId,
                    errorMessage = null,
                ),
            )
        }
        directInboxActionJob?.cancel()
        directInboxActionJob = viewModelScope.launch {
            var activeUrl = snapshot.serverUrl
            try {
                val (resolvedUrl, _) = executeWithPortFallback(
                    initialUrl = activeUrl,
                    onSwitched = { activeUrl = it },
                ) { url ->
                    withContext(ioDispatcher) { backendClient.rejectDirectTransfer(url, deviceId, transferId) }
                }
                activeUrl = resolvedUrl
                if (!isCurrent(activeUrl, deviceId)) {
                    _state.update { cur ->
                        cur.copy(
                            directInbox = cur.directInbox.copy(
                                activeTransferId = null,
                                isRejecting = false,
                            ),
                        )
                    }
                    return@launch
                }
                preferencesStore.clearPendingAck(transferId)
                directTransferScheduler.cancelIncomingNotification(transferId)
                _state.update { cur ->
                    cur.copy(
                        pendingIncomingTransfers = cur.pendingIncomingTransfers.filterNot { it.id == transferId },
                        directInbox = cur.directInbox.copy(
                            activeTransferId = null,
                            isRejecting = false,
                        ),
                    )
                }
                showTemporaryStatusDialogue("거절하고 서버 임시 파일도 바로 지워 뒀어요.", ArielExpression.SMILE)
                loadDirectTransferInbox(isRefresh = true)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!isCurrent(activeUrl, deviceId) || handleRevoked(e)) {
                    _state.update { cur ->
                        cur.copy(
                            directInbox = cur.directInbox.copy(
                                activeTransferId = null,
                                isRejecting = false,
                            ),
                        )
                    }
                    return@launch
                }
                val isAlreadyEnded = e is ArielApiException && e.statusCode in setOf(404, 409, 410)
                if (isAlreadyEnded) {
                    preferencesStore.clearPendingAck(transferId)
                    directTransferScheduler.cancelIncomingNotification(transferId)
                    _state.update { cur ->
                        cur.copy(
                            pendingIncomingTransfers = cur.pendingIncomingTransfers.filterNot { it.id == transferId },
                            directInbox = cur.directInbox.copy(
                                activeTransferId = null,
                                isRejecting = false,
                            ),
                        )
                    }
                    loadDirectTransferInbox(isRefresh = true)
                } else {
                    _state.update { cur ->
                        cur.copy(
                            directInbox = cur.directInbox.copy(
                                activeTransferId = null,
                                isRejecting = false,
                                cardErrors = cur.directInbox.cardErrors + (transferId to describeError(e)),
                            ),
                        )
                    }
                }
            }
        }
    }

    private fun updateShares(change: (SharesUiState) -> SharesUiState) = _state.update {
        it.copy(shares = change(it.shares))
    }

    /** What is on its way to the server cannot be changed any more. */
    private fun updateShareForm(change: (ShareFormUiState) -> ShareFormUiState) = updateShares {
        if (it.form == null || it.form.isBusy) it else it.copy(form = change(it.form).copy(errorMessage = null))
    }

    private fun updateShareAddress(change: (ShareAddressUiState) -> ShareAddressUiState) = _state.update {
        it.copy(shareAddress = change(it.shareAddress))
    }

    /** A request that has reached the server already goes on there, but its answer is dropped. */
    private fun cancelShareRequests() {
        shareListJob?.cancel()
        shareAddressJob?.cancel()
        shareCheckJob?.cancel()
    }

    private fun loadShares(isRefresh: Boolean) {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return
        if (snapshot.deviceStatus != DeviceStatus.APPROVED) return
        updateShares {
            it.copy(
                isLoading = it.items.isEmpty() && (it.isLoading || !isRefresh),
                isRefreshing = isRefresh,
                errorMessage = null,
                changeError = null,
            )
        }
        shareListJob?.cancel()
        shareListJob = viewModelScope.launch {
            var activeUrl = snapshot.serverUrl
            try {
                val (resolvedUrl, response) = executeWithPortFallback(
                    initialUrl = activeUrl,
                    onSwitched = { activeUrl = it },
                ) { url ->
                    withContext(ioDispatcher) { backendClient.listShares(url, deviceId) }
                }
                activeUrl = resolvedUrl
                if (!isCurrent(activeUrl, deviceId)) return@launch
                updateShares {
                    it.copy(
                        items = response.items,
                        clockOffsetMs = response.now - System.currentTimeMillis(),
                        isLoading = false,
                        isRefreshing = false,
                        // The open sheet is measured against the newest numbers of its link.
                        form = it.form?.let { form ->
                            val stored = response.items.find { share -> share.id == form.share?.id }
                            if (stored == null) form else form.copy(share = stored)
                        },
                    )
                }
                updateTransferDialogue(TransferTab.SHARE)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!isCurrent(activeUrl, deviceId) || handleRevoked(e)) return@launch
                handlePendingForbidden(e)
                updateShares { it.copy(isLoading = false, isRefreshing = false, errorMessage = describeError(e)) }
                updateTransferDialogue(TransferTab.SHARE)
            }
        }
    }

    /** Loads the address of the links. Without [onFailure] nobody waits for it. */
    private fun loadShareAddress(onFailure: (String) -> Unit = {}, onLoaded: (ShareAddressDto) -> Unit = {}) {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId ?: return
        if (snapshot.deviceStatus != DeviceStatus.APPROVED) return
        shareAddressJob?.cancel()
        val version = shareAddressVersion
        shareAddressJob = viewModelScope.launch {
            var activeUrl = snapshot.serverUrl
            try {
                val (resolvedUrl, loaded) = executeWithPortFallback(
                    initialUrl = activeUrl,
                    onSwitched = { activeUrl = it },
                ) { url ->
                    withContext(ioDispatcher) { backendClient.getShareAddress(url, deviceId) }
                }
                activeUrl = resolvedUrl
                if (!isCurrent(activeUrl, deviceId)) return@launch
                // A change that has been answered meanwhile is newer.
                if (version == shareAddressVersion) updateShareAddress { it.copy(address = loaded) }
                onLoaded(_state.value.shareAddress.address ?: loaded)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!isCurrent(activeUrl, deviceId) || handleRevoked(e)) return@launch
                handlePendingForbidden(e)
                onFailure(describeError(e))
            }
        }
    }

    private fun openShareForm(bundle: BundleDto) {
        val current = _state.value
        if (current.deviceStatus != DeviceStatus.APPROVED || current.isDeleteMode) return
        fun open(address: ShareAddressDto) = updateShares {
            if (address.url == null) {
                it.copy(needsAddress = true)
            } else {
                it.copy(
                    form = ShareFormUiState(
                        bundleId = bundle.id,
                        title = bundle.title,
                        bundleCreatedAt = bundle.createdAt,
                        fileCount = bundle.fileCount,
                        totalSize = bundle.totalSize,
                    ),
                )
            }
        }

        val known = current.shareAddress.address
        if (known?.url != null) {
            open(known)
            return
        }
        fun isStillWaiting() = _state.value.let { it.route == ScreenRoute.DOWNLOAD && !it.isDeleteMode }
        _state.update { it.copy(errorMessage = null) }
        loadShareAddress(
            onFailure = { message -> if (isStillWaiting()) _state.update { it.copy(errorMessage = message) } },
            onLoaded = { address -> if (isStillWaiting()) open(address) },
        )
    }

    /**
     * Sends one change of a link or of the address. It is not repeated on another port, because the first try may
     * have reached the server. [onEnd] runs in every case.
     */
    private fun <T> changeShares(
        request: suspend (url: String, deviceId: String) -> T,
        onSuccess: (T) -> Unit,
        onFailure: (Exception) -> Unit,
        onEnd: () -> Unit,
    ) {
        val snapshot = _state.value
        val deviceId = snapshot.deviceId
        if (deviceId == null || snapshot.deviceStatus != DeviceStatus.APPROVED) {
            onEnd()
            return
        }
        viewModelScope.launch {
            fun isWanted() = isCurrent(snapshot.serverUrl, deviceId) &&
                _state.value.deviceStatus == DeviceStatus.APPROVED
            try {
                val response = withContext(ioDispatcher) { request(snapshot.serverUrl, deviceId) }
                if (isWanted()) onSuccess(response)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (isWanted() && !handleRevoked(e) && !handlePendingForbidden(e)) onFailure(e)
            } finally {
                onEnd()
            }
        }
    }

    private fun submitShareForm() {
        val form = _state.value.shares.form ?: return
        if (!form.canSubmit) return
        val share = form.share
        if (share != null) {
            saveShare(form, share)
            return
        }
        sendShareForm(
            form = form,
            request = { url, deviceId ->
                backendClient.createShare(
                    serverUrl = url,
                    deviceId = deviceId,
                    bundleId = form.bundleId,
                    expiresInSec = form.expiresInSec,
                    maxDownloads = form.maxDownloads,
                    password = form.password.takeIf { form.passwordOn },
                )
            },
            onSuccess = { created -> updateSentForm(form) { it.copy(form = null, created = created) } },
        )
    }

    private fun saveShare(form: ShareFormUiState, share: ShareDto) {
        val change = form.change()
        sendShareForm(
            form = form,
            request = { url, deviceId -> backendClient.updateShare(url, deviceId, share.id, change) },
            onSuccess = { saved ->
                updateShares {
                    it.copy(items = it.items.map { old -> if (old.id == saved.id) saved else old })
                }
                updateSentForm(form) { it.copy(form = null) }
                onShareChanged("바꿔 뒀어요. 링크는 그대로 쓰면 돼요.")
            },
        )
    }

    /** Leaves a sheet alone that was opened after the one that sent [form]. */
    private fun updateSentForm(form: ShareFormUiState, change: (SharesUiState) -> SharesUiState) = updateShares {
        val open = it.form
        if (open?.isBusy == true && open.bundleId == form.bundleId && open.share?.id == form.share?.id) {
            change(it)
        } else {
            it
        }
    }

    private fun sendShareForm(
        form: ShareFormUiState,
        request: suspend (url: String, deviceId: String) -> ShareDto,
        onSuccess: (ShareDto) -> Unit,
    ) {
        updateShareForm { it.copy(isBusy = true) }
        changeShares(
            request = request,
            onSuccess = onSuccess,
            onFailure = { e ->
                val code = (e as? ArielApiException)?.code
                when (code) {
                    SHARE_ADDRESS_MISSING -> {
                        updateShareAddress { it.copy(address = it.address?.copy(url = null)) }
                        updateSentForm(form) { it.copy(form = null, needsAddress = true) }
                    }
                    SHARE_NOT_FOUND -> {
                        updateSentForm(form) { it.copy(form = null) }
                        updateShares {
                            it.copy(
                                items = it.items.filterNot { old -> old.id == form.share?.id },
                                changeError = describeError(e),
                            )
                        }
                    }
                    else -> {
                        updateSentForm(form) { it.copy(form = it.form?.copy(errorMessage = describeError(e))) }
                        if (code == SHARE_LIMIT_BELOW_USED) loadShares(isRefresh = true)
                    }
                }
            },
            onEnd = { updateSentForm(form) { it.copy(form = it.form?.copy(isBusy = false)) } },
        )
    }

    private fun revokeShare() {
        val share = _state.value.shares.revokeTarget ?: return
        updateShares { it.copy(revokeTarget = null, revokingIds = it.revokingIds + share.id, changeError = null) }
        fun onRevoked() {
            updateShares { it.copy(items = it.items.filterNot { old -> old.id == share.id }) }
            onShareChanged("링크를 닫았어요. 이제 아무도 못 열어요.")
        }
        changeShares(
            request = { url, deviceId -> backendClient.deleteShare(url, deviceId, share.id) },
            onSuccess = { onRevoked() },
            onFailure = { e ->
                if (e is ArielApiException && e.code == SHARE_NOT_FOUND) {
                    onRevoked()
                } else {
                    updateShares { it.copy(changeError = describeError(e)) }
                }
            },
            onEnd = { updateShares { it.copy(revokingIds = it.revokingIds - share.id) } },
        )
    }

    private fun onShareChanged(message: String) {
        val current = _state.value
        // A list that was asked for before the change does not know it.
        if (shareListJob?.isActive == true) loadShares(isRefresh = true)
        if (current.route != ScreenRoute.INBOX) return
        showTemporaryStatusDialogue(message)
        updateTransferDialogue(TransferTab.SHARE)
    }

    private fun setShareAddressTab(tab: ShareAddressMode) {
        val current = _state.value.shareAddress
        if (current.isSaving || current.tab == tab) return
        shareCheckJob?.cancel()
        updateShareAddress { it.withoutEdits().copy(pickedTab = tab) }
        if (tab == ShareAddressMode.DEFAULT && current.address?.mode == ShareAddressMode.CUSTOM) {
            changeShareAddress { url, deviceId ->
                backendClient.useDefaultShareAddress(url, deviceId, forgetCustom = false)
            }
        }
    }

    /** Checks the typed domain and then stores it. An empty field forgets the stored one. */
    private fun saveShareAddress() {
        val snapshot = _state.value
        val current = snapshot.shareAddress
        val deviceId = snapshot.deviceId ?: return
        if (!current.canSave) return
        if (current.isEmpty) {
            changeShareAddress { url, id -> backendClient.useDefaultShareAddress(url, id, forgetCustom = true) }
            return
        }
        val typed = current.url ?: return
        updateShareAddress { it.copy(input = typed, check = ShareAddressCheck.CHECKING, errorMessage = null) }
        shareCheckJob?.cancel()
        shareCheckJob = viewModelScope.launch {
            try {
                val checked = withContext(ioDispatcher) {
                    backendClient.checkShareAddress(snapshot.serverUrl, deviceId, typed)
                }
                if (!isCurrent(snapshot.serverUrl, deviceId)) {
                    updateShareAddress { it.copy(check = null) }
                    return@launch
                }
                changeShareAddress { url, id ->
                    backendClient.useCustomShareAddress(url, id, checked.url, checked.checkId)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!isCurrent(snapshot.serverUrl, deviceId)) {
                    updateShareAddress { it.copy(check = null) }
                } else if (!handleRevoked(e) && !handlePendingForbidden(e)) {
                    onShareAddressCheckFailed(e)
                }
            }
        }
    }

    private fun onShareAddressCheckFailed(error: Exception) {
        val failure = (error as? ArielApiException)?.shareAddressFailure()
        if (failure == null) {
            updateShareAddress { it.copy(check = null, errorMessage = describeError(error)) }
            return
        }
        shareAddressVersion++
        updateShareAddress {
            it.copy(
                address = failure.address,
                check = if (failure.reason == "private") ShareAddressCheck.PRIVATE else ShareAddressCheck.OTHER,
            )
        }
    }

    private fun keepShareAddress() {
        val current = _state.value.shareAddress
        val typed = current.url ?: return
        if (!current.hasFailed || current.isSaving) return
        changeShareAddress { url, deviceId ->
            backendClient.useCustomShareAddress(url, deviceId, typed, checkId = null)
        }
    }

    /** Once it is sent the change is no longer given up, not even by leaving the screen. */
    private fun changeShareAddress(request: suspend (url: String, deviceId: String) -> ShareAddressDto) {
        updateShareAddress { it.copy(isSaving = true, errorMessage = null) }
        changeShares(
            request = request,
            onSuccess = { address ->
                shareAddressVersion++
                updateShareAddress { ShareAddressUiState(address = address) }
                if (_state.value.route == ScreenRoute.SETTINGS) {
                    showTemporaryStatusDialogue(
                        when {
                            address.mode == ShareAddressMode.CUSTOM -> "바꿔 뒀어요. 이제 링크는 이 주소로 나가요."
                            address.defaultUrl != null -> "기본 주소로 돌려놨어요. 링크도 그 주소로 나가요."
                            else -> "기본 주소는 아직 몰라요. 정해질 때까지 공유는 못 해요."
                        },
                    )
                }
            },
            onFailure = { e ->
                updateShareAddress {
                    it.copy(
                        // The own domain is still in use.
                        pickedTab = it.pickedTab.takeIf { tab -> tab != ShareAddressMode.DEFAULT },
                        check = it.check.takeIf { check -> check != ShareAddressCheck.CHECKING },
                        errorMessage = describeError(e),
                    )
                }
            },
            onEnd = {
                updateShareAddress {
                    it.copy(
                        isSaving = false,
                        check = it.check.takeIf { check -> check != ShareAddressCheck.CHECKING },
                    )
                }
            },
        )
    }

    companion object {
        const val POLL_INTERVAL_MS = 5_000L
        const val STATUS_DIALOGUE_DURATION_MS = 4_000L
        const val TITLE_MAX_LENGTH = 200
        const val MEMO_MAX_LENGTH = 4000
        const val TAG_MAX_LENGTH = 50
        const val TAGS_MAX_COUNT = 20
        const val DEVICE_NAME_MAX_LENGTH = 100
        const val MANY_FILES_THRESHOLD = 10
        const val STORAGE_HIGH_RATIO = 0.85f
        const val STORAGE_NAME_MAX_LENGTH = 10
        private const val STORAGE_CAPACITY_MAX_DIGITS = 5
        private const val DEFAULT_STORAGE_CAPACITY_GB = 30L

        private val TransfersLoadingLine = DialogueLine(ArielExpression.DEFAULT, "잠깐만요, 목록을 확인하고 있어요.")

        /** Screens that keep a storage picked on the upload or the download screen. */
        private val STORAGE_VIEW_ROUTES = setOf(ScreenRoute.UPLOAD, ScreenRoute.DOWNLOAD, ScreenRoute.BUNDLE_EDIT)
        val DEFAULT_FALLBACK_PORTS = listOf(10000, 8443, 443)
        private const val PAGE_SIZE = 50

        fun factory(
            dependencies: ArielAppDependencies,
            needsLegacyStoragePermission: () -> Boolean,
            safDocumentDestinationFactory: ((String) -> DownloadDestination)? = null,
            safTreeDestinationFactory: ((String) -> DownloadDestination)? = null,
            directReceiveCacheDir: File = File(System.getProperty("java.io.tmpdir", "."), "ariel_direct_cache"),
            directReceiveFileSaverFactory: ((isAutoReceive: Boolean, treeUri: String?, folderLabel: String?) -> DirectFileSaver?)? = null,
            needsNotificationPermission: () -> Boolean = { false },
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
                    fcmTokenProvider = dependencies.fcmTokenProvider,
                    directTransferScheduler = dependencies.directTransferScheduler,
                    directReceiveCacheDir = directReceiveCacheDir,
                    directReceiveFileSaverFactory = directReceiveFileSaverFactory,
                    needsNotificationPermission = needsNotificationPermission,
                    directShareShortcuts = dependencies.directShareShortcuts,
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
            return value.trim().takeWithoutHalfPair(maxLength)
        }

        private fun shareNumber(value: String): String =
            value.filter { it in '0'..'9' }.take(SHARE_NUMBER_MAX_DIGITS)

        /** Like [take], but never ends inside a surrogate pair. */
        private fun String.takeWithoutHalfPair(maxLength: Int): String = when {
            length <= maxLength -> this
            Character.isHighSurrogate(this[maxLength - 1]) -> take(maxLength - 1)
            else -> take(maxLength)
        }

        internal fun mergeDrafts(
            existing: List<UploadFileDraft>,
            incoming: List<UploadFileDraft>,
        ): List<UploadFileDraft> = (existing + incoming).distinctBy { it.uriString }
    }
}
