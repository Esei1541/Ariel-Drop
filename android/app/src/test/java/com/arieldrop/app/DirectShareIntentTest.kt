package com.arieldrop.app

import android.content.ComponentName
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.Looper
import android.provider.OpenableColumns
import android.provider.Settings
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ApplicationProvider
import com.arieldrop.app.core.contracts.ArielAppDependencies
import com.arieldrop.app.core.contracts.ArielDependenciesRegistry
import com.arieldrop.app.core.contracts.DeviceKeyStore
import com.arieldrop.app.core.dialogue.ArielDialogueEngine
import com.arieldrop.app.core.dialogue.AssetDialogueRepository
import com.arieldrop.app.core.direct.DirectShareShortcutManager
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DirectTransferTargetDto
import com.arieldrop.app.core.model.PublicDeviceDto
import com.arieldrop.app.core.model.PublicKeyInfo
import com.arieldrop.app.core.model.StoredDeviceRegistration
import com.arieldrop.app.core.storage.ContentResolverUploadSourceReader
import com.arieldrop.app.core.storage.MediaStoreDownloadDestination
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielViewModel
import com.arieldrop.app.ui.state.DirectTransferViewModelTest.FakeDirectBackend
import com.arieldrop.app.ui.state.DirectTransferViewModelTest.InMemoryPrefs
import com.arieldrop.app.ui.state.ScreenRoute
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController

/** Share intents as the system sends them, through the two entries of the share sheet. */
@RunWith(RobolectricTestRunner::class)
class DirectShareIntentTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val controllers = mutableListOf<ActivityController<MainActivity>>()
    private lateinit var backend: FakeDirectBackend
    private var status = DeviceStatus.APPROVED

    @Before
    fun setUp() {
        Settings.Global.putFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 0f)
        Robolectric.buildContentProvider(SharedFilesProvider::class.java).create(AUTHORITY)
        backend = FakeDirectBackend(
            me = device(DeviceStatus.APPROVED),
            targets = listOf("dev-2", "dev-3").map { DirectTransferTargetDto(it, it) },
        )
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
                backendClient = backend,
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

    private fun device(status: DeviceStatus) = PublicDeviceDto("dev-1", "Phone", null, "fp-1", status, 1L)

    private fun uri(name: String): Uri = Uri.parse("content://$AUTHORITY/$name")

    private fun share(activityClass: String, vararg names: String, shortcutId: String? = null): Intent {
        val intent = if (names.size == 1) {
            Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, uri(names[0]))
        } else {
            Intent(Intent.ACTION_SEND_MULTIPLE)
                .putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(names.map(::uri)))
        }
        intent.type = "image/jpeg"
        intent.component = ComponentName(context.packageName, activityClass)
        shortcutId?.let { intent.putExtra(ShortcutManagerCompat.EXTRA_SHORTCUT_ID, it) }
        return intent
    }

    private fun launch(intent: Intent): Pair<ActivityController<MainActivity>, ArielViewModel> {
        val controller = Robolectric.buildActivity(MainActivity::class.java, intent).setup()
        controllers += controller
        return controller to ViewModelProvider(controller.get())[ArielViewModel::class.java]
    }

    /** File names are read on a real IO thread, so the main looper is pumped until the result arrives. */
    private fun await(condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 10_000
        while (!condition()) {
            assertTrue("Timed out", System.currentTimeMillis() < deadline)
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }
    }

    @Test
    fun mainActivityShareStillOpensTheUploadScreen() {
        for (names in listOf(arrayOf("a.jpg"), arrayOf("a.jpg", "b.jpg"))) {
            val (_, vm) = launch(share(MAIN, *names))
            await { vm.state.value.uploadFiles.size == names.size }

            assertEquals(ScreenRoute.UPLOAD, vm.state.value.route)
            assertEquals(names.toList(), vm.state.value.uploadFiles.map { it.displayName })
            assertTrue(vm.state.value.directTransfer.files.isEmpty())
        }
    }

    @Test
    fun directTransferEntryOpensTheDeviceStepWithTheFiles() {
        for (names in listOf(arrayOf("a.jpg"), arrayOf("a.jpg", "b.jpg"))) {
            val (_, vm) = launch(share(DIRECT, *names))
            await { vm.state.value.directTransfer.targets.isNotEmpty() && vm.state.value.directTransfer.files.isNotEmpty() }

            assertEquals(ScreenRoute.DIRECT_TRANSFER, vm.state.value.route)
            assertEquals(2, vm.state.value.directTransfer.step)
            assertEquals(names.toList(), vm.state.value.directTransfer.files.map { it.displayName })
            assertEquals("dev-2", vm.state.value.directTransfer.selectedTargetId)
            assertTrue(vm.state.value.uploadFiles.isEmpty())
        }
    }

    @Test
    fun shortcutIdSelectsItsDeviceAndAMissingOneLeavesSelectionEmpty() {
        for ((shortcutId, expected) in listOf("direct_target:dev-3" to "dev-3", "direct_target:gone" to null)) {
            val (_, vm) = launch(share(DIRECT, "a.jpg", shortcutId = shortcutId))
            await { vm.state.value.directTransfer.targets.isNotEmpty() && vm.state.value.directTransfer.files.isNotEmpty() }
            await { !vm.state.value.directTransfer.isLoadingTargets }

            assertEquals(ScreenRoute.DIRECT_TRANSFER, vm.state.value.route)
            assertEquals(expected, vm.state.value.directTransfer.selectedTargetId)
            if (expected == null) {
                // Stepping back to files and returning to targets must keep selection empty.
                vm.onIntent(ArielIntent.SetDirectStep(1))
                vm.onIntent(ArielIntent.SetDirectStep(2))
                await { !vm.state.value.directTransfer.isLoadingTargets }
                assertEquals(null, vm.state.value.directTransfer.selectedTargetId)
            }
        }
    }

    @Test
    fun shortcutIdAloneMarksADirectShareOnARunningActivity() {
        val (controller, vm) = launch(share(MAIN, "a.jpg"))
        await { vm.state.value.uploadFiles.isNotEmpty() }

        controller.newIntent(share(MAIN, "b.jpg", shortcutId = "direct_target:dev-3"))
        await { vm.state.value.directTransfer.files.isNotEmpty() }

        assertEquals(ScreenRoute.DIRECT_TRANSFER, vm.state.value.route)
        assertEquals(listOf("b.jpg"), vm.state.value.directTransfer.files.map { it.displayName })
        assertEquals(listOf("a.jpg"), vm.state.value.uploadFiles.map { it.displayName })
    }

    @Test
    fun directTransferEntryIgnoresFilesThatAreNotAnotherAppsContent() {
        val (controller, vm) = launch(Intent(context, MainActivity::class.java))
        val refused = listOf(
            Uri.parse("file:///data/data/${context.packageName}/files/secret"),
            Uri.parse("content://${context.packageName}.fileprovider/secret"),
        )
        val intent = share(DIRECT, "a.jpg", "b.jpg")
        intent.putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(refused + uri("ok.jpg")))
        controller.newIntent(intent)
        await { vm.state.value.directTransfer.files.isNotEmpty() }

        assertEquals(listOf("ok.jpg"), vm.state.value.directTransfer.files.map { it.displayName })
    }

    @Test
    fun unapprovedDirectShareWaitsOnTheConnectionScreenUntilApproval() {
        status = DeviceStatus.PENDING
        backend.me = device(DeviceStatus.PENDING)
        val (_, vm) = launch(share(DIRECT, "a.jpg", shortcutId = "direct_target:dev-3"))
        await { vm.state.value.pendingDirectSharedFiles.isNotEmpty() }
        assertEquals(ScreenRoute.CONNECTION, vm.state.value.route)

        backend.me = device(DeviceStatus.APPROVED)
        await {
            vm.onIntent(ArielIntent.RefreshConnection)
            vm.state.value.route == ScreenRoute.DIRECT_TRANSFER && vm.state.value.directTransfer.targets.isNotEmpty()
        }

        assertEquals(2, vm.state.value.directTransfer.step)
        assertEquals(listOf("a.jpg"), vm.state.value.directTransfer.files.map { it.displayName })
        assertEquals("dev-3", vm.state.value.directTransfer.selectedTargetId)
    }

    @Test
    fun shareSheetHasTwoEntriesAndTheLauncherOne() {
        val packageManager = context.packageManager
        fun entries(intent: Intent) = packageManager
            .queryIntentActivities(intent.setPackage(context.packageName), PackageManager.MATCH_DEFAULT_ONLY)
            .associate { it.activityInfo.name to it.loadLabel(packageManager).toString() }

        for (action in listOf(Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE)) {
            assertEquals(
                mapOf(MAIN to "ArielDrop", DIRECT to "ArielDrop 직접 전송"),
                entries(Intent(action).setType("application/pdf")),
            )
        }
        val launchers = packageManager.queryIntentActivities(
            Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setPackage(context.packageName),
            0,
        )
        assertEquals(listOf(MAIN), launchers.map { it.activityInfo.name })

        val main = packageManager.getActivityInfo(ComponentName(context, MainActivity::class.java), PackageManager.GET_META_DATA)
        assertEquals(R.xml.shortcuts, main.metaData.getInt("android.app.shortcuts"))
        val declared = mutableMapOf<String, String?>()
        val parser = context.resources.getXml(R.xml.shortcuts)
        while (parser.next() != org.xmlpull.v1.XmlPullParser.END_DOCUMENT) {
            if (parser.eventType != org.xmlpull.v1.XmlPullParser.START_TAG) continue
            val android = "http://schemas.android.com/apk/res/android"
            declared[parser.name] = parser.getAttributeValue(android, "targetClass")
                ?: parser.getAttributeValue(android, "mimeType")
                ?: parser.getAttributeValue(android, "name")
        }
        assertEquals(DIRECT, declared["share-target"])
        assertEquals("*/*", declared["data"])
        assertNotNull(declared["category"])
        assertEquals(DirectShareShortcutManager.CATEGORY, declared["category"])
    }

    class SharedFilesProvider : ContentProvider() {
        override fun onCreate() = true
        override fun query(
            uri: Uri,
            projection: Array<out String>?,
            selection: String?,
            selectionArgs: Array<out String>?,
            sortOrder: String?,
        ): Cursor = MatrixCursor(arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)).apply {
            addRow(arrayOf<Any>(uri.lastPathSegment!!, 100L))
        }
        override fun getType(uri: Uri) = "image/jpeg"
        override fun insert(uri: Uri, values: ContentValues?): Uri? = null
        override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?) = 0
        override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?) = 0
    }

    private companion object {
        const val AUTHORITY = "com.example.files"
        const val MAIN = "com.arieldrop.app.MainActivity"
        const val DIRECT = DirectShareShortcutManager.SHARE_ACTIVITY_CLASS
    }
}
