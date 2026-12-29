@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package com.arieldrop.app.ui.state

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import com.arieldrop.app.core.contracts.AppUpdateInstaller
import com.arieldrop.app.core.contracts.ArielBackendClient
import com.arieldrop.app.core.contracts.DeviceKeyStore
import com.arieldrop.app.core.contracts.DevicePreferencesStore
import com.arieldrop.app.core.contracts.DialogueEnginePort
import com.arieldrop.app.core.contracts.DownloadDestination
import com.arieldrop.app.core.contracts.UploadSourceReader
import com.arieldrop.app.core.model.AppReleaseDto
import com.arieldrop.app.core.model.AppUpdateCheckResponse
import com.arieldrop.app.core.model.ArielApiException
import com.arieldrop.app.core.model.ArielExpression
import com.arieldrop.app.core.model.BatchDeleteBundlesResponse
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.BundleListResponse
import com.arieldrop.app.core.model.CreateStorageResponse
import com.arieldrop.app.core.model.DeleteBundleResponse
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DialogueAction
import com.arieldrop.app.core.model.DialogueLine
import com.arieldrop.app.core.model.DirectTransferInboxResponse
import com.arieldrop.app.core.model.EvictionDto
import com.arieldrop.app.core.model.PendingAppUpdateInstall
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
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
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
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import java.time.LocalDateTime

class AppUpdateViewModelTest {
    private val dispatcher = StandardTestDispatcher()
    private val store = ViewModelStore()
    private lateinit var tempDir: File
    private lateinit var prefs: UpdateFakePrefs
    private lateinit var backend: UpdateFakeBackend
    private lateinit var installer: FakeAppUpdateInstaller

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        tempDir = Files.createTempDirectory("ariel-update-vm-test").toFile()
        prefs = UpdateFakePrefs()
        backend = UpdateFakeBackend()
        installer = FakeAppUpdateInstaller(tempDir)
    }

    @After
    fun tearDown() {
        store.clear()
        Dispatchers.resetMain()
        tempDir.deleteRecursively()
    }

    private fun vmTest(block: suspend TestScope.() -> Unit) = runTest(dispatcher) {
        try {
            block()
        } finally {
            store.clear()
        }
    }

    private fun createApprovedVm(
        currentVersionCode: Int = 1,
        currentVersionName: String = "1.0.0",
    ): ArielViewModel {
        prefs.registrations[SERVER_URL] = StoredDeviceRegistration(
            deviceId = DEVICE_ID,
            deviceName = "Pixel",
            fingerprint = "fp-1",
            status = DeviceStatus.APPROVED,
        )
        val factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T = ArielViewModel(
                keyStore = object : DeviceKeyStore {
                    override fun getOrCreatePublicKey() = PublicKeyInfo("spki", "fp-1")
                    override fun sign(data: ByteArray) = "sig"
                },
                preferencesStore = prefs,
                backendClient = backend,
                dialogueEngine = object : DialogueEnginePort {
                    override fun nextTapLine(now: LocalDateTime) = DialogueLine(ArielExpression.DEFAULT, "안녕")
                    override fun actionLine(action: DialogueAction) = DialogueLine(ArielExpression.SMILE, action.name)
                },
                uploadSourceReader = object : UploadSourceReader {
                    override fun openInputStream(draft: UploadFileDraft): InputStream = ByteArrayInputStream(ByteArray(0))
                },
                downloadDestination = object : DownloadDestination {
                    override suspend fun saveStream(
                        suggestedFileName: String,
                        mimeType: String,
                        contentLength: Long,
                        source: InputStream,
                        onProgress: (Long) -> Unit,
                    ) = SavedFileResult(suggestedFileName, "Downloads")
                },
                ioDispatcher = dispatcher,
                appUpdateInstaller = installer,
                currentVersionCode = currentVersionCode,
                currentVersionName = currentVersionName,
            ) as T
        }
        return ViewModelProvider(store, factory)[ArielViewModel::class.java]
    }

    @Test
    fun autoCheckOnApprovedStartupSurfacesNewerReleaseBanner() = vmTest {
        backend.updateResponse = AppUpdateCheckResponse(available = true, release = sampleRelease(versionCode = 2))

        val vm = createApprovedVm(currentVersionCode = 1)
        advanceUntilIdle()

        val update = vm.state.value.appUpdate
        assertEquals(1, backend.checkCalls)
        assertTrue(update.hasUpdate)
        assertTrue(update.showLobbyBanner)
        assertEquals(2, update.availableRelease?.versionCode)
        assertNull(vm.state.value.errorMessage)
        assertEquals(listOf<Int?>(2), installer.cleanupCalls)
    }

    @Test
    fun autoCheckFailureStaysSilentOnLobbyWhileManualCheckShowsError() = vmTest {
        backend.checkError = IOException("offline")

        val vm = createApprovedVm(currentVersionCode = 1)
        advanceUntilIdle()

        assertNull(vm.state.value.errorMessage)
        assertNull(vm.state.value.appUpdate.errorMessage)
        assertFalse(vm.state.value.appUpdate.showLobbyBanner)

        vm.onIntent(ArielIntent.CheckForAppUpdate)
        advanceUntilIdle()

        assertEquals("업데이트 정보를 확인하지 못했습니다", vm.state.value.appUpdate.errorMessage)
    }

    @Test
    fun sameOrOlderServerVersionCleansCacheAndReportsUpToDateOnManualCheck() = vmTest {
        backend.updateResponse = AppUpdateCheckResponse(available = true, release = sampleRelease(versionCode = 2))

        val vm = createApprovedVm(currentVersionCode = 2, currentVersionName = "1.1.0")
        advanceUntilIdle()

        assertFalse(vm.state.value.appUpdate.hasUpdate)
        assertFalse(vm.state.value.appUpdate.showLobbyBanner)
        assertTrue(installer.cleanupCalls.contains(null))

        vm.onIntent(ArielIntent.CheckForAppUpdate)
        advanceUntilIdle()

        assertEquals("이미 최신 버전이에요.", vm.state.value.appUpdate.statusMessage)
    }

    @Test
    fun dismissBannerHidesLobbyBannerUntilManualRecheck() = vmTest {
        backend.updateResponse = AppUpdateCheckResponse(available = true, release = sampleRelease(versionCode = 3))

        val vm = createApprovedVm(currentVersionCode = 1)
        advanceUntilIdle()
        assertTrue(vm.state.value.appUpdate.showLobbyBanner)

        vm.onIntent(ArielIntent.DismissUpdateBanner)
        assertFalse(vm.state.value.appUpdate.showLobbyBanner)
        assertNotNull(vm.state.value.appUpdate.availableRelease)

        vm.onIntent(ArielIntent.CheckForAppUpdate)
        advanceUntilIdle()
        assertTrue(vm.state.value.appUpdate.showLobbyBanner)
    }

    @Test
    fun startUpdateDownloadsAndLaunchesInstallerThenReusesVerifiedCache() = vmTest {
        val release = sampleRelease(versionCode = 2)
        backend.updateResponse = AppUpdateCheckResponse(available = true, release = release)
        installer.canInstall = true

        val vm = createApprovedVm(currentVersionCode = 1)
        advanceUntilIdle()

        vm.onIntent(ArielIntent.StartAppUpdate)
        advanceUntilIdle()

        val firstEffect = withTimeoutOrNull(1_000) { vm.effects.first() }
        assertTrue(firstEffect is ArielEffect.LaunchApkInstaller)
        assertEquals(installer.apkFileFor(2).absolutePath, (firstEffect as ArielEffect.LaunchApkInstaller).apkPath)
        assertEquals(1, backend.downloadCalls)

        // Second tap reuses verified cached APK without downloading again.
        installer.verifiedVersions += 2
        vm.onIntent(ArielIntent.StartAppUpdate)
        advanceUntilIdle()

        val secondEffect = withTimeoutOrNull(1_000) { vm.effects.first() }
        assertTrue(secondEffect is ArielEffect.LaunchApkInstaller)
        assertEquals(1, backend.downloadCalls)
    }

    @Test
    fun missingInstallPermissionOpensSettingsAndResumesInstallOnGrant() = vmTest {
        backend.updateResponse = AppUpdateCheckResponse(available = true, release = sampleRelease(versionCode = 2))
        installer.canInstall = false

        val vm = createApprovedVm(currentVersionCode = 1)
        advanceUntilIdle()

        vm.onIntent(ArielIntent.StartAppUpdate)
        advanceUntilIdle()

        val permEffect = withTimeoutOrNull(1_000) { vm.effects.first() }
        assertEquals(ArielEffect.RequestInstallPackagesPermission, permEffect)
        assertTrue(vm.state.value.appUpdate.awaitingInstallPermission)

        // User grants permission in system settings and returns with cached APK still verified.
        installer.canInstall = true
        installer.verifiedVersions += 2
        vm.onIntent(ArielIntent.InstallPermissionResult)
        advanceUntilIdle()

        val installEffect = withTimeoutOrNull(1_000) { vm.effects.first() }
        assertTrue(installEffect is ArielEffect.LaunchApkInstaller)
        assertFalse(vm.state.value.appUpdate.awaitingInstallPermission)
        assertNull(prefs.pendingInstall)
    }

    @Test
    fun startUpdateRefetchesNewerReleasePublishedSinceInitialCheck() = vmTest {
        backend.updateResponse = AppUpdateCheckResponse(available = true, release = sampleRelease(versionCode = 2))
        val vm = createApprovedVm(currentVersionCode = 1)
        advanceUntilIdle()
        assertEquals(2, vm.state.value.appUpdate.availableRelease?.versionCode)

        // Newer v3 is published on the server before user taps Update.
        backend.updateResponse = AppUpdateCheckResponse(available = true, release = sampleRelease(versionCode = 3))
        vm.onIntent(ArielIntent.StartAppUpdate)
        advanceUntilIdle()

        val effect = withTimeoutOrNull(1_000) { vm.effects.first() }
        assertTrue(effect is ArielEffect.LaunchApkInstaller)
        assertEquals(installer.apkFileFor(3).absolutePath, (effect as ArielEffect.LaunchApkInstaller).apkPath)
        assertEquals(3, vm.state.value.appUpdate.availableRelease?.versionCode)
    }

    @Test
    fun startUpdateCancelsInFlightUpdateCheckToPreventCleanupRace() = vmTest {
        backend.updateResponse = AppUpdateCheckResponse(available = true, release = sampleRelease(versionCode = 2))
        val vm = createApprovedVm(currentVersionCode = 1)
        advanceUntilIdle()

        val checkGate = CompletableDeferred<Unit>()
        backend.checkGate = checkGate
        vm.onIntent(ArielIntent.CheckForAppUpdate)
        runCurrent()
        assertTrue(vm.state.value.appUpdate.isChecking)

        // Start download while manual check is still suspended.
        backend.checkGate = null
        vm.onIntent(ArielIntent.StartAppUpdate)
        advanceUntilIdle()

        assertFalse(vm.state.value.appUpdate.isChecking)
        val effect = withTimeoutOrNull(1_000) { vm.effects.first() }
        assertTrue(effect is ArielEffect.LaunchApkInstaller)
    }

    @Test
    fun pendingInstallPersistedAcrossProcessRestartResumesAutomatically() = vmTest {
        val release = sampleRelease(versionCode = 2)
        prefs.pendingInstall = PendingAppUpdateInstall(release.versionCode, release.versionName, release.sha256)
        installer.canInstall = true
        installer.verifiedVersions += 2

        val vm = createApprovedVm(currentVersionCode = 1)
        advanceUntilIdle()

        val effect = withTimeoutOrNull(1_000) { vm.effects.first() }
        assertTrue(effect is ArielEffect.LaunchApkInstaller)
        assertEquals(installer.apkFileFor(2).absolutePath, (effect as ArielEffect.LaunchApkInstaller).apkPath)
        assertNull(prefs.pendingInstall)
    }

    @Test
    fun installerLaunchFailureReportsErrorMessage() = vmTest {
        backend.updateResponse = AppUpdateCheckResponse(available = true, release = sampleRelease(versionCode = 2))
        val vm = createApprovedVm(currentVersionCode = 1)
        advanceUntilIdle()

        vm.onIntent(ArielIntent.StartAppUpdate)
        advanceUntilIdle()
        assertTrue(withTimeoutOrNull(1_000) { vm.effects.first() } is ArielEffect.LaunchApkInstaller)

        vm.onIntent(ArielIntent.ApkInstallerLaunchFailed)
        assertEquals("설치 창을 열지 못했습니다", vm.state.value.appUpdate.errorMessage)
        assertNull(vm.state.value.appUpdate.statusMessage)
    }

    @Test
    fun offlineStartupThenRefreshConnectionTriggersAutoUpdateCheck() = vmTest {
        backend.meError = IOException("offline")
        backend.updateResponse = AppUpdateCheckResponse(available = true, release = sampleRelease(versionCode = 2))

        val vm = createApprovedVm(currentVersionCode = 1)
        advanceUntilIdle()
        assertEquals(0, backend.checkCalls)

        backend.meError = null
        vm.onIntent(ArielIntent.RefreshConnection)
        advanceUntilIdle()

        assertEquals(1, backend.checkCalls)
        assertTrue(vm.state.value.appUpdate.hasUpdate)
    }

    @Test
    fun missingInstallPermissionReportsErrorWhenUserReturnsWithoutGranting() = vmTest {
        backend.updateResponse = AppUpdateCheckResponse(available = true, release = sampleRelease(versionCode = 2))
        installer.canInstall = false

        val vm = createApprovedVm(currentVersionCode = 1)
        advanceUntilIdle()

        vm.onIntent(ArielIntent.StartAppUpdate)
        advanceUntilIdle()
        assertEquals(ArielEffect.RequestInstallPackagesPermission, withTimeoutOrNull(1_000) { vm.effects.first() })

        vm.onIntent(ArielIntent.InstallPermissionResult)
        advanceUntilIdle()

        assertFalse(vm.state.value.appUpdate.awaitingInstallPermission)
        assertEquals("알 수 없는 앱 설치 권한이 허용되지 않았습니다", vm.state.value.appUpdate.errorMessage)
    }

    @Test
    fun cancelAppUpdateStopsActiveDownloadAndRestoresState() = vmTest {
        val gate = CompletableDeferred<Unit>()
        backend.updateResponse = AppUpdateCheckResponse(available = true, release = sampleRelease(versionCode = 2))
        backend.downloadGate = gate

        val vm = createApprovedVm(currentVersionCode = 1)
        advanceUntilIdle()

        vm.onIntent(ArielIntent.StartAppUpdate)
        runCurrent()
        assertTrue(vm.state.value.appUpdate.isDownloading)

        vm.onIntent(ArielIntent.CancelAppUpdate)
        advanceUntilIdle()

        assertFalse(vm.state.value.appUpdate.isDownloading)
        assertNull(vm.state.value.appUpdate.downloadProgress)
        assertEquals("업데이트 다운로드를 취소했어요.", vm.state.value.appUpdate.statusMessage)
    }

    @Test
    fun revokedDuringUpdateDownloadTransitionsDeviceToRevokedAndResetsUpdate() = vmTest {
        backend.updateResponse = AppUpdateCheckResponse(available = true, release = sampleRelease(versionCode = 2))
        backend.downloadError = ArielApiException(403, "DEVICE_REVOKED", "Device has been revoked")

        val vm = createApprovedVm(currentVersionCode = 1)
        advanceUntilIdle()

        vm.onIntent(ArielIntent.StartAppUpdate)
        advanceUntilIdle()

        assertEquals(DeviceStatus.REVOKED, vm.state.value.deviceStatus)
        assertEquals(ScreenRoute.CONNECTION, vm.state.value.route)
        assertNull(vm.state.value.appUpdate.availableRelease)
        assertFalse(vm.state.value.appUpdate.isDownloading)
    }

    private fun sampleRelease(versionCode: Int) = AppReleaseDto(
        versionCode = versionCode,
        versionName = "1.$versionCode.0",
        fileName = "arieldrop-v$versionCode.apk",
        sha256 = "a".repeat(64),
        size = 1_048_576L,
        changelog = "버그 수정 및 개선",
        publishedAt = 1_766_000_000_000L,
    )

    private companion object {
        const val SERVER_URL = "https://drop.example.test"
        const val DEVICE_ID = "dev-1"
    }

    private class FakeAppUpdateInstaller(private val baseDir: File) : AppUpdateInstaller {
        var canInstall: Boolean = true
        val verifiedVersions = mutableSetOf<Int>()
        val cleanupCalls = mutableListOf<Int?>()

        override fun canRequestPackageInstalls(): Boolean = canInstall
        override fun apkFileFor(versionCode: Int): File = File(baseDir, "arieldrop-v$versionCode.apk")
        override fun hasVerifiedApk(versionCode: Int, expectedSha256: String): Boolean =
            verifiedVersions.contains(versionCode)
        override fun cleanupStaleApks(keepVersionCode: Int?) {
            cleanupCalls += keepVersionCode
        }
    }

    private class UpdateFakePrefs : DevicePreferencesStore {
        var url: String = SERVER_URL
        var name: String = "Pixel"
        val registrations = mutableMapOf<String, StoredDeviceRegistration>()
        var pendingInstall: PendingAppUpdateInstall? = null

        override fun getServerUrl(): String = url
        override fun setServerUrl(url: String) {
            this.url = url
        }
        override fun getDeviceName(): String = name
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
        override fun getPendingAppUpdateInstall(): PendingAppUpdateInstall? = pendingInstall
        override fun savePendingAppUpdateInstall(pending: PendingAppUpdateInstall) {
            pendingInstall = pending
        }
        override fun clearPendingAppUpdateInstall() {
            pendingInstall = null
        }
    }

    private class UpdateFakeBackend : ArielBackendClient {
        var updateResponse = AppUpdateCheckResponse(available = false, release = null)
        var meError: Throwable? = null
        var checkError: Throwable? = null
        var checkGate: CompletableDeferred<Unit>? = null
        var downloadError: Throwable? = null
        var downloadGate: CompletableDeferred<Unit>? = null
        var checkCalls = 0
        var downloadCalls = 0

        override suspend fun registerDevice(
            serverUrl: String,
            deviceName: String,
            model: String?,
            publicKeyBase64: String,
        ) = PublicDeviceDto(DEVICE_ID, deviceName, model, "fp-1", DeviceStatus.APPROVED, 0L)

        override suspend fun getDeviceMe(serverUrl: String, deviceId: String): PublicDeviceDto {
            meError?.let { throw it }
            return PublicDeviceDto(deviceId, "Pixel", "Pixel", "fp-1", DeviceStatus.APPROVED, 0L)
        }

        override suspend fun getDirectTransferInbox(serverUrl: String, deviceId: String) = DirectTransferInboxResponse()

        override suspend fun listStorages(serverUrl: String, deviceId: String) =
            StorageListResponse(
                listOf(StorageDto("s1", "기본", 0L, 1000L, 1000L, 0, 0, limitBytes = 1000L)),
                ServerCapacityDto(1000L, 1000L, 0L, 0L),
            )

        override suspend fun createStorage(serverUrl: String, deviceId: String, name: String, maxBytes: Long): CreateStorageResponse = error("unused")
        override suspend fun updateStorage(serverUrl: String, deviceId: String, storageId: String, name: String?, maxBytes: Long?, confirmEviction: Boolean): UpdateStorageResponse = error("unused")
        override suspend fun deleteStorage(serverUrl: String, deviceId: String, storageId: String) = error("unused")
        override suspend fun getEvictions(serverUrl: String, deviceId: String, storageId: String, addBytes: Long, bundleId: String?): EvictionDto = error("unused")
        override suspend fun markStorageSeen(serverUrl: String, deviceId: String, storageId: String) = Unit

        override suspend fun listBundles(serverUrl: String, deviceId: String, storageId: String?, limit: Int, offset: Int) =
            BundleListResponse(emptyList(), 0, limit, offset)

        override suspend fun getBundle(serverUrl: String, deviceId: String, bundleId: String): BundleDto =
            error("unused")

        override suspend fun uploadBundle(
            serverUrl: String,
            deviceId: String,
            storageId: String?,
            title: String?,
            memo: String?,
            files: List<UploadFileDraft>,
            sourceReader: UploadSourceReader,
            tags: List<String>,
            snsSources: List<com.arieldrop.app.core.model.SnsSourceRef>,
            itemOrder: List<com.arieldrop.app.core.model.UploadItemOrderEntry>,
            onProgress: (TransferProgress) -> Unit,
        ): UploadBundleResponse = error("unused")

        override suspend fun updateBundle(
            serverUrl: String,
            deviceId: String,
            storageId: String?,
            bundleId: String,
            title: String,
            memo: String,
            tags: List<String>,
            keepFileIds: List<String>,
            newFiles: List<UploadFileDraft>,
            sourceReader: UploadSourceReader,
            onProgress: (TransferProgress) -> Unit,
        ): UploadBundleResponse = error("unused")

        override suspend fun setBundleBookmark(
            serverUrl: String,
            deviceId: String,
            bundleId: String,
            bookmarked: Boolean,
        ): ToggleBookmarkResponse = error("unused")

        override suspend fun batchDeleteBundles(
            serverUrl: String,
            deviceId: String,
            storageId: String?,
            bundleIds: List<String>,
        ): BatchDeleteBundlesResponse = error("unused")

        override suspend fun deleteBundle(serverUrl: String, deviceId: String, bundleId: String): DeleteBundleResponse =
            error("unused")

        override suspend fun downloadFile(
            serverUrl: String,
            deviceId: String,
            fileId: String,
            fallbackFileName: String,
            fallbackMimeType: String,
            expectedSize: Long,
            destination: DownloadDestination,
            onProgress: (TransferProgress) -> Unit,
        ): SavedFileResult = error("unused")

        override suspend fun downloadArchive(
            serverUrl: String,
            deviceId: String,
            bundle: BundleDto,
            destination: DownloadDestination,
            onProgress: (TransferProgress) -> Unit,
        ): SavedFileResult = error("unused")

        override suspend fun downloadAllFiles(
            serverUrl: String,
            deviceId: String,
            bundle: BundleDto,
            destination: DownloadDestination,
            onProgress: (TransferProgress) -> Unit,
        ): SaveAllReport = error("unused")

        override suspend fun fetchThumbnailBytes(serverUrl: String, deviceId: String, fileId: String): ByteArray? = null

        override suspend fun checkAppUpdate(serverUrl: String, deviceId: String): AppUpdateCheckResponse {
            checkCalls++
            checkGate?.await()
            checkError?.let { throw it }
            return updateResponse
        }

        override suspend fun downloadAppUpdateApk(
            serverUrl: String,
            deviceId: String,
            expectedSha256: String,
            expectedSize: Long,
            destinationFile: File,
            onProgress: (TransferProgress) -> Unit,
        ): File {
            downloadCalls++
            onProgress(TransferProgress(destinationFile.name, expectedSize / 2L, expectedSize))
            downloadGate?.await()
            downloadError?.let { throw it }
            destinationFile.parentFile?.mkdirs()
            destinationFile.writeBytes("apk".toByteArray())
            onProgress(TransferProgress(destinationFile.name, expectedSize, expectedSize))
            return destinationFile
        }
    }
}
