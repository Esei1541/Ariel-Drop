package com.arieldrop.app

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Looper
import android.provider.Settings
import android.webkit.CookieManager
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ApplicationProvider
import com.arieldrop.app.core.contracts.ArielAppDependencies
import com.arieldrop.app.core.contracts.ArielBackendClient
import com.arieldrop.app.core.contracts.ArielDependenciesRegistry
import com.arieldrop.app.core.contracts.DeviceKeyStore
import com.arieldrop.app.core.dialogue.ArielDialogueEngine
import com.arieldrop.app.core.dialogue.AssetDialogueRepository
import com.arieldrop.app.core.direct.SnsSaveNotifier
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DirectTransferTargetDto
import com.arieldrop.app.core.model.PublicDeviceDto
import com.arieldrop.app.core.model.PublicKeyInfo
import com.arieldrop.app.core.model.SnsExtractResponse
import com.arieldrop.app.core.model.SnsSessionSaveRequest
import com.arieldrop.app.core.model.SnsSessionsResponse
import com.arieldrop.app.core.model.SnsStagedFileDto
import com.arieldrop.app.core.model.StoredDeviceRegistration
import com.arieldrop.app.core.sns.SnsLoginProvider
import com.arieldrop.app.core.storage.ContentResolverUploadSourceReader
import com.arieldrop.app.core.storage.MediaStoreDownloadDestination
import com.arieldrop.app.ui.state.ArielViewModel
import com.arieldrop.app.ui.state.DirectTransferViewModelTest.FakeDirectBackend
import com.arieldrop.app.ui.state.DirectTransferViewModelTest.InMemoryPrefs
import com.arieldrop.app.ui.state.ScreenRoute
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.shadows.ShadowToast
import java.time.Duration

/** Shared links as the system sends them, and the windows that belong to the SNS media. */
@RunWith(RobolectricTestRunner::class)
class SnsShareIntentTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val controllers = mutableListOf<ActivityController<*>>()
    private val saved = mutableListOf<Pair<String, SnsSessionSaveRequest>>()
    private var status = DeviceStatus.APPROVED

    private inner class Backend(private val base: FakeDirectBackend) : ArielBackendClient by base {
        override suspend fun extractSnsMedia(serverUrl: String, deviceId: String, url: String) = SnsExtractResponse(
            "job-1", "x", url, expiresAt = 1L,
            files = listOf(SnsStagedFileDto("f1", "x_1.jpg", "image/jpeg", 100L, "s")),
        )

        override suspend fun deleteSnsJob(serverUrl: String, deviceId: String, jobId: String) = Unit

        override suspend fun saveSnsSession(
            serverUrl: String,
            deviceId: String,
            provider: String,
            session: SnsSessionSaveRequest,
        ): SnsSessionsResponse {
            saved += provider to session
            return SnsSessionsResponse()
        }
    }

    @Before
    fun setUp() {
        Settings.Global.putFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 0f)
        ArielDependenciesRegistry.factory = { appContext ->
            ArielAppDependencies(
                keyStore = object : DeviceKeyStore {
                    override fun getOrCreatePublicKey() = PublicKeyInfo("pub", "fp-1")
                    override fun sign(data: ByteArray) = "sig"
                },
                preferencesStore = InMemoryPrefs(
                    "https://drop.example.com",
                    StoredDeviceRegistration("dev-1", "Phone", "fp-1", status),
                ),
                backendClient = Backend(
                    FakeDirectBackend(
                        me = PublicDeviceDto("dev-1", "Phone", null, "fp-1", status, 1L),
                        targets = listOf("dev-2", "dev-3").map { DirectTransferTargetDto(it, it) },
                    ),
                ),
                dialogueEngine = ArielDialogueEngine(AssetDialogueRepository(appContext).load()),
                uploadSourceReader = ContentResolverUploadSourceReader(appContext),
                downloadDestination = MediaStoreDownloadDestination(appContext),
            )
        }
    }

    @After
    fun tearDown() {
        controllers.forEach { it.pause().stop().destroy() }
        ArielDependenciesRegistry.factory = null
    }

    private fun share(activityClass: String, text: String, shortcutId: String? = null) =
        Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text).apply {
            component = ComponentName(context.packageName, activityClass)
            shortcutId?.let { putExtra(ShortcutManagerCompat.EXTRA_SHORTCUT_ID, it) }
        }

    private fun launch(intent: Intent): Pair<ActivityController<MainActivity>, ArielViewModel> {
        val controller = Robolectric.buildActivity(MainActivity::class.java, intent).setup()
        controllers += controller
        return controller to ViewModelProvider(controller.get())[ArielViewModel::class.java]
    }

    private fun await(condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 10_000
        while (!condition()) {
            assertTrue("Timed out", System.currentTimeMillis() < deadline)
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(100))
            Thread.sleep(10)
        }
    }

    @Test
    fun aSharedLinkOpensTheUploadScreenAlsoOnARunningActivity() {
        val (controller, vm) = launch(share(MAIN, "보세요 https://x.com/a/status/1"))
        await { vm.state.value.uploadSns.files.size == 1 }
        assertEquals(ScreenRoute.UPLOAD, vm.state.value.route)

        controller.newIntent(share(MAIN, "https://x.com/a/status/2"))
        await { vm.state.value.uploadSns.files.size == 2 }
    }

    @Test
    fun theDirectEntryAndItsShortcutsReadTheLinkForATransfer() {
        val (_, entry) = launch(share(DIRECT, "https://x.com/a/status/1"))
        await { entry.state.value.directTransfer.sns.files.isNotEmpty() }
        assertEquals(ScreenRoute.DIRECT_TRANSFER, entry.state.value.route)
        assertEquals(1, entry.state.value.directTransfer.step)

        val (_, shortcut) = launch(share(MAIN, "https://x.com/a/status/1", shortcutId = "direct_target:dev-3"))
        await { shortcut.state.value.directTransfer.step == 2 }
        assertEquals("dev-3", shortcut.state.value.directTransfer.selectedTargetId)
        assertEquals(1, shortcut.state.value.directTransfer.sns.files.size)
    }

    @Test
    fun aFailureNotificationOpensTheSettings() {
        val (_, vm) = launch(
            Intent(context, MainActivity::class.java).putExtra(SnsSaveNotifier.EXTRA_OPEN_SNS_SETTINGS, true),
        )
        await { vm.state.value.route == ScreenRoute.SETTINGS }
    }

    @Test
    fun onlyTextGetsTheSaveEntry() {
        val packageManager = context.packageManager
        fun entries(type: String, action: String = Intent.ACTION_SEND) = packageManager
            .queryIntentActivities(
                Intent(action).setType(type).setPackage(context.packageName),
                PackageManager.MATCH_DEFAULT_ONLY,
            )
            .associate { it.activityInfo.name to it.loadLabel(packageManager).toString() }

        assertEquals(
            mapOf(MAIN to "ArielDrop", DIRECT to "ArielDrop 직접 전송", SAVE to "ArielDrop 미디어 저장"),
            entries("text/plain"),
        )
        assertEquals(setOf(MAIN, DIRECT), entries("image/png").keys)
        assertEquals(setOf(MAIN, DIRECT), entries("text/plain", Intent.ACTION_SEND_MULTIPLE).keys)
    }

    private fun save(text: String): SnsMediaSaveActivity {
        val controller = Robolectric.buildActivity(SnsMediaSaveActivity::class.java, share(SAVE, text)).create()
        return controller.get()
    }

    @Test
    fun theSaveEntryClosesAtOnceAndSaysWhyItCannotSave() {
        assertTrue(save("https://example.com/a").isFinishing)
        assertEquals("지원하지 않는 SNS 링크예요", ShadowToast.getTextOfLatestToast())

        status = DeviceStatus.PENDING
        assertTrue(save("https://x.com/a/status/1").isFinishing)
        assertEquals("기기 승인 후 사용할 수 있어요", ShadowToast.getTextOfLatestToast())
    }

    @Test
    fun theLoginWindowSendsTheCookiesOfANewLoginAndCloses() {
        // A login left over from before must not be sent.
        CookieManager.getInstance().setCookie("https://x.com", "auth_token=old-token")
        CookieManager.getInstance().setCookie("https://x.com", "ct0=old-csrf")
        val controller = Robolectric
            .buildActivity(SnsLoginActivity::class.java, SnsLoginActivity.createIntent(context, SnsLoginProvider.X))
            .setup()
        controllers += controller
        repeat(5) { shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1)) }
        assertTrue(saved.isEmpty())
        assertNull(CookieManager.getInstance().getCookie("https://x.com"))

        CookieManager.getInstance().setCookie("https://twitter.com", "auth_token=new-token")
        CookieManager.getInstance().setCookie("https://twitter.com", "ct0=new-csrf")
        await { controller.get().isFinishing }

        assertEquals("x", saved.single().first)
        assertEquals("new-token", saved.single().second.authToken)
        assertEquals("new-csrf", saved.single().second.ct0)
        assertEquals(android.app.Activity.RESULT_OK, shadowOf(controller.get()).resultCode)
    }

    private companion object {
        const val MAIN = "com.arieldrop.app.MainActivity"
        const val DIRECT = "com.arieldrop.app.DirectTransferShareActivity"
        const val SAVE = "com.arieldrop.app.SnsMediaSaveActivity"
    }
}
