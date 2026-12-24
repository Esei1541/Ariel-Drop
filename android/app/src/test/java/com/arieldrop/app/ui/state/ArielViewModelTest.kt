@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package com.arieldrop.app.ui.state

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import com.arieldrop.app.BuildConfig
import com.arieldrop.app.core.contracts.ArielBackendClient
import com.arieldrop.app.core.contracts.DeviceKeyStore
import com.arieldrop.app.core.contracts.DevicePreferencesStore
import com.arieldrop.app.core.contracts.DialogueEnginePort
import com.arieldrop.app.core.contracts.DownloadDestination
import com.arieldrop.app.core.contracts.UploadSourceReader
import com.arieldrop.app.core.model.ArielApiException
import com.arieldrop.app.core.model.ArielExpression
import com.arieldrop.app.core.model.BatchDeleteBundlesResponse
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.BundleListResponse
import com.arieldrop.app.core.model.BundleSearchCategory
import com.arieldrop.app.core.model.DeleteBundleResponse
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DialogueAction
import com.arieldrop.app.core.model.DialogueLine
import com.arieldrop.app.core.model.DirectTransferInboxResponse
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.PublicDeviceDto
import com.arieldrop.app.core.model.PublicKeyInfo
import com.arieldrop.app.core.model.SaveAllReport
import com.arieldrop.app.core.model.SavedFileResult
import com.arieldrop.app.core.model.StorageStatsDto
import com.arieldrop.app.core.model.StoredDeviceRegistration
import com.arieldrop.app.core.model.TagSuggestion
import com.arieldrop.app.core.model.ToggleBookmarkResponse
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.core.model.UploadBundleResponse
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.core.video.StreamQualityPreference
import com.arieldrop.app.core.video.VideoNetworkType
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream
import java.time.LocalDateTime

class ArielViewModelTest {
    private val dispatcher = StandardTestDispatcher()
    private val store = ViewModelStore()
    private lateinit var keys: FakeKeyStore
    private lateinit var prefs: FakePreferences
    private lateinit var backend: FakeBackend
    private val destination = FakeDestination()
    private val dialogue = FakeDialogue()

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        keys = FakeKeyStore()
        prefs = FakePreferences()
        backend = FakeBackend()
    }

    @After
    fun tearDown() {
        store.clear()
        Dispatchers.resetMain()
    }

    // The store is cleared before runTest drains the scheduler, otherwise an active poll loop would never end.
    private fun vmTest(block: suspend TestScope.() -> Unit) = runTest(dispatcher) {
        try {
            block()
        } finally {
            store.clear()
        }
    }

    private fun createVm(
        needsPermission: () -> Boolean = { false },
        allowHttp: Boolean = false,
        safDocumentFactory: ((String) -> DownloadDestination)? = null,
        safTreeFactory: ((String) -> DownloadDestination)? = null,
        defaultServerUrl: String = URL,
    ): ArielViewModel {
        val factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T = ArielViewModel(
                keyStore = keys,
                preferencesStore = prefs,
                backendClient = backend,
                dialogueEngine = dialogue,
                uploadSourceReader = object : UploadSourceReader {
                    override fun openInputStream(draft: UploadFileDraft): InputStream =
                        ByteArrayInputStream(ByteArray(0))
                },
                downloadDestination = destination,
                needsLegacyStoragePermission = needsPermission,
                safDocumentDestinationFactory = safDocumentFactory,
                safTreeDestinationFactory = safTreeFactory,
                allowInsecureHttp = allowHttp,
                deviceModel = "Pixel Test",
                ioDispatcher = dispatcher,
                defaultServerUrl = defaultServerUrl,
            ) as T
        }
        return ViewModelProvider(store, factory)[ArielViewModel::class.java]
    }

    private fun TestScope.approvedVm(needsPermission: () -> Boolean = { false }): ArielViewModel {
        prefs.registrations[URL] = registration(DeviceStatus.APPROVED)
        backend.meStatus = DeviceStatus.APPROVED
        val vm = createVm(needsPermission)
        advanceUntilIdle()
        return vm
    }

    private fun TestScope.registerPending(vm: ArielViewModel) {
        backend.registerStatus = DeviceStatus.PENDING
        backend.meStatus = DeviceStatus.PENDING
        vm.onIntent(ArielIntent.RegisterDevice)
        runCurrent()
        assertEquals(DeviceStatus.PENDING, vm.state.value.deviceStatus)
    }

    private fun assertDialogue(vm: ArielViewModel, action: DialogueAction) {
        assertEquals("action:${action.name}", vm.state.value.dialogue.text)
    }

    // Initial routing

    @Test
    fun unregisteredStartsOnConnection() = vmTest {
        val vm = createVm()
        advanceUntilIdle()

        assertEquals(ScreenRoute.CONNECTION, vm.state.value.route)
        assertEquals(DeviceStatus.UNREGISTERED, vm.state.value.deviceStatus)
        assertEquals(0, backend.meCalls)
        assertEquals(0, backend.storageCalls)
        assertEquals(0, backend.listCalls)
    }

    @Test
    fun approvedStartsOnLobbyAndSynchronizes() = vmTest {
        backend.bundles = listOf(bundle("b1"), bundle("b2"))
        val vm = approvedVm()

        assertEquals(ScreenRoute.LOBBY, vm.state.value.route)
        assertEquals(1, backend.meCalls)
        assertEquals(1, backend.storageCalls)
        assertEquals(1, backend.listCalls)
        assertEquals(listOf("b1", "b2"), vm.state.value.bundles.map { it.id })
        assertEquals(2, vm.state.value.bundleTotal)
        assertNotNull(vm.state.value.storage)
    }

    @Test
    fun bundleSynchronizationReadsEveryPage() = vmTest {
        backend.bundles = (1..120).map { bundle("b$it") }
        val vm = approvedVm()

        assertEquals(120, vm.state.value.bundles.size)
        assertEquals(120, vm.state.value.bundleTotal)
        assertEquals(3, backend.listCalls)
    }

    @Test
    fun storedRegistrationRevokedOnServerMovesToConnection() = vmTest {
        prefs.registrations[URL] = registration(DeviceStatus.APPROVED)
        backend.meError = ArielApiException(403, "DEVICE_REVOKED", "revoked")
        val vm = createVm()
        assertEquals(ScreenRoute.LOBBY, vm.state.value.route)
        advanceUntilIdle()

        assertEquals(ScreenRoute.CONNECTION, vm.state.value.route)
        assertEquals(DeviceStatus.REVOKED, vm.state.value.deviceStatus)
        assertEquals(DeviceStatus.REVOKED, prefs.registrations[URL]?.status)
        assertEquals(0, backend.storageCalls)
    }

    @Test
    fun otherForbiddenCodesDoNotMarkDeviceRevoked() = vmTest {
        prefs.registrations[URL] = registration(DeviceStatus.APPROVED)
        backend.meError = ArielApiException(403, "FORBIDDEN", "nope")
        val vm = createVm()
        advanceUntilIdle()

        assertEquals(DeviceStatus.APPROVED, vm.state.value.deviceStatus)
        assertEquals(ScreenRoute.LOBBY, vm.state.value.route)
        assertTrue(vm.state.value.errorMessage!!.contains("403"))
    }

    @Test
    fun pendingStoredRegistrationStartsOnConnectionAndPolls() = vmTest {
        prefs.registrations[URL] = registration(DeviceStatus.PENDING)
        backend.meStatus = DeviceStatus.PENDING
        val vm = createVm()
        runCurrent()

        assertEquals(ScreenRoute.CONNECTION, vm.state.value.route)
        assertEquals(DeviceStatus.PENDING, vm.state.value.deviceStatus)
        assertDialogue(vm, DialogueAction.ANDROID_PENDING)

        backend.meStatus = DeviceStatus.APPROVED
        advanceTimeBy(5_000)
        runCurrent()

        assertEquals(DeviceStatus.APPROVED, vm.state.value.deviceStatus)
        assertDialogue(vm, DialogueAction.ANDROID_APPROVED)
    }

    @Test
    fun revokedStoredRegistrationOfflineStartsOnConnection() = vmTest {
        prefs.registrations[URL] = registration(DeviceStatus.REVOKED)
        backend.meError = IOException("offline")
        val vm = createVm()
        advanceUntilIdle()

        assertEquals(ScreenRoute.CONNECTION, vm.state.value.route)
        assertEquals(DeviceStatus.REVOKED, vm.state.value.deviceStatus)
    }

    // Registration input

    @Test
    fun registrationRejectsHttpUnlessAllowed() = vmTest {
        val vm = createVm(allowHttp = false)
        vm.onIntent(ArielIntent.ServerUrlChanged("http://drop.test"))
        vm.onIntent(ArielIntent.RegisterDevice)
        advanceUntilIdle()

        assertEquals(0, backend.registerCalls)
        assertEquals("https:// 주소를 입력하세요", vm.state.value.errorMessage)
    }

    @Test
    fun registrationAllowsHttpWhenEnabled() = vmTest {
        backend.registerStatus = DeviceStatus.APPROVED
        val vm = createVm(allowHttp = true)
        vm.onIntent(ArielIntent.ServerUrlChanged("http://10.0.2.2:3000/"))
        vm.onIntent(ArielIntent.RegisterDevice)
        advanceUntilIdle()

        assertEquals(1, backend.registerCalls)
        assertEquals("http://10.0.2.2:3000", backend.lastRegisterUrl)
    }

    @Test
    fun serverUrlNormalization() {
        fun normalize(value: String) = ArielViewModel.normalizeServerUrl(value, allowInsecureHttp = false)
        assertEquals("https://drop.test", normalize("  HTTPS://Drop.Test/  "))
        assertEquals("https://drop.test", normalize("https://drop.test:443"))
        assertEquals("https://drop.test:8443/base", normalize("https://drop.test:8443/base/"))
        assertNull(normalize("drop.test"))
        assertNull(normalize("ftp://drop.test"))
        assertNull(normalize("https://user@drop.test"))
        assertNull(normalize("https://drop.test?x=1"))
        assertNull(normalize("https://drop.test#top"))
        assertNull(normalize("https://"))
        assertNull(normalize(""))
    }

    @Test
    fun deviceNameMustBeBetweenOneAndOneHundredCharacters() = vmTest {
        val vm = createVm()
        vm.onIntent(ArielIntent.DeviceNameChanged("   "))
        vm.onIntent(ArielIntent.RegisterDevice)
        advanceUntilIdle()
        assertEquals(0, backend.registerCalls)

        vm.onIntent(ArielIntent.DeviceNameChanged("a".repeat(101)))
        vm.onIntent(ArielIntent.RegisterDevice)
        advanceUntilIdle()
        assertEquals(0, backend.registerCalls)

        backend.registerStatus = DeviceStatus.APPROVED
        vm.onIntent(ArielIntent.DeviceNameChanged("  " + "a".repeat(100) + "  "))
        vm.onIntent(ArielIntent.RegisterDevice)
        advanceUntilIdle()
        assertEquals(1, backend.registerCalls)
        assertEquals("a".repeat(100), backend.lastRegisterName)
    }

    @Test
    fun registrationFailureShowsErrorAndKeepsUnregistered() = vmTest {
        backend.registerError = IOException("offline")
        val vm = createVm()
        vm.onIntent(ArielIntent.RegisterDevice)
        advanceUntilIdle()

        assertEquals(DeviceStatus.UNREGISTERED, vm.state.value.deviceStatus)
        assertEquals("네트워크 오류가 발생했습니다", vm.state.value.errorMessage)
        assertFalse(vm.state.value.isRegistering)
    }

    // Polling and approval

    @Test
    fun pendingRegistrationPollsEveryFiveSecondsUntilApproved() = vmTest {
        val vm = createVm()
        registerPending(vm)
        assertDialogue(vm, DialogueAction.ANDROID_PENDING)

        advanceTimeBy(4_999)
        runCurrent()
        assertEquals(0, backend.meCalls)

        advanceTimeBy(1)
        runCurrent()
        assertEquals(1, backend.meCalls)
        assertEquals(DeviceStatus.PENDING, vm.state.value.deviceStatus)

        advanceTimeBy(5_000)
        runCurrent()
        assertEquals(2, backend.meCalls)

        backend.meStatus = DeviceStatus.APPROVED
        backend.bundles = listOf(bundle("after-approval"))
        advanceTimeBy(5_000)
        runCurrent()

        assertEquals(3, backend.meCalls)
        assertEquals(DeviceStatus.APPROVED, vm.state.value.deviceStatus)
        assertEquals(DeviceStatus.APPROVED, prefs.registrations[URL]?.status)
        assertDialogue(vm, DialogueAction.ANDROID_APPROVED)
        assertEquals(1, backend.storageCalls)
        assertEquals(listOf("after-approval"), vm.state.value.bundles.map { it.id })

        advanceTimeBy(60_000)
        runCurrent()
        assertEquals(3, backend.meCalls)
    }

    @Test
    fun pollingStopsWhenConnectionScreenIsLeft() = vmTest {
        val vm = createVm()
        registerPending(vm)

        vm.onIntent(ArielIntent.GoHome)
        advanceTimeBy(60_000)
        runCurrent()
        assertEquals(0, backend.meCalls)

        vm.onIntent(ArielIntent.Navigate(ScreenRoute.CONNECTION))
        advanceTimeBy(5_000)
        runCurrent()
        assertEquals(1, backend.meCalls)
    }

    @Test
    fun pollingStopsWhileHostIsStopped() = vmTest {
        val vm = createVm()
        registerPending(vm)

        vm.onIntent(ArielIntent.HostStopped)
        advanceTimeBy(60_000)
        runCurrent()
        assertEquals(0, backend.meCalls)

        vm.onIntent(ArielIntent.HostStarted)
        advanceTimeBy(5_000)
        runCurrent()
        assertEquals(1, backend.meCalls)
    }

    @Test
    fun pollingNeverRunsTwoStatusRequestsAtOnce() = vmTest {
        val vm = createVm()
        registerPending(vm)
        backend.meDelayMs = 12_000

        advanceTimeBy(6_000)
        runCurrent()
        assertEquals(1, backend.meInFlight)

        vm.onIntent(ArielIntent.HostStarted)
        vm.onIntent(ArielIntent.HostStarted)
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.CONNECTION))
        vm.onIntent(ArielIntent.RefreshConnection)
        advanceTimeBy(60_000)
        runCurrent()

        assertTrue(backend.meCalls >= 2)
        assertEquals(1, backend.meMaxInFlight)
    }

    @Test
    fun leavingScreenCancelsInFlightPoll() = vmTest {
        val vm = createVm()
        registerPending(vm)
        backend.meDelayMs = 12_000

        advanceTimeBy(6_000)
        runCurrent()
        assertEquals(1, backend.meInFlight)

        vm.onIntent(ArielIntent.GoHome)
        runCurrent()
        assertEquals(0, backend.meInFlight)
    }

    @Test
    fun revocationDuringPollingStopsPolling() = vmTest {
        val vm = createVm()
        registerPending(vm)
        backend.meError = ArielApiException(403, "DEVICE_REVOKED", "revoked")

        advanceTimeBy(5_000)
        runCurrent()
        assertEquals(DeviceStatus.REVOKED, vm.state.value.deviceStatus)

        advanceTimeBy(60_000)
        runCurrent()
        assertEquals(1, backend.meCalls)
    }

    // Share sheet

    @Test
    fun sharedFilesWaitForApprovalThenOpenUpload() = vmTest {
        val vm = createVm()
        val shared = listOf(draft(1), draft(2))
        vm.onSharedFilesReceived(shared)

        assertEquals(ScreenRoute.CONNECTION, vm.state.value.route)
        assertEquals(shared, vm.state.value.pendingSharedFiles)
        assertTrue(vm.state.value.uploadFiles.isEmpty())

        registerPending(vm)
        assertEquals(shared, vm.state.value.pendingSharedFiles)

        backend.meStatus = DeviceStatus.APPROVED
        advanceTimeBy(5_000)
        runCurrent()

        assertEquals(ScreenRoute.UPLOAD, vm.state.value.route)
        assertEquals(shared, vm.state.value.uploadFiles)
        assertTrue(vm.state.value.pendingSharedFiles.isEmpty())
        assertDialogue(vm, DialogueAction.ANDROID_APPROVED)
    }

    @Test
    fun sharedFilesOpenUploadImmediatelyWhenApproved() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.OnSharedFilesReceived(listOf(draft(1))))

        assertEquals(ScreenRoute.UPLOAD, vm.state.value.route)
        assertEquals(listOf(draft(1)), vm.state.value.uploadFiles)
    }

    @Test
    fun manualRefreshDetectsApproval() = vmTest {
        val vm = createVm()
        vm.onSharedFilesReceived(listOf(draft(1)))
        registerPending(vm)

        backend.meStatus = DeviceStatus.APPROVED
        vm.onIntent(ArielIntent.RefreshConnection)
        runCurrent()

        assertEquals(ScreenRoute.UPLOAD, vm.state.value.route)
        assertDialogue(vm, DialogueAction.ANDROID_APPROVED)
        assertFalse(vm.state.value.isRefreshing)
    }

    // Revocation and key rotation

    // Upload

    @Test
    fun emptyUploadSendsNothing() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.SubmitUpload)
        advanceUntilIdle()

        assertFalse(vm.state.value.isUploading)
        assertEquals(0, backend.uploadCalls)
    }

    @Test
    fun manyFilesLineStartsAtTenFiles() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.UPLOAD))
        vm.onIntent(ArielIntent.FilesPicked((1..9).map(::draft)))
        assertDialogue(vm, DialogueAction.ENTER_UPLOAD)

        vm.onIntent(ArielIntent.FilesPicked(listOf(draft(10))))
        assertDialogue(vm, DialogueAction.MANY_FILES)
        assertEquals(10, vm.state.value.uploadFiles.size)
    }

    @Test
    fun duplicateFilesAreAddedOnceAndCanBeRemoved() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.FilesPicked(listOf(draft(1), draft(2))))
        vm.onIntent(ArielIntent.FilesPicked(listOf(draft(2))))
        assertEquals(listOf(draft(1), draft(2)), vm.state.value.uploadFiles)

        vm.onIntent(ArielIntent.RemoveFile(draft(1).uriString))
        assertEquals(listOf(draft(2)), vm.state.value.uploadFiles)
    }

    @Test
    fun pickFilesEmitsPickerEffect() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.PickFiles)
        assertEquals(ArielEffect.OpenFilePicker, vm.effects.first())
    }

    @Test
    fun pickMediaEmitsMediaPickerEffect() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.PickMedia)
        assertEquals(ArielEffect.OpenMediaPicker, vm.effects.first())
    }

    @Test
    fun pickMediaIsIgnoredWhileUploading() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.FilesPicked(listOf(draft(1))))
        backend.uploadGate = kotlinx.coroutines.CompletableDeferred()
        vm.onIntent(ArielIntent.SubmitUpload)
        runCurrent()
        assertTrue(vm.state.value.isUploading)

        vm.onIntent(ArielIntent.PickMedia)
        vm.onIntent(ArielIntent.PickFiles)
        runCurrent()
        assertNull(withTimeoutOrNull(1) { vm.effects.first() })

        vm.onIntent(ArielIntent.CancelUpload)
        advanceUntilIdle()
    }

    @Test
    fun titleAndMemoAreLimitedByTrimmedLength() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.TitleChanged("t".repeat(250)))
        vm.onIntent(ArielIntent.MemoChanged("m".repeat(4100)))
        assertEquals(200, vm.state.value.titleInput.length)
        assertEquals(4000, vm.state.value.memoInput.length)

        val padded = "  " + "t".repeat(200) + "  "
        vm.onIntent(ArielIntent.TitleChanged(padded))
        assertEquals(padded, vm.state.value.titleInput)

        vm.onIntent(ArielIntent.TitleChanged("t".repeat(199) + "😀"))
        assertEquals("t".repeat(199), vm.state.value.titleInput)
    }

    @Test
    fun successfulUploadSendsTrimmedFieldsAndClearsForm() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.FilesPicked(listOf(draft(1))))
        vm.onIntent(ArielIntent.TitleChanged("  여행 사진  "))
        vm.onIntent(ArielIntent.MemoChanged("   "))
        backend.uploadStorage = stats(used = 100, max = 1_000, bundles = 1)

        vm.onIntent(ArielIntent.SubmitUpload)
        runCurrent()

        assertEquals(1, backend.uploadCalls)
        assertEquals("여행 사진", backend.lastUploadTitle)
        assertNull(backend.lastUploadMemo)
        assertTrue(vm.state.value.uploadFiles.isEmpty())
        assertEquals("", vm.state.value.titleInput)
        assertEquals("", vm.state.value.memoInput)
        assertEquals(1, vm.state.value.bundleTotal)
        assertEquals("uploaded", vm.state.value.bundles.first().id)
        assertNull(vm.state.value.noticeMessage)
        assertEquals("업로드를 마쳤어요.", vm.state.value.dialogue.text)
        assertFalse(vm.state.value.isUploading)

        advanceUntilIdle()
        assertDialogue(vm, DialogueAction.UPLOAD_SUCCESS)
    }

    @Test
    fun uploadExposesProgressAndBlocksSecondSubmit() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.FilesPicked(listOf(draft(1))))
        val gate = CompletableDeferred<Unit>()
        backend.uploadGate = gate

        vm.onIntent(ArielIntent.SubmitUpload)
        runCurrent()

        assertTrue(vm.state.value.isUploading)
        assertEquals(TransferProgress("업로드 중간", 512, 1024), vm.state.value.uploadProgress)
        vm.onIntent(ArielIntent.SubmitUpload)
        runCurrent()
        assertEquals(1, backend.uploadCalls)

        gate.complete(Unit)
        advanceUntilIdle()
        assertFalse(vm.state.value.isUploading)
        assertNull(vm.state.value.uploadProgress)
    }

    @Test
    fun uploadReaching85PercentKeepsUploadSuccessAndEnteringUploadSpeaksStorageHigh() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.FilesPicked(listOf(draft(1))))
        backend.uploadStorage = stats(used = 850, max = 1_000, bundles = 1)

        vm.onIntent(ArielIntent.SubmitUpload)
        advanceUntilIdle()

        assertDialogue(vm, DialogueAction.UPLOAD_SUCCESS)

        vm.onIntent(ArielIntent.GoHome)
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.UPLOAD))
        assertDialogue(vm, DialogueAction.STORAGE_HIGH)
    }

    @Test
    fun uploadBlocksOversizeBeforeSendingAndRequiresFifoConfirmWhenExceedingAvailable() = vmTest {
        backend.storage = stats(used = 600, max = 1_000, bundles = 1)
        val vm = approvedVm()

        vm.onIntent(ArielIntent.FilesPicked(listOf(UploadFileDraft("content://huge", "huge.bin", "application/octet-stream", 1_200L))))
        vm.onIntent(ArielIntent.SubmitUpload)
        advanceUntilIdle()

        assertEquals(0, backend.uploadCalls)
        assertDialogue(vm, DialogueAction.UPLOAD_FAIL)
        assertTrue(vm.state.value.errorMessage.orEmpty().contains("413"))

        vm.onIntent(ArielIntent.ClearUploadFiles)
        assertTrue(vm.state.value.uploadFiles.isEmpty())

        vm.onIntent(ArielIntent.FilesPicked(listOf(UploadFileDraft("content://fifo", "fifo.bin", "application/octet-stream", 500L))))
        vm.onIntent(ArielIntent.SubmitUpload)
        assertTrue(vm.state.value.confirmingFifoUpload)
        assertEquals(0, backend.uploadCalls)

        backend.uploadEvicted = listOf("old-1")
        backend.uploadStorage = stats(used = 500, max = 1_000, bundles = 1)
        vm.onIntent(ArielIntent.ConfirmFifoUpload)
        runCurrent()

        assertEquals(1, backend.uploadCalls)
        assertFalse(vm.state.value.confirmingFifoUpload)
        assertNull(vm.state.value.noticeMessage)
        assertEquals("업로드를 마쳤어요. 오래된 묶음 1개를 정리했어요.", vm.state.value.dialogue.text)

        advanceUntilIdle()
        assertDialogue(vm, DialogueAction.UPLOAD_SUCCESS)
    }

    @Test
    fun cancelUploadAbortsInFlightUploadAndSpeaksReturnHome() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.FilesPicked(listOf(draft(1))))
        backend.uploadGate = CompletableDeferred()

        vm.onIntent(ArielIntent.SubmitUpload)
        runCurrent()
        assertTrue(vm.state.value.isUploading)

        vm.onIntent(ArielIntent.CancelUpload)
        runCurrent()

        assertFalse(vm.state.value.isUploading)
        assertNull(vm.state.value.uploadProgress)
        assertNull(vm.state.value.noticeMessage)
        assertEquals("업로드를 취소했어요.", vm.state.value.dialogue.text)

        advanceUntilIdle()
        assertDialogue(vm, DialogueAction.RETURN_HOME)
    }

    @Test
    fun cancelUploadFollowedImmediatelyByNewUploadPreservesNewUploadState() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.FilesPicked(listOf(draft(1))))
        backend.uploadGate = CompletableDeferred()

        vm.onIntent(ArielIntent.SubmitUpload)
        runCurrent()
        assertTrue(vm.state.value.isUploading)

        vm.onIntent(ArielIntent.CancelUpload)
        val secondGate = CompletableDeferred<Unit>()
        backend.uploadGate = secondGate
        vm.onIntent(ArielIntent.SubmitUpload)
        runCurrent()

        assertTrue(vm.state.value.isUploading)
        assertNotNull(vm.state.value.uploadProgress)

        vm.onIntent(ArielIntent.CancelUpload)
        advanceUntilIdle()
        assertFalse(vm.state.value.isUploading)
    }

    @Test
    fun tagsAreNormalizedAndAddedOnlyOnce() = vmTest {
        val vm = approvedVm()
        fun add(text: String) {
            vm.onIntent(ArielIntent.UploadTagInputChanged(text))
            vm.onIntent(ArielIntent.AddUploadTag)
        }
        add("  ##여름   휴가 ")
        // The same letters, split the way macOS writes them.
        add(java.text.Normalizer.normalize("휴가", java.text.Normalizer.Form.NFD))
        add("Work")
        add("#WORK")
        add("C#")
        add("  # ")

        assertEquals(listOf("여름", "휴가", "Work", "C#"), vm.state.value.uploadTags)
        assertEquals("", vm.state.value.uploadTagInput)
        assertNull(vm.state.value.uploadTagError)

        vm.onIntent(ArielIntent.RemoveUploadTag("Work"))
        assertEquals(listOf("여름", "휴가", "C#"), vm.state.value.uploadTags)
    }

    @Test
    fun commaAddsTheTagBeforeItAndKeepsTheRest() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.UploadTagInputChanged("여행"))
        assertTrue(vm.state.value.uploadTags.isEmpty())
        vm.onIntent(ArielIntent.UploadTagInputChanged("여행,"))
        assertEquals(listOf("여행"), vm.state.value.uploadTags)
        assertEquals("", vm.state.value.uploadTagInput)

        vm.onIntent(ArielIntent.UploadTagInputChanged("바다, , #산,사"))
        assertEquals(listOf("여행", "바다", "산"), vm.state.value.uploadTags)
        assertEquals("사", vm.state.value.uploadTagInput)
    }

    @Test
    fun spaceAddsTheTagBeforeItAtOnce() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.UploadTagInputChanged("여행 "))
        assertEquals(listOf("여행"), vm.state.value.uploadTags)
        assertEquals("", vm.state.value.uploadTagInput)

        vm.onIntent(ArielIntent.UploadTagInputChanged("바다 # 여행\u3000#산\t사"))
        assertEquals(listOf("여행", "바다", "산"), vm.state.value.uploadTags)
        assertEquals("사", vm.state.value.uploadTagInput)
        assertNull(vm.state.value.uploadTagError)
    }

    @Test
    fun correctingARefusedTagDoesNotSplitItAgain() = vmTest {
        val vm = editVm()
        val long = "a".repeat(53)
        fun checkCorrection(type: (String) -> Unit, input: () -> String, error: () -> String?, tags: () -> List<String>) {
            val before = tags()
            type("$long 산")
            assertEquals("$long 산", input())
            assertEquals("태그는 50자까지 입력할 수 있습니다", error())

            // The separator that is still in the field must not refuse the text after every key.
            for (length in 52 downTo 50) {
                val text = "a".repeat(length) + " 산"
                type(text)
                assertEquals(text, input())
                assertNull(error())
                assertEquals(before, tags())
            }
            // A new separator ends the tags as usual.
            type("a".repeat(50) + " 산 ")
            assertEquals(before + listOf("a".repeat(50), "산"), tags())
            assertEquals("", input())
        }
        checkCorrection(
            type = { vm.onIntent(ArielIntent.UploadTagInputChanged(it)) },
            input = { vm.state.value.uploadTagInput },
            error = { vm.state.value.uploadTagError },
            tags = { vm.state.value.uploadTags },
        )
        checkCorrection(
            type = { vm.onIntent(ArielIntent.EditTagInputChanged(it)) },
            input = { vm.state.value.bundleEdit.tagInput },
            error = { vm.state.value.bundleEdit.tagError },
            tags = { vm.state.value.bundleEdit.tags },
        )
    }

    @Test
    fun allTagsAreSuggestedForUploadAndEdit() = vmTest {
        backend.bundles = searchBundles()
        val vm = approvedVm()
        // The bookmark filter of the download screen does not matter here.
        vm.onIntent(ArielIntent.ToggleBookmarkFilter)
        assertTrue(vm.state.value.allTagSuggestions("", emptyList()).isEmpty())
        assertTrue(vm.state.value.allTagSuggestions(" # ", emptyList()).isEmpty())
        assertEquals(listOf(TagSuggestion("여행", 2)), vm.state.value.allTagSuggestions("#여", emptyList()))
        assertEquals(listOf(TagSuggestion("Photo", 1)), vm.state.value.allTagSuggestions("PHO", listOf("여행")))
        assertTrue(vm.state.value.allTagSuggestions("pho", listOf("photo")).isEmpty())
        val split = java.text.Normalizer.normalize("여행", java.text.Normalizer.Form.NFD)
        assertTrue(vm.state.value.allTagSuggestions("여", listOf(split)).isEmpty())

        vm.onIntent(ArielIntent.UploadTagInputChanged("여"))
        vm.onIntent(ArielIntent.PickUploadTagSuggestion("여행"))
        assertEquals(listOf("여행"), vm.state.value.uploadTags)
        assertEquals("", vm.state.value.uploadTagInput)

        vm.onIntent(ArielIntent.OpenBundleEdit(vm.state.value.bundles.first { it.id == "gamma" }))
        vm.onIntent(ArielIntent.EditTagInputChanged("여"))
        vm.onIntent(ArielIntent.PickEditTagSuggestion("여행"))
        assertEquals(listOf("업무", "C#", "여행"), vm.state.value.bundleEdit.tags)
        assertEquals("", vm.state.value.bundleEdit.tagInput)
    }

    @Test
    fun uploadQuietlyLoadsTheTagsItSuggests() = vmTest {
        val vm = approvedVm()
        assertTrue(vm.state.value.bundles.isEmpty())
        backend.bundles = searchBundles()
        val before = backend.listCalls
        vm.onIntent(ArielIntent.OnSharedFilesReceived(listOf(draft(1))))
        advanceUntilIdle()
        assertEquals(before + 1, backend.listCalls)
        assertEquals(listOf(TagSuggestion("여행", 2)), vm.state.value.allTagSuggestions("여", emptyList()))

        // Nothing is loaded again while the bundles are there.
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.UPLOAD))
        advanceUntilIdle()
        assertEquals(before + 1, backend.listCalls)
    }

    @Test
    fun failedQuietLoadOnTheUploadScreenIsNotReported() = vmTest {
        val vm = approvedVm()
        backend.listError = IOException("offline")
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.UPLOAD))
        advanceUntilIdle()
        assertNull(vm.state.value.errorMessage)
        assertFalse(vm.state.value.isLoadingData)
        backend.listError = null
        backend.bundles = searchBundles()
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.UPLOAD))
        advanceUntilIdle()
        assertEquals(3, vm.state.value.bundles.size)
    }

    @Test
    fun tagLimitsKeepTheRefusedTextWithItsReason() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.UploadTagInputChanged("a".repeat(51)))
        vm.onIntent(ArielIntent.AddUploadTag)
        assertTrue(vm.state.value.uploadTags.isEmpty())
        assertEquals("a".repeat(51), vm.state.value.uploadTagInput)
        assertEquals("태그는 50자까지 입력할 수 있습니다", vm.state.value.uploadTagError)

        vm.onIntent(ArielIntent.UploadTagInputChanged("a".repeat(50)))
        assertNull(vm.state.value.uploadTagError)
        vm.onIntent(ArielIntent.AddUploadTag)
        assertEquals(1, vm.state.value.uploadTags.size)

        vm.onIntent(ArielIntent.UploadTagInputChanged((1..19).joinToString("") { "t$it," }))
        assertEquals(20, vm.state.value.uploadTags.size)
        vm.onIntent(ArielIntent.UploadTagInputChanged("하나더"))
        vm.onIntent(ArielIntent.AddUploadTag)
        assertEquals(20, vm.state.value.uploadTags.size)
        assertEquals("하나더", vm.state.value.uploadTagInput)
        assertEquals("태그는 20개까지 추가할 수 있습니다", vm.state.value.uploadTagError)
    }

    @Test
    fun uploadSendsTagsAndClearsThem() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.FilesPicked(listOf(draft(1))))
        vm.onIntent(ArielIntent.UploadTagInputChanged("여행,바다,"))
        val gate = CompletableDeferred<Unit>()
        backend.uploadGate = gate
        vm.onIntent(ArielIntent.SubmitUpload)
        runCurrent()
        assertEquals(listOf("여행", "바다"), backend.lastUploadTags)

        // The tags of a running upload are fixed.
        vm.onIntent(ArielIntent.RemoveUploadTag("여행"))
        vm.onIntent(ArielIntent.UploadTagInputChanged("산,"))
        assertEquals(listOf("여행", "바다"), vm.state.value.uploadTags)

        gate.complete(Unit)
        advanceUntilIdle()
        assertTrue(vm.state.value.uploadTags.isEmpty())
        assertEquals("", vm.state.value.uploadTagInput)
    }

    @Test
    fun uploadTakesTheTagsStillInTheField() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.FilesPicked(listOf(draft(1))))
        vm.onIntent(ArielIntent.UploadTagInputChanged("여행,"))
        vm.onIntent(ArielIntent.UploadTagInputChanged(" #여름   바다 "))
        val gate = CompletableDeferred<Unit>()
        backend.uploadGate = gate
        vm.onIntent(ArielIntent.SubmitUpload)
        runCurrent()

        assertEquals(1, backend.uploadCalls)
        assertEquals(listOf("여행", "여름", "바다"), backend.lastUploadTags)
        assertEquals(listOf("여행", "여름", "바다"), vm.state.value.uploadTags)
        assertEquals("", vm.state.value.uploadTagInput)

        gate.complete(Unit)
        advanceUntilIdle()
        assertTrue(vm.state.value.uploadTags.isEmpty())
    }

    @Test
    fun fifoUploadTakesTheTagsStillInTheField() = vmTest {
        backend.storage = stats(used = 600, max = 1_000, bundles = 1)
        val vm = approvedVm()
        vm.onIntent(ArielIntent.FilesPicked(listOf(UploadFileDraft("content://f", "f.bin", "application/octet-stream", 500L))))
        vm.onIntent(ArielIntent.UploadTagInputChanged("여행"))
        vm.onIntent(ArielIntent.SubmitUpload)
        assertTrue(vm.state.value.confirmingFifoUpload)
        assertEquals(listOf("여행"), vm.state.value.uploadTags)

        // Typed while the confirmation is shown.
        vm.onIntent(ArielIntent.UploadTagInputChanged("바다"))
        vm.onIntent(ArielIntent.ConfirmFifoUpload)
        advanceUntilIdle()
        assertEquals(1, backend.uploadCalls)
        assertEquals(listOf("여행", "바다"), backend.lastUploadTags)
    }

    @Test
    fun refusedTagInTheFieldStopsTheUpload() = vmTest {
        backend.storage = stats(used = 600, max = 1_000, bundles = 1)
        val vm = approvedVm()
        vm.onIntent(ArielIntent.FilesPicked(listOf(UploadFileDraft("content://f", "f.bin", "application/octet-stream", 500L))))
        vm.onIntent(ArielIntent.UploadTagInputChanged("a".repeat(51)))
        vm.onIntent(ArielIntent.SubmitUpload)
        advanceUntilIdle()
        assertFalse(vm.state.value.confirmingFifoUpload)
        assertFalse(vm.state.value.isUploading)
        assertEquals("a".repeat(51), vm.state.value.uploadTagInput)
        assertEquals("태그는 50자까지 입력할 수 있습니다", vm.state.value.uploadTagError)

        vm.onIntent(ArielIntent.UploadTagInputChanged((1..20).joinToString("") { "t$it," }))
        vm.onIntent(ArielIntent.SubmitUpload)
        assertTrue(vm.state.value.confirmingFifoUpload)
        vm.onIntent(ArielIntent.UploadTagInputChanged("하나더"))
        vm.onIntent(ArielIntent.ConfirmFifoUpload)
        advanceUntilIdle()
        assertFalse(vm.state.value.confirmingFifoUpload)
        assertEquals("하나더", vm.state.value.uploadTagInput)
        assertEquals("태그는 20개까지 추가할 수 있습니다", vm.state.value.uploadTagError)
        assertEquals(0, backend.uploadCalls)
    }

    @Test
    fun failedUploadKeepsTags() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.FilesPicked(listOf(draft(1))))
        vm.onIntent(ArielIntent.UploadTagInputChanged("여행,"))
        backend.uploadError = ArielApiException(413, "BOOKMARK_STORAGE_FULL", "full")
        vm.onIntent(ArielIntent.SubmitUpload)
        advanceUntilIdle()

        assertEquals(listOf("여행"), vm.state.value.uploadTags)
        assertEquals("북마크된 묶음으로 저장 공간이 가득 차 업로드할 수 없습니다", vm.state.value.errorMessage)
        assertDialogue(vm, DialogueAction.UPLOAD_FAIL)
    }

    @Test
    fun bookmarksThatFillTheStorageBlockUploadWithoutFifoConfirmation() = vmTest {
        backend.storage = stats(used = 1_000, max = 1_000, bundles = 1).copy(bookmarkedBytes = 1_000)
        val vm = approvedVm()
        vm.onIntent(ArielIntent.FilesPicked(listOf(draft(1))))

        assertTrue(vm.state.value.isBookmarkStorageFull)
        assertFalse(vm.state.value.isBlockedByBookmarkCapacity)
        vm.onIntent(ArielIntent.SubmitUpload)
        vm.onIntent(ArielIntent.ConfirmFifoUpload)
        advanceUntilIdle()

        assertFalse(vm.state.value.confirmingFifoUpload)
        assertEquals(0, backend.uploadCalls)
    }

    @Test
    fun uploadThatDoesNotFitBesideBookmarksIsBlockedWithoutFifoConfirmation() = vmTest {
        backend.storage = stats(used = 900, max = 1_000, bundles = 2).copy(bookmarkedBytes = 600)
        val vm = approvedVm()
        fun pick(size: Long) {
            vm.onIntent(ArielIntent.ClearUploadFiles)
            vm.onIntent(ArielIntent.FilesPicked(listOf(UploadFileDraft("content://f", "f.bin", "application/octet-stream", size))))
        }

        pick(401)
        assertFalse(vm.state.value.isBookmarkStorageFull)
        assertTrue(vm.state.value.isBlockedByBookmarkCapacity)
        vm.onIntent(ArielIntent.SubmitUpload)
        vm.onIntent(ArielIntent.ConfirmFifoUpload)
        advanceUntilIdle()
        assertFalse(vm.state.value.confirmingFifoUpload)
        assertEquals(0, backend.uploadCalls)

        // A bundle larger than the whole storage is refused for its own size.
        pick(1_001)
        assertFalse(vm.state.value.isBlockedByBookmarkCapacity)

        // Exactly the space beside the bookmarks is reachable by automatic deletion.
        pick(400)
        assertFalse(vm.state.value.isBlockedByBookmarkCapacity)
        vm.onIntent(ArielIntent.SubmitUpload)
        assertTrue(vm.state.value.confirmingFifoUpload)
    }

    @Test
    fun uploadRemovesEvictedBundles() = vmTest {
        backend.bundles = listOf(bundle("old"), bundle("keep"))
        val vm = approvedVm()
        vm.onIntent(ArielIntent.FilesPicked(listOf(draft(1))))
        backend.uploadEvicted = listOf("old")
        backend.uploadStorage = stats(used = 100, max = 1_000, bundles = 2)

        vm.onIntent(ArielIntent.SubmitUpload)
        advanceUntilIdle()

        assertEquals(listOf("uploaded", "keep"), vm.state.value.bundles.map { it.id })
    }

    @Test
    fun uploadTooLargeShowsSpecificMessageAndKeepsFiles() = vmTest {
        assertUploadFailure(ArielApiException(413, "PAYLOAD_TOO_LARGE", "large"), "용량 제한을 초과했습니다 (413)")
    }

    @Test
    fun uploadUnauthorizedShowsSpecificMessage() = vmTest {
        assertUploadFailure(ArielApiException(401, "AUTHENTICATION_FAILED", "auth"), "기기 인증에 실패했습니다 (401)")
    }

    @Test
    fun uploadForbiddenShowsSpecificMessage() = vmTest {
        assertUploadFailure(ArielApiException(403, "FORBIDDEN", "no"), "접근 권한이 없습니다 (403)")
    }

    @Test
    fun uploadRateLimitedShowsSpecificMessage() = vmTest {
        assertUploadFailure(
            ArielApiException(429, "RATE_LIMITED", "slow"),
            "요청이 너무 많습니다. 잠시 후 다시 시도하세요 (429)",
        )
    }

    @Test
    fun uploadNetworkFailureShowsSpecificMessage() = vmTest {
        assertUploadFailure(IOException("reset"), "네트워크 오류가 발생했습니다")
    }

    private fun TestScope.assertUploadFailure(error: Exception, message: String) {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.FilesPicked(listOf(draft(1))))
        backend.uploadError = error

        vm.onIntent(ArielIntent.SubmitUpload)
        advanceUntilIdle()

        assertDialogue(vm, DialogueAction.UPLOAD_FAIL)
        assertEquals(message, vm.state.value.errorMessage)
        assertEquals(listOf(draft(1)), vm.state.value.uploadFiles)
        assertFalse(vm.state.value.isUploading)
    }

    @Test
    fun uploadRevokedMovesToConnection() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.FilesPicked(listOf(draft(1))))
        backend.uploadError = ArielApiException(403, "DEVICE_REVOKED", "revoked")

        vm.onIntent(ArielIntent.SubmitUpload)
        advanceUntilIdle()

        assertEquals(ScreenRoute.CONNECTION, vm.state.value.route)
        assertEquals(DeviceStatus.REVOKED, vm.state.value.deviceStatus)
        assertNull(vm.state.value.errorMessage)
    }

    @Test
    fun uploadTimestampExpiredShowsClockSkewMessage() = vmTest {
        assertUploadFailure(
            ArielApiException(401, "TIMESTAMP_EXPIRED", "expired"),
            "기기 시간이 서버와 60초 이상 차이 나 인증이 만료됐습니다 (401)",
        )
    }

    @Test
    fun refreshDownloadsReloadsBundlesWhenApproved() = vmTest {
        backend.bundles = listOf(bundle("b1"))
        val vm = approvedVm()
        assertEquals(1, backend.listCalls)

        backend.bundles = listOf(bundle("b1"), bundle("b2"))
        vm.onIntent(ArielIntent.RefreshDownloads)
        advanceUntilIdle()

        assertEquals(2, backend.listCalls)
        assertEquals(listOf("b1", "b2"), vm.state.value.bundles.map { it.id })
    }

    // Download

    @Test
    fun downloadSingleFile() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.DownloadOne(file("f1", "photo.png")))
        assertDialogue(vm, DialogueAction.DL_ONE)
        runCurrent()

        assertEquals(listOf("f1"), backend.downloadedFileIds)
        assertNull(vm.state.value.noticeMessage)
        assertEquals("photo.png 다운로드를 마쳤어요.", vm.state.value.dialogue.text)
        assertNull(vm.state.value.activeDownload)

        advanceUntilIdle()
        assertDialogue(vm, DialogueAction.DL_ONE)
    }

    @Test
    fun downloadAllReportsPartialFailureNames() = vmTest {
        val vm = approvedVm()
        backend.saveAllReport = SaveAllReport(
            totalCount = 3,
            savedCount = 1,
            savedNames = listOf("a.png"),
            failedFiles = listOf("b.jpg" to "io", "c.pdf" to "io"),
        )

        vm.onIntent(ArielIntent.DownloadAll(bundle("b1")))
        assertDialogue(vm, DialogueAction.DL_ALL)
        advanceUntilIdle()

        assertEquals("3개 중 1개 다운로드\n실패: b.jpg (io), c.pdf (io)", vm.state.value.errorMessage)
        assertNull(vm.state.value.noticeMessage)
        assertNull(vm.state.value.activeDownload)
    }

    @Test
    fun downloadAllSuccess() = vmTest {
        val vm = approvedVm()
        backend.saveAllReport = SaveAllReport(2, 2, listOf("a", "b"), emptyList())

        vm.onIntent(ArielIntent.DownloadAll(bundle("b1")))
        runCurrent()

        assertNull(vm.state.value.noticeMessage)
        assertNull(vm.state.value.errorMessage)
        assertEquals("2개의 파일을 다운로드했어요.", vm.state.value.dialogue.text)

        advanceUntilIdle()
        assertDialogue(vm, DialogueAction.DL_ALL)
    }

    @Test
    fun zipWithUnknownLengthKeepsIndeterminateProgress() = vmTest {
        val vm = approvedVm()
        val gate = CompletableDeferred<Unit>()
        backend.archiveGate = gate

        vm.onIntent(ArielIntent.DownloadZip(bundle("b1")))
        assertDialogue(vm, DialogueAction.DL_ZIP)
        assertEquals(-1L, vm.state.value.activeDownload?.progress?.totalBytes)
        runCurrent()

        val active = vm.state.value.activeDownload
        assertNotNull(active)
        assertEquals("b1", active!!.bundleId)
        assertEquals(4096L, active.progress.bytesTransferred)
        assertEquals(-1L, active.progress.totalBytes)

        vm.onIntent(ArielIntent.DownloadOne(file("f2", "other.png")))
        runCurrent()
        assertTrue(backend.downloadedFileIds.isEmpty())

        gate.complete(Unit)
        runCurrent()
        assertNull(vm.state.value.activeDownload)
        assertNull(vm.state.value.noticeMessage)
        assertEquals("b1.zip 다운로드를 마쳤어요.", vm.state.value.dialogue.text)

        advanceUntilIdle()
        assertDialogue(vm, DialogueAction.DL_ZIP)
    }

    @Test
    fun downloadFailureShowsMessage() = vmTest {
        val vm = approvedVm()
        backend.downloadError = IOException("reset")

        vm.onIntent(ArielIntent.DownloadOne(file("f1", "photo.png")))
        advanceUntilIdle()

        assertEquals("네트워크 또는 저장 공간 오류가 발생했습니다", vm.state.value.errorMessage)
        assertNull(vm.state.value.activeDownload)
    }

    @Test
    fun legacyPermissionGrantResumesPendingDownload() = vmTest {
        val vm = approvedVm(needsPermission = { true })

        vm.onIntent(ArielIntent.DownloadOne(file("f1", "photo.png")))
        assertEquals(ArielEffect.RequestLegacyStoragePermission, vm.effects.first())
        advanceUntilIdle()
        assertTrue(backend.downloadedFileIds.isEmpty())

        vm.onIntent(ArielIntent.LegacyStoragePermissionResult(granted = true))
        advanceUntilIdle()
        assertEquals(listOf("f1"), backend.downloadedFileIds)
    }

    @Test
    fun legacyPermissionDenialFallsBackToSafCreateDocumentAndResumes() = vmTest {
        prefs.registrations[URL] = registration(DeviceStatus.APPROVED)
        backend.meStatus = DeviceStatus.APPROVED
        val safCalled = mutableListOf<String>()
        val vm = createVm(
            needsPermission = { true },
            safDocumentFactory = { uri ->
                safCalled += uri
                destination
            },
        )
        advanceUntilIdle()

        vm.onIntent(ArielIntent.DownloadOne(file("f1", "photo:1.png")))
        assertEquals(ArielEffect.RequestLegacyStoragePermission, vm.effects.first())
        vm.onIntent(ArielIntent.LegacyStoragePermissionResult(granted = false))
        assertEquals(ArielEffect.LaunchSafCreateDocument("photo_1.png"), vm.effects.first())

        vm.onIntent(ArielIntent.SafCreateDocumentResult("content://saf/doc/1"))
        runCurrent()

        assertEquals(listOf("content://saf/doc/1"), safCalled)
        assertEquals(listOf("f1"), backend.downloadedFileIds)
        assertNull(vm.state.value.noticeMessage)
        assertEquals("photo:1.png 다운로드를 마쳤어요.", vm.state.value.dialogue.text)

        advanceUntilIdle()
        assertDialogue(vm, DialogueAction.DL_ONE)
    }

    @Test
    fun legacyPermissionDenialFallsBackToSafOpenTreeForDownloadAll() = vmTest {
        prefs.registrations[URL] = registration(DeviceStatus.APPROVED)
        backend.meStatus = DeviceStatus.APPROVED
        backend.saveAllReport = SaveAllReport(1, 1, listOf("a.png"), emptyList())
        val safTrees = mutableListOf<String>()
        val vm = createVm(
            needsPermission = { true },
            safTreeFactory = { uri ->
                safTrees += uri
                destination
            },
        )
        advanceUntilIdle()

        vm.onIntent(ArielIntent.DownloadAll(bundle("b1")))
        assertEquals(ArielEffect.RequestLegacyStoragePermission, vm.effects.first())
        vm.onIntent(ArielIntent.LegacyStoragePermissionResult(granted = false))
        assertEquals(ArielEffect.LaunchSafOpenDocumentTree, vm.effects.first())

        vm.onIntent(ArielIntent.SafOpenTreeResult("content://saf/tree/1"))
        runCurrent()
        assertEquals(listOf("content://saf/tree/1"), safTrees)
        assertNull(vm.state.value.noticeMessage)
        assertEquals("1개의 파일을 다운로드했어요.", vm.state.value.dialogue.text)

        advanceUntilIdle()
        assertDialogue(vm, DialogueAction.DL_ALL)
    }

    @Test
    fun safDocumentCleanupRunsWhenDownloadFailsBeforeStreamOpens() = vmTest {
        prefs.registrations[URL] = registration(DeviceStatus.APPROVED)
        backend.meStatus = DeviceStatus.APPROVED
        backend.downloadError = IOException("network error before stream")
        var cleanedUp = false
        val recordingDest = object : DownloadDestination {
            override suspend fun saveStream(
                suggestedFileName: String,
                mimeType: String,
                contentLength: Long,
                source: InputStream,
                onProgress: (Long) -> Unit,
            ): SavedFileResult = destination.saveStream(suggestedFileName, mimeType, contentLength, source, onProgress)

            override fun cleanupOnFailure() {
                cleanedUp = true
            }
        }
        val vm = createVm(
            needsPermission = { true },
            safDocumentFactory = { recordingDest },
        )
        advanceUntilIdle()

        vm.onIntent(ArielIntent.DownloadOne(file("f1", "photo.png")))
        vm.onIntent(ArielIntent.LegacyStoragePermissionResult(granted = false))
        vm.onIntent(ArielIntent.SafCreateDocumentResult("content://saf/doc/99"))
        advanceUntilIdle()

        assertTrue(cleanedUp)
        assertEquals("네트워크 또는 저장 공간 오류가 발생했습니다", vm.state.value.errorMessage)
    }

    @Test
    fun noPermissionEffectWhenPermissionIsNotNeeded() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.DownloadOne(file("f1", "photo.png")))
        advanceUntilIdle()
        assertNull(withTimeoutOrNull(1) { vm.effects.first() })
    }

    // Search and bookmarks

    private fun searchBundles() = listOf(
        bundle("alpha").copy(
            title = "Alpha 여행",
            memo = "바다 사진",
            tags = listOf("여행", "Photo"),
            files = listOf(file("f1", "Report.PDF")),
            bookmarked = true,
        ),
        bundle("beta").copy(title = "Beta", tags = listOf("여행"), files = listOf(file("f2", "photo-1.png"))),
        bundle("gamma").copy(title = null, tags = listOf("업무", "C#"), bookmarked = true),
    )

    private fun ArielViewModel.visibleIds() = state.value.visibleBundles().map { it.id }

    private fun ArielViewModel.search(query: String, category: BundleSearchCategory) {
        onIntent(ArielIntent.ResetSearch)
        onIntent(ArielIntent.SearchCategoryChanged(category))
        onIntent(
            if (category == BundleSearchCategory.TAG) {
                ArielIntent.SearchSlotChanged(0, query)
            } else {
                ArielIntent.SearchQueryChanged(query)
            },
        )
    }

    /** The pills with the text around them, the way the editor shows them. The cursor is `|`. */
    private fun ArielViewModel.searchLine(): String = with(state.value) {
        assertEquals(searchTags.size + 1, searchSlots.size)
        searchSlots.mapIndexed { index, text ->
            val shown = if (index == searchActiveSlot) text.replaceRange(searchCaretOffset, searchCaretOffset, "|") else text
            if (index == 0) shown else "[${searchTags[index - 1]}]$shown"
        }.joinToString("")
    }

    @Test
    fun searchMatchesOnlyTheChosenCategory() = vmTest {
        backend.bundles = searchBundles()
        val vm = approvedVm()
        assertEquals(listOf("alpha", "beta", "gamma"), vm.visibleIds())

        val expected = listOf(
            Triple("  ALPHA ", BundleSearchCategory.TITLE, listOf("alpha")),
            Triple("바다", BundleSearchCategory.TITLE, emptyList()),
            Triple("report.pdf", BundleSearchCategory.FILE, listOf("alpha")),
            Triple("photo", BundleSearchCategory.FILE, listOf("beta")),
            Triple("photo", BundleSearchCategory.TAG, listOf("alpha")),
            Triple("#여행", BundleSearchCategory.TAG, listOf("alpha", "beta")),
            Triple("#", BundleSearchCategory.TAG, listOf("gamma")),
            Triple("바다", BundleSearchCategory.ALL, listOf("alpha")),
            Triple("photo", BundleSearchCategory.ALL, listOf("alpha", "beta")),
            Triple("업무", BundleSearchCategory.ALL, listOf("gamma")),
            Triple("없는 말", BundleSearchCategory.ALL, emptyList()),
            Triple("   ", BundleSearchCategory.TAG, listOf("alpha", "beta", "gamma")),
        )
        expected.forEach { (query, category, ids) ->
            vm.search(query, category)
            assertEquals("$category '$query'", ids, vm.visibleIds())
        }

        vm.onIntent(ArielIntent.ResetSearch)
        assertEquals("", vm.state.value.searchQuery)
        assertEquals(BundleSearchCategory.ALL, vm.state.value.searchCategory)
        assertEquals(3, vm.visibleIds().size)
    }

    @Test
    fun bookmarkFilterNarrowsSearchAndTagSuggestions() = vmTest {
        backend.bundles = searchBundles()
        val vm = approvedVm()
        vm.search("", BundleSearchCategory.TAG)
        assertEquals(
            listOf(TagSuggestion("여행", 2), TagSuggestion("C#", 1), TagSuggestion("Photo", 1), TagSuggestion("업무", 1)),
            vm.state.value.tagSuggestions(),
        )

        vm.onIntent(ArielIntent.ToggleBookmarkFilter)
        assertEquals(listOf("alpha", "gamma"), vm.visibleIds())
        vm.onIntent(ArielIntent.SearchSlotChanged(0, "#여"))
        assertEquals(listOf("alpha"), vm.visibleIds())
        assertEquals(listOf(TagSuggestion("여행", 1)), vm.state.value.tagSuggestions())

        vm.onIntent(ArielIntent.ClearBookmarkFilter)
        assertEquals(listOf("alpha", "beta"), vm.visibleIds())
    }

    @Test
    fun loneHashSuggestsEveryTagButStillSearchesForIt() = vmTest {
        backend.bundles = searchBundles()
        val vm = approvedVm()
        listOf("#", " ## ").forEach { typed ->
            vm.search(typed, BundleSearchCategory.TAG)
            assertEquals("'$typed'", listOf("여행", "C#", "Photo", "업무"), vm.state.value.tagSuggestions().map { it.tag })
        }
        vm.search("#", BundleSearchCategory.TAG)
        assertEquals(listOf("gamma"), vm.visibleIds())

        vm.onIntent(ArielIntent.ToggleBookmarkFilter)
        assertEquals(listOf("C#", "Photo", "업무", "여행"), vm.state.value.tagSuggestions().map { it.tag })
    }

    @Test
    fun tagSuggestionsCountSpellingsThatDifferOnlyInCaseTogether() = vmTest {
        backend.bundles = listOf(
            bundle("b1").copy(tags = listOf("travel", "Zoo")),
            bundle("b2").copy(tags = listOf("Travel", "apple")),
        )
        val vm = approvedVm()
        vm.search("", BundleSearchCategory.TAG)
        assertEquals(
            listOf(TagSuggestion("Travel", 2), TagSuggestion("apple", 1), TagSuggestion("Zoo", 1)),
            vm.state.value.tagSuggestions(),
        )
    }

    @Test
    fun searchMenusOpenOneAtATime() = vmTest {
        val vm = approvedVm()
        // Suggestions belong to the tag category only.
        vm.onIntent(ArielIntent.SetSearchSuggestOpen(true))
        assertFalse(vm.state.value.searchSuggestOpen)

        vm.onIntent(ArielIntent.SetSearchDropdownOpen(true))
        vm.onIntent(ArielIntent.SearchCategoryChanged(BundleSearchCategory.TAG))
        assertFalse(vm.state.value.searchDropdownOpen)
        assertTrue(vm.state.value.searchSuggestOpen)
        vm.onIntent(ArielIntent.SearchSlotChanged(0, "여"))
        assertTrue(vm.state.value.searchSuggestOpen)
        vm.onIntent(ArielIntent.SetSearchDropdownOpen(true))
        assertFalse(vm.state.value.searchSuggestOpen)
        vm.onIntent(ArielIntent.SetSearchSuggestOpen(true))
        assertFalse(vm.state.value.searchDropdownOpen)

        vm.onIntent(ArielIntent.PickTagSuggestion("여행"))
        assertEquals(listOf("여행"), vm.state.value.searchTags)
        assertEquals(listOf("", ""), vm.state.value.searchSlots)
        assertEquals(1, vm.state.value.searchActiveSlot)
        assertFalse(vm.state.value.searchSuggestOpen)
        vm.onIntent(ArielIntent.ClearSearchQuery)
        assertTrue(vm.state.value.searchTags.isEmpty())
        assertEquals(listOf(""), vm.state.value.searchSlots)
        assertEquals(0, vm.state.value.searchActiveSlot)
        assertEquals(BundleSearchCategory.TAG, vm.state.value.searchCategory)
    }

    @Test
    fun everyTagTokenHasToMatch() = vmTest {
        backend.bundles = searchBundles()
        val vm = approvedVm()
        vm.search("여행 ", BundleSearchCategory.TAG)
        assertEquals("[여행]|", vm.searchLine())
        assertEquals(listOf("alpha", "beta"), vm.visibleIds())
        vm.onIntent(ArielIntent.SearchSlotChanged(1, "#PHO"))
        assertEquals(listOf("alpha"), vm.visibleIds())
        // Text in a slot without the cursor counts too, and a lone `#` beside other tokens does not.
        vm.onIntent(ArielIntent.SearchSlotChanged(0, "업"))
        assertTrue(vm.visibleIds().isEmpty())
        vm.onIntent(ArielIntent.SearchSlotChanged(0, "#"))
        assertEquals(listOf("alpha"), vm.visibleIds())

        // Every other category keeps looking for the text as a whole.
        vm.search("여행 photo", BundleSearchCategory.ALL)
        assertTrue(vm.visibleIds().isEmpty())
        vm.search("바다 사진", BundleSearchCategory.ALL)
        assertEquals(listOf("alpha"), vm.visibleIds())
    }

    @Test
    fun pillsAreInsertedAndRemovedWhereTheCursorIs() = vmTest {
        val vm = approvedVm()
        vm.search("a b c ", BundleSearchCategory.TAG)
        assertEquals("[a][b][c]|", vm.searchLine())

        // In the middle, with the text behind the cursor left to type on.
        vm.onIntent(ArielIntent.MoveSearchCaret(1, 0))
        vm.onIntent(ArielIntent.SearchSlotChanged(1, "xyz"))
        vm.onIntent(ArielIntent.SearchSlotChanged(1, "x yz", caret = 2))
        assertEquals("[a][x]|yz[b][c]", vm.searchLine())
        assertTrue(vm.state.value.searchSuggestOpen)

        // A repeated tag and a lone `#` only empty the slot.
        vm.onIntent(ArielIntent.SearchSlotChanged(2, "#A # "))
        assertEquals("[a][x]|[b][c]", vm.searchLine())
        assertFalse(vm.state.value.searchSuggestOpen)

        vm.onIntent(ArielIntent.SearchSlotChanged(2, "right"))
        vm.onIntent(ArielIntent.SearchSlotChanged(1, "left"))
        val tick = vm.state.value.searchFocusTick
        vm.onIntent(ArielIntent.RemoveSearchTag("x", focus = false))
        assertEquals("[a]left|right[b][c]", vm.searchLine())
        assertEquals("The keyboard must stay closed", tick, vm.state.value.searchFocusTick)
        vm.onIntent(ArielIntent.RemoveSearchTag("x", focus = true))
        assertEquals("The pill is gone already", tick, vm.state.value.searchFocusTick)
        vm.onIntent(ArielIntent.RemoveSearchTag("a", focus = true))
        assertEquals("|leftright[b][c]", vm.searchLine())
        assertEquals(tick + 1, vm.state.value.searchFocusTick)

        vm.onIntent(ArielIntent.CommitSearchSlot)
        assertEquals("[leftright]|[b][c]", vm.searchLine())
    }

    @Test
    fun compositionIsNotSplitBeforeItEnds() = vmTest {
        val vm = approvedVm()
        vm.search("", BundleSearchCategory.TAG)
        vm.onIntent(ArielIntent.SearchSlotChanged(0, "여행 ", composing = true))
        assertTrue(vm.state.value.searchTags.isEmpty())
        assertEquals(listOf("여행 "), vm.state.value.searchSlots)
        vm.onIntent(ArielIntent.SearchSlotChanged(0, "여행 "))
        assertEquals("[여행]|", vm.searchLine())
    }

    @Test
    fun changingTheCategoryConvertsPillsAndText() = vmTest {
        val vm = approvedVm()
        vm.search("#여행 바다, 여행", BundleSearchCategory.ALL)
        vm.onIntent(ArielIntent.SearchCategoryChanged(BundleSearchCategory.TAG))
        assertEquals("[여행][바다]|", vm.searchLine())
        assertEquals("", vm.state.value.searchQuery)

        vm.onIntent(ArielIntent.SearchSlotChanged(2, "산"))
        vm.onIntent(ArielIntent.SearchSlotChanged(0, "들"))
        vm.onIntent(ArielIntent.SearchCategoryChanged(BundleSearchCategory.TITLE))
        assertEquals("들 여행 바다 산", vm.state.value.searchQuery)
        assertTrue(vm.state.value.searchTags.isEmpty())
        assertEquals(listOf(""), vm.state.value.searchSlots)
        assertFalse(vm.state.value.searchSuggestOpen)

        // A single word stays text, so that its suggestions show up.
        vm.onIntent(ArielIntent.SearchQueryChanged("여"))
        vm.onIntent(ArielIntent.SearchCategoryChanged(BundleSearchCategory.TAG))
        assertEquals("여|", vm.searchLine())
        assertTrue(vm.state.value.searchSuggestOpen)
    }

    @Test
    fun pickedTagReplacesTheActiveSlotAndIsNotSuggestedAgain() = vmTest {
        backend.bundles = searchBundles()
        val vm = approvedVm()
        vm.search("업무 ", BundleSearchCategory.TAG)
        vm.onIntent(ArielIntent.SearchSlotChanged(1, "pho"))
        assertEquals(listOf(TagSuggestion("Photo", 1)), vm.state.value.tagSuggestions())
        // The suggestions follow the cursor to another slot.
        vm.onIntent(ArielIntent.SearchSlotFocused(0))
        assertEquals(listOf("여행", "C#", "Photo"), vm.state.value.tagSuggestions().map { it.tag })
        vm.onIntent(ArielIntent.PickTagSuggestion("여행"))
        assertEquals(listOf("여행", "업무"), vm.state.value.searchTags)
        assertEquals(listOf("", "", "pho"), vm.state.value.searchSlots)
        assertEquals(listOf("C#", "Photo"), vm.state.value.tagSuggestions().map { it.tag })
    }

    @Test
    fun tappedCardTagsAddUp() = vmTest {
        backend.bundles = searchBundles()
        val vm = approvedVm()
        vm.search("Alpha", BundleSearchCategory.TITLE)
        val tick = vm.state.value.searchFocusTick
        vm.onIntent(ArielIntent.ClickBundleTag("여행"))
        assertEquals(BundleSearchCategory.TAG, vm.state.value.searchCategory)
        assertEquals("", vm.state.value.searchQuery)
        assertEquals("[여행]|", vm.searchLine())
        assertEquals(listOf("alpha", "beta"), vm.visibleIds())

        // Text that is part of the tag has done its work, any other text stays.
        vm.onIntent(ArielIntent.SearchSlotChanged(1, "#pho"))
        vm.onIntent(ArielIntent.SearchSlotChanged(0, "행"))
        vm.onIntent(ArielIntent.ClickBundleTag("Photo"))
        assertEquals(listOf("여행", "Photo"), vm.state.value.searchTags)
        assertEquals(listOf("행", "", ""), vm.state.value.searchSlots)
        assertEquals(0, vm.state.value.searchActiveSlot)
        assertFalse(vm.state.value.searchSuggestOpen)
        vm.onIntent(ArielIntent.ClickBundleTag("photo"))
        assertEquals(listOf("여행", "Photo"), vm.state.value.searchTags)
        assertEquals("A tapped tag must not open the keyboard", tick, vm.state.value.searchFocusTick)
        assertEquals(listOf("alpha"), vm.visibleIds())

        vm.onIntent(ArielIntent.EnterDeleteMode)
        vm.onIntent(ArielIntent.ClickBundleTag("업무"))
        assertEquals(listOf("여행", "Photo"), vm.state.value.searchTags)
    }

    @Test
    fun togglingBookmarkUpdatesBundleStorageAndSpeaksBriefly() = vmTest {
        backend.bundles = listOf(bundle("b1"), bundle("b2"))
        val vm = approvedVm()
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DOWNLOAD))
        advanceUntilIdle()
        val gate = CompletableDeferred<Unit>()
        backend.bookmarkGate = gate

        vm.onIntent(ArielIntent.ToggleBundleBookmark("b2"))
        vm.onIntent(ArielIntent.ToggleBundleBookmark("b2"))
        runCurrent()
        assertEquals(setOf("b2"), vm.state.value.bookmarkingBundleIds)
        gate.complete(Unit)
        runCurrent()

        assertEquals(listOf("b2" to true), backend.bookmarkRequests)
        assertEquals(listOf(false, true), vm.state.value.bundles.map { it.bookmarked })
        assertEquals(10L, vm.state.value.storage?.bookmarkedBytes)
        assertTrue(vm.state.value.bookmarkingBundleIds.isEmpty())
        assertEquals("자동 정리에서 제외해 뒀어요.", vm.state.value.dialogue.text)
        advanceUntilIdle()
        assertDialogue(vm, DialogueAction.ENTER_DOWNLOAD)

        vm.onIntent(ArielIntent.ToggleBundleBookmark("b2"))
        runCurrent()
        assertEquals("b2" to false, backend.bookmarkRequests.last())
        assertEquals("북마크를 해제했어요.", vm.state.value.dialogue.text)
        assertTrue(vm.state.value.bundles.none { it.bookmarked })
    }

    @Test
    fun failedBookmarkKeepsTheOldState() = vmTest {
        backend.bundles = listOf(bundle("b1"))
        val vm = approvedVm()
        backend.bookmarkError = IOException("offline")
        vm.onIntent(ArielIntent.ToggleBundleBookmark("b1"))
        advanceUntilIdle()

        assertFalse(vm.state.value.bundles.single().bookmarked)
        assertTrue(vm.state.value.bookmarkingBundleIds.isEmpty())
        assertEquals("네트워크 오류가 발생했습니다", vm.state.value.errorMessage)
    }

    // Delete mode

    @Test
    fun enteringDeleteModeReplacesATemporaryLineAndKeepsFilters() = vmTest {
        backend.bundles = searchBundles()
        val vm = approvedVm()
        vm.onIntent(ArielIntent.ToggleBookmarkFilter)
        vm.search("여행", BundleSearchCategory.TAG)
        vm.onIntent(ArielIntent.ToggleBundleBookmark("alpha"))
        runCurrent()
        assertEquals("북마크를 해제했어요.", vm.state.value.dialogue.text)

        vm.onIntent(ArielIntent.EnterDeleteMode)
        assertDialogue(vm, DialogueAction.ENTER_DELETE_MODE)
        // The timer of the temporary line must not bring the older line back.
        advanceUntilIdle()
        assertDialogue(vm, DialogueAction.ENTER_DELETE_MODE)
        assertTrue(vm.state.value.isDeleteMode)
        assertTrue(vm.state.value.bookmarkOnly)
        assertEquals(listOf("여행"), vm.state.value.searchSlots)
        assertTrue(vm.state.value.selectedBundleIds.isEmpty())
        assertFalse(vm.state.value.searchSuggestOpen)

        vm.onIntent(ArielIntent.ToggleBundleSelection("gamma"))
        vm.onIntent(ArielIntent.ExitDeleteMode)
        assertDialogue(vm, DialogueAction.CANCEL_DELETE)
        assertFalse(vm.state.value.isDeleteMode)
        assertTrue(vm.state.value.selectedBundleIds.isEmpty())
        assertTrue(backend.deleteRequests.isEmpty())
    }

    @Test
    fun selectionSurvivesSearchAndSelectAllTouchesOnlyVisibleBundles() = vmTest {
        backend.bundles = searchBundles()
        val vm = approvedVm()
        vm.onIntent(ArielIntent.ToggleBundleSelection("gamma"))
        assertTrue("Selecting needs the delete mode", vm.state.value.selectedBundleIds.isEmpty())

        vm.onIntent(ArielIntent.EnterDeleteMode)
        vm.onIntent(ArielIntent.ToggleBundleSelection("gamma"))
        vm.search("여행", BundleSearchCategory.TAG)
        assertEquals(setOf("gamma"), vm.state.value.selectedBundleIds)
        assertFalse(vm.state.value.allVisibleSelected())

        vm.onIntent(ArielIntent.ToggleSelectAllVisible)
        assertEquals(setOf("alpha", "beta", "gamma"), vm.state.value.selectedBundleIds)
        assertTrue(vm.state.value.allVisibleSelected())
        assertEquals(2, vm.state.value.selectedBookmarkedCount())

        vm.onIntent(ArielIntent.ToggleSelectAllVisible)
        assertEquals(setOf("gamma"), vm.state.value.selectedBundleIds)

        vm.onIntent(ArielIntent.SearchSlotChanged(0, "없는 태그"))
        assertFalse(vm.state.value.allVisibleSelected())
        vm.onIntent(ArielIntent.ToggleSelectAllVisible)
        assertEquals(setOf("gamma"), vm.state.value.selectedBundleIds)
    }

    @Test
    fun batchDeleteRemovesSelectedBundlesAndLeavesDeleteMode() = vmTest {
        backend.bundles = listOf(bundle("b1"), bundle("b2"), bundle("b3"))
        val vm = approvedVm()

        vm.onIntent(ArielIntent.EnterDeleteMode)
        vm.onIntent(ArielIntent.ConfirmBatchDelete)
        advanceUntilIdle()
        assertTrue("Nothing is selected yet", backend.deleteRequests.isEmpty())

        vm.onIntent(ArielIntent.ToggleBundleSelection("b1"))
        vm.onIntent(ArielIntent.ToggleBundleSelection("b3"))
        val gate = CompletableDeferred<Unit>()
        backend.deleteGate = gate
        vm.onIntent(ArielIntent.ConfirmBatchDelete)
        vm.onIntent(ArielIntent.ConfirmBatchDelete)
        runCurrent()
        assertTrue(vm.state.value.isDeleting)
        vm.onIntent(ArielIntent.ToggleBundleSelection("b2"))
        gate.complete(Unit)
        advanceUntilIdle()

        assertEquals(listOf(listOf("b1", "b3")), backend.deleteRequests)
        assertEquals(listOf("b2"), vm.state.value.bundles.map { it.id })
        assertEquals(1, vm.state.value.bundleTotal)
        assertEquals(50L, vm.state.value.storage?.usedBytes)
        assertFalse(vm.state.value.isDeleting)
        assertFalse(vm.state.value.isDeleteMode)
        assertTrue(vm.state.value.selectedBundleIds.isEmpty())
        assertDialogue(vm, DialogueAction.DONE_DELETE)
    }

    @Test
    fun batchDeleteSplitsSelectionsAboveTheServerLimit() = vmTest {
        backend.bundles = (1..450).map { bundle("b$it") }
        val vm = approvedVm()
        vm.onIntent(ArielIntent.EnterDeleteMode)
        vm.onIntent(ArielIntent.ToggleSelectAllVisible)
        vm.onIntent(ArielIntent.ConfirmBatchDelete)
        advanceUntilIdle()

        assertEquals(listOf(200, 200, 50), backend.deleteRequests.map { it.size })
        assertTrue(vm.state.value.bundles.isEmpty())
        assertFalse(vm.state.value.isDeleteMode)
    }

    @Test
    fun failedBatchDeleteKeepsBundlesAndSelection() = vmTest {
        backend.bundles = listOf(bundle("b1"), bundle("b2"))
        val vm = approvedVm()
        backend.deleteError = IOException("offline")
        vm.onIntent(ArielIntent.EnterDeleteMode)
        vm.onIntent(ArielIntent.ToggleBundleSelection("b1"))
        vm.onIntent(ArielIntent.ConfirmBatchDelete)
        advanceUntilIdle()

        assertEquals(listOf("b1", "b2"), vm.state.value.bundles.map { it.id })
        assertEquals("네트워크 오류가 발생했습니다", vm.state.value.errorMessage)
        assertFalse(vm.state.value.isDeleting)
        assertTrue(vm.state.value.isDeleteMode)
        assertEquals(setOf("b1"), vm.state.value.selectedBundleIds)
    }

    @Test
    fun bundleBeingDownloadedIsNotDeleted() = vmTest {
        backend.bundles = listOf(bundle("b1"))
        val vm = approvedVm()
        val gate = CompletableDeferred<Unit>()
        backend.archiveGate = gate
        vm.onIntent(ArielIntent.DownloadZip(vm.state.value.bundles.single()))
        runCurrent()

        vm.onIntent(ArielIntent.EnterDeleteMode)
        vm.onIntent(ArielIntent.ToggleBundleSelection("b1"))
        assertFalse(vm.state.value.canConfirmBatchDelete)
        vm.onIntent(ArielIntent.ConfirmBatchDelete)
        runCurrent()
        assertTrue(backend.deleteRequests.isEmpty())

        gate.complete(Unit)
        advanceUntilIdle()
        assertTrue(vm.state.value.canConfirmBatchDelete)
    }

    @Test
    fun goingHomeLeavesDeleteModeAndForgetsTheSearch() = vmTest {
        backend.bundles = searchBundles()
        val vm = approvedVm()
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DOWNLOAD))
        advanceUntilIdle()
        vm.onIntent(ArielIntent.ToggleBookmarkFilter)
        vm.search("여행 바", BundleSearchCategory.TAG)
        vm.onIntent(ArielIntent.EnterDeleteMode)
        vm.onIntent(ArielIntent.ToggleBundleSelection("alpha"))
        vm.onIntent(ArielIntent.SetSearchDropdownOpen(true))

        vm.onIntent(ArielIntent.GoHome)
        advanceUntilIdle()
        assertFalse(vm.state.value.isDeleteMode)
        assertTrue(vm.state.value.selectedBundleIds.isEmpty())
        assertFalse(vm.state.value.searchDropdownOpen)
        assertEquals("", vm.state.value.searchQuery)
        assertTrue(vm.state.value.searchTags.isEmpty())
        assertEquals(listOf(""), vm.state.value.searchSlots)
        assertEquals(0, vm.state.value.searchActiveSlot)
        assertEquals(BundleSearchCategory.ALL, vm.state.value.searchCategory)
        assertFalse(vm.state.value.bookmarkOnly)
        assertDialogue(vm, DialogueAction.RETURN_HOME)
    }

    // Lobby dialogue

    @Test
    fun storageHighLineOnLobbyStartAt85Percent() = vmTest {
        backend.storage = stats(used = 850, max = 1_000, bundles = 0)
        val vm = approvedVm()
        assertDialogue(vm, DialogueAction.STORAGE_HIGH)
    }

    @Test
    fun autoRotateLobbyDialogueRotatesOnlyOnActiveLobbyWithoutStatusNotice() = vmTest {
        val vm = approvedVm()
        val initial = vm.state.value.dialogue
        vm.onIntent(ArielIntent.AutoRotateLobbyDialogue)
        assertTrue(vm.state.value.dialogue != initial)

        // While a 4-second temporary status dialogue is active on lobby, auto-rotation is paused.
        vm.onIntent(ArielIntent.DownloadOne(file("f1", "photo.png")))
        runCurrent()
        assertEquals("photo.png 다운로드를 마쳤어요.", vm.state.value.dialogue.text)
        vm.onIntent(ArielIntent.AutoRotateLobbyDialogue)
        assertEquals("photo.png 다운로드를 마쳤어요.", vm.state.value.dialogue.text)
        advanceUntilIdle()

        val onLobby = vm.state.value.dialogue
        vm.onIntent(ArielIntent.HostStopped)
        vm.onIntent(ArielIntent.AutoRotateLobbyDialogue)
        assertEquals(onLobby, vm.state.value.dialogue)

        vm.onIntent(ArielIntent.HostStarted)
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DOWNLOAD))
        val onDownload = vm.state.value.dialogue
        vm.onIntent(ArielIntent.AutoRotateLobbyDialogue)
        assertEquals(onDownload, vm.state.value.dialogue)
    }

    @Test
    fun newActionOrTapCancelsPendingStatusDialogueRevert() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.FilesPicked(listOf(draft(1))))
        backend.uploadStorage = stats(used = 100, max = 1_000, bundles = 1)
        vm.onIntent(ArielIntent.SubmitUpload)
        runCurrent()
        assertEquals("업로드를 마쳤어요.", vm.state.value.dialogue.text)

        // Opening another screen within 4s must cancel the pending UPLOAD_SUCCESS revert.
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DOWNLOAD))
        assertDialogue(vm, DialogueAction.ENTER_DOWNLOAD)
        advanceUntilIdle()
        assertDialogue(vm, DialogueAction.ENTER_DOWNLOAD)

        // Tapping character during a download status dialogue must also cancel revert.
        vm.onIntent(ArielIntent.DownloadOne(file("f1", "photo.png")))
        runCurrent()
        assertEquals("photo.png 다운로드를 마쳤어요.", vm.state.value.dialogue.text)
        vm.onIntent(ArielIntent.TapCharacter)
        val tapped = vm.state.value.dialogue
        advanceUntilIdle()
        assertEquals(tapped, vm.state.value.dialogue)
    }

    @Test
    fun noStorageHighLineBelow85Percent() = vmTest {
        backend.storage = stats(used = 849, max = 1_000, bundles = 0)
        val vm = approvedVm()
        assertTrue(vm.state.value.dialogue.text.startsWith("tap:"))
    }

    @Test
    fun tapUsesNextTapLine() = vmTest {
        val vm = approvedVm()
        val before = dialogue.taps
        vm.onIntent(ArielIntent.TapCharacter)
        assertEquals(before + 1, dialogue.taps)
        assertEquals("tap:${before + 1}", vm.state.value.dialogue.text)
    }

    @Test
    fun returnHomeFromEveryInnerScreen() = vmTest {
        val vm = approvedVm()
        listOf(ScreenRoute.UPLOAD, ScreenRoute.DOWNLOAD, ScreenRoute.CONNECTION).forEach { route ->
            vm.onIntent(ArielIntent.Navigate(route))
            advanceUntilIdle()
            assertEquals(route, vm.state.value.route)

            vm.onIntent(ArielIntent.GoHome)
            assertEquals(ScreenRoute.LOBBY, vm.state.value.route)
            assertDialogue(vm, DialogueAction.RETURN_HOME)
            advanceUntilIdle()
            assertDialogue(vm, DialogueAction.RETURN_HOME)
        }
    }

    @Test
    fun enteringScreensSpeaksEntryLines() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.UPLOAD))
        assertDialogue(vm, DialogueAction.ENTER_UPLOAD)
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DOWNLOAD))
        assertDialogue(vm, DialogueAction.ENTER_DOWNLOAD)
    }

    @Test
    fun buildConfigDefaultServerUrlFlagMatchesValue() {
        assertEquals(BuildConfig.DEFAULT_SERVER_URL.isNotBlank(), BuildConfig.HAS_DEFAULT_SERVER_URL)
    }

    @Test
    fun buildWithDefaultServerUrlUsesConfiguredDefaultOnFirstLaunch() = vmTest {
        prefs.setServerUrl("")
        val configuredUrl = "https://drop.example.com:10000"

        val vm = createVm(defaultServerUrl = configuredUrl)

        assertEquals(ScreenRoute.CONNECTION, vm.state.value.route)
        assertEquals(configuredUrl, vm.state.value.serverUrl)
        assertEquals(configuredUrl, vm.state.value.serverUrlInput)
        assertTrue(vm.state.value.hasDefaultServerUrl)
        assertEquals(DeviceStatus.UNREGISTERED, vm.state.value.deviceStatus)
    }

    @Test
    fun buildWithoutDefaultServerUrlPromptsServerInputAndSavesOnRegister() = vmTest {
        prefs.setServerUrl("")

        val vm = createVm(defaultServerUrl = "")

        assertEquals(ScreenRoute.CONNECTION, vm.state.value.route)
        assertEquals("", vm.state.value.serverUrl)
        assertEquals("", vm.state.value.serverUrlInput)
        assertFalse(vm.state.value.hasDefaultServerUrl)
        assertEquals(DeviceStatus.UNREGISTERED, vm.state.value.deviceStatus)

        vm.onIntent(ArielIntent.RegisterDevice)
        assertEquals("https:// 주소를 입력하세요", vm.state.value.errorMessage)
        assertEquals(0, backend.registerCalls)

        val enteredUrl = "https://selfhosted.example.com:10000"
        vm.onIntent(ArielIntent.ServerUrlChanged("$enteredUrl/"))
        vm.onIntent(ArielIntent.RegisterDevice)
        runCurrent()

        assertEquals(1, backend.registerCalls)
        assertEquals(enteredUrl, backend.lastRegisterUrl)
        assertEquals(enteredUrl, vm.state.value.serverUrl)
        assertEquals(enteredUrl, vm.state.value.serverUrlInput)
        assertEquals(enteredUrl, prefs.getServerUrl())
        assertEquals(DeviceStatus.PENDING, vm.state.value.deviceStatus)
        assertNull(vm.state.value.errorMessage)
    }

    @Test
    fun buildWithoutDefaultServerUrlAllowsChangingServerAfterApproval() = vmTest {
        val firstUrl = "https://first.example.com:10000"
        val secondUrl = "https://second.example.com:10000"
        prefs.setServerUrl(firstUrl)
        prefs.registrations[firstUrl] = registration(DeviceStatus.APPROVED)
        backend.meStatus = DeviceStatus.APPROVED

        val vm = createVm(defaultServerUrl = "")
        advanceUntilIdle()

        assertEquals(ScreenRoute.LOBBY, vm.state.value.route)
        assertFalse(vm.state.value.hasDefaultServerUrl)
        assertEquals(firstUrl, vm.state.value.serverUrl)

        vm.onIntent(ArielIntent.Navigate(ScreenRoute.CONNECTION))
        vm.onIntent(ArielIntent.ServerUrlChanged(secondUrl))
        vm.onIntent(ArielIntent.SaveServerUrl)
        runCurrent()
        assertEquals(secondUrl, vm.state.value.serverUrl)
        assertEquals(DeviceStatus.UNREGISTERED, vm.state.value.deviceStatus)
        assertNull(vm.state.value.errorMessage)

        vm.onIntent(ArielIntent.RegisterDevice)
        runCurrent()
        assertEquals(secondUrl, prefs.getServerUrl())
        assertEquals(DeviceStatus.PENDING, vm.state.value.deviceStatus)
        assertEquals(DeviceStatus.APPROVED, prefs.getDeviceRegistration(firstUrl)?.status)
    }

    @Test
    fun savingServerAddressOfKnownServerRefreshesItsStatus() = vmTest {
        val otherUrl = "https://other.drop.test"
        prefs.registrations[otherUrl] = registration(DeviceStatus.PENDING)
        val vm = approvedVm()
        backend.meStatus = DeviceStatus.PENDING
        val callsBefore = backend.meCalls

        vm.onIntent(ArielIntent.ServerUrlChanged("$otherUrl/"))
        vm.onIntent(ArielIntent.SaveServerUrl)
        runCurrent()

        assertEquals(otherUrl, vm.state.value.serverUrl)
        assertEquals(otherUrl, prefs.getServerUrl())
        assertEquals(DeviceStatus.PENDING, vm.state.value.deviceStatus)
        assertEquals(callsBefore + 1, backend.meCalls)
        assertNull(vm.state.value.errorMessage)
    }

    @Test
    fun unsavedServerAddressDoesNotAffectRenameOrRefresh() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.ServerUrlChanged("https://typing.drop.test"))

        vm.onIntent(ArielIntent.DeviceNameChanged("새 이름"))
        vm.onIntent(ArielIntent.RenameDevice)
        runCurrent()
        assertEquals("새 이름", vm.state.value.registeredDeviceName)

        vm.onIntent(ArielIntent.RefreshConnection)
        runCurrent()
        assertEquals(URL, vm.state.value.serverUrl)
        assertEquals(DeviceStatus.APPROVED, vm.state.value.deviceStatus)
    }

    @Test
    fun refreshOnUnregisteredDeviceKeepsTheSavedServerAddress() = vmTest {
        val vm = createVm()
        vm.onIntent(ArielIntent.ServerUrlChanged("https://typing.drop.test"))

        vm.onIntent(ArielIntent.RefreshConnection)
        runCurrent()

        assertEquals(URL, vm.state.value.serverUrl)
        assertEquals("https://typing.drop.test", vm.state.value.serverUrlInput)
        assertEquals("등록된 기기가 없습니다", vm.state.value.errorMessage)
    }

    @Test
    fun approvedDeviceCanRenameWithoutReApproval() = vmTest {
        val vm = approvedVm()
        assertEquals("Pixel Test", vm.state.value.registeredDeviceName)

        vm.onIntent(ArielIntent.DeviceNameChanged("  내 폰 S25  "))
        vm.onIntent(ArielIntent.RenameDevice)
        runCurrent()

        assertEquals(1, backend.renameCalls)
        assertEquals("내 폰 S25", backend.lastRenameName)
        assertEquals(DeviceStatus.APPROVED, vm.state.value.deviceStatus)
        assertEquals("내 폰 S25", vm.state.value.registeredDeviceName)
        assertEquals("내 폰 S25", vm.state.value.deviceNameInput)
        assertEquals("내 폰 S25", prefs.getDeviceName())
        assertEquals("내 폰 S25", prefs.getDeviceRegistration(URL)?.deviceName)
        assertEquals("기기 이름을 변경했어요.", vm.state.value.dialogue.text)
        assertFalse(vm.state.value.isRenamingDevice)
    }

    @Test
    fun renameDeviceRejectsUnchangedBlankOrUnapprovedState() = vmTest {
        val vm = approvedVm()

        // Same name as registered -> ignored without API call
        vm.onIntent(ArielIntent.DeviceNameChanged("Pixel Test"))
        vm.onIntent(ArielIntent.RenameDevice)
        advanceUntilIdle()
        assertEquals(0, backend.renameCalls)

        // Blank name -> error without API call
        vm.onIntent(ArielIntent.DeviceNameChanged("   "))
        vm.onIntent(ArielIntent.RenameDevice)
        advanceUntilIdle()
        assertEquals(0, backend.renameCalls)
        assertEquals("기기 이름은 1자 이상 100자 이하입니다", vm.state.value.errorMessage)
    }

    @Test
    fun portFallbackMigratesFrom8443To10000AndPreservesRegistration() = vmTest {
        val oldUrl = "https://drop.test:8443"
        val newUrl = "https://drop.test:10000"
        prefs.setServerUrl(oldUrl)
        prefs.registrations[oldUrl] = registration(DeviceStatus.APPROVED)
        backend.meStatus = DeviceStatus.APPROVED
        backend.meErrorByUrl[oldUrl] = ArielApiException(404, "NOT_FOUND", "Not Found")
        backend.probeResults[newUrl] = true
        backend.bundles = listOf(bundle("migrated-bundle"))

        val vm = createVm()
        advanceUntilIdle()

        assertEquals(newUrl, vm.state.value.serverUrl)
        assertEquals(newUrl, vm.state.value.serverUrlInput)
        assertEquals(newUrl, prefs.getServerUrl())
        assertEquals(DeviceStatus.APPROVED, vm.state.value.deviceStatus)
        assertEquals("device-1", prefs.getDeviceRegistration(newUrl)?.deviceId)
        assertEquals(listOf("migrated-bundle"), vm.state.value.bundles.map { it.id })
        assertTrue(backend.probedUrls.contains(newUrl))
    }

    @Test
    fun portFallbackDoesNotRunOnAuthOrRevokedErrors() = vmTest {
        prefs.registrations[URL] = registration(DeviceStatus.APPROVED)
        backend.meError = ArielApiException(403, "DEVICE_REVOKED", "revoked")
        backend.probeResults["https://drop.test:10000"] = true

        val vm = createVm()
        advanceUntilIdle()

        assertEquals(DeviceStatus.REVOKED, vm.state.value.deviceStatus)
        assertTrue(backend.probedUrls.isEmpty())
        assertEquals(URL, vm.state.value.serverUrl)
    }

    @Test
    fun candidateFallbackUrlsExcludesCurrentPortAndSkipsHttp() {
        assertEquals(
            listOf("https://drop.test:10000", "https://drop.test"),
            ArielViewModel.candidateFallbackUrls("https://drop.test:8443"),
        )
        assertEquals(
            listOf("https://drop.test:8443", "https://drop.test"),
            ArielViewModel.candidateFallbackUrls("https://drop.test:10000"),
        )
        assertEquals(
            listOf("https://drop.test:10000", "https://drop.test:8443"),
            ArielViewModel.candidateFallbackUrls("https://drop.test"),
        )
        assertEquals(
            emptyList<String>(),
            ArielViewModel.candidateFallbackUrls("http://127.0.0.1:8781"),
        )
    }

    @Test
    fun downloadsSwitchPortAndRetryOnceBeforeCleanup() = vmTest {
        val oldUrl = "https://drop.test:8443"
        val newUrl = "https://drop.test:10000"
        val sampleFile = file("f-1", "photo.png")
        val sampleBundle = bundle("b-1").copy(files = listOf(sampleFile))

        // DownloadRequest.One
        prefs.setServerUrl(oldUrl)
        prefs.registrations[oldUrl] = registration(DeviceStatus.APPROVED)
        backend.meStatus = DeviceStatus.APPROVED
        backend.bundles = listOf(sampleBundle)
        val vmOne = createVm()
        advanceUntilIdle()
        backend.downloadErrorByUrl[oldUrl] = IOException("connection refused")
        backend.probeResults[newUrl] = true
        vmOne.onIntent(ArielIntent.DownloadOne(sampleFile))
        advanceUntilIdle()
        assertEquals(newUrl, vmOne.state.value.serverUrl)
        assertEquals(listOf("f-1"), backend.downloadedFileIds)
        assertNull(vmOne.state.value.errorMessage)
        assertEquals(0, destination.cleanups)

        // DownloadRequest.Zip
        store.clear()
        backend.downloadedFileIds.clear()
        backend.probedUrls.clear()
        prefs.setServerUrl(oldUrl)
        prefs.registrations[oldUrl] = registration(DeviceStatus.APPROVED)
        val vmZip = createVm()
        advanceUntilIdle()
        backend.archiveErrorByUrl[oldUrl] = ArielApiException(404, "NOT_FOUND", "Not Found")
        vmZip.onIntent(ArielIntent.DownloadZip(sampleBundle))
        advanceUntilIdle()
        assertEquals(newUrl, vmZip.state.value.serverUrl)
        assertNull(vmZip.state.value.errorMessage)
        assertEquals(0, destination.cleanups)

        // DownloadRequest.All
        store.clear()
        backend.probedUrls.clear()
        prefs.setServerUrl(oldUrl)
        prefs.registrations[oldUrl] = registration(DeviceStatus.APPROVED)
        val vmAll = createVm()
        advanceUntilIdle()
        backend.downloadAllErrorByUrl[oldUrl] = IOException("connection refused")
        backend.saveAllReport = SaveAllReport(1, 1, listOf("photo.png"), emptyList())
        vmAll.onIntent(ArielIntent.DownloadAll(sampleBundle))
        advanceUntilIdle()
        assertEquals(newUrl, vmAll.state.value.serverUrl)
        assertNull(vmAll.state.value.errorMessage)
        assertEquals(0, destination.cleanups)
    }

    @Test
    fun portFallbackTriggersOnHttp405FromNonArielService() = vmTest {
        val wrongPortUrl = "https://drop.test"
        val externalPortUrl = "https://drop.test:10000"
        prefs.setServerUrl(wrongPortUrl)
        backend.registerStatus = DeviceStatus.PENDING
        backend.registerErrorByUrl[wrongPortUrl] = ArielApiException(405, "HTTP_405", "Method Not Allowed")
        backend.probeResults[externalPortUrl] = true

        val vm = createVm()
        vm.onIntent(ArielIntent.RegisterDevice)
        runCurrent()

        assertEquals(externalPortUrl, vm.state.value.serverUrl)
        assertEquals(DeviceStatus.PENDING, vm.state.value.deviceStatus)
        assertTrue(backend.probedUrls.contains(externalPortUrl))
    }

    @Test
    fun portFallbackDoesNotRunOnLocalFileNotFoundException() = vmTest {
        val vm = approvedVm()
        backend.probeResults["https://drop.test:10000"] = true
        backend.uploadError = java.io.FileNotFoundException("missing local file")

        vm.onIntent(ArielIntent.FilesPicked(listOf(draft(1))))
        vm.onIntent(ArielIntent.SubmitUpload)
        advanceUntilIdle()

        assertTrue(backend.probedUrls.isEmpty())
        assertEquals("선택한 파일을 읽을 수 없습니다", vm.state.value.errorMessage)
    }

    @Test
    fun registrationFallbackIntoExistingApprovedPortRunsOnApprovedPostProcessing() = vmTest {
        val deadPortUrl = "https://drop.test:8443"
        val approvedPortUrl = "https://drop.test:10000"
        prefs.setServerUrl(approvedPortUrl)
        prefs.registrations[approvedPortUrl] = registration(DeviceStatus.APPROVED)
        backend.meStatus = DeviceStatus.APPROVED
        backend.registerStatus = DeviceStatus.APPROVED
        backend.registerErrorByUrl[deadPortUrl] = IOException("connection refused")
        backend.probeResults[approvedPortUrl] = true
        backend.bundles = listOf(bundle("loaded-after-approve"))

        val vm = createVm()
        advanceUntilIdle()
        backend.storageCalls = 0
        backend.listCalls = 0

        vm.onIntent(ArielIntent.ServerUrlChanged(deadPortUrl))
        vm.onIntent(ArielIntent.SaveServerUrl)
        vm.onIntent(ArielIntent.RegisterDevice)
        advanceUntilIdle()

        assertEquals(approvedPortUrl, vm.state.value.serverUrl)
        assertEquals(DeviceStatus.APPROVED, vm.state.value.deviceStatus)
        assertDialogue(vm, DialogueAction.ANDROID_APPROVED)
        assertEquals(1, backend.storageCalls)
        assertEquals(1, backend.listCalls)
        assertEquals(listOf("loaded-after-approve"), vm.state.value.bundles.map { it.id })
    }

    // Bundle edit

    private fun editable(bookmarked: Boolean = false) = bundle("b1").copy(
        title = "여행",
        memo = "바다",
        tags = listOf("사진"),
        totalSize = 300L,
        fileCount = 2,
        bookmarked = bookmarked,
        files = listOf(
            file("f2", "두 번째.png").copy(size = 200L, sortOrder = 1),
            file("f1", "첫 번째.png").copy(size = 100L, sortOrder = 0),
        ),
    )

    private fun newFile(name: String, size: Long) =
        UploadFileDraft("content://new/$name", name, "application/octet-stream", size)

    /** Opens the edit screen of the bundle `b1`, listed between two others. */
    private fun TestScope.editVm(
        storage: StorageStatsDto = stats(used = 500, max = 1_000, bundles = 3),
        bookmarked: Boolean = false,
    ): ArielViewModel {
        backend.storage = storage
        backend.bundles = listOf(bundle("newest"), editable(bookmarked), bundle("oldest"))
        val vm = approvedVm()
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DOWNLOAD))
        advanceUntilIdle()
        vm.onIntent(ArielIntent.OpenBundleEdit(vm.state.value.bundles.first { it.id == "b1" }))
        return vm
    }

    @Test
    fun openingAnEditCopiesTheBundleAndLeavesTheUploadAlone() = vmTest {
        backend.bundles = listOf(editable())
        val vm = approvedVm()
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.UPLOAD))
        vm.onIntent(ArielIntent.TitleChanged("업로드 제목"))
        vm.onIntent(ArielIntent.FilesPicked(listOf(draft(1))))
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DOWNLOAD))
        advanceUntilIdle()

        vm.onIntent(ArielIntent.OpenBundleEdit(editable()))
        val edit = vm.state.value.bundleEdit
        assertEquals(ScreenRoute.BUNDLE_EDIT, vm.state.value.route)
        assertEquals("고칠 내용 정리되면 저장 눌러요. 바로 반영해 둘게요.", vm.state.value.dialogue.text)
        assertEquals("b1", edit.bundleId)
        assertEquals(300L, edit.originalTotalBytes)
        assertEquals(listOf("f1", "f2"), edit.existingFiles.map { it.id })
        assertEquals("여행", edit.titleInput)
        assertEquals("바다", edit.memoInput)
        assertEquals(listOf("사진"), edit.tags)

        vm.onIntent(ArielIntent.EditTitleChanged("바꾼 제목"))
        vm.onIntent(ArielIntent.FilesPicked(listOf(draft(2), draft(2))))
        assertEquals(listOf(draft(2)), vm.state.value.bundleEdit.newFiles)
        assertEquals(listOf(draft(1)), vm.state.value.uploadFiles)
        assertEquals("업로드 제목", vm.state.value.titleInput)
    }

    @Test
    fun editFilesAreMarkedRestoredAddedAndCleared() = vmTest {
        val vm = editVm()
        fun edit() = vm.state.value.bundleEdit

        vm.onIntent(ArielIntent.ToggleExistingFileDelete("f1"))
        vm.onIntent(ArielIntent.ToggleExistingFileDelete("unknown"))
        assertEquals(setOf("f1"), edit().markedForDeleteIds)
        assertEquals(1, edit().activeFileCount)
        assertEquals(1, edit().removedCount)
        assertEquals(200L, edit().finalKnownBytes)
        vm.onIntent(ArielIntent.ToggleExistingFileDelete("f1"))
        assertEquals(0, edit().removedCount)

        vm.onIntent(ArielIntent.FilesPicked(listOf(newFile("a", 50L), newFile("b", -1L))))
        assertEquals(4, edit().activeFileCount)
        assertEquals(350L, edit().finalKnownBytes)
        vm.onIntent(ArielIntent.RemoveNewEditFile("content://new/b"))
        assertEquals(listOf("content://new/a"), edit().newFiles.map { it.uriString })

        vm.onIntent(ArielIntent.ClearEditFiles)
        assertTrue(edit().newFiles.isEmpty())
        assertEquals(0, edit().activeFileCount)
        assertEquals(2, edit().removedCount)
        assertFalse(vm.state.value.canSaveBundleEdit)
        vm.onIntent(ArielIntent.RequestSaveBundleEdit)
        advanceUntilIdle()
        assertTrue(backend.updateRequests.isEmpty())

        vm.onIntent(ArielIntent.RestoreAllEditFiles)
        assertEquals(2, edit().activeFileCount)
        assertTrue(vm.state.value.canSaveBundleEdit)
    }

    @Test
    fun savingAnEditSendsEveryFieldAndReplacesTheBundleInPlace() = vmTest {
        val vm = editVm()
        backend.updateStorage = stats(used = 420, max = 1_000, bundles = 3)
        vm.onIntent(ArielIntent.EditTitleChanged("  새 제목 "))
        vm.onIntent(ArielIntent.EditMemoChanged("   "))
        vm.onIntent(ArielIntent.RemoveEditTag("사진"))
        // Left in the field without adding it.
        vm.onIntent(ArielIntent.EditTagInputChanged(" #여름   바다 "))
        vm.onIntent(ArielIntent.ToggleExistingFileDelete("f1"))
        vm.onIntent(ArielIntent.FilesPicked(listOf(newFile("a", 20L))))
        vm.onIntent(ArielIntent.RequestSaveBundleEdit)
        runCurrent()

        assertEquals(
            listOf(UpdateRequest("b1", "새 제목", "", listOf("여름", "바다"), listOf("f2"), listOf("content://new/a"))),
            backend.updateRequests,
        )
        val state = vm.state.value
        assertEquals(ScreenRoute.DOWNLOAD, state.route)
        assertEquals(BundleEditUiState(), state.bundleEdit)
        assertEquals(listOf("newest", "b1", "oldest"), state.bundles.map { it.id })
        assertEquals("새 제목", state.bundles[1].title)
        assertEquals(420L, state.storage?.usedBytes)
        assertEquals("수정한 내용 반영해 뒀어요. 확인해 봐요.", state.dialogue.text)

        advanceUntilIdle()
        assertDialogue(vm, DialogueAction.ENTER_DOWNLOAD)
    }

    @Test
    fun refusedEditTagStopsTheSave() = vmTest {
        val vm = editVm()
        vm.onIntent(ArielIntent.EditTagInputChanged("사진,바다,산"))
        assertEquals(listOf("사진", "바다"), vm.state.value.bundleEdit.tags)
        assertEquals("산", vm.state.value.bundleEdit.tagInput)
        vm.onIntent(ArielIntent.CommitEditTagInput)
        assertEquals(listOf("사진", "바다", "산"), vm.state.value.bundleEdit.tags)

        vm.onIntent(ArielIntent.EditTagInputChanged("a".repeat(51)))
        vm.onIntent(ArielIntent.RequestSaveBundleEdit)
        advanceUntilIdle()
        assertEquals("태그는 50자까지 입력할 수 있습니다", vm.state.value.bundleEdit.tagError)
        assertTrue(backend.updateRequests.isEmpty())
    }

    @Test
    fun editThatNeedsRoomAsksFirstAndDropsEvictedBundles() = vmTest {
        val vm = editVm(stats(used = 900, max = 1_000, bundles = 3))
        // The old size of the edited bundle is free again, so 100 more bytes still fit.
        vm.onIntent(ArielIntent.FilesPicked(listOf(newFile("fits", 100L))))
        assertFalse(vm.state.value.editNeedsFifoEviction)
        vm.onIntent(ArielIntent.FilesPicked(listOf(newFile("more", 1L))))
        assertTrue(vm.state.value.editNeedsFifoEviction)

        vm.onIntent(ArielIntent.RequestSaveBundleEdit)
        assertTrue(vm.state.value.bundleEdit.confirmingFifoSave)
        vm.onIntent(ArielIntent.CancelFifoBundleEdit)
        assertFalse(vm.state.value.bundleEdit.confirmingFifoSave)
        vm.onIntent(ArielIntent.RequestSaveBundleEdit)
        vm.onIntent(ArielIntent.FilesPicked(listOf(newFile("another", 1L))))
        assertFalse("Other files void the answer", vm.state.value.bundleEdit.confirmingFifoSave)
        advanceUntilIdle()
        assertTrue(backend.updateRequests.isEmpty())

        backend.updateEvicted = listOf("oldest")
        backend.updateStorage = stats(used = 990, max = 1_000, bundles = 2)
        vm.onIntent(ArielIntent.RequestSaveBundleEdit)
        vm.onIntent(ArielIntent.ConfirmFifoBundleEdit)
        runCurrent()
        assertEquals(1, backend.updateRequests.size)
        assertEquals(listOf("newest", "b1"), vm.state.value.bundles.map { it.id })
        assertEquals(2, vm.state.value.bundleTotal)
        assertEquals("수정한 내용 반영해 뒀어요. 오래된 묶음 1개를 정리했어요.", vm.state.value.dialogue.text)
    }

    @Test
    fun editIsBlockedByOtherBookmarksAndByItsOwnSize() = vmTest {
        val vm = editVm(stats(used = 900, max = 1_000, bundles = 3).copy(bookmarkedBytes = 600))
        vm.onIntent(ArielIntent.FilesPicked(listOf(newFile("a", 100L))))
        assertFalse(vm.state.value.isEditBlockedByBookmarks)
        vm.onIntent(ArielIntent.FilesPicked(listOf(newFile("b", 1L))))
        assertTrue(vm.state.value.isEditBlockedByBookmarkCapacity)
        vm.onIntent(ArielIntent.RequestSaveBundleEdit)
        vm.onIntent(ArielIntent.ConfirmFifoBundleEdit)

        vm.onIntent(ArielIntent.FilesPicked(listOf(newFile("huge", 700L))))
        assertFalse(vm.state.value.isEditBlockedByBookmarks)
        assertTrue(vm.state.value.editExceedsMaxStorage)
        vm.onIntent(ArielIntent.RequestSaveBundleEdit)
        vm.onIntent(ArielIntent.ConfirmFifoBundleEdit)
        advanceUntilIdle()
        assertFalse(vm.state.value.bundleEdit.confirmingFifoSave)
        assertTrue(backend.updateRequests.isEmpty())
    }

    @Test
    fun bookmarkedBundleDoesNotBlockItsOwnEdit() = vmTest {
        val vm = editVm(stats(used = 1_000, max = 1_000, bundles = 3).copy(bookmarkedBytes = 1_000), bookmarked = true)
        assertFalse(vm.state.value.isEditBlockedByBookmarks)
        assertTrue(vm.state.value.canSaveBundleEdit)
        vm.onIntent(ArielIntent.FilesPicked(listOf(newFile("a", 1L))))
        assertTrue(vm.state.value.isEditBlockedByBookmarks)

        // Making room inside the bundle itself is enough.
        vm.onIntent(ArielIntent.ToggleExistingFileDelete("f1"))
        assertFalse(vm.state.value.isEditBlockedByBookmarks)
        assertFalse(vm.state.value.editNeedsFifoEviction)
    }

    @Test
    fun bookmarkThatIsStillBeingSetCountsForTheOpenEdit() = vmTest {
        backend.bundles = listOf(editable())
        val vm = approvedVm()
        val gate = CompletableDeferred<Unit>()
        backend.bookmarkGate = gate
        vm.onIntent(ArielIntent.ToggleBundleBookmark("b1"))
        runCurrent()
        vm.onIntent(ArielIntent.OpenBundleEdit(vm.state.value.bundles.single()))
        assertFalse(vm.state.value.bundleEdit.originalBookmarked)
        gate.complete(Unit)
        advanceUntilIdle()
        assertTrue(vm.state.value.bundleEdit.originalBookmarked)
    }

    @Test
    fun cancellingAnEditKeepsTheDownloadFilters() = vmTest {
        backend.bundles = listOf(editable(bookmarked = true))
        val vm = approvedVm()
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DOWNLOAD))
        advanceUntilIdle()
        vm.onIntent(ArielIntent.SearchCategoryChanged(BundleSearchCategory.TITLE))
        vm.onIntent(ArielIntent.SearchQueryChanged("여행"))
        vm.onIntent(ArielIntent.ToggleBookmarkFilter)
        vm.onIntent(ArielIntent.OpenBundleEdit(editable(bookmarked = true)))
        vm.onIntent(ArielIntent.EditTitleChanged("버릴 제목"))
        vm.onIntent(ArielIntent.CancelBundleEdit)

        val state = vm.state.value
        assertEquals(ScreenRoute.DOWNLOAD, state.route)
        assertEquals("여행", state.searchQuery)
        assertEquals(BundleSearchCategory.TITLE, state.searchCategory)
        assertTrue(state.bookmarkOnly)
        assertEquals(BundleEditUiState(), state.bundleEdit)
        assertEquals("여행", state.bundles.single().title)
        assertDialogue(vm, DialogueAction.ENTER_DOWNLOAD)
    }

    @Test
    fun runningSaveFixesTheEditAndCanBeCancelled() = vmTest {
        val vm = editVm()
        backend.updateGate = CompletableDeferred()
        vm.onIntent(ArielIntent.FilesPicked(listOf(newFile("a", 20L))))
        vm.onIntent(ArielIntent.RequestSaveBundleEdit)
        runCurrent()
        assertTrue(vm.state.value.bundleEdit.isSaving)
        assertEquals(TransferProgress("저장 중간", 512, 1024), vm.state.value.bundleEdit.saveProgress)

        vm.onIntent(ArielIntent.EditTitleChanged("늦은 제목"))
        vm.onIntent(ArielIntent.ClearEditFiles)
        vm.onIntent(ArielIntent.RequestSaveBundleEdit)
        vm.onIntent(ArielIntent.PickFiles)
        runCurrent()
        assertEquals("여행", vm.state.value.bundleEdit.titleInput)
        assertEquals(3, vm.state.value.bundleEdit.activeFileCount)
        assertEquals(1, backend.updateRequests.size)
        assertNull(withTimeoutOrNull(100) { vm.effects.first() })

        vm.onIntent(ArielIntent.CancelActiveBundleEditSave)
        advanceUntilIdle()
        assertEquals(ScreenRoute.BUNDLE_EDIT, vm.state.value.route)
        assertFalse(vm.state.value.bundleEdit.isSaving)
        assertNull(vm.state.value.bundleEdit.saveProgress)
        assertEquals(3, vm.state.value.bundleEdit.activeFileCount)
        assertEquals("여행", vm.state.value.bundles.first { it.id == "b1" }.title)
    }

    @Test
    fun failedSaveKeepsTheEditAndExplainsWhy() = vmTest {
        val vm = editVm()
        vm.onIntent(ArielIntent.EditTitleChanged("새 제목"))
        for ((error, message) in listOf(
            ArielApiException(413, "BOOKMARK_STORAGE_FULL", "full") to
                "북마크된 묶음으로 저장 공간이 가득 차 저장할 수 없습니다",
            ArielApiException(400, "INVALID_KEEP_FILES", "keep") to
                "파일 목록이 서버와 다릅니다. 새로고침한 뒤 다시 수정해 주세요",
            IOException("reset") to "네트워크 오류가 발생했습니다",
        )) {
            backend.updateError = error
            vm.onIntent(ArielIntent.RequestSaveBundleEdit)
            advanceUntilIdle()
            assertEquals(ScreenRoute.BUNDLE_EDIT, vm.state.value.route)
            assertEquals(message, vm.state.value.bundleEdit.errorMessage)
            assertEquals("새 제목", vm.state.value.bundleEdit.titleInput)
            assertFalse(vm.state.value.bundleEdit.isSaving)
        }
    }

    @Test
    fun revokedDuringSaveDropsTheEdit() = vmTest {
        val vm = editVm()
        backend.updateError = ArielApiException(403, "DEVICE_REVOKED", "revoked")
        vm.onIntent(ArielIntent.RequestSaveBundleEdit)
        advanceUntilIdle()
        assertEquals(ScreenRoute.CONNECTION, vm.state.value.route)
        assertEquals(BundleEditUiState(), vm.state.value.bundleEdit)
    }

    // Fixtures and fakes

    private data class UpdateRequest(
        val bundleId: String,
        val title: String,
        val memo: String,
        val tags: List<String>,
        val keepFileIds: List<String>,
        val newUris: List<String>,
    )

    private fun registration(status: DeviceStatus) =
        StoredDeviceRegistration("device-1", "Pixel Test", "abcd1234", status)

    private fun draft(index: Int) =
        UploadFileDraft("content://test/$index", "file$index.txt", "text/plain", 10L)

    private fun file(id: String, name: String) = FileDto(
        id = id,
        bundleId = "b1",
        originalName = name,
        mimeType = "image/png",
        size = 10L,
        sha256 = "hash-$id",
        hasThumbnail = false,
        sortOrder = 0,
        createdAt = 0L,
        downloadUrl = "/files/$id",
    )

    @Test
    fun streamQualitiesAreReadAndStoredPerNetwork() = vmTest {
        prefs.streamQualities[VideoNetworkType.CELLULAR] = StreamQualityPreference.P360
        val vm = createVm()
        assertEquals(StreamQualityPreference.ORIGINAL, vm.state.value.settings.wifiStreamQuality)
        assertEquals(StreamQualityPreference.P360, vm.state.value.settings.cellularStreamQuality)

        vm.onIntent(ArielIntent.SetStreamQuality(VideoNetworkType.WIFI, StreamQualityPreference.P1080))
        assertEquals(StreamQualityPreference.P1080, vm.state.value.settings.wifiStreamQuality)
        assertEquals(StreamQualityPreference.P360, vm.state.value.settings.cellularStreamQuality)
        assertEquals(StreamQualityPreference.P1080, prefs.streamQualities[VideoNetworkType.WIFI])
    }

    private class FakeKeyStore : DeviceKeyStore {
        override fun getOrCreatePublicKey() = PublicKeyInfo("spki-0", "fingerprint-0")
        override fun sign(data: ByteArray): String = "signature"
    }

    private class FakePreferences : DevicePreferencesStore {
        val registrations = mutableMapOf<String, StoredDeviceRegistration>()
        private var url = URL
        private var name = ""
        override fun getServerUrl() = url
        override fun setServerUrl(url: String) {
            this.url = url
        }
        override fun getDeviceName() = name
        override fun setDeviceName(name: String) {
            this.name = name
        }
        override fun getDeviceRegistration(serverUrl: String) = registrations[serverUrl]
        override fun saveDeviceRegistration(serverUrl: String, registration: StoredDeviceRegistration) {
            registrations[serverUrl] = registration
        }
        override fun clearDeviceRegistration(serverUrl: String) {
            registrations.remove(serverUrl)
        }

        val streamQualities = mutableMapOf<VideoNetworkType, StreamQualityPreference>()
        override fun getStreamQuality(network: VideoNetworkType) = streamQualities[network] ?: network.defaultQuality
        override fun setStreamQuality(network: VideoNetworkType, quality: StreamQualityPreference) {
            streamQualities[network] = quality
        }
    }

    private class FakeDialogue : DialogueEnginePort {
        var taps = 0
        override fun nextTapLine(now: LocalDateTime): DialogueLine {
            taps++
            return DialogueLine(ArielExpression.DEFAULT, "tap:$taps")
        }
        override fun actionLine(action: DialogueAction) =
            DialogueLine(ArielExpression.SMILE, "action:${action.name}")
    }

    private class FakeDestination : DownloadDestination {
        var cleanups = 0
        override suspend fun saveStream(
            suggestedFileName: String,
            mimeType: String,
            contentLength: Long,
            source: InputStream,
            onProgress: (Long) -> Unit,
        ): SavedFileResult {
            val bytes = source.readBytes()
            onProgress(bytes.size.toLong())
            return SavedFileResult(suggestedFileName, "Downloads")
        }

        override fun cleanupOnFailure() {
            cleanups++
        }
    }

    private class FakeBackend : ArielBackendClient {
        var registerStatus = DeviceStatus.PENDING
        var registerError: Exception? = null
        val registerErrorByUrl = mutableMapOf<String, Exception>()
        var registerCalls = 0
        var lastRegisterUrl: String? = null
        var lastRegisterName: String? = null
        var lastRegisterKey: String? = null

        var meStatus = DeviceStatus.APPROVED
        var meError: Exception? = null
        val meErrorByUrl = mutableMapOf<String, Exception>()
        var meDelayMs = 0L
        var meCalls = 0
        var meInFlight = 0
        var meMaxInFlight = 0

        var renameCalls = 0
        var lastRenameName: String? = null
        var renameError: Exception? = null
        var currentDeviceName = "Pixel Test"

        val probeResults = mutableMapOf<String, Boolean>()
        val probedUrls = mutableListOf<String>()

        var storage = stats(used = 100, max = 1_000, bundles = 0)
        var storageCalls = 0
        var bundles: List<BundleDto> = emptyList()
        var listCalls = 0

        var uploadCalls = 0
        var listError: Exception? = null
        var uploadError: Exception? = null
        var uploadGate: CompletableDeferred<Unit>? = null
        var uploadStorage = stats(used = 100, max = 1_000, bundles = 1)
        var uploadEvicted: List<String> = emptyList()
        var lastUploadTitle: String? = null
        var lastUploadMemo: String? = null
        var lastUploadTags: List<String> = emptyList()

        val updateRequests = mutableListOf<UpdateRequest>()
        var updateError: Exception? = null
        var updateGate: CompletableDeferred<Unit>? = null
        var updateStorage = stats(used = 100, max = 1_000, bundles = 1)
        var updateEvicted: List<String> = emptyList()

        val downloadedFileIds = mutableListOf<String>()
        var downloadError: Exception? = null
        val downloadErrorByUrl = mutableMapOf<String, Exception>()
        val archiveErrorByUrl = mutableMapOf<String, Exception>()
        val downloadAllErrorByUrl = mutableMapOf<String, Exception>()
        var archiveGate: CompletableDeferred<Unit>? = null
        var saveAllReport = SaveAllReport(0, 0, emptyList(), emptyList())

        val deleteRequests = mutableListOf<List<String>>()
        var deleteError: Exception? = null
        var deleteGate: CompletableDeferred<Unit>? = null

        val bookmarkRequests = mutableListOf<Pair<String, Boolean>>()
        var bookmarkError: Exception? = null
        var bookmarkGate: CompletableDeferred<Unit>? = null

        private fun device(status: DeviceStatus, name: String = "Pixel Test") = PublicDeviceDto(
            id = "device-1",
            name = name,
            fingerprint = "abcd1234",
            status = status,
            createdAt = 0L,
        )

        override suspend fun registerDevice(
            serverUrl: String,
            deviceName: String,
            model: String?,
            publicKeyBase64: String,
        ): PublicDeviceDto {
            registerCalls++
            lastRegisterUrl = serverUrl
            lastRegisterName = deviceName
            lastRegisterKey = publicKeyBase64
            registerErrorByUrl[serverUrl]?.let { throw it }
            registerError?.let { throw it }
            return device(registerStatus, deviceName)
        }

        override suspend fun getDeviceMe(serverUrl: String, deviceId: String): PublicDeviceDto {
            meCalls++
            meInFlight++
            meMaxInFlight = maxOf(meMaxInFlight, meInFlight)
            try {
                if (meDelayMs > 0) delay(meDelayMs)
                meErrorByUrl[serverUrl]?.let { throw it }
                meError?.let { throw it }
                return device(meStatus, currentDeviceName)
            } finally {
                meInFlight--
            }
        }

        override suspend fun updateDeviceName(
            serverUrl: String,
            deviceId: String,
            deviceName: String,
        ): PublicDeviceDto {
            renameCalls++
            lastRenameName = deviceName
            renameError?.let { throw it }
            currentDeviceName = deviceName
            return device(meStatus, deviceName)
        }

        override suspend fun probeExternalListener(serverUrl: String): Boolean {
            probedUrls += serverUrl
            return probeResults[serverUrl] == true
        }

        override suspend fun getDirectTransferInbox(serverUrl: String, deviceId: String) = DirectTransferInboxResponse()

        override suspend fun getStorageStats(serverUrl: String, deviceId: String): StorageStatsDto {
            storageCalls++
            return storage
        }

        override suspend fun listBundles(
            serverUrl: String,
            deviceId: String,
            limit: Int,
            offset: Int,
        ): BundleListResponse {
            listCalls++
            listError?.let { throw it }
            return BundleListResponse(bundles.drop(offset).take(limit), bundles.size, limit, offset)
        }

        override suspend fun getBundle(serverUrl: String, deviceId: String, bundleId: String): BundleDto =
            bundles.firstOrNull { it.id == bundleId }
                ?: throw ArielApiException(404, "NOT_FOUND", "missing")

        override suspend fun uploadBundle(
            serverUrl: String,
            deviceId: String,
            title: String?,
            memo: String?,
            files: List<UploadFileDraft>,
            sourceReader: UploadSourceReader,
            tags: List<String>,
            onProgress: (TransferProgress) -> Unit,
        ): UploadBundleResponse {
            uploadCalls++
            lastUploadTags = tags
            lastUploadTitle = title
            lastUploadMemo = memo
            onProgress(TransferProgress("업로드 중간", 512, 1024))
            uploadGate?.await()
            uploadError?.let { throw it }
            return UploadBundleResponse(bundle("uploaded"), uploadEvicted, uploadStorage)
        }

        override suspend fun updateBundle(
            serverUrl: String,
            deviceId: String,
            bundleId: String,
            title: String,
            memo: String,
            tags: List<String>,
            keepFileIds: List<String>,
            newFiles: List<UploadFileDraft>,
            sourceReader: UploadSourceReader,
            onProgress: (TransferProgress) -> Unit,
        ): UploadBundleResponse {
            updateRequests += UpdateRequest(bundleId, title, memo, tags, keepFileIds, newFiles.map { it.uriString })
            onProgress(TransferProgress("저장 중간", 512, 1024))
            updateGate?.await()
            updateError?.let { throw it }
            return UploadBundleResponse(
                bundle = bundle(bundleId).copy(title = title, memo = memo, tags = tags),
                evictedBundleIds = updateEvicted,
                storage = updateStorage,
            )
        }

        override suspend fun deleteBundle(
            serverUrl: String,
            deviceId: String,
            bundleId: String,
        ): DeleteBundleResponse = error("unused")

        override suspend fun setBundleBookmark(
            serverUrl: String,
            deviceId: String,
            bundleId: String,
            bookmarked: Boolean,
        ): ToggleBookmarkResponse {
            bookmarkRequests += bundleId to bookmarked
            bookmarkGate?.await()
            bookmarkError?.let { throw it }
            bundles = bundles.map { if (it.id == bundleId) it.copy(bookmarked = bookmarked) else it }
            val marked = bundles.filter { it.bookmarked }
            return ToggleBookmarkResponse(
                bundle = bundles.first { it.id == bundleId },
                storage = stats(used = 100, max = 1_000, bundles = bundles.size)
                    .copy(bookmarkedBytes = marked.sumOf { it.totalSize }, bookmarkedBundleCount = marked.size),
            )
        }

        override suspend fun batchDeleteBundles(
            serverUrl: String,
            deviceId: String,
            bundleIds: List<String>,
        ): BatchDeleteBundlesResponse {
            deleteRequests += bundleIds
            deleteGate?.await()
            deleteError?.let { throw it }
            val deleted = bundles.map { it.id }.filter { it in bundleIds }
            bundles = bundles.filterNot { it.id in bundleIds }
            return BatchDeleteBundlesResponse(
                deletedIds = deleted,
                deletedCount = deleted.size,
                storage = stats(used = 50, max = 1_000, bundles = bundles.size),
            )
        }

        override suspend fun downloadFile(
            serverUrl: String,
            deviceId: String,
            fileId: String,
            fallbackFileName: String,
            fallbackMimeType: String,
            expectedSize: Long,
            destination: DownloadDestination,
            onProgress: (TransferProgress) -> Unit,
        ): SavedFileResult {
            downloadErrorByUrl[serverUrl]?.let { throw it }
            downloadError?.let { throw it }
            downloadedFileIds += fileId
            return destination.saveStream(
                fallbackFileName,
                fallbackMimeType,
                expectedSize,
                ByteArrayInputStream(ByteArray(10)),
            ) { onProgress(TransferProgress(fallbackFileName, it, expectedSize)) }
        }

        override suspend fun downloadArchive(
            serverUrl: String,
            deviceId: String,
            bundle: BundleDto,
            destination: DownloadDestination,
            onProgress: (TransferProgress) -> Unit,
        ): SavedFileResult {
            archiveErrorByUrl[serverUrl]?.let { throw it }
            onProgress(TransferProgress("${bundle.id}.zip", 4096, -1L))
            archiveGate?.await()
            return destination.saveStream(
                "${bundle.id}.zip",
                "application/zip",
                -1L,
                ByteArrayInputStream(ByteArray(8)),
            ) {}
        }

        override suspend fun downloadAllFiles(
            serverUrl: String,
            deviceId: String,
            bundle: BundleDto,
            destination: DownloadDestination,
            onProgress: (TransferProgress) -> Unit,
        ): SaveAllReport {
            downloadAllErrorByUrl[serverUrl]?.let { throw it }
            return saveAllReport
        }

        override suspend fun fetchThumbnailBytes(serverUrl: String, deviceId: String, fileId: String): ByteArray? =
            null
    }

    private companion object {
        const val URL = "https://drop.test"

        fun stats(used: Long, max: Long, bundles: Int) =
            StorageStatsDto(used, max, max - used, bundles, bundles)

        fun bundle(id: String) = BundleDto(
            id = id,
            totalSize = 10L,
            fileCount = 1,
            createdAt = 0L,
            archiveUrl = "/bundles/$id/archive",
        )
    }
}
