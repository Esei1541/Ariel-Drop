package com.arieldrop.app.ui.state

import com.arieldrop.app.core.contracts.ArielBackendClient
import com.arieldrop.app.core.contracts.DeviceKeyStore
import com.arieldrop.app.core.contracts.DevicePreferencesStore
import com.arieldrop.app.core.contracts.DialogueEnginePort
import com.arieldrop.app.core.contracts.DirectTransferWorkScheduler
import com.arieldrop.app.core.contracts.DownloadDestination
import com.arieldrop.app.core.contracts.UploadSourceReader
import com.arieldrop.app.core.model.ArielApiException
import com.arieldrop.app.core.model.ArielExpression
import com.arieldrop.app.core.model.BatchDeleteBundlesResponse
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.BundleListResponse
import com.arieldrop.app.core.model.CreateDirectTransferResponse
import com.arieldrop.app.core.model.DeleteBundleResponse
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DialogueAction
import com.arieldrop.app.core.model.DialogueLine
import com.arieldrop.app.core.model.DirectStorageStatsDto
import com.arieldrop.app.core.model.DirectTransferActionResponse
import com.arieldrop.app.core.model.DirectTransferDto
import com.arieldrop.app.core.model.DirectTransferStatus
import com.arieldrop.app.core.model.DirectTransferTargetDto
import com.arieldrop.app.core.model.PublicDeviceDto
import com.arieldrop.app.core.model.PublicKeyInfo
import com.arieldrop.app.core.model.SaveAllReport
import com.arieldrop.app.core.model.SavedFileResult
import com.arieldrop.app.core.model.StorageStatsDto
import com.arieldrop.app.core.model.StoredDeviceRegistration
import com.arieldrop.app.core.model.ToggleBookmarkResponse
import com.arieldrop.app.core.model.TransferProgress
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
            directTransferScheduler = object : DirectTransferWorkScheduler {
                override fun hasValidDirectReceiveFolder(treeUri: String?) = !treeUri.isNullOrBlank()
            },
        )

    private class InMemoryPrefs(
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

    private class FakeDirectBackend(
        private val me: PublicDeviceDto,
        var targets: List<DirectTransferTargetDto> = emptyList(),
        private val incoming: DirectTransferDto? = null,
        private val onUpdatePrefs: (Boolean?) -> Unit = {},
        private val onSend: suspend () -> CreateDirectTransferResponse = { error("unused") },
        private val onReject: suspend (String) -> Unit = {},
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
        override suspend fun getStorageStats(serverUrl: String, deviceId: String) = StorageStatsDto(0L, 1000L, 1000L, 0, 0)
        override suspend fun listBundles(serverUrl: String, deviceId: String, limit: Int, offset: Int) = BundleListResponse(emptyList(), 0, limit, offset)
        override suspend fun getBundle(serverUrl: String, deviceId: String, bundleId: String): BundleDto = error("unused")
        override suspend fun uploadBundle(serverUrl: String, deviceId: String, title: String?, memo: String?, files: List<UploadFileDraft>, sourceReader: UploadSourceReader, tags: List<String>, onProgress: (TransferProgress) -> Unit): UploadBundleResponse = error("unused")
        override suspend fun updateBundle(serverUrl: String, deviceId: String, bundleId: String, title: String, memo: String, tags: List<String>, keepFileIds: List<String>, newFiles: List<UploadFileDraft>, sourceReader: UploadSourceReader, onProgress: (TransferProgress) -> Unit): UploadBundleResponse = error("unused")
        override suspend fun setBundleBookmark(serverUrl: String, deviceId: String, bundleId: String, bookmarked: Boolean): ToggleBookmarkResponse = error("unused")
        override suspend fun batchDeleteBundles(serverUrl: String, deviceId: String, bundleIds: List<String>): BatchDeleteBundlesResponse = error("unused")
        override suspend fun deleteBundle(serverUrl: String, deviceId: String, bundleId: String): DeleteBundleResponse = error("unused")
        override suspend fun downloadFile(serverUrl: String, deviceId: String, fileId: String, fallbackFileName: String, fallbackMimeType: String, expectedSize: Long, destination: DownloadDestination, onProgress: (TransferProgress) -> Unit): SavedFileResult = error("unused")
        override suspend fun downloadArchive(serverUrl: String, deviceId: String, bundle: BundleDto, destination: DownloadDestination, onProgress: (TransferProgress) -> Unit): SavedFileResult = error("unused")
        override suspend fun downloadAllFiles(serverUrl: String, deviceId: String, bundle: BundleDto, destination: DownloadDestination, onProgress: (TransferProgress) -> Unit): SaveAllReport = error("unused")
        override suspend fun fetchThumbnailBytes(serverUrl: String, deviceId: String, fileId: String): ByteArray? = null
        override suspend fun listDirectTransferTargets(serverUrl: String, deviceId: String) = targets
        override suspend fun createDirectTransfer(
            serverUrl: String,
            deviceId: String,
            targetDeviceId: String,
            files: List<UploadFileDraft>,
            sourceReader: UploadSourceReader,
            onProgress: (TransferProgress) -> Unit,
        ) = onSend()
        override suspend fun getDirectTransfer(serverUrl: String, deviceId: String, transferId: String) =
            incoming ?: error("not found")
        override suspend fun rejectDirectTransfer(serverUrl: String, deviceId: String, transferId: String): DirectTransferActionResponse {
            onReject(transferId)
            return DirectTransferActionResponse(DirectTransferStatus.REJECTED)
        }
    }
}
