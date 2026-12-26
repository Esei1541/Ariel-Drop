package com.arieldrop.app.ui.state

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
import com.arieldrop.app.core.model.CheckShareAddressResponse
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DialogueAction
import com.arieldrop.app.core.model.DialogueLine
import com.arieldrop.app.core.model.DirectTransferDto
import com.arieldrop.app.core.model.DirectTransferInboxResponse
import com.arieldrop.app.core.model.DirectTransferStatus
import com.arieldrop.app.core.model.NewValue
import com.arieldrop.app.core.model.PublicDeviceDto
import com.arieldrop.app.core.model.PublicKeyInfo
import com.arieldrop.app.core.model.SavedFileResult
import com.arieldrop.app.core.model.ServerCapacityDto
import com.arieldrop.app.core.model.ShareAddressDto
import com.arieldrop.app.core.model.ShareAddressMode
import com.arieldrop.app.core.model.ShareChange
import com.arieldrop.app.core.model.ShareDto
import com.arieldrop.app.core.model.ShareListResponse
import com.arieldrop.app.core.model.StorageDto
import com.arieldrop.app.core.model.StorageListResponse
import com.arieldrop.app.core.model.StoredDeviceRegistration
import com.arieldrop.app.core.model.UploadFileDraft
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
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
import java.lang.reflect.Proxy
import java.time.LocalDateTime

@OptIn(ExperimentalCoroutinesApi::class)
class ShareViewModelTest {
    private val dispatcher = StandardTestDispatcher()

    @Before
    fun setUp() = Dispatchers.setMain(dispatcher)

    @After
    fun tearDown() = Dispatchers.resetMain()

    private val bundle = BundleDto(
        id = "b1",
        title = "주말 여행 사진 모음",
        memo = null,
        createdAt = 1_000L,
        totalSize = 2_048L,
        fileCount = 2,
        archiveUrl = "/api/v1/bundles/b1/archive",
    )

    private val pending = DirectTransferDto(
        id = "in-1",
        senderName = "Tablet",
        targetDeviceId = "dev-1",
        status = DirectTransferStatus.PENDING,
        totalSize = 1L,
        fileCount = 1,
        createdAt = 1L,
        expiresAt = 2L,
    )

    // Transfer list

    @Test
    fun theLobbyOpensTheTabWithSomethingToDo() = runTest(dispatcher) {
        val backend = FakeShareBackend(shares = listOf(share("sh1")))
        val vm = viewModel(backend)
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.INBOX))
        assertEquals(TransferTab.SHARE, vm.state.value.transferTab)
        assertEquals("잠깐만요, 목록을 확인하고 있어요.", vm.state.value.dialogue.text)
        advanceUntilIdle()
        assertEquals(listOf("sh1"), vm.state.value.shares.items.map { it.id })
        assertEquals("지금 밖으로 열어 둔 링크예요. 다 썼으면 닫아요.", vm.state.value.dialogue.text)

        vm.onIntent(ArielIntent.SetTransferTab(TransferTab.RECEIVE))
        assertEquals("아직 도착한 직접 전송이 없어요.", vm.state.value.dialogue.text)
        vm.onIntent(ArielIntent.GoHome)
        advanceUntilIdle()

        backend.pending = listOf(pending)
        vm.onIntent(ArielIntent.HostStarted)
        advanceUntilIdle()
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.INBOX))
        advanceUntilIdle()
        assertEquals(TransferTab.RECEIVE, vm.state.value.transferTab)
        assertEquals("아직 안 받은 파일이 있어요. 여기서 바로 받을 수 있어요.", vm.state.value.dialogue.text)
    }

    @Test
    fun anUnapprovedDeviceSeesAnEmptyShareTab() = runTest(dispatcher) {
        val backend = FakeShareBackend(shares = listOf(share("sh1")), status = DeviceStatus.PENDING)
        val vm = viewModel(backend)
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.INBOX))
        runCurrent()
        assertEquals(TransferTab.SHARE, vm.state.value.transferTab)
        assertEquals("밖으로 열어 둔 링크가 없어요.", vm.state.value.dialogue.text)
        assertEquals(0, backend.listCalls)
        vm.onIntent(ArielIntent.HostStopped)
    }

    @Test
    fun aListThatFailsToLoadSaysSo() = runTest(dispatcher) {
        val backend = FakeShareBackend(failure = IOException("offline"))
        val vm = viewModel(backend)
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.INBOX))
        advanceUntilIdle()
        assertEquals("네트워크 오류가 발생했습니다", vm.state.value.shares.errorMessage)
        assertFalse(vm.state.value.shares.isLoading)

        backend.failure = null
        vm.onIntent(ArielIntent.RefreshTransfers)
        assertTrue(vm.state.value.shares.isRefreshing)
        advanceUntilIdle()
        assertNull(vm.state.value.shares.errorMessage)
        assertFalse(vm.state.value.shares.isRefreshing)
        assertEquals("밖으로 열어 둔 링크가 없어요.", vm.state.value.dialogue.text)
    }

    // Making a link

    @Test
    fun aLinkIsMadeFromTheTypedValues() = runTest(dispatcher) {
        val backend = FakeShareBackend()
        val vm = viewModel(backend, route = ScreenRoute.DOWNLOAD)

        vm.onIntent(ArielIntent.OpenShareForm(bundle))
        advanceUntilIdle()
        assertEquals("b1", vm.state.value.shares.form?.bundleId)
        vm.onIntent(ArielIntent.SetShareExpiry(ShareExpiry.CUSTOM))
        vm.onIntent(ArielIntent.ShareExpiryInputChanged("3일"))
        vm.onIntent(ArielIntent.SetShareExpiryUnit(ShareExpiryUnit.DAYS))
        vm.onIntent(ArielIntent.SetShareLimit(ShareLimit.CUSTOM))
        vm.onIntent(ArielIntent.ShareLimitInputChanged("10"))
        vm.onIntent(ArielIntent.SetSharePasswordOn(true))
        vm.onIntent(ArielIntent.SharePasswordChanged("1".repeat(40)))
        assertEquals("3", vm.state.value.shares.form?.expiryInput)
        assertEquals(32, vm.state.value.shares.form?.password?.length)

        vm.onIntent(ArielIntent.SubmitShareForm)
        assertTrue(vm.state.value.shares.form!!.isBusy)
        vm.onIntent(ArielIntent.SubmitShareForm)
        vm.onIntent(ArielIntent.ShareLimitInputChanged("11"))
        advanceUntilIdle()
        assertEquals("Sent once", listOf("b1 259200 10 ${"1".repeat(32)}"), backend.created)
        assertNull(vm.state.value.shares.form)
        assertEquals("new", vm.state.value.shares.created?.id)
        vm.onIntent(ArielIntent.CloseShareSheet)
        assertNull(vm.state.value.shares.created)
    }

    @Test
    fun aPasswordThatIsOffIsNotSent() = runTest(dispatcher) {
        val backend = FakeShareBackend()
        val vm = viewModel(backend, route = ScreenRoute.DOWNLOAD)
        vm.onIntent(ArielIntent.OpenShareForm(bundle))
        vm.onIntent(ArielIntent.SetShareLimit(ShareLimit.UNLIMITED))
        vm.onIntent(ArielIntent.SetSharePasswordOn(true))
        vm.onIntent(ArielIntent.SharePasswordChanged("1225"))
        vm.onIntent(ArielIntent.SetSharePasswordOn(false))
        vm.onIntent(ArielIntent.SubmitShareForm)
        advanceUntilIdle()
        assertEquals(listOf("b1 86400 null null"), backend.created)
    }

    @Test
    fun withoutAnAddressTheSettingsAreOffered() = runTest(dispatcher) {
        val backend = FakeShareBackend(address = defaultAddress(url = null))
        val vm = viewModel(backend, route = ScreenRoute.DOWNLOAD)
        vm.onIntent(ArielIntent.OpenShareForm(bundle))
        advanceUntilIdle()
        assertNull(vm.state.value.shares.form)
        assertTrue(vm.state.value.shares.needsAddress)

        vm.onIntent(ArielIntent.OpenShareAddressSettings)
        advanceUntilIdle()
        assertEquals(ScreenRoute.SETTINGS, vm.state.value.route)
        assertFalse(vm.state.value.shares.needsAddress)
        assertEquals(ShareAddressMode.CUSTOM, vm.state.value.shareAddress.tab)
        assertTrue(vm.state.value.shareAddress.focusInput)

        // The server has learned its address meanwhile.
        backend.address = defaultAddress()
        vm.onIntent(ArielIntent.Navigate(ScreenRoute.DOWNLOAD))
        vm.onIntent(ArielIntent.OpenShareForm(bundle))
        advanceUntilIdle()
        assertNotNull(vm.state.value.shares.form)
    }

    @Test
    fun aRefusedLinkKeepsTheSheetAndItsValues() = runTest(dispatcher) {
        val backend = FakeShareBackend()
        val vm = viewModel(backend, route = ScreenRoute.DOWNLOAD)
        vm.onIntent(ArielIntent.OpenShareForm(bundle))
        vm.onIntent(ArielIntent.SetShareLimit(ShareLimit.FIVE_TIMES))
        backend.failure = IOException("offline")
        vm.onIntent(ArielIntent.SubmitShareForm)
        advanceUntilIdle()
        val form = vm.state.value.shares.form!!
        assertEquals("네트워크 오류가 발생했습니다", form.errorMessage)
        assertEquals(ShareLimit.FIVE_TIMES, form.limit)
        assertTrue(form.canSubmit)

        backend.failure = ArielApiException(409, "SHARE_ADDRESS_MISSING", "missing")
        vm.onIntent(ArielIntent.SubmitShareForm)
        advanceUntilIdle()
        assertNull(vm.state.value.shares.form)
        assertTrue(vm.state.value.shares.needsAddress)
    }

    @Test
    fun aSheetThatWasLeftDoesNotComeBack() = runTest(dispatcher) {
        val backend = FakeShareBackend()
        val vm = viewModel(backend, route = ScreenRoute.DOWNLOAD)
        vm.onIntent(ArielIntent.OpenShareForm(bundle))
        vm.onIntent(ArielIntent.SubmitShareForm)
        vm.onIntent(ArielIntent.GoHome)
        advanceUntilIdle()
        assertEquals(1, backend.created.size)
        assertNull(vm.state.value.shares.created)
    }

    // Changing and revoking links

    @Test
    fun aLinkIsChangedAndStaysInItsPlace() = runTest(dispatcher) {
        val backend = FakeShareBackend(shares = listOf(share("sh1", max = 5, used = 1), share("sh2")))
        val vm = viewModel(backend, route = ScreenRoute.INBOX)
        vm.onIntent(ArielIntent.EditShare("sh1"))
        vm.onIntent(ArielIntent.SetShareLimit(ShareLimit.ONCE))
        assertFalse(vm.state.value.shares.form!!.canSubmit)
        vm.onIntent(ArielIntent.ToggleShareReset)
        vm.onIntent(ArielIntent.SubmitShareForm)
        dispatcher.scheduler.runCurrent()
        assertEquals(listOf("sh1" to ShareChange(maxDownloads = NewValue(1), resetDownloads = true)), backend.changed)
        assertNull(vm.state.value.shares.form)
        assertEquals(listOf("sh1", "sh2"), vm.state.value.shares.items.map { it.id })
        assertEquals(1, vm.state.value.shares.items.first().maxDownloads)
        assertEquals("바꿔 뒀어요. 링크는 그대로 쓰면 돼요.", vm.state.value.dialogue.text)
        advanceUntilIdle()
        assertEquals("지금 밖으로 열어 둔 링크예요. 다 썼으면 닫아요.", vm.state.value.dialogue.text)
    }

    @Test
    fun aLimitThatWasUsedUpMeanwhileShowsTheNewNumbers() = runTest(dispatcher) {
        val backend = FakeShareBackend(shares = listOf(share("sh1", max = 10, used = 1)))
        val vm = viewModel(backend, route = ScreenRoute.INBOX)
        vm.onIntent(ArielIntent.EditShare("sh1"))
        vm.onIntent(ArielIntent.SetShareLimit(ShareLimit.FIVE_TIMES))
        backend.shares = listOf(share("sh1", max = 10, used = 6))
        backend.failureOnce = ArielApiException(409, "SHARE_LIMIT_BELOW_USED", "used")
        vm.onIntent(ArielIntent.SubmitShareForm)
        advanceUntilIdle()
        val form = vm.state.value.shares.form!!
        assertEquals(6, form.usedDownloads)
        assertTrue(form.isLimitBelowUsed)
        assertEquals("이미 받은 횟수보다 크게 입력해 주세요", form.errorMessage)
    }

    @Test
    fun aLinkThatIsGoneLeavesTheList() = runTest(dispatcher) {
        val backend = FakeShareBackend(shares = listOf(share("sh1"), share("sh2")))
        val vm = viewModel(backend, route = ScreenRoute.INBOX)
        vm.onIntent(ArielIntent.EditShare("sh1"))
        vm.onIntent(ArielIntent.SetShareExpiry(ShareExpiry.ONE_HOUR))
        backend.failureOnce = ArielApiException(404, "SHARE_NOT_FOUND", "gone")
        vm.onIntent(ArielIntent.SubmitShareForm)
        advanceUntilIdle()
        assertNull(vm.state.value.shares.form)
        assertEquals(listOf("sh2"), vm.state.value.shares.items.map { it.id })
        assertEquals("공유 링크를 찾을 수 없습니다", vm.state.value.shares.changeError)
    }

    @Test
    fun aLinkIsRevokedOnlyAfterTheQuestion() = runTest(dispatcher) {
        val backend = FakeShareBackend(shares = listOf(share("sh1")))
        val vm = viewModel(backend, route = ScreenRoute.INBOX)
        vm.onIntent(ArielIntent.AskRevokeShare("sh1"))
        vm.onIntent(ArielIntent.CancelRevokeShare)
        vm.onIntent(ArielIntent.ConfirmRevokeShare)
        advanceUntilIdle()
        assertTrue(backend.deleted.isEmpty())

        vm.onIntent(ArielIntent.AskRevokeShare("sh1"))
        vm.onIntent(ArielIntent.ConfirmRevokeShare)
        assertNull(vm.state.value.shares.revokeTarget)
        assertEquals(setOf("sh1"), vm.state.value.shares.revokingIds)
        dispatcher.scheduler.runCurrent()
        assertEquals(listOf("sh1"), backend.deleted)
        assertTrue(vm.state.value.shares.items.isEmpty())
        assertTrue(vm.state.value.shares.revokingIds.isEmpty())
        assertEquals("링크를 닫았어요. 이제 아무도 못 열어요.", vm.state.value.dialogue.text)
        advanceUntilIdle()
        assertEquals("밖으로 열어 둔 링크가 없어요.", vm.state.value.dialogue.text)
    }

    @Test
    fun aFailedRevocationKeepsTheLink() = runTest(dispatcher) {
        val backend = FakeShareBackend(shares = listOf(share("sh1")))
        val vm = viewModel(backend, route = ScreenRoute.INBOX)
        backend.failureOnce = IOException("offline")
        vm.onIntent(ArielIntent.AskRevokeShare("sh1"))
        vm.onIntent(ArielIntent.ConfirmRevokeShare)
        advanceUntilIdle()
        assertEquals(1, vm.state.value.shares.items.size)
        assertEquals("네트워크 오류가 발생했습니다", vm.state.value.shares.changeError)
        assertEquals("지금 밖으로 열어 둔 링크예요. 다 썼으면 닫아요.", vm.state.value.dialogue.text)
    }

    // Address of the links

    @Test
    fun aDomainIsCheckedAndThenStored() = runTest(dispatcher) {
        val backend = FakeShareBackend()
        val vm = viewModel(backend, route = ScreenRoute.SETTINGS)
        assertEquals(ShareAddressMode.DEFAULT, vm.state.value.shareAddress.tab)
        vm.onIntent(ArielIntent.SetShareAddressTab(ShareAddressMode.CUSTOM))
        vm.onIntent(ArielIntent.ShareAddressInputChanged("$DOMAIN/"))
        vm.onIntent(ArielIntent.SaveShareAddress)
        assertEquals(ShareAddressCheck.CHECKING, vm.state.value.shareAddress.check)
        assertEquals("The address is shown as it is stored", DOMAIN, vm.state.value.shareAddress.text)
        dispatcher.scheduler.runCurrent()
        assertEquals(listOf("check $DOMAIN", "custom $DOMAIN check-1"), backend.addressRequests)
        val card = vm.state.value.shareAddress
        assertTrue(card.isVerified)
        assertFalse(card.isSaving)
        assertNull(card.check)
        assertEquals("바꿔 뒀어요. 이제 링크는 이 주소로 나가요.", vm.state.value.dialogue.text)
        advanceUntilIdle()
    }

    @Test
    fun aCheckIsGivenUpWhenTheAddressChangesOrTheScreenIsLeft() = runTest(dispatcher) {
        val leaves = listOf<(ArielViewModel) -> Unit>(
            { it.onIntent(ArielIntent.ShareAddressInputChanged("$DOMAIN/2")) },
            { it.onIntent(ArielIntent.SetShareAddressTab(ShareAddressMode.DEFAULT)) },
            { it.onIntent(ArielIntent.GoHome) },
        )
        leaves.forEach { leave ->
            val backend = FakeShareBackend()
            val vm = viewModel(backend, route = ScreenRoute.SETTINGS)
            backend.checkGate = CompletableDeferred()
            vm.onIntent(ArielIntent.SetShareAddressTab(ShareAddressMode.CUSTOM))
            vm.onIntent(ArielIntent.ShareAddressInputChanged(DOMAIN))
            vm.onIntent(ArielIntent.SaveShareAddress)
            dispatcher.scheduler.runCurrent()
            leave(vm)
            backend.checkGate!!.complete(Unit)
            advanceUntilIdle()
            assertEquals("Nothing is stored", listOf("check $DOMAIN"), backend.addressRequests)
            assertNull(vm.state.value.shareAddress.check)
            assertEquals(ShareAddressMode.DEFAULT, vm.state.value.shareAddress.address?.mode)
        }
    }

    @Test
    fun anUnreachableDomainCanBeKept() = runTest(dispatcher) {
        val backend = FakeShareBackend()
        val vm = viewModel(backend, route = ScreenRoute.SETTINGS)
        vm.onIntent(ArielIntent.SetShareAddressTab(ShareAddressMode.CUSTOM))
        vm.onIntent(ArielIntent.ShareAddressInputChanged(DOMAIN))
        mapOf("private" to ShareAddressCheck.PRIVATE, "other" to ShareAddressCheck.OTHER).forEach { (reason, check) ->
            backend.failureOnce = unreachable(reason)
            vm.onIntent(ArielIntent.SaveShareAddress)
            advanceUntilIdle()
            assertEquals(check, vm.state.value.shareAddress.check)
            assertEquals(ShareAddressMode.DEFAULT, vm.state.value.shareAddress.address?.mode)
        }

        backend.addressRequests.clear()
        vm.onIntent(ArielIntent.KeepShareAddress)
        advanceUntilIdle()
        assertEquals(listOf("custom $DOMAIN null"), backend.addressRequests)
        val card = vm.state.value.shareAddress
        assertTrue(card.isInUse && !card.isVerified)
        assertFalse(card.hasFailed)
    }

    @Test
    fun otherFailuresOfACheckAreNoVerdict() = runTest(dispatcher) {
        val backend = FakeShareBackend()
        val vm = viewModel(backend, route = ScreenRoute.SETTINGS)
        vm.onIntent(ArielIntent.SetShareAddressTab(ShareAddressMode.CUSTOM))
        vm.onIntent(ArielIntent.ShareAddressInputChanged(DOMAIN))
        backend.failureOnce = ArielApiException(429, "SHARE_ADDRESS_CHECK_LIMIT", "limit")
        vm.onIntent(ArielIntent.SaveShareAddress)
        advanceUntilIdle()
        val card = vm.state.value.shareAddress
        assertFalse(card.hasFailed)
        assertEquals("요청이 너무 많습니다. 잠시 후 다시 시도하세요 (429)", card.errorMessage)
        assertTrue(card.canSave)
    }

    @Test
    fun theAddressOfTheServerIsUsedRightAway() = runTest(dispatcher) {
        val backend = FakeShareBackend(address = customAddress(DOMAIN))
        val vm = viewModel(backend, route = ScreenRoute.SETTINGS)
        assertEquals(ShareAddressMode.CUSTOM, vm.state.value.shareAddress.tab)

        backend.failureOnce = IOException("offline")
        vm.onIntent(ArielIntent.SetShareAddressTab(ShareAddressMode.DEFAULT))
        advanceUntilIdle()
        assertEquals("The domain is still in use", ShareAddressMode.CUSTOM, vm.state.value.shareAddress.tab)
        assertEquals("네트워크 오류가 발생했습니다", vm.state.value.shareAddress.errorMessage)

        backend.addressRequests.clear()
        vm.onIntent(ArielIntent.SetShareAddressTab(ShareAddressMode.DEFAULT))
        dispatcher.scheduler.runCurrent()
        assertEquals(listOf("default false"), backend.addressRequests)
        assertEquals("기본 주소로 돌려놨어요. 링크도 그 주소로 나가요.", vm.state.value.dialogue.text)
        advanceUntilIdle()
        vm.onIntent(ArielIntent.SetShareAddressTab(ShareAddressMode.CUSTOM))
        assertEquals("The stored domain is still there", DOMAIN, vm.state.value.shareAddress.text)
    }

    @Test
    fun anEmptyDomainForgetsTheStoredOne() = runTest(dispatcher) {
        val backend = FakeShareBackend(address = customAddress(DOMAIN).copy(defaultUrl = null))
        val vm = viewModel(backend, route = ScreenRoute.SETTINGS)
        vm.onIntent(ArielIntent.ShareAddressInputChanged(""))
        vm.onIntent(ArielIntent.SaveShareAddress)
        dispatcher.scheduler.runCurrent()
        assertEquals(listOf("default true"), backend.addressRequests)
        assertEquals("기본 주소는 아직 몰라요. 정해질 때까지 공유는 못 해요.", vm.state.value.dialogue.text)
        assertEquals(ShareAddressMode.DEFAULT, vm.state.value.shareAddress.tab)
        assertEquals("", vm.state.value.shareAddress.text)
        advanceUntilIdle()
    }

    private fun TestScope.viewModel(backend: FakeShareBackend, route: ScreenRoute? = null): ArielViewModel {
        val vm = ArielViewModel(
            keyStore = object : DeviceKeyStore {
                override fun getOrCreatePublicKey() = PublicKeyInfo("pub", "fp-1")
                override fun sign(data: ByteArray) = "sig"
            },
            preferencesStore = FakePrefs(backend.status),
            backendClient = backend,
            dialogueEngine = object : DialogueEnginePort {
                override fun nextTapLine(now: LocalDateTime) = DialogueLine(ArielExpression.DEFAULT, "안녕")
                override fun actionLine(action: DialogueAction) = DialogueLine(ArielExpression.DEFAULT, action.name)
            },
            uploadSourceReader = object : UploadSourceReader {
                override fun openInputStream(draft: UploadFileDraft) = ByteArrayInputStream(ByteArray(0))
            },
            downloadDestination = object : DownloadDestination {
                override suspend fun saveStream(
                    suggestedFileName: String,
                    mimeType: String,
                    contentLength: Long,
                    source: InputStream,
                    onProgress: (Long) -> Unit,
                ) = SavedFileResult(suggestedFileName, "Download")
            },
            ioDispatcher = dispatcher,
        )
        if (backend.status == DeviceStatus.APPROVED) advanceUntilIdle() else runCurrent()
        if (route != null) {
            vm.onIntent(ArielIntent.Navigate(route))
            advanceUntilIdle()
        }
        return vm
    }

    private class FakePrefs(private val status: DeviceStatus) : DevicePreferencesStore {
        override fun getServerUrl() = "https://drop.example.com"
        override fun setServerUrl(url: String) = Unit
        override fun getDeviceName() = "Phone"
        override fun setDeviceName(name: String) = Unit
        override fun getDeviceRegistration(serverUrl: String) =
            StoredDeviceRegistration("dev-1", "Phone", "fp-1", status)
        override fun saveDeviceRegistration(serverUrl: String, registration: StoredDeviceRegistration) = Unit
        override fun clearDeviceRegistration(serverUrl: String) = Unit
    }

    /** Everything these tests do not need fails. */
    private class FakeShareBackend(
        var shares: List<ShareDto> = emptyList(),
        var address: ShareAddressDto = defaultAddress(),
        val status: DeviceStatus = DeviceStatus.APPROVED,
        /** Refuses every request about links. */
        var failure: Exception? = null,
    ) : ArielBackendClient by unusedBackend() {
        var pending: List<DirectTransferDto> = emptyList()
        var failureOnce: Exception? = null
        var checkGate: CompletableDeferred<Unit>? = null
        var listCalls = 0
        val created = mutableListOf<String>()
        val changed = mutableListOf<Pair<String, ShareChange>>()
        val deleted = mutableListOf<String>()
        val addressRequests = mutableListOf<String>()

        private fun failIfAsked() {
            failureOnce?.let {
                failureOnce = null
                throw it
            }
            failure?.let { throw it }
        }

        override suspend fun getDeviceMe(serverUrl: String, deviceId: String) =
            PublicDeviceDto("dev-1", "Phone", null, "fp-1", status, 1L)

        override suspend fun probeExternalListener(serverUrl: String) = false

        override suspend fun listStorages(serverUrl: String, deviceId: String) = StorageListResponse(
            listOf(StorageDto("s1", "기본", 0L, 1_000L, 1_000L, 0, 0, limitBytes = 1_000L)),
            ServerCapacityDto(1_000L, 1_000L, 0L, 0L),
        )

        override suspend fun listBundles(
            serverUrl: String,
            deviceId: String,
            storageId: String?,
            limit: Int,
            offset: Int,
        ) = BundleListResponse(emptyList(), 0, limit, offset)

        override suspend fun markStorageSeen(serverUrl: String, deviceId: String, storageId: String) = Unit
        override suspend fun listPendingDirectTransfers(serverUrl: String, deviceId: String) = pending
        override suspend fun getDirectTransferInbox(serverUrl: String, deviceId: String) =
            DirectTransferInboxResponse(pending = pending)

        override suspend fun listShares(serverUrl: String, deviceId: String): ShareListResponse {
            listCalls++
            failIfAsked()
            return ShareListResponse(shares, now = System.currentTimeMillis())
        }

        override suspend fun createShare(
            serverUrl: String,
            deviceId: String,
            bundleId: String,
            expiresInSec: Long,
            maxDownloads: Int?,
            password: String?,
        ): ShareDto {
            failIfAsked()
            created += "$bundleId $expiresInSec $maxDownloads $password"
            return share("new")
        }

        override suspend fun updateShare(
            serverUrl: String,
            deviceId: String,
            shareId: String,
            change: ShareChange,
        ): ShareDto {
            failIfAsked()
            changed += shareId to change
            val old = shares.first { it.id == shareId }
            val new = old.copy(maxDownloads = change.maxDownloads.let { if (it == null) old.maxDownloads else it.value })
            shares = shares.map { if (it.id == shareId) new else it }
            return new
        }

        override suspend fun deleteShare(serverUrl: String, deviceId: String, shareId: String) {
            failIfAsked()
            deleted += shareId
            shares = shares.filterNot { it.id == shareId }
        }

        override suspend fun getShareAddress(serverUrl: String, deviceId: String): ShareAddressDto {
            failIfAsked()
            return address
        }

        override suspend fun checkShareAddress(
            serverUrl: String,
            deviceId: String,
            url: String,
        ): CheckShareAddressResponse {
            addressRequests += "check $url"
            checkGate?.await()
            failIfAsked()
            return CheckShareAddressResponse(url, "check-1")
        }

        override suspend fun useDefaultShareAddress(
            serverUrl: String,
            deviceId: String,
            forgetCustom: Boolean,
        ): ShareAddressDto {
            addressRequests += "default $forgetCustom"
            failIfAsked()
            address = address.copy(
                mode = ShareAddressMode.DEFAULT,
                customUrl = address.customUrl.takeUnless { forgetCustom },
                url = address.defaultUrl,
            )
            return address
        }

        override suspend fun useCustomShareAddress(
            serverUrl: String,
            deviceId: String,
            url: String,
            checkId: String?,
        ): ShareAddressDto {
            addressRequests += "custom $url $checkId"
            failIfAsked()
            address = customAddress(url).copy(verified = checkId != null)
            return address
        }
    }

    private companion object {
        const val DOMAIN = "https://files.example.com/share"
        const val DEFAULT_URL = "https://drop.example.com:10000/share"
        const val TARGET = "http://127.0.0.1:8781"

        fun unusedBackend(): ArielBackendClient = Proxy.newProxyInstance(
            ArielBackendClient::class.java.classLoader,
            arrayOf(ArielBackendClient::class.java),
        ) { _, method, _ -> throw UnsupportedOperationException(method.name) } as ArielBackendClient

        fun defaultAddress(url: String? = DEFAULT_URL) =
            ShareAddressDto(defaultUrl = url, mode = ShareAddressMode.DEFAULT, url = url, connectTarget = TARGET)

        fun customAddress(url: String) = ShareAddressDto(
            defaultUrl = DEFAULT_URL,
            mode = ShareAddressMode.CUSTOM,
            customUrl = url,
            verified = true,
            url = url,
            connectTarget = TARGET,
        )

        fun unreachable(reason: String): ArielApiException {
            val address: JsonElement = buildJsonObject {
                put("defaultUrl", DEFAULT_URL)
                put("mode", "default")
                put("url", DEFAULT_URL)
                put("connectTarget", TARGET)
            }
            return ArielApiException(
                422,
                "SHARE_ADDRESS_UNREACHABLE",
                "unreachable",
                buildJsonObject {
                    put("reason", JsonPrimitive(reason))
                    put("address", address)
                },
            )
        }

        fun share(id: String, max: Int? = 1, used: Int = 0) = ShareDto(
            id = id,
            code = "code-$id",
            url = "$DEFAULT_URL/code-$id",
            bundleId = "b1",
            title = "제목",
            bundleCreatedAt = 1L,
            fileCount = 1,
            totalSize = 1L,
            createdAt = 1L,
            expiresAt = System.currentTimeMillis() + 3_600_000L,
            maxDownloads = max,
            usedDownloads = used,
            hasPassword = false,
        )
    }
}
