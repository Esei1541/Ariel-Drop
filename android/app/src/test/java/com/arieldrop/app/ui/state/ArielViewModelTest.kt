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
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.BundleListResponse
import com.arieldrop.app.core.model.DeleteBundleResponse
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DialogueAction
import com.arieldrop.app.core.model.DialogueLine
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.PublicDeviceDto
import com.arieldrop.app.core.model.PublicKeyInfo
import com.arieldrop.app.core.model.SaveAllReport
import com.arieldrop.app.core.model.SavedFileResult
import com.arieldrop.app.core.model.StorageStatsDto
import com.arieldrop.app.core.model.StoredDeviceRegistration
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.core.model.UploadBundleResponse
import com.arieldrop.app.core.model.UploadFileDraft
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
        assertEquals(0, keys.rotations)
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

    @Test
    fun keyRotationClearsRegistrationsOnAllServers() = vmTest {
        val otherUrl = "https://other.drop.test"
        prefs.registrations[otherUrl] = registration(DeviceStatus.APPROVED)
        prefs.registrations[URL] = registration(DeviceStatus.REVOKED)
        backend.meError = ArielApiException(403, "DEVICE_REVOKED", "revoked")
        val vm = createVm()
        advanceUntilIdle()

        backend.meError = null
        backend.registerStatus = DeviceStatus.PENDING
        vm.onIntent(ArielIntent.ConfirmKeyRotation)
        runCurrent()

        assertNull(prefs.getDeviceRegistration(otherUrl))
        assertEquals(DeviceStatus.PENDING, prefs.getDeviceRegistration(URL)?.status)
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

    @Test
    fun revokedDeviceRotatesKeyOnlyAfterConfirmation() = vmTest {
        prefs.registrations[URL] = registration(DeviceStatus.APPROVED)
        backend.meError = ArielApiException(403, "DEVICE_REVOKED", "revoked")
        val vm = createVm()
        advanceUntilIdle()
        assertEquals(DeviceStatus.REVOKED, vm.state.value.deviceStatus)

        vm.onIntent(ArielIntent.RegisterDevice)
        advanceUntilIdle()
        assertEquals(0, backend.registerCalls)

        vm.onIntent(ArielIntent.RequestKeyRotation)
        assertTrue(vm.state.value.showKeyRotationConfirm)
        vm.onIntent(ArielIntent.DismissKeyRotation)
        advanceUntilIdle()
        assertFalse(vm.state.value.showKeyRotationConfirm)
        assertEquals(0, keys.rotations)

        backend.meError = null
        backend.meStatus = DeviceStatus.PENDING
        backend.registerStatus = DeviceStatus.PENDING
        vm.onIntent(ArielIntent.RequestKeyRotation)
        vm.onIntent(ArielIntent.ConfirmKeyRotation)
        runCurrent()

        assertEquals(1, keys.rotations)
        assertEquals(1, backend.registerCalls)
        assertEquals("spki-1", backend.lastRegisterKey)
        assertEquals(DeviceStatus.PENDING, vm.state.value.deviceStatus)
        assertFalse(vm.state.value.showKeyRotationConfirm)
        assertDialogue(vm, DialogueAction.ANDROID_PENDING)
    }

    @Test
    fun failedKeyRotationKeepsRevokedState() = vmTest {
        prefs.registrations[URL] = registration(DeviceStatus.APPROVED)
        backend.meError = ArielApiException(403, "DEVICE_REVOKED", "revoked")
        val vm = createVm()
        advanceUntilIdle()
        keys.rotationError = IllegalStateException("keystore")

        vm.onIntent(ArielIntent.ConfirmKeyRotation)
        advanceUntilIdle()

        assertEquals(DeviceStatus.REVOKED, vm.state.value.deviceStatus)
        assertEquals(0, backend.registerCalls)
        assertEquals("새 키를 발급하지 못했습니다", vm.state.value.errorMessage)
        assertFalse(vm.state.value.isRotatingKey)
    }

    // Upload

    @Test
    fun emptyUploadSpeaksAndSendsNothing() = vmTest {
        val vm = approvedVm()
        vm.onIntent(ArielIntent.SubmitUpload)
        advanceUntilIdle()

        assertDialogue(vm, DialogueAction.EMPTY_UPLOAD)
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
    fun startingDownloadClearsInlineDeleteConfirmForSameBundle() = vmTest {
        val target = bundle("alpha")
        backend.bundles = listOf(target)
        val vm = approvedVm()
        val gate = CompletableDeferred<Unit>()
        backend.archiveGate = gate

        vm.onIntent(ArielIntent.AskDelete(target))
        assertEquals(target, vm.state.value.deleteTarget)

        vm.onIntent(ArielIntent.DownloadZip(target))
        runCurrent()

        assertNull(vm.state.value.deleteTarget)
        assertEquals("alpha", vm.state.value.activeDownload?.bundleId)

        vm.onIntent(ArielIntent.ConfirmDelete)
        runCurrent()
        assertTrue(backend.deletedIds.isEmpty())

        gate.complete(Unit)
        advanceUntilIdle()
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

    // Delete

    @Test
    fun deleteCanBeCancelled() = vmTest {
        backend.bundles = listOf(bundle("b1"))
        val vm = approvedVm()
        val target = vm.state.value.bundles.single()

        vm.onIntent(ArielIntent.AskDelete(target))
        assertDialogue(vm, DialogueAction.ASK_DELETE)
        assertEquals(target, vm.state.value.deleteTarget)

        vm.onIntent(ArielIntent.CancelDelete)
        advanceUntilIdle()
        assertDialogue(vm, DialogueAction.CANCEL_DELETE)
        assertNull(vm.state.value.deleteTarget)
        assertTrue(backend.deletedIds.isEmpty())
    }

    @Test
    fun deleteRunsOnlyAfterConfirmation() = vmTest {
        backend.bundles = listOf(bundle("b1"), bundle("b2"))
        val vm = approvedVm()

        vm.onIntent(ArielIntent.ConfirmDelete)
        advanceUntilIdle()
        assertTrue(backend.deletedIds.isEmpty())

        vm.onIntent(ArielIntent.AskDelete(vm.state.value.bundles.first()))
        vm.onIntent(ArielIntent.ConfirmDelete)
        runCurrent()

        assertEquals(listOf("b1"), backend.deletedIds)
        assertEquals(listOf("b2"), vm.state.value.bundles.map { it.id })
        assertEquals(1, vm.state.value.bundleTotal)
        assertNull(vm.state.value.deleteTarget)
        assertFalse(vm.state.value.isDeleting)
        assertNull(vm.state.value.noticeMessage)
        assertEquals("묶음을 삭제했어요.", vm.state.value.dialogue.text)

        advanceUntilIdle()
        assertDialogue(vm, DialogueAction.DONE_DELETE)
    }

    @Test
    fun deleteFailureKeepsBundle() = vmTest {
        backend.bundles = listOf(bundle("b1"))
        val vm = approvedVm()
        backend.deleteError = IOException("offline")

        vm.onIntent(ArielIntent.AskDelete(vm.state.value.bundles.single()))
        vm.onIntent(ArielIntent.ConfirmDelete)
        advanceUntilIdle()

        assertEquals(listOf("b1"), vm.state.value.bundles.map { it.id })
        assertEquals("네트워크 오류가 발생했습니다", vm.state.value.errorMessage)
        assertFalse(vm.state.value.isDeleting)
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

        // Submitting empty upload within 4s must cancel the pending UPLOAD_SUCCESS revert.
        vm.onIntent(ArielIntent.SubmitUpload)
        assertDialogue(vm, DialogueAction.EMPTY_UPLOAD)
        advanceUntilIdle()
        assertDialogue(vm, DialogueAction.EMPTY_UPLOAD)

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
        vm.onIntent(ArielIntent.RegisterDevice)
        runCurrent()

        assertEquals(secondUrl, vm.state.value.serverUrl)
        assertEquals(secondUrl, prefs.getServerUrl())
        assertEquals(DeviceStatus.PENDING, vm.state.value.deviceStatus)
        assertEquals(DeviceStatus.APPROVED, prefs.getDeviceRegistration(firstUrl)?.status)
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
        vm.onIntent(ArielIntent.RegisterDevice)
        advanceUntilIdle()

        assertEquals(approvedPortUrl, vm.state.value.serverUrl)
        assertEquals(DeviceStatus.APPROVED, vm.state.value.deviceStatus)
        assertDialogue(vm, DialogueAction.ANDROID_APPROVED)
        assertEquals(1, backend.storageCalls)
        assertEquals(1, backend.listCalls)
        assertEquals(listOf("loaded-after-approve"), vm.state.value.bundles.map { it.id })
    }

    // Fixtures and fakes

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

    private class FakeKeyStore : DeviceKeyStore {
        var rotations = 0
        var rotationError: Exception? = null
        override fun getOrCreatePublicKey() = PublicKeyInfo("spki-$rotations", "fingerprint-$rotations")
        override fun rotateKeyPair(): PublicKeyInfo {
            rotationError?.let { throw it }
            rotations++
            return getOrCreatePublicKey()
        }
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
        override fun clearAllDeviceRegistrations() {
            registrations.clear()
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
        var uploadError: Exception? = null
        var uploadGate: CompletableDeferred<Unit>? = null
        var uploadStorage = stats(used = 100, max = 1_000, bundles = 1)
        var uploadEvicted: List<String> = emptyList()
        var lastUploadTitle: String? = null
        var lastUploadMemo: String? = null

        val downloadedFileIds = mutableListOf<String>()
        var downloadError: Exception? = null
        val downloadErrorByUrl = mutableMapOf<String, Exception>()
        val archiveErrorByUrl = mutableMapOf<String, Exception>()
        val downloadAllErrorByUrl = mutableMapOf<String, Exception>()
        var archiveGate: CompletableDeferred<Unit>? = null
        var saveAllReport = SaveAllReport(0, 0, emptyList(), emptyList())

        val deletedIds = mutableListOf<String>()
        var deleteError: Exception? = null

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
            onProgress: (TransferProgress) -> Unit,
        ): UploadBundleResponse {
            uploadCalls++
            lastUploadTitle = title
            lastUploadMemo = memo
            onProgress(TransferProgress("업로드 중간", 512, 1024))
            uploadGate?.await()
            uploadError?.let { throw it }
            return UploadBundleResponse(bundle("uploaded"), uploadEvicted, uploadStorage)
        }

        override suspend fun deleteBundle(
            serverUrl: String,
            deviceId: String,
            bundleId: String,
        ): DeleteBundleResponse {
            deleteError?.let { throw it }
            deletedIds += bundleId
            bundles = bundles.filterNot { it.id == bundleId }
            return DeleteBundleResponse(true, bundleId, stats(used = 50, max = 1_000, bundles = bundles.size))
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
