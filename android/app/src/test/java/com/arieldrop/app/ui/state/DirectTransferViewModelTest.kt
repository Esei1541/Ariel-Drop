package com.arieldrop.app.ui.state

import com.arieldrop.app.core.contracts.ArielBackendClient
import com.arieldrop.app.core.contracts.DeviceKeyStore
import com.arieldrop.app.core.contracts.DevicePreferencesStore
import com.arieldrop.app.core.contracts.DialogueEnginePort
import com.arieldrop.app.core.contracts.DirectShareShortcuts
import com.arieldrop.app.core.contracts.DirectTransferWorkScheduler
import com.arieldrop.app.core.contracts.DownloadDestination
import com.arieldrop.app.core.contracts.NoOpDirectShareShortcuts
import com.arieldrop.app.core.contracts.UploadSourceReader
import com.arieldrop.app.core.model.ArielApiException
import com.arieldrop.app.core.model.ArielExpression
import com.arieldrop.app.core.model.BatchDeleteBundlesResponse
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.BundleListResponse
import com.arieldrop.app.core.model.CreateDirectTransferResponse
import com.arieldrop.app.core.model.CreateStorageResponse
import com.arieldrop.app.core.model.DeleteBundleResponse
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DialogueAction
import com.arieldrop.app.core.model.DialogueLine
import com.arieldrop.app.core.model.DirectStorageStatsDto
import com.arieldrop.app.core.model.DirectTransferActionResponse
import com.arieldrop.app.core.model.DirectTransferDto
import com.arieldrop.app.core.model.DirectTransferInboxResponse
import com.arieldrop.app.core.model.DirectTransferStatus
import com.arieldrop.app.core.model.DirectTransferTargetDto
import com.arieldrop.app.core.model.EvictionDto
import com.arieldrop.app.core.model.PublicDeviceDto
import com.arieldrop.app.core.model.PublicKeyInfo
import com.arieldrop.app.core.model.SaveAllReport
import com.arieldrop.app.core.model.SavedFileResult
import com.arieldrop.app.core.model.ServerCapacityDto
import com.arieldrop.app.core.model.StorageDto
import com.arieldrop.app.core.model.StorageListResponse
import com.arieldrop.app.core.model.StoredDeviceRegistration
import com.arieldrop.app.core.model.ToggleBookmarkResponse
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.core.model.UpdateStorageResponse
import com.arieldrop.app.core.model.UploadBundleResponse
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.core.model.formatWithKoreanRo
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.ByteArrayInputStream
import java.time.LocalDateTime

@OptIn(ExperimentalCoroutinesApi::class)
class DirectTransferViewModelTest {
    private val dispatcher = StandardTestDispatcher()

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun approvedDevice() = PublicDeviceDto(
        id = "dev-1",
        name = "Galaxy S25",
        model = "SM-S938N",
        fingerprint = "fp-1",
        status = DeviceStatus.APPROVED,
        createdAt = 1L,
    )

    @Test
    fun formatWithKoreanRoHandlesBatchimAndEnglishEndings() {
        assertEquals("Galaxy Tab S9로", formatWithKoreanRo("Galaxy Tab S9"))
        assertEquals("Galaxy S21로", formatWithKoreanRo("Galaxy S21"))
        assertEquals("Pixel 7로", formatWithKoreanRo("Pixel 7"))
        assertEquals("Pixel 8로", formatWithKoreanRo("Pixel 8"))
        assertEquals("iPad로", formatWithKoreanRo("iPad"))
        assertEquals("iPhone으로", formatWithKoreanRo("iPhone"))
        assertEquals("MacBook으로", formatWithKoreanRo("MacBook"))
        assertEquals("Galaxy S23으로", formatWithKoreanRo("Galaxy S23"))
        assertEquals("갤럭시 탭으로", formatWithKoreanRo("갤럭시 탭"))
        assertEquals("내 폰으로", formatWithKoreanRo("내 폰"))
        assertEquals("아이패드로", formatWithKoreanRo("아이패드"))
        assertEquals("갤럭시로", formatWithKoreanRo("갤럭시"))
        assertEquals("서브모바일로", formatWithKoreanRo("서브모바일"))
    }

    @Test
    fun togglingAutoReceiveWithoutFolderRequestsPickerThenEnablesAndSyncs() = runTest(dispatcher) {
        var syncedDirectReceive: Boolean? = null
        val prefs = InMemoryPrefs(
            serverUrl = "https://drop.example.test",
            reg = StoredDeviceRegistration("dev-1", "Galaxy S25", "fp-1", DeviceStatus.APPROVED),
        )
        val backend = FakeDirectBackend(
            me = approvedDevice(),
            onUpdatePrefs = { enabled -> syncedDirectReceive = enabled },
        )
        val vm = createViewModel(prefs, backend)
        advanceUntilIdle()

        vm.onIntent(ArielIntent.ToggleDirectReceive(true))
        assertEquals(ArielEffect.LaunchDirectReceiveFolderPicker, vm.effects.first())
        assertFalse(vm.state.value.settings.directReceiveEnabled)

        vm.onIntent(ArielIntent.DirectReceiveFolderPicked("content://tree/ariel", "Download/ArielDrop"))
        advanceUntilIdle()

        assertTrue(vm.state.value.settings.directReceiveEnabled)
        assertEquals("Download/ArielDrop", vm.state.value.settings.saveFolderLabel)
        assertEquals(true, syncedDirectReceive)
    }

    @Test
    fun directTransferFlowHandlesFailureRetryAndSuccess() = runTest(dispatcher) {
        val prefs = InMemoryPrefs(
            serverUrl = "https://drop.example.test",
            reg = StoredDeviceRegistration("dev-1", "Galaxy S25", "fp-1", DeviceStatus.APPROVED),
        )
        val target = DirectTransferTargetDto("dev-2", "Galaxy Tab S9", "SM-X710", directReceiveEnabled = true, hasFcmToken = true)
        var failNextSend = true
        val backend = FakeDirectBackend(
            me = approvedDevice(),
            targets = listOf(target),
            onSend = {
                if (failNextSend) throw ArielApiException(413, "DIRECT_TRANSFER_STORAGE_EXCEEDED", "Storage full")
                CreateDirectTransferResponse(
                    transfer = DirectTransferDto(
                        id = "tr-1",
                        senderName = "Galaxy S25",
                        targetDeviceId = "dev-2",
                        targetDeviceName = "Galaxy Tab S9",
                        totalSize = 100L,
                        fileCount = 1,
                        createdAt = 1L,
                        expiresAt = 2L,
                    ),
                    pushStatus = "sent",
                    directStorage = DirectStorageStatsDto(100L, 10L * 1024 * 1024 * 1024, 10L * 1024 * 1024 * 1024 - 100L, 1, 259200L),
                )
            },
        )
        val vm = createViewModel(prefs, backend)
        advanceUntilIdle()

        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DIRECT_TRANSFER))
        advanceUntilIdle()
        assertEquals(listOf(target), vm.state.value.directTransfer.targets)
        assertEquals("dev-2", vm.state.value.directTransfer.selectedTargetId)

        val draft = UploadFileDraft("content://test/1", "photo.jpg", "image/jpeg", 100L)
        vm.onIntent(ArielIntent.DirectFilesPicked(listOf(draft)))
        vm.onIntent(ArielIntent.SetDirectStep(2))
        vm.onIntent(ArielIntent.SubmitDirectTransfer)
        assertTrue(vm.state.value.directTransfer.isSending)
        vm.onIntent(ArielIntent.SetDirectStep(1))
        assertEquals(2, vm.state.value.directTransfer.step)
        advanceUntilIdle()

        assertEquals(DirectTransferPhase.FAILED, vm.state.value.directTransfer.phase)
        assertTrue(vm.state.value.directTransfer.errorMessage?.contains("10GB") == true)

        failNextSend = false
        vm.onIntent(ArielIntent.RetryDirectTransfer)
        vm.onIntent(ArielIntent.BackToDirectTargetSelect)
        vm.onIntent(ArielIntent.GoHome)
        assertEquals(ScreenRoute.DIRECT_TRANSFER, vm.state.value.route)
        assertEquals(DirectTransferPhase.FAILED, vm.state.value.directTransfer.phase)
        assertTrue(vm.state.value.directTransfer.isSending)
        assertEquals(listOf(draft), vm.state.value.directTransfer.files)
        advanceUntilIdle()

        assertEquals(DirectTransferPhase.SUCCESS, vm.state.value.directTransfer.phase)
        assertEquals("Galaxy Tab S9", vm.state.value.directTransfer.lastTargetName)
        assertEquals(1, vm.state.value.directTransfer.sentFiles.size)
        assertTrue(vm.state.value.directTransfer.files.isEmpty())
    }

    private class HeldTransfer {
        val answers = mutableListOf<CompletableDeferred<CreateDirectTransferResponse>>()
        var cancelled = 0

        suspend fun send(): CreateDirectTransferResponse {
            val answer = CompletableDeferred<CreateDirectTransferResponse>()
            answers += answer
            try {
                return answer.await()
            } catch (e: CancellationException) {
                cancelled++
                throw e
            }
        }
    }

    private suspend fun TestScope.startSending(
        transfer: HeldTransfer,
        incoming: DirectTransferDto? = null,
        onReject: suspend (String) -> Unit = {},
    ): ArielViewModel {
        val prefs = InMemoryPrefs(
            serverUrl = "https://drop.example.test",
            reg = StoredDeviceRegistration("dev-1", "Galaxy S25", "fp-1", DeviceStatus.APPROVED),
        )
        val targets = listOf("dev-2", "dev-3").map {
            DirectTransferTargetDto(it, it, null, directReceiveEnabled = true, hasFcmToken = true)
        }
        val backend = FakeDirectBackend(
            me = approvedDevice(),
            targets = targets,
            incoming = incoming,
            onSend = transfer::send,
            onReject = onReject,
        )
        val vm = createViewModel(prefs, backend)
        advanceUntilIdle()
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DIRECT_TRANSFER))
        advanceUntilIdle()
        vm.onIntent(ArielIntent.DirectFilesPicked(listOf(UploadFileDraft("content://test/1", "photo.jpg", "image/jpeg", 100L))))
        vm.onIntent(ArielIntent.SetDirectStep(2))
        vm.onIntent(ArielIntent.SelectDirectTarget("dev-3"))
        vm.onIntent(ArielIntent.SubmitDirectTransfer)
        advanceUntilIdle()
        assertEquals(1, transfer.answers.size)
        return vm
    }

    @Test
    fun cancellingATransferOrARetryReturnsToTheDeviceStepWithThePicksKept() = runTest(dispatcher) {
        val transfer = HeldTransfer()
        val vm = startSending(transfer)
        fun assertDeviceStep() = with(vm.state.value.directTransfer) {
            assertFalse(isSending)
            assertEquals(DirectTransferPhase.COMPOSE, phase)
            assertEquals(2, step)
            assertEquals("dev-3", selectedTargetId)
            assertEquals(1, files.size)
            assertEquals(null, errorMessage)
        }

        vm.onIntent(ArielIntent.CancelDirectTransfer)
        advanceUntilIdle()
        assertEquals(1, transfer.cancelled)
        assertDeviceStep()

        vm.onIntent(ArielIntent.SubmitDirectTransfer)
        advanceUntilIdle()
        transfer.answers[1].completeExceptionally(ArielApiException(500, "INTERNAL", "boom"))
        advanceUntilIdle()
        assertEquals(DirectTransferPhase.FAILED, vm.state.value.directTransfer.phase)

        vm.onIntent(ArielIntent.RetryDirectTransfer)
        advanceUntilIdle()
        vm.onIntent(ArielIntent.CancelDirectTransfer)
        advanceUntilIdle()
        assertEquals(2, transfer.cancelled)
        assertDeviceStep()
    }

    @Test
    fun resultOfATransferThatEndsBehindAnotherScreenIsShownOnceOnReturn() = runTest(dispatcher) {
        val transfer = HeldTransfer()
        val vm = startSending(transfer)

        vm.onIntent(ArielIntent.OpenIncomingDirectTransfer("tr-in-1"))
        advanceUntilIdle()
        assertEquals(ScreenRoute.DIRECT_RECEIVE, vm.state.value.route)
        vm.onIntent(ArielIntent.GoHome)
        assertEquals(ScreenRoute.LOBBY, vm.state.value.route)
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DIRECT_TRANSFER))
        assertTrue(vm.state.value.directTransfer.isSending)

        vm.onIntent(ArielIntent.OpenIncomingDirectTransfer("tr-in-1"))
        transfer.answers[0].completeExceptionally(ArielApiException(500, "INTERNAL", "boom"))
        advanceUntilIdle()
        vm.onIntent(ArielIntent.GoHome)
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DIRECT_TRANSFER))
        assertEquals(DirectTransferPhase.FAILED, vm.state.value.directTransfer.phase)
        assertEquals(1, vm.state.value.directTransfer.files.size)

        vm.onIntent(ArielIntent.GoHome)
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DIRECT_TRANSFER))
        assertEquals(DirectTransferPhase.COMPOSE, vm.state.value.directTransfer.phase)
        assertTrue(vm.state.value.directTransfer.files.isEmpty())
    }

    @Test
    fun incomingTransferThatEndsLaterDoesNotLeaveARunningTransfer() = runTest(dispatcher) {
        val incoming = DirectTransferDto(
            id = "tr-in-1",
            senderName = "Galaxy Tab S9",
            targetDeviceId = "dev-1",
            status = DirectTransferStatus.PENDING,
            totalSize = 2048L,
            fileCount = 1,
            createdAt = 1L,
            expiresAt = 2L,
        )
        val rejected = CompletableDeferred<Unit>()
        val vm = startSending(HeldTransfer(), incoming) { rejected.await() }

        vm.onIntent(ArielIntent.OpenIncomingDirectTransfer("tr-in-1"))
        advanceUntilIdle()
        vm.onIntent(ArielIntent.RejectIncomingDirectTransfer)
        vm.onIntent(ArielIntent.GoHome)
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DIRECT_TRANSFER))
        rejected.complete(Unit)
        advanceUntilIdle()

        assertEquals(null, vm.state.value.directReceive.transferId)
        assertEquals(ScreenRoute.DIRECT_TRANSFER, vm.state.value.route)
        assertTrue(vm.state.value.directTransfer.isSending)
    }

    @Test
    fun everyEntryToTargetStepReloadsTheDeviceList() = runTest(dispatcher) {
        val prefs = InMemoryPrefs(
            serverUrl = "https://drop.example.test",
            reg = StoredDeviceRegistration("dev-1", "Galaxy S25", "fp-1", DeviceStatus.APPROVED),
        )
        val tablet = DirectTransferTargetDto("dev-2", "Galaxy Tab S9", "SM-X710")
        val phone = DirectTransferTargetDto("dev-3", "Pixel 9 Pro", "Pixel 9 Pro")
        val backend = FakeDirectBackend(me = approvedDevice(), targets = listOf(tablet))
        val vm = createViewModel(prefs, backend)
        advanceUntilIdle()
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DIRECT_TRANSFER))
        advanceUntilIdle()
        assertEquals(listOf(tablet), vm.state.value.directTransfer.targets)

        backend.targets = listOf(tablet, phone)
        vm.onIntent(ArielIntent.SetDirectStep(2))
        assertEquals("The known list stays visible while it reloads", listOf(tablet), vm.state.value.directTransfer.targets)
        advanceUntilIdle()

        assertEquals(listOf(tablet, phone), vm.state.value.directTransfer.targets)
        assertEquals("dev-2", vm.state.value.directTransfer.selectedTargetId)
    }

    @Test
    fun openIncomingTransferAndRejectReturnsHome() = runTest(dispatcher) {
        val prefs = InMemoryPrefs(
            serverUrl = "https://drop.example.test",
            reg = StoredDeviceRegistration("dev-1", "Galaxy S25", "fp-1", DeviceStatus.APPROVED),
        )
        var rejectedId: String? = null
        val incoming = DirectTransferDto(
            id = "tr-in-1",
            senderName = "Galaxy Tab S9",
            targetDeviceId = "dev-1",
            status = DirectTransferStatus.PENDING,
            totalSize = 2048L,
            fileCount = 1,
            createdAt = 1L,
            expiresAt = 2L,
        )
        val backend = FakeDirectBackend(
            me = approvedDevice(),
            incoming = incoming,
            onReject = { rejectedId = it },
        )
        val vm = createViewModel(prefs, backend)
        advanceUntilIdle()

        vm.onIntent(ArielIntent.OpenIncomingDirectTransfer("tr-in-1"))
        advanceUntilIdle()

        assertEquals(ScreenRoute.DIRECT_RECEIVE, vm.state.value.route)
        assertEquals("Galaxy Tab S9", vm.state.value.directReceive.transfer?.senderName)

        vm.onIntent(ArielIntent.RejectIncomingDirectTransfer)
        advanceUntilIdle()

        assertEquals("tr-in-1", rejectedId)
        assertEquals(ScreenRoute.LOBBY, vm.state.value.route)
    }

    @Test
    fun failedDirectReceiveToggleResyncsOnHostStarted() = runTest(dispatcher) {
        val prefs = InMemoryPrefs(
            serverUrl = "https://drop.example.test",
            reg = StoredDeviceRegistration("dev-1", "Galaxy S25", "fp-1", DeviceStatus.APPROVED),
        ).apply {
            setDirectReceiveFolder("content://tree/ariel", "Download/ArielDrop")
        }
        var failUpdate = true
        val syncedValues = mutableListOf<Boolean?>()
        val backend = FakeDirectBackend(
            me = approvedDevice(),
            onUpdatePrefs = { enabled ->
                if (failUpdate) throw java.io.IOException("offline")
                syncedValues += enabled
            },
        )
        val vm = createViewModel(prefs, backend)
        advanceUntilIdle()

        vm.onIntent(ArielIntent.ToggleDirectReceive(true))
        advanceUntilIdle()
        assertTrue(vm.state.value.settings.directReceiveEnabled)
        assertTrue(syncedValues.isEmpty())

        failUpdate = false
        vm.onIntent(ArielIntent.HostStarted)
        advanceUntilIdle()
        assertEquals(listOf(true), syncedValues)
        assertEquals(true, prefs.getLastSyncedDirectReceiveEnabled("https://drop.example.test"))
    }

    @Test
    fun switchingServerClearsDirectTransferAndPendingIncomingState() = runTest(dispatcher) {
        val prefs = InMemoryPrefs(
            serverUrl = "https://drop.example.test",
            reg = StoredDeviceRegistration("dev-1", "Galaxy S25", "fp-1", DeviceStatus.APPROVED),
        )
        val target = DirectTransferTargetDto("dev-2", "Galaxy Tab S9", "SM-X710", true, true)
        val backend = FakeDirectBackend(
            me = approvedDevice(),
            targets = listOf(target),
        )
        val vm = createViewModel(prefs, backend)
        advanceUntilIdle()

        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DIRECT_TRANSFER))
        advanceUntilIdle()
        assertEquals(1, vm.state.value.directTransfer.targets.size)

        vm.onIntent(ArielIntent.ServerUrlChanged("https://other.example.test"))
        vm.onIntent(ArielIntent.SaveServerUrl)
        advanceUntilIdle()

        assertTrue(vm.state.value.directTransfer.targets.isEmpty())
        assertTrue(vm.state.value.pendingIncomingTransfers.isEmpty())
    }

    @Test
    fun manualReceiveWithoutSafFolderOnLegacySdkRequestsStoragePermission() = runTest(dispatcher) {
        val prefs = InMemoryPrefs(
            serverUrl = "https://drop.example.test",
            reg = StoredDeviceRegistration("dev-1", "Galaxy S25", "fp-1", DeviceStatus.APPROVED),
        )
        val incoming = DirectTransferDto(
            id = "tr-legacy",
            senderName = "Galaxy Tab S9",
            targetDeviceId = "dev-1",
            status = DirectTransferStatus.PENDING,
            totalSize = 100L,
            fileCount = 1,
            createdAt = 1L,
            expiresAt = 2L,
        )
        val backend = FakeDirectBackend(me = approvedDevice(), incoming = incoming)
        val vm = createViewModel(prefs, backend, needsLegacyStoragePermission = { true })
        advanceUntilIdle()

        vm.onIntent(ArielIntent.OpenIncomingDirectTransfer("tr-legacy"))
        advanceUntilIdle()
        assertEquals("Download/ArielDrop", vm.state.value.directReceive.effectiveSaveLocationLabel)

        vm.onIntent(ArielIntent.AcceptIncomingDirectTransfer)
        assertEquals(ArielEffect.RequestLegacyStoragePermission, vm.effects.first())
    }

    private fun createViewModel(
        prefs: DevicePreferencesStore,
        backend: ArielBackendClient,
        needsLegacyStoragePermission: () -> Boolean = { false },
        directShareShortcuts: DirectShareShortcuts = NoOpDirectShareShortcuts,
    ): ArielViewModel =
        ArielViewModel(
            keyStore = object : DeviceKeyStore {
                override fun getOrCreatePublicKey() = PublicKeyInfo("pub", "fp-1")
                override fun sign(data: ByteArray) = "sig"
            },
            preferencesStore = prefs,
            backendClient = backend,
            dialogueEngine = object : DialogueEnginePort {
                override fun nextTapLine(now: LocalDateTime) = DialogueLine(ArielExpression.DEFAULT, "안녕")
                override fun actionLine(action: DialogueAction) = DialogueLine(ArielExpression.DEFAULT, action.name)
            },
            uploadSourceReader = object : UploadSourceReader {
                override fun openInputStream(draft: UploadFileDraft) = ByteArrayInputStream(ByteArray(100))
            },
            downloadDestination = object : DownloadDestination {
                override suspend fun saveStream(
                    suggestedFileName: String,
                    mimeType: String,
                    contentLength: Long,
                    source: java.io.InputStream,
                    onProgress: (Long) -> Unit,
                ) = SavedFileResult(suggestedFileName, "Download/ArielDrop")
            },
            needsLegacyStoragePermission = needsLegacyStoragePermission,
            ioDispatcher = dispatcher,
            directShareShortcuts = directShareShortcuts,
            directTransferScheduler = object : DirectTransferWorkScheduler {
                override fun hasValidDirectReceiveFolder(treeUri: String?) = !treeUri.isNullOrBlank()
            },
        )

    internal class InMemoryPrefs(
        private var serverUrl: String,
        private var reg: StoredDeviceRegistration?,
    ) : DevicePreferencesStore {
        private var autoReceive = false
        private var folderUri: String? = null
        private var folderLabel: String? = null
        private val syncedAutoByUrl = mutableMapOf<String, Boolean>()
        override fun getServerUrl(): String = serverUrl
        override fun setServerUrl(url: String) { serverUrl = url }
        override fun getDeviceName(): String = "Galaxy S25"
        override fun setDeviceName(name: String) = Unit
        override fun getDeviceRegistration(serverUrl: String): StoredDeviceRegistration? = reg
        override fun saveDeviceRegistration(serverUrl: String, registration: StoredDeviceRegistration) { reg = registration }
        override fun clearDeviceRegistration(serverUrl: String) { reg = null }
        override fun isDirectReceiveEnabled(): Boolean = autoReceive
        override fun setDirectReceiveEnabled(enabled: Boolean) { autoReceive = enabled }
        override fun getDirectReceiveTreeUri(): String? = folderUri
        override fun getDirectReceiveFolderLabel(): String? = folderLabel
        override fun setDirectReceiveFolder(treeUri: String?, label: String?) {
            folderUri = treeUri
            folderLabel = label
        }
        override fun getLastSyncedDirectReceiveEnabled(serverUrl: String): Boolean? = syncedAutoByUrl[serverUrl]
        override fun setLastSyncedDirectReceiveEnabled(serverUrl: String, enabled: Boolean?) {
            if (enabled == null) syncedAutoByUrl.remove(serverUrl) else syncedAutoByUrl[serverUrl] = enabled
        }
    }

    internal class FakeDirectBackend(
        var me: PublicDeviceDto,
        var targets: List<DirectTransferTargetDto> = emptyList(),
        private val incoming: DirectTransferDto? = null,
        var inbox: DirectTransferInboxResponse = DirectTransferInboxResponse(),
        var inboxCalls: Int = 0,
        private val onUpdatePrefs: (Boolean?) -> Unit = {},
        private val onSend: suspend () -> CreateDirectTransferResponse = { error("unused") },
        private val onReject: suspend (String) -> Unit = {},
        private val onAck: suspend (String) -> Unit = {},
    ) : ArielBackendClient {
        override suspend fun registerDevice(serverUrl: String, deviceName: String, model: String?, publicKeyBase64: String) = me
        override suspend fun getDeviceMe(serverUrl: String, deviceId: String) = me
        override suspend fun updateDevicePreferences(
            serverUrl: String,
            deviceId: String,
            name: String?,
            directReceiveEnabled: Boolean?,
            fcmToken: String?,
            includeFcmToken: Boolean,
        ): PublicDeviceDto {
            onUpdatePrefs(directReceiveEnabled)
            return me.copy(directReceiveEnabled = directReceiveEnabled ?: me.directReceiveEnabled)
        }
        override suspend fun listPendingDirectTransfers(serverUrl: String, deviceId: String) = inbox.pending
        override suspend fun getDirectTransferInbox(serverUrl: String, deviceId: String): DirectTransferInboxResponse {
            inboxCalls += 1
            return inbox
        }
        override suspend fun listStorages(serverUrl: String, deviceId: String) = StorageListResponse(
                listOf(StorageDto("s1", "기본", 0L, 1000L, 1000L, 0, 0, limitBytes = 1000L)),
                ServerCapacityDto(1000L, 1000L, 0L, 0L),
            )
        override suspend fun createStorage(serverUrl: String, deviceId: String, name: String, maxBytes: Long): CreateStorageResponse = error("unused")
        override suspend fun updateStorage(serverUrl: String, deviceId: String, storageId: String, name: String?, maxBytes: Long?, confirmEviction: Boolean): UpdateStorageResponse = error("unused")
        override suspend fun deleteStorage(serverUrl: String, deviceId: String, storageId: String) = error("unused")
        override suspend fun getEvictions(serverUrl: String, deviceId: String, storageId: String, addBytes: Long, bundleId: String?): EvictionDto = error("unused")
        override suspend fun markStorageSeen(serverUrl: String, deviceId: String, storageId: String) = Unit
        override suspend fun listBundles(serverUrl: String, deviceId: String, storageId: String?, limit: Int, offset: Int) = BundleListResponse(emptyList(), 0, limit, offset)
        override suspend fun getBundle(serverUrl: String, deviceId: String, bundleId: String): BundleDto = error("unused")
        override suspend fun uploadBundle(serverUrl: String, deviceId: String, storageId: String?, title: String?, memo: String?, files: List<UploadFileDraft>, sourceReader: UploadSourceReader, tags: List<String>, snsSources: List<com.arieldrop.app.core.model.SnsSourceRef>, itemOrder: List<com.arieldrop.app.core.model.UploadItemOrderEntry>, onProgress: (TransferProgress) -> Unit): UploadBundleResponse = error("unused")
        override suspend fun updateBundle(serverUrl: String, deviceId: String, storageId: String?, bundleId: String, title: String, memo: String, tags: List<String>, keepFileIds: List<String>, newFiles: List<UploadFileDraft>, sourceReader: UploadSourceReader, onProgress: (TransferProgress) -> Unit): UploadBundleResponse = error("unused")
        override suspend fun setBundleBookmark(serverUrl: String, deviceId: String, bundleId: String, bookmarked: Boolean): ToggleBookmarkResponse = error("unused")
        override suspend fun batchDeleteBundles(serverUrl: String, deviceId: String, storageId: String?, bundleIds: List<String>): BatchDeleteBundlesResponse = error("unused")
        override suspend fun deleteBundle(serverUrl: String, deviceId: String, bundleId: String): DeleteBundleResponse = error("unused")
        override suspend fun downloadFile(serverUrl: String, deviceId: String, fileId: String, fallbackFileName: String, fallbackMimeType: String, expectedSize: Long, destination: DownloadDestination, onProgress: (TransferProgress) -> Unit): SavedFileResult = error("unused")
        override suspend fun downloadArchive(serverUrl: String, deviceId: String, bundle: BundleDto, destination: DownloadDestination, onProgress: (TransferProgress) -> Unit): SavedFileResult = error("unused")
        override suspend fun downloadAllFiles(serverUrl: String, deviceId: String, bundle: BundleDto, destination: DownloadDestination, onProgress: (TransferProgress) -> Unit): SaveAllReport = error("unused")
        override suspend fun fetchThumbnailBytes(serverUrl: String, deviceId: String, fileId: String): ByteArray? = null
        override suspend fun listDirectTransferTargets(serverUrl: String, deviceId: String) = targets
        var lastSourceBundleId: String? = null
        var lastSourceFileIds: List<String> = emptyList()
        var lastDirectFiles: List<UploadFileDraft> = emptyList()
        override suspend fun createDirectTransfer(
            serverUrl: String,
            deviceId: String,
            targetDeviceId: String,
            files: List<UploadFileDraft>,
            sourceReader: UploadSourceReader,
            onProgress: (TransferProgress) -> Unit,
            sourceBundleId: String?,
            sourceFileIds: List<String>,
            snsSources: List<com.arieldrop.app.core.model.SnsSourceRef>,
            itemOrder: List<com.arieldrop.app.core.model.UploadItemOrderEntry>,
        ): CreateDirectTransferResponse {
            lastSourceBundleId = sourceBundleId
            lastSourceFileIds = sourceFileIds
            lastDirectFiles = files
            return onSend()
        }
        override suspend fun getDirectTransfer(serverUrl: String, deviceId: String, transferId: String) =
            inbox.pending.firstOrNull { it.id == transferId } ?: incoming ?: error("not found")
        override suspend fun downloadDirectTransferFileToCache(
            serverUrl: String,
            deviceId: String,
            transferId: String,
            fileId: String,
            expectedSize: Long,
            destinationFile: java.io.File,
            onProgress: (Long) -> Unit,
        ): com.arieldrop.app.core.model.DownloadedCacheFile {
            destinationFile.parentFile?.mkdirs()
            val payload = "hello".toByteArray()
            destinationFile.writeBytes(payload)
            onProgress(payload.size.toLong())
            val digest = java.security.MessageDigest.getInstance("SHA-256").digest(payload)
                .joinToString("") { "%02x".format(it) }
            return com.arieldrop.app.core.model.DownloadedCacheFile(
                file = destinationFile,
                sha256 = digest,
                sizeBytes = payload.size.toLong(),
            )
        }
        override suspend fun ackDirectTransfer(
            serverUrl: String,
            deviceId: String,
            transferId: String,
            verifiedFiles: List<com.arieldrop.app.core.model.VerifiedFileHash>,
        ): DirectTransferActionResponse {
            onAck(transferId)
            return DirectTransferActionResponse(DirectTransferStatus.RECEIVED)
        }
        override suspend fun rejectDirectTransfer(serverUrl: String, deviceId: String, transferId: String): DirectTransferActionResponse {
            onReject(transferId)
            return DirectTransferActionResponse(DirectTransferStatus.REJECTED)
        }
    }

    @Test
    fun inboxLoadsPendingAndHistorySyncsBadgeAndTogglesExpand() = runTest(dispatcher) {
        val pendingItem = DirectTransferDto(
            id = "in-1",
            senderName = "MacBook Pro",
            targetDeviceId = "dev-1",
            status = DirectTransferStatus.PENDING,
            totalSize = 5L,
            fileCount = 1,
            createdAt = 1000L,
            expiresAt = 200_000L,
            files = listOf(
                com.arieldrop.app.core.model.DirectTransferFileDto(
                    id = "f-1",
                    transferId = "in-1",
                    originalName = "hello.txt",
                    mimeType = "text/plain",
                    size = 5L,
                    sha256 = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
                ),
            ),
        )
        val historyItem = DirectTransferDto(
            id = "hi-1",
            senderName = "Pixel 9 Pro",
            targetDeviceId = "dev-1",
            status = DirectTransferStatus.RECEIVED,
            totalSize = 10L,
            fileCount = 1,
            createdAt = 500L,
            expiresAt = 100_000L,
            completedAt = 700L,
            files = listOf(
                com.arieldrop.app.core.model.DirectTransferFileDto(
                    id = "hf-1",
                    transferId = "hi-1",
                    originalName = "done.txt",
                    mimeType = "text/plain",
                    size = 10L,
                    sha256 = "a".repeat(64),
                ),
            ),
        )
        val me = PublicDeviceDto("dev-1", "Galaxy S25", "SM-S938N", "fp-1", DeviceStatus.APPROVED, 0L)
        val backend = FakeDirectBackend(
            me = me,
            inbox = DirectTransferInboxResponse(pending = listOf(pendingItem), history = listOf(historyItem)),
        )
        val prefs = InMemoryPrefs(
            "https://drop.example.com:10000",
            StoredDeviceRegistration("dev-1", "Galaxy S25", "fp-1", DeviceStatus.APPROVED),
        )
        val vm = createViewModel(prefs, backend)
        advanceUntilIdle()

        vm.onIntent(ArielIntent.Navigate(ScreenRoute.INBOX))
        advanceUntilIdle()

        assertEquals(ScreenRoute.INBOX, vm.state.value.route)
        assertEquals("What waits is shown first", TransferTab.RECEIVE, vm.state.value.transferTab)
        assertEquals(listOf("in-1"), vm.state.value.directInbox.pending.map { it.id })
        assertEquals(listOf("hi-1"), vm.state.value.directInbox.history.map { it.id })
        assertEquals(listOf("in-1"), vm.state.value.pendingIncomingTransfers.map { it.id })
        assertTrue(vm.state.value.dialogue.text.contains("아직 안 받은 파일"))

        vm.onIntent(ArielIntent.ToggleInboxHistoryExpand("hi-1"))
        assertTrue("hi-1" in vm.state.value.directInbox.expandedHistoryIds)
        vm.onIntent(ArielIntent.ToggleInboxHistoryExpand("hi-1"))
        assertFalse("hi-1" in vm.state.value.directInbox.expandedHistoryIds)
    }

    @Test
    fun inboxSkipsNetworkWhileUnapproved() = runTest(dispatcher) {
        val me = PublicDeviceDto("dev-1", "Galaxy S25", "SM-S938N", "fp-1", DeviceStatus.PENDING, 0L)
        val backend = FakeDirectBackend(me = me)
        val prefs = InMemoryPrefs(
            "https://drop.example.com:10000",
            StoredDeviceRegistration("dev-1", "Galaxy S25", "fp-1", DeviceStatus.PENDING),
        )
        val vm = createViewModel(prefs, backend)
        runCurrent()

        vm.onIntent(ArielIntent.Navigate(ScreenRoute.INBOX))
        runCurrent()

        assertEquals("An unapproved device does not get there", ScreenRoute.CONNECTION, vm.state.value.route)
        assertEquals(0, backend.inboxCalls)
        assertTrue(vm.state.value.directInbox.pending.isEmpty())
        assertTrue(vm.state.value.directInbox.history.isEmpty())
        vm.onIntent(ArielIntent.HostStopped)
        runCurrent()
    }

    @Test
    fun inboxAcceptAndRejectReloadHistoryAndUpdatePendingBadge() = runTest(dispatcher) {
        val p1 = DirectTransferDto(
            id = "in-1",
            senderName = "MacBook Pro",
            targetDeviceId = "dev-1",
            status = DirectTransferStatus.PENDING,
            totalSize = 5L,
            fileCount = 1,
            createdAt = 1000L,
            expiresAt = 200_000L,
            files = listOf(
                com.arieldrop.app.core.model.DirectTransferFileDto(
                    id = "f-1",
                    transferId = "in-1",
                    originalName = "hello.txt",
                    mimeType = "text/plain",
                    size = 5L,
                    sha256 = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
                ),
            ),
        )
        val p2 = p1.copy(id = "in-2", senderName = "Galaxy Tab S9")
        val me = PublicDeviceDto("dev-1", "Galaxy S25", "SM-S938N", "fp-1", DeviceStatus.APPROVED, 0L)
        lateinit var backend: FakeDirectBackend
        backend = FakeDirectBackend(
            me = me,
            inbox = DirectTransferInboxResponse(pending = listOf(p1, p2), history = emptyList()),
            onAck = { id ->
                val done = backend.inbox.pending.first { it.id == id }.copy(status = DirectTransferStatus.RECEIVED, completedAt = 2000L)
                backend.inbox = backend.inbox.copy(
                    pending = backend.inbox.pending.filterNot { it.id == id },
                    history = listOf(done) + backend.inbox.history,
                )
            },
            onReject = { id ->
                val done = backend.inbox.pending.first { it.id == id }.copy(status = DirectTransferStatus.REJECTED, completedAt = 3000L)
                backend.inbox = backend.inbox.copy(
                    pending = backend.inbox.pending.filterNot { it.id == id },
                    history = listOf(done) + backend.inbox.history,
                )
            },
        )
        val prefs = InMemoryPrefs(
            "https://drop.example.com:10000",
            StoredDeviceRegistration("dev-1", "Galaxy S25", "fp-1", DeviceStatus.APPROVED),
        )
        val vm = createViewModel(prefs, backend)
        advanceUntilIdle()

        vm.onIntent(ArielIntent.Navigate(ScreenRoute.INBOX))
        advanceUntilIdle()
        assertEquals(2, vm.state.value.pendingIncomingTransfers.size)

        vm.onIntent(ArielIntent.AcceptInboxTransfer("in-1"))
        advanceUntilIdle()
        assertEquals(listOf("in-2"), vm.state.value.pendingIncomingTransfers.map { it.id })
        assertEquals(listOf("in-1"), vm.state.value.directInbox.history.map { it.id })

        vm.onIntent(ArielIntent.RejectInboxTransfer("in-2"))
        advanceUntilIdle()
        assertTrue(vm.state.value.pendingIncomingTransfers.isEmpty())
        assertEquals(listOf("in-2", "in-1"), vm.state.value.directInbox.history.map { it.id })
        assertEquals(DirectTransferStatus.REJECTED, vm.state.value.directInbox.history.first().status)
    }

    private class RecordingShortcuts : DirectShareShortcuts {
        val calls = mutableListOf<String>()
        override fun publish(targets: List<DirectTransferTargetDto>) {
            calls += "publish:" + targets.joinToString(",") { it.id }
        }
        override fun clear() {
            calls += "clear"
        }
    }

    private fun target(id: String) = DirectTransferTargetDto(id, id, null, directReceiveEnabled = true, hasFcmToken = true)

    private fun registration(status: DeviceStatus = DeviceStatus.APPROVED) =
        StoredDeviceRegistration("dev-1", "Galaxy S25", "fp-1", status)

    private fun sharedDraft(name: String) = UploadFileDraft("content://test/$name", name, "image/jpeg", 100L)

    @Test
    fun approvedStartupPublishesShortcutsAndLosingApprovalRemovesThem() = runTest(dispatcher) {
        for (lost in listOf(DeviceStatus.REVOKED, DeviceStatus.PENDING)) {
            val shortcuts = RecordingShortcuts()
            val backend = FakeDirectBackend(me = approvedDevice(), targets = listOf(target("dev-2")))
            val prefs = InMemoryPrefs("https://drop.example.com", registration())
            val vm = createViewModel(prefs, backend, directShareShortcuts = shortcuts)
            advanceUntilIdle()
            assertEquals("publish:dev-2", shortcuts.calls.last())
            assertFalse("clear" in shortcuts.calls)

            backend.me = approvedDevice().copy(status = lost)
            vm.onIntent(ArielIntent.RefreshConnection)
            advanceUntilIdle()
            assertEquals("$lost", "clear", shortcuts.calls.last())
        }
    }

    @Test
    fun startupWithoutApprovalRemovesShortcuts() = runTest(dispatcher) {
        for (status in listOf(DeviceStatus.PENDING, DeviceStatus.REVOKED, null)) {
            val shortcuts = RecordingShortcuts()
            val backend = FakeDirectBackend(
                me = approvedDevice().copy(status = status ?: DeviceStatus.PENDING),
                targets = listOf(target("dev-2")),
            )
            val prefs = InMemoryPrefs("https://drop.example.com", status?.let(::registration))
            val vm = createViewModel(prefs, backend, directShareShortcuts = shortcuts)
            vm.onIntent(ArielIntent.HostStopped)
            runCurrent()
            assertEquals("$status", listOf("clear"), shortcuts.calls)
        }
    }

    @Test
    fun serverChangeRemovesShortcutsAndTargetRefreshPublishesTheNewList() = runTest(dispatcher) {
        val shortcuts = RecordingShortcuts()
        val backend = FakeDirectBackend(me = approvedDevice(), targets = listOf(target("dev-2")))
        val prefs = InMemoryPrefs("https://drop.example.com", registration())
        val vm = createViewModel(prefs, backend, directShareShortcuts = shortcuts)
        advanceUntilIdle()

        shortcuts.calls.clear()
        backend.targets = listOf(target("dev-3"))
        vm.onIntent(ArielIntent.ServerUrlChanged("https://other.example.com"))
        vm.onIntent(ArielIntent.SaveServerUrl)
        advanceUntilIdle()
        assertEquals(listOf("clear", "publish:dev-3"), shortcuts.calls)

        backend.targets = emptyList()
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DIRECT_TRANSFER))
        advanceUntilIdle()
        assertEquals("publish:", shortcuts.calls.last())
    }

    @Test
    fun directShareMergesWhileComposingAndReplacesAFinishedTransfer() = runTest(dispatcher) {
        var fail = false
        val backend = FakeDirectBackend(
            me = approvedDevice(),
            targets = listOf(target("dev-2"), target("dev-3")),
            onSend = {
                if (fail) throw ArielApiException(400, "BAD_REQUEST", "bad")
                CreateDirectTransferResponse(
                    transfer = DirectTransferDto(
                        id = "tr-1",
                        senderName = "Galaxy S25",
                        targetDeviceId = "dev-3",
                        totalSize = 100L,
                        fileCount = 1,
                        createdAt = 1L,
                        expiresAt = 2L,
                    ),
                    pushStatus = "sent",
                    directStorage = DirectStorageStatsDto(100L, 1000L, 900L, 1, 259200L),
                )
            },
        )
        val vm = createViewModel(InMemoryPrefs("https://drop.example.com", registration()), backend)
        advanceUntilIdle()

        vm.onIntent(ArielIntent.DirectFilesPicked(listOf(sharedDraft("picked"))))
        vm.onIntent(ArielIntent.OnDirectSharedFilesReceived(listOf(sharedDraft("shared")), "dev-3"))
        advanceUntilIdle()
        assertEquals(ScreenRoute.DIRECT_TRANSFER, vm.state.value.route)
        assertEquals(listOf("picked", "shared"), vm.state.value.directTransfer.files.map { it.displayName })
        assertEquals("dev-3", vm.state.value.directTransfer.selectedTargetId)

        for (finished in listOf(DirectTransferPhase.SUCCESS, DirectTransferPhase.FAILED)) {
            fail = finished == DirectTransferPhase.FAILED
            vm.onIntent(ArielIntent.SubmitDirectTransfer)
            advanceUntilIdle()
            assertEquals(finished, vm.state.value.directTransfer.phase)

            vm.onIntent(ArielIntent.OnDirectSharedFilesReceived(listOf(sharedDraft("next-$finished"))))
            advanceUntilIdle()
            with(vm.state.value.directTransfer) {
                assertEquals(DirectTransferPhase.COMPOSE, phase)
                assertEquals(2, step)
                assertEquals(listOf("next-$finished"), files.map { it.displayName })
                assertTrue(sentFiles.isEmpty())
                assertEquals("dev-3", selectedTargetId)
                assertEquals(null, errorMessage)
            }
        }
    }

    @Test
    fun directShareDuringASendChangesNothing() = runTest(dispatcher) {
        val transfer = HeldTransfer()
        val vm = startSending(transfer)
        val before = vm.state.value

        vm.onIntent(ArielIntent.OnDirectSharedFilesReceived(listOf(sharedDraft("late")), "dev-2"))
        vm.onIntent(ArielIntent.OnSharedFilesReceived(listOf(sharedDraft("upload-late"))))
        advanceUntilIdle()

        assertEquals(before.directTransfer, vm.state.value.directTransfer)
        assertEquals(before.uploadFiles, vm.state.value.uploadFiles)
        assertEquals(before.route, vm.state.value.route)
        assertEquals(1, transfer.answers.size)
        assertEquals(0, transfer.cancelled)
        vm.onIntent(ArielIntent.CancelDirectTransfer)
        advanceUntilIdle()
    }

    @Test
    fun sharesWaitingForApprovalOpenTheScreenOfTheLatestOne() = runTest(dispatcher) {
        for (directLast in listOf(true, false)) {
            val backend = FakeDirectBackend(
                me = approvedDevice().copy(status = DeviceStatus.PENDING),
                targets = listOf(target("dev-2"), target("dev-3")),
            )
            val prefs = InMemoryPrefs("https://drop.example.com", registration(DeviceStatus.PENDING))
            val vm = createViewModel(prefs, backend)
            vm.onIntent(ArielIntent.HostStopped)
            runCurrent()

            val direct = ArielIntent.OnDirectSharedFilesReceived(listOf(sharedDraft("direct")), "dev-3")
            val upload = ArielIntent.OnSharedFilesReceived(listOf(sharedDraft("upload")))
            (if (directLast) listOf(upload, direct) else listOf(direct, upload)).forEach(vm::onIntent)
            assertEquals(ScreenRoute.CONNECTION, vm.state.value.route)

            backend.me = approvedDevice()
            vm.onIntent(ArielIntent.RefreshConnection)
            advanceUntilIdle()

            val state = vm.state.value
            assertEquals(if (directLast) ScreenRoute.DIRECT_TRANSFER else ScreenRoute.UPLOAD, state.route)
            // Neither share is lost, whichever screen opens first.
            assertEquals(listOf("upload"), state.uploadFiles.map { it.displayName })
            assertEquals(listOf("direct"), state.directTransfer.files.map { it.displayName })
            assertEquals(2, state.directTransfer.step)
            assertEquals("dev-3", state.directTransfer.selectedTargetId)
            assertTrue(state.pendingDirectSharedFiles.isEmpty())
            assertTrue(state.pendingSharedFiles.isEmpty())
            assertEquals(null, state.pendingDirectTargetDeviceId)
        }
    }

    @Test
    fun openBundleDirectTransferEntersStep2SendsBundleFilesAndReturnsToDownloadPreservingFilter() = runTest(dispatcher) {
        val backend = FakeDirectBackend(
            me = approvedDevice(),
            targets = listOf(target("dev-2")),
            onSend = {
                CreateDirectTransferResponse(
                    transfer = DirectTransferDto(
                        id = "tr-bundle-1",
                        senderName = "Galaxy S25",
                        targetDeviceId = "dev-2",
                        targetDeviceName = "dev-2",
                        totalSize = 340L,
                        fileCount = 2,
                        createdAt = 1L,
                        expiresAt = 2L,
                    ),
                    pushStatus = "sent",
                    directStorage = DirectStorageStatsDto(340L, 10L * 1024 * 1024 * 1024, 10L * 1024 * 1024 * 1024 - 340L, 1, 259200L),
                )
            },
        )
        val prefs = InMemoryPrefs("https://drop.example.com", registration(DeviceStatus.APPROVED))
        val vm = createViewModel(prefs, backend)
        advanceUntilIdle()

        val f1 = com.arieldrop.app.core.model.FileDto(
            id = "bf-1",
            bundleId = "bundle-1",
            originalName = "one.jpg",
            mimeType = "image/jpeg",
            size = 120L,
            sha256 = "a".repeat(64),
            hasThumbnail = true,
            width = 100,
            height = 100,
            sortOrder = 0,
            createdAt = 1_700_000_000_000L,
            downloadUrl = "/api/v1/files/bf-1/download",
            thumbnailUrl = "/api/v1/files/bf-1/thumb",
        )
        val f2 = f1.copy(id = "bf-2", originalName = "two.pdf", mimeType = "application/pdf", size = 240L, sortOrder = 1)
        val bundle = com.arieldrop.app.core.model.BundleDto(
            id = "bundle-1",
            title = "여행 묶음",
            memo = null,
            tags = listOf("여행"),
            bookmarked = true,
            totalSize = 360L,
            fileCount = 2,
            createdAt = 1_700_000_000_000L,
            uploadedByDeviceId = null,
            archiveUrl = "/api/v1/bundles/bundle-1/archive",
            files = listOf(f1, f2),
        )

        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DOWNLOAD))
        advanceUntilIdle()
        vm.onIntent(ArielIntent.ToggleBookmarkFilter)
        vm.onIntent(ArielIntent.OpenBundleDirectTransfer(bundle))
        advanceUntilIdle()

        assertEquals(ScreenRoute.DIRECT_TRANSFER, vm.state.value.route)
        assertEquals(2, vm.state.value.directTransfer.step)
        assertTrue(vm.state.value.directTransfer.returnToDownload)
        assertEquals(listOf("bf-1", "bf-2"), vm.state.value.directTransfer.bundleFiles.map { it.id })

        // Remove 1 bundle file and add 1 local file, then submit
        vm.onIntent(ArielIntent.RemoveDirectBundleFile("bf-1"))
        vm.onIntent(ArielIntent.DirectFilesPicked(listOf(sharedDraft("extra"))))
        vm.onIntent(ArielIntent.SubmitDirectTransfer)
        advanceUntilIdle()

        assertEquals("bundle-1", backend.lastSourceBundleId)
        assertEquals(listOf("bf-2"), backend.lastSourceFileIds)
        assertEquals(listOf("extra"), backend.lastDirectFiles.map { it.displayName })
        assertEquals(DirectTransferPhase.SUCCESS, vm.state.value.directTransfer.phase)
        assertEquals(listOf("bf-2"), vm.state.value.directTransfer.sentBundleFiles.map { it.id })

        // Confirm returns to Download preserving bookmark filter
        vm.onIntent(ArielIntent.FinishDirectTransfer)
        advanceUntilIdle()
        assertEquals(ScreenRoute.DOWNLOAD, vm.state.value.route)
        assertTrue(vm.state.value.bookmarkOnly)
        assertTrue(vm.state.value.directTransfer.bundleFiles.isEmpty())
        assertFalse(vm.state.value.directTransfer.returnToDownload)
    }

    @Test
    fun externalDirectShareWhileOnBundleDirectTransferKeepsBothFilesAndLobbyBackPreservesDraft() = runTest(dispatcher) {
        val backend = FakeDirectBackend(
            me = approvedDevice(),
            targets = listOf(target("dev-2"), target("dev-3")),
        )
        val prefs = InMemoryPrefs("https://drop.example.com", registration(DeviceStatus.APPROVED))
        val vm = createViewModel(prefs, backend)
        advanceUntilIdle()

        val f1 = com.arieldrop.app.core.model.FileDto(
            id = "bf-10",
            bundleId = "bundle-10",
            originalName = "keep.jpg",
            mimeType = "image/jpeg",
            size = 120L,
            sha256 = "b".repeat(64),
            hasThumbnail = false,
            width = null,
            height = null,
            sortOrder = 0,
            createdAt = 1_700_000_000_000L,
            downloadUrl = "/api/v1/files/bf-10/download",
            thumbnailUrl = null,
        )
        val bundle = com.arieldrop.app.core.model.BundleDto(
            id = "bundle-10",
            title = "유지 묶음",
            memo = null,
            tags = emptyList(),
            bookmarked = false,
            totalSize = 120L,
            fileCount = 1,
            createdAt = 1_700_000_000_000L,
            uploadedByDeviceId = null,
            archiveUrl = "/api/v1/bundles/bundle-10/archive",
            files = listOf(f1),
        )

        vm.onIntent(ArielIntent.OpenBundleDirectTransfer(bundle))
        advanceUntilIdle()
        vm.onIntent(ArielIntent.OnDirectSharedFilesReceived(listOf(sharedDraft("from-gallery")), "dev-3"))
        advanceUntilIdle()

        assertEquals(ScreenRoute.DIRECT_TRANSFER, vm.state.value.route)
        assertEquals(listOf("bf-10"), vm.state.value.directTransfer.bundleFiles.map { it.id })
        assertEquals(listOf("from-gallery"), vm.state.value.directTransfer.files.map { it.displayName })
        assertEquals("dev-3", vm.state.value.directTransfer.selectedTargetId)

        // Leaving bundle direct transfer resets bundle draft; lobby direct transfer keeps compose draft on back
        vm.onIntent(ArielIntent.LeaveDirectTransfer)
        advanceUntilIdle()
        assertEquals(ScreenRoute.DOWNLOAD, vm.state.value.route)
        assertTrue(vm.state.value.directTransfer.bundleFiles.isEmpty())

        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DIRECT_TRANSFER))
        advanceUntilIdle()
        vm.onIntent(ArielIntent.DirectFilesPicked(listOf(sharedDraft("lobby-draft"))))
        vm.onIntent(ArielIntent.LeaveDirectTransfer)
        advanceUntilIdle()
        assertEquals(ScreenRoute.LOBBY, vm.state.value.route)
        assertEquals(listOf("lobby-draft"), vm.state.value.directTransfer.files.map { it.displayName })
    }

    @Test
    fun bundleTransferResultThatEndsBehindAnotherScreenIsShownOnceOnReturn() = runTest(dispatcher) {
        val held = HeldTransfer()
        val incoming = DirectTransferDto(
            id = "in-99",
            senderName = "Other",
            targetDeviceId = "dev-1",
            totalSize = 10L,
            fileCount = 1,
            createdAt = 1L,
            expiresAt = 2L,
        )
        val backend = FakeDirectBackend(
            me = approvedDevice(),
            targets = listOf(target("dev-2")),
            incoming = incoming,
            onSend = { held.send() },
        )
        val prefs = InMemoryPrefs("https://drop.example.com", registration(DeviceStatus.APPROVED))
        val vm = createViewModel(prefs, backend)
        advanceUntilIdle()

        val f1 = com.arieldrop.app.core.model.FileDto(
            id = "bf-20",
            bundleId = "bundle-20",
            originalName = "clip.bin",
            mimeType = "application/octet-stream",
            size = 200L,
            sha256 = "c".repeat(64),
            hasThumbnail = false,
            width = null,
            height = null,
            sortOrder = 0,
            createdAt = 1_700_000_000_000L,
            downloadUrl = "/api/v1/files/bf-20/download",
            thumbnailUrl = null,
        )
        val bundle = com.arieldrop.app.core.model.BundleDto(
            id = "bundle-20",
            title = "백그라운드 묶음",
            memo = null,
            tags = emptyList(),
            bookmarked = false,
            totalSize = 200L,
            fileCount = 1,
            createdAt = 1_700_000_000_000L,
            uploadedByDeviceId = null,
            archiveUrl = "/api/v1/bundles/bundle-20/archive",
            files = listOf(f1),
        )

        vm.onIntent(ArielIntent.OpenBundleDirectTransfer(bundle))
        advanceUntilIdle()
        vm.onIntent(ArielIntent.SubmitDirectTransfer)
        runCurrent()
        assertTrue(vm.state.value.directTransfer.isSending)

        // Open incoming transfer notification while bundle transfer is still sending
        vm.onIntent(ArielIntent.OpenIncomingDirectTransfer("in-99"))
        advanceUntilIdle()
        assertEquals(ScreenRoute.DIRECT_RECEIVE, vm.state.value.route)

        // Fail the in-flight bundle transfer behind the receive screen
        held.answers.single().completeExceptionally(ArielApiException(413, "DIRECT_TRANSFER_STORAGE_EXCEEDED", "full"))
        advanceUntilIdle()
        assertTrue(vm.state.value.directTransfer.hasUnseenResult)
        assertEquals(DirectTransferPhase.FAILED, vm.state.value.directTransfer.phase)

        // Returning to DIRECT_TRANSFER from lobby displays the unseen failure once with retryable bundle files
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DIRECT_TRANSFER))
        advanceUntilIdle()
        assertEquals(DirectTransferPhase.FAILED, vm.state.value.directTransfer.phase)
        assertFalse(vm.state.value.directTransfer.hasUnseenResult)
        assertEquals(listOf("bf-20"), vm.state.value.directTransfer.bundleFiles.map { it.id })
    }
}
