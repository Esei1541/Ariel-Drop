package com.arieldrop.app.ui.state

import com.arieldrop.app.core.contracts.ArielBackendClient
import com.arieldrop.app.core.contracts.DeviceKeyStore
import com.arieldrop.app.core.contracts.DialogueEnginePort
import com.arieldrop.app.core.contracts.DownloadDestination
import com.arieldrop.app.core.contracts.UploadSourceReader
import com.arieldrop.app.core.model.ArielApiException
import com.arieldrop.app.core.model.ArielExpression
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.CreateDirectTransferResponse
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DialogueAction
import com.arieldrop.app.core.model.DialogueLine
import com.arieldrop.app.core.model.DirectStorageStatsDto
import com.arieldrop.app.core.model.DirectTransferDto
import com.arieldrop.app.core.model.DirectTransferTargetDto
import com.arieldrop.app.core.model.PublicDeviceDto
import com.arieldrop.app.core.model.PublicKeyInfo
import com.arieldrop.app.core.model.SavedFileResult
import com.arieldrop.app.core.model.SnsExtractResponse
import com.arieldrop.app.core.model.SnsProviderSessionDto
import com.arieldrop.app.core.model.SnsSessionsResponse
import com.arieldrop.app.core.model.SnsSourceRef
import com.arieldrop.app.core.model.SnsStagedFileDto
import com.arieldrop.app.core.model.StorageStatsDto
import com.arieldrop.app.core.model.StoredDeviceRegistration
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.core.model.UploadBundleResponse
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.core.model.UploadItemOrderEntry
import com.arieldrop.app.core.sns.SnsLoginProvider
import com.arieldrop.app.ui.state.DirectTransferViewModelTest.FakeDirectBackend
import com.arieldrop.app.ui.state.DirectTransferViewModelTest.InMemoryPrefs
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.ByteArrayInputStream
import java.time.LocalDateTime

/** Robolectric for the Android classes the view model touches. */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class SnsViewModelTest {
    private val dispatcher = StandardTestDispatcher()
    private val link = "https://x.com/sample/status/1"
    private val local = UploadFileDraft("content://files/a", "a.jpg", "image/jpeg", 10L)

    @Before
    fun setUp() = Dispatchers.setMain(dispatcher)

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun device(status: DeviceStatus) = PublicDeviceDto("dev-1", "Phone", null, "fp-1", status, 1L)

    private class Backend(val base: FakeDirectBackend) : ArielBackendClient by base {
        var failure: Exception? = null
        var submitFailure: Exception? = null
        var gate: CompletableDeferred<Unit>? = null
        var jobs = 0
        val extracted = mutableListOf<String>()
        val deleted = mutableListOf<String>()
        var sentSources: List<SnsSourceRef> = emptyList()
        var sentOrder: List<UploadItemOrderEntry> = emptyList()
        var sentFiles: List<UploadFileDraft> = emptyList()
        var sessions = SnsSessionsResponse(x = SnsProviderSessionDto(connected = true))

        override suspend fun getDeviceMe(serverUrl: String, deviceId: String) = base.getDeviceMe(serverUrl, deviceId)

        override suspend fun extractSnsMedia(serverUrl: String, deviceId: String, url: String): SnsExtractResponse {
            extracted += url
            gate?.await()
            failure?.let { throw it }
            val id = "job-${++jobs}"
            val files = listOf(SnsStagedFileDto("f$jobs", "x_$jobs.jpg", "image/jpeg", 100L, "s", sortOrder = 0))
            return SnsExtractResponse(id, "x", url, expiresAt = 1L, files = files)
        }

        override suspend fun deleteSnsJob(serverUrl: String, deviceId: String, jobId: String) {
            deleted += jobId
        }

        override suspend fun uploadBundle(
            serverUrl: String,
            deviceId: String,
            storageId: String?,
            title: String?,
            memo: String?,
            files: List<UploadFileDraft>,
            sourceReader: UploadSourceReader,
            tags: List<String>,
            snsSources: List<SnsSourceRef>,
            itemOrder: List<UploadItemOrderEntry>,
            onProgress: (TransferProgress) -> Unit,
        ): UploadBundleResponse {
            submitFailure?.let { throw it }
            sentFiles = files
            sentSources = snsSources
            sentOrder = itemOrder
            return UploadBundleResponse(
                BundleDto("b1", totalSize = 110L, fileCount = 2, createdAt = 1L, archiveUrl = "/a"),
                storage = StorageStatsDto("s1", "기본", 110L, 1000L, 890L, 1, 2),
            )
        }

        override suspend fun createDirectTransfer(
            serverUrl: String,
            deviceId: String,
            targetDeviceId: String,
            files: List<UploadFileDraft>,
            sourceReader: UploadSourceReader,
            onProgress: (TransferProgress) -> Unit,
            sourceBundleId: String?,
            sourceFileIds: List<String>,
            snsSources: List<SnsSourceRef>,
            itemOrder: List<UploadItemOrderEntry>,
        ): CreateDirectTransferResponse {
            submitFailure?.let { throw it }
            sentFiles = files
            sentSources = snsSources
            sentOrder = itemOrder
            return CreateDirectTransferResponse(
                DirectTransferDto(
                    "t1", senderName = "Phone", targetDeviceId = targetDeviceId, totalSize = 100L, fileCount = 1,
                    createdAt = 1L, expiresAt = 2L,
                ),
                "sent",
                DirectStorageStatsDto(0L, 1L, 1L, 0, 1L),
            )
        }

        override suspend fun getSnsSessions(serverUrl: String, deviceId: String) = sessions

        override suspend fun deleteSnsSession(serverUrl: String, deviceId: String, provider: String): SnsSessionsResponse {
            sessions = SnsSessionsResponse()
            return sessions
        }
    }

    private fun backend(status: DeviceStatus = DeviceStatus.APPROVED) = Backend(
        FakeDirectBackend(
            me = device(status),
            targets = listOf("dev-2", "dev-3").map { DirectTransferTargetDto(it, it) },
        ),
    )

    private fun viewModel(backend: Backend, status: DeviceStatus = DeviceStatus.APPROVED) = ArielViewModel(
        keyStore = object : DeviceKeyStore {
            override fun getOrCreatePublicKey() = PublicKeyInfo("pub", "fp-1")
            override fun sign(data: ByteArray) = "sig"
        },
        preferencesStore = InMemoryPrefs(
            "https://drop.example.test",
            StoredDeviceRegistration("dev-1", "Phone", "fp-1", status),
        ),
        backendClient = backend,
        dialogueEngine = object : DialogueEnginePort {
            override fun nextTapLine(now: LocalDateTime) = DialogueLine(ArielExpression.DEFAULT, "안녕")
            override fun actionLine(action: DialogueAction) = DialogueLine(ArielExpression.DEFAULT, action.name)
        },
        uploadSourceReader = object : UploadSourceReader {
            override fun openInputStream(draft: UploadFileDraft) = ByteArrayInputStream(ByteArray(10))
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
        ioDispatcher = dispatcher,
    )

    private fun TestScope.ready(backend: Backend): ArielViewModel {
        val vm = viewModel(backend)
        testScheduler.runCurrent()
        return vm
    }

    private fun TestScope.send(vm: ArielViewModel, intent: ArielIntent) {
        vm.onIntent(intent)
        testScheduler.runCurrent()
    }

    @Test
    fun aSharedLinkJoinsThePickedFilesAndUploadsInTheShownOrder() = runTest(dispatcher) {
        val backend = backend()
        val vm = ready(backend)
        send(vm, ArielIntent.OnSharedFilesReceived(listOf(local)))
        backend.gate = CompletableDeferred()

        send(vm, ArielIntent.OnSharedSnsUrlReceived(link))
        assertTrue(vm.state.value.uploadSns.isExtracting)
        assertEquals(listOf(local), vm.state.value.uploadFiles)
        // Nothing is uploaded while the media are still on their way.
        send(vm, ArielIntent.SubmitUpload)
        assertTrue(backend.sentSources.isEmpty())

        backend.gate!!.complete(Unit)
        testScheduler.runCurrent()
        val later = local.copy(uriString = "content://files/b", displayName = "b.jpg")
        send(vm, ArielIntent.FilesPicked(listOf(later)))

        val state = vm.state.value
        assertEquals(ScreenRoute.UPLOAD, state.route)
        assertEquals(120L, state.selectedUploadBytes)
        assertEquals(
            listOf("content://files/a", "sns:job-1:f1", "content://files/b"),
            pickedItems(state.uploadFiles, state.uploadSns).map { it.key },
        )

        send(vm, ArielIntent.SubmitUpload)

        assertEquals(listOf(local, later), backend.sentFiles)
        assertEquals(listOf(SnsSourceRef("job-1", listOf("f1"))), backend.sentSources)
        assertEquals(
            listOf(UploadItemOrderEntry.local(0), UploadItemOrderEntry.sns("job-1", "f1"), UploadItemOrderEntry.local(1)),
            backend.sentOrder,
        )
        assertTrue(vm.state.value.uploadSns.files.isEmpty())
        assertEquals(listOf("job-1"), backend.deleted)
    }

    @Test
    fun aRemovedFileAndAClearedListDeleteTheirJobs() = runTest(dispatcher) {
        val backend = backend()
        val vm = ready(backend)
        send(vm, ArielIntent.OnSharedSnsUrlReceived(link))
        send(vm, ArielIntent.OnSharedSnsUrlReceived("https://x.com/sample/status/2"))
        // The same link again adds nothing.
        send(vm, ArielIntent.OnSharedSnsUrlReceived(link))
        assertEquals(2, vm.state.value.uploadSns.files.size)

        send(vm, ArielIntent.RemoveSnsFile("sns:job-1:f1"))
        assertEquals(listOf("job-1"), backend.deleted)
        send(vm, ArielIntent.ClearUploadFiles)
        assertEquals(listOf("job-1", "job-2"), backend.deleted)
    }

    @Test
    fun aMissingSnsLoginLeavesTheDeviceApproved() = runTest(dispatcher) {
        val backend = backend()
        val vm = ready(backend)
        backend.failure = ArielApiException(
            401, "SNS_AUTH_REQUIRED", "login", buildJsonObject { put("provider", JsonPrimitive("x")) },
        )

        send(vm, ArielIntent.OnSharedSnsUrlReceived(link))

        assertEquals(DeviceStatus.APPROVED, vm.state.value.deviceStatus)
        assertEquals(ScreenRoute.UPLOAD, vm.state.value.route)
        assertEquals("로그인이 필요한 게시물이에요. 설정에서 X 로그인을 연결해 주세요", vm.state.value.uploadSns.errorMessage)
        assertNull(vm.state.value.errorMessage)
    }

    @Test
    fun cancellingAndLeavingTheScreenStopTheExtraction() = runTest(dispatcher) {
        val backend = backend()
        val vm = ready(backend)
        for (stop in listOf(ArielIntent.CancelSnsExtract, ArielIntent.GoHome)) {
            val gate = CompletableDeferred<Unit>()
            backend.gate = gate
            send(vm, ArielIntent.OnSharedSnsUrlReceived(link))
            assertTrue(vm.state.value.uploadSns.isExtracting)

            send(vm, stop)
            gate.complete(Unit)
            testScheduler.runCurrent()

            assertEquals(false, vm.state.value.uploadSns.isExtracting)
            assertTrue(vm.state.value.uploadSns.files.isEmpty())
            assertNull(vm.state.value.uploadSns.errorMessage)
        }
        assertEquals(2, backend.extracted.size)
    }

    @Test
    fun aLinkSharedBeforeApprovalIsReadAfterIt() = runTest(dispatcher) {
        val backend = backend(DeviceStatus.PENDING)
        val vm = viewModel(backend, DeviceStatus.PENDING)
        testScheduler.runCurrent()

        send(vm, ArielIntent.OnDirectSharedSnsUrlReceived(link, "dev-3"))
        assertEquals(ScreenRoute.CONNECTION, vm.state.value.route)
        assertEquals(listOf(link), vm.state.value.pendingDirectSharedSnsUrls)
        assertTrue(backend.extracted.isEmpty())

        backend.base.me = device(DeviceStatus.APPROVED)
        send(vm, ArielIntent.RefreshConnection)

        assertEquals(ScreenRoute.DIRECT_TRANSFER, vm.state.value.route)
        assertEquals(1, vm.state.value.directTransfer.sns.files.size)
        assertEquals(2, vm.state.value.directTransfer.step)
        assertEquals("dev-3", vm.state.value.directTransfer.selectedTargetId)
    }

    @Test
    fun theDeviceStepOpensAfterTheExtractionOnlyForAPickedDevice() = runTest(dispatcher) {
        for ((target, step, selected) in listOf(
            Triple("dev-3", 2, "dev-3"),
            Triple("gone", 2, null),
            Triple(null, 1, "dev-2"),
        )) {
            val backend = backend()
            val vm = ready(backend)
            backend.gate = CompletableDeferred()
            send(vm, ArielIntent.OnDirectSharedSnsUrlReceived(link, target))
            send(vm, ArielIntent.SetDirectStep(2))
            assertEquals(1, vm.state.value.directTransfer.step)

            backend.gate!!.complete(Unit)
            testScheduler.runCurrent()

            assertEquals(step, vm.state.value.directTransfer.step)
            assertEquals(selected, vm.state.value.directTransfer.selectedTargetId)
        }
    }

    @Test
    fun filesSharedWhileALinkIsReadWaitForTheDeviceStep() = runTest(dispatcher) {
        val backend = backend()
        val vm = ready(backend)
        backend.gate = CompletableDeferred()
        send(vm, ArielIntent.OnDirectSharedSnsUrlReceived(link, null))

        send(vm, ArielIntent.OnDirectSharedFilesReceived(listOf(local), null))
        assertEquals(1, vm.state.value.directTransfer.step)

        backend.gate!!.complete(Unit)
        testScheduler.runCurrent()

        assertEquals(2, vm.state.value.directTransfer.step)
        assertEquals(2, vm.state.value.directTransfer.totalFileCount)
    }

    @Test
    fun sentMediaStayUntilTheResultIsLeft() = runTest(dispatcher) {
        val backend = backend()
        val vm = ready(backend)
        send(vm, ArielIntent.OnDirectSharedSnsUrlReceived(link, "dev-2"))
        assertTrue(vm.state.value.directTransfer.hasFiles)
        assertEquals(1, vm.state.value.directTransfer.totalFileCount)

        send(vm, ArielIntent.SubmitDirectTransfer)

        assertEquals(DirectTransferPhase.SUCCESS, vm.state.value.directTransfer.phase)
        assertEquals(listOf(SnsSourceRef("job-1", listOf("f1"))), backend.sentSources)
        assertEquals(listOf(UploadItemOrderEntry.sns("job-1", "f1")), backend.sentOrder)
        assertTrue(backend.deleted.isEmpty())

        send(vm, ArielIntent.FinishDirectTransfer)
        assertEquals(listOf("job-1"), backend.deleted)
    }

    @Test
    fun theSettingsCardShowsTheSessionsAndDisconnects() = runTest(dispatcher) {
        val backend = backend()
        val vm = ready(backend)

        send(vm, ArielIntent.OpenSnsSettings)
        assertEquals(ScreenRoute.SETTINGS, vm.state.value.route)
        assertEquals(true, vm.state.value.snsSettings.sessions?.x?.connected)

        send(vm, ArielIntent.DisconnectSnsSession(SnsLoginProvider.X))
        assertEquals(false, vm.state.value.snsSettings.sessions?.x?.connected)

        send(vm, ArielIntent.SnsLoginFinished("X 로그인 정보를 저장하지 못했어요"))
        assertEquals("X 로그인 정보를 저장하지 못했어요", vm.state.value.snsSettings.errorMessage)
    }

    @Test
    fun expiredSnsItemsAreRemovedAndCanBeSharedAgain() = runTest(dispatcher) {
        val backend = backend()
        val vm = ready(backend)
        send(vm, ArielIntent.OnSharedSnsUrlReceived(link))
        assertEquals(1, vm.state.value.uploadSns.files.size)

        backend.submitFailure = ArielApiException(404, "SNS_JOB_NOT_FOUND", "expired")
        send(vm, ArielIntent.SubmitUpload)
        assertTrue(vm.state.value.uploadSns.files.isEmpty())
        assertEquals("불러온 SNS 미디어의 보관 시간이 지나 목록에서 뺐어요. 링크를 다시 공유해 주세요", vm.state.value.errorMessage)

        backend.submitFailure = null
        send(vm, ArielIntent.OnSharedSnsUrlReceived(link))
        assertEquals(1, vm.state.value.uploadSns.files.size)

        send(vm, ArielIntent.OnDirectSharedSnsUrlReceived(link, "dev-2"))
        assertEquals(1, vm.state.value.directTransfer.sns.files.size)
        backend.submitFailure = ArielApiException(404, "SNS_JOB_NOT_FOUND", "expired")
        send(vm, ArielIntent.SubmitDirectTransfer)
        assertEquals(DirectTransferPhase.COMPOSE, vm.state.value.directTransfer.phase)
        assertEquals(1, vm.state.value.directTransfer.step)
        assertTrue(vm.state.value.directTransfer.sns.files.isEmpty())
        assertEquals("불러온 SNS 미디어의 보관 시간이 지나 목록에서 뺐어요. 링크를 다시 공유해 주세요", vm.state.value.directTransfer.sns.errorMessage)
    }
}
