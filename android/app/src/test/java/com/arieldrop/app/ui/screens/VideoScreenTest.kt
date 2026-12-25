package com.arieldrop.app.ui.screens

import android.app.Application
import android.content.Context
import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.click
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.DpRect
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import androidx.compose.ui.unit.width
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ApplicationProvider
import com.arieldrop.app.core.contracts.VideoHttpClientFactory
import com.arieldrop.app.core.model.ArielExpression
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DialogueLine
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.core.model.VideoManifestDto
import com.arieldrop.app.core.model.VideoQualityOptionDto
import com.arieldrop.app.core.video.StreamQualityPreference
import com.arieldrop.app.core.video.VideoNetworkType
import com.arieldrop.app.core.video.videoNetworkTypeOf
import com.arieldrop.app.ui.components.LightboxVideo
import com.arieldrop.app.ui.components.LocalDraftThumbnailCache
import com.arieldrop.app.ui.components.LocalVideoDurations
import com.arieldrop.app.ui.components.PreviewByteCache
import com.arieldrop.app.ui.components.ThumbnailByteCache
import com.arieldrop.app.ui.components.VideoPlaybackController
import com.arieldrop.app.ui.components.VideoPlaybackHost
import com.arieldrop.app.ui.components.videoStageSize
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.BundleEditUiState
import com.arieldrop.app.ui.state.ScreenRoute
import com.arieldrop.app.ui.state.SettingsUiState
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog
import org.robolectric.shadows.ShadowNetworkCapabilities
import java.io.ByteArrayOutputStream
import java.io.File

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w412dp-h915dp-xxhdpi")
class VideoScreenTest {
    @get:Rule
    val composeRule = createAndroidComposeRule<ComponentActivity>()

    private val context: Application get() = ApplicationProvider.getApplicationContext()
    private val intents = mutableListOf<ArielIntent>()
    private val previewRequests = mutableListOf<String>()

    private val picture = ByteArrayOutputStream().use { out ->
        Bitmap.createBitmap(160, 90, Bitmap.Config.ARGB_8888)
            .apply { eraseColor(android.graphics.Color.rgb(120, 90, 110)) }
            .compress(Bitmap.CompressFormat.PNG, 100, out)
        out.toByteArray()
    }

    private fun file(id: String, name: String, mimeType: String, order: Int, thumbnail: Boolean = true) = FileDto(
        id = id,
        bundleId = "b",
        originalName = name,
        mimeType = mimeType,
        size = 25_794_969L,
        sha256 = "hash-$id",
        hasThumbnail = thumbnail,
        sortOrder = order,
        createdAt = 0L,
        downloadUrl = "/api/v1/files/$id/download",
    )

    private fun video(id: String, name: String, order: Int, mimeType: String = "video/mp4", thumbnail: Boolean = true) =
        file(id, name, mimeType, order, thumbnail).copy(
            durationSec = 225.0,
            videoManifestUrl = "/api/v1/files/$id/video/manifest",
            videoStreamUrl = "/api/v1/files/$id/video/stream",
        )

    private val files = listOf(
        file("p1", "beach.png", "image/png", 0),
        video("v1", "ariel_stage_clip.mp4", 1),
        video("v2", "holiday.mkv", 2, mimeType = "application/octet-stream", thumbnail = false),
    )

    private fun option(id: String, status: String = "ready") = if (id == "original") {
        VideoQualityOptionDto(id = id, label = "원본", height = 1080, mode = "direct", url = "/api/v1/files/v1/video/stream")
    } else {
        VideoQualityOptionDto(id = id, label = id, mode = "hls", status = status, url = "/api/v1/files/v1/video/hls/$id/index.m3u8")
    }

    private val manifest = VideoManifestDto(
        fileId = "v1",
        durationSec = 225.0,
        width = 1920,
        height = 1080,
        transcodingAvailable = true,
        sourceQualityLabel = "1080p",
        qualities = listOf("original", "1080p", "720p", "480p", "360p").map { option(it) },
    )

    private fun state(route: ScreenRoute = ScreenRoute.DOWNLOAD) = ArielUiState(
        route = route,
        dialogue = DialogueLine(ArielExpression.DEFAULT, "뭘 할래요?"),
        serverUrl = "https://drop.example.test",
        serverUrlInput = "https://drop.example.test",
        deviceNameInput = "Pixel",
        deviceStatus = DeviceStatus.APPROVED,
        deviceId = "device-1",
        bundles = listOf(
            BundleDto(
                id = "b", title = "주말 여행", totalSize = 1L, fileCount = files.size, createdAt = 0L,
                archiveUrl = "/archive", files = files,
            ),
        ),
    )

    @Before
    fun setUp() {
        PreviewByteCache.clear(context.cacheDir)
        files.forEach { ThumbnailByteCache.remove(ThumbnailByteCache.key(it)) }
        useNetwork(cellular = false)
    }

    private fun useNetwork(cellular: Boolean) {
        val connectivity = context.getSystemService(ConnectivityManager::class.java)
        val capabilities = ShadowNetworkCapabilities.newInstance()
        shadowOf(capabilities).addTransportType(
            if (cellular) NetworkCapabilities.TRANSPORT_CELLULAR else NetworkCapabilities.TRANSPORT_WIFI,
        )
        shadowOf(connectivity).setNetworkCapabilities(connectivity.activeNetwork, capabilities)
    }

    private fun render(initial: ArielUiState, client: VideoHttpClientFactory? = null): MutableState<ArielUiState> {
        val holder = mutableStateOf(initial)
        composeRule.setContent {
            ArielAppRoot(
                state = holder.value,
                onIntent = { intents += it },
                loadThumbnail = { picture },
                loadPreview = { file ->
                    previewRequests += file.id
                    picture
                },
                loadVideoManifest = { _, _ -> manifest },
                videoHttpClientFactory = client,
            )
        }
        composeRule.waitForIdle()
        return holder
    }

    private fun tap(tag: String) {
        composeRule.onNodeWithTag(tag).performClick()
        composeRule.waitForIdle()
    }

    private fun bounds(tag: String): DpRect =
        composeRule.onNodeWithTag(tag, useUnmergedTree = true).getUnclippedBoundsInRoot()

    private fun assertShown(tag: String) = composeRule.onNodeWithTag(tag, useUnmergedTree = true).assertIsDisplayed()

    private fun assertMissing(tag: String) = composeRule.onNodeWithTag(tag, useUnmergedTree = true).assertDoesNotExist()

    private fun texts(): List<String> {
        val found = mutableListOf<String>()
        fun visit(node: SemanticsNode) {
            node.config.getOrNull(SemanticsProperties.Text)?.forEach { found += it.text }
            node.config.getOrNull(SemanticsProperties.ContentDescription)?.let { found += it }
            node.children.forEach(::visit)
        }
        composeRule.onAllNodes(isRoot(), useUnmergedTree = true).fetchSemanticsNodes().forEach(::visit)
        return found
    }

    private fun assertCleanText() {
        val forbidden = listOf(0x00B7, 0x2022, 0x2014, 0x2013).map { it.toChar() }
        texts().forEach { text -> assertFalse(text, text.any { it in forbidden }) }
    }

    private fun capture(name: String, tag: String) {
        val directory = System.getProperty("ariel.render.dir")?.takeIf { it.isNotBlank() } ?: return
        val bitmap = composeRule.onNodeWithTag(tag, useUnmergedTree = true).captureToImage().asAndroidBitmap()
        File(File(directory).apply { mkdirs() }, "$name.png").outputStream().use {
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
        }
    }

    private fun pressBack() {
        val dialog = ShadowDialog.getLatestDialog() as androidx.activity.ComponentDialog
        composeRule.runOnUiThread { dialog.onBackPressedDispatcher.onBackPressed() }
        composeRule.waitForIdle()
    }

    private fun openFullscreen() {
        render(state())
        tap("file_preview_v1")
        tap("video_fullscreen_button")
    }

    // Settings

    @Test
    fun settingsShowBothDefaultQualitiesOnOneLineEach() {
        val holder = render(state(ScreenRoute.SETTINGS))
        assertShown("settings_video_card")
        assertTrue(bounds("settings_video_card").top >= bounds("settings_direct_card").bottom)
        assertTrue(bounds("settings_update_card").top >= bounds("settings_video_card").bottom)
        listOf("wifi", "cellular").forEach { network ->
            val chips = StreamQualityPreference.entries.map { bounds("settings_quality_${network}_${it.id}") }
            chips.zipWithNext { left, right ->
                assertEquals(left.top.value, right.top.value, 0.1f)
                assertEquals(left.width.value, right.width.value, 1f)
                assertEquals(6f, (right.left - left.right).value, 1f)
            }
            chips.forEach { assertEquals(34f, it.height.value, 0.5f) }
        }
        composeRule.onNodeWithTag("settings_quality_wifi_original").assertIsSelected()
        composeRule.onNodeWithTag("settings_quality_cellular_720p").assertIsSelected()
        composeRule.onNodeWithTag("settings_quality_cellular_original").assertIsNotSelected()
        val shown = texts()
        listOf("VIDEO STREAMING", "Wi-Fi 기본 화질", "셀룰러 기본 화질").forEach { assertTrue(it, it in shown) }
        assertEquals(2, shown.count { it == "원본" })
        assertCleanText()
        capture("video-settings", "settings_video_card")

        tap("settings_quality_wifi_1080p")
        assertEquals(
            listOf<ArielIntent>(ArielIntent.SetStreamQuality(VideoNetworkType.WIFI, StreamQualityPreference.P1080)),
            intents,
        )
        holder.value = holder.value.copy(
            settings = SettingsUiState(wifiStreamQuality = StreamQualityPreference.P1080),
        )
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("settings_quality_wifi_1080p").assertIsSelected()
        composeRule.onNodeWithTag("settings_quality_wifi_original").assertIsNotSelected()
    }

    @Test
    fun cellularTransportCountsAsCellularUnlessWifiOrEthernetIsPresent() {
        val capabilities = ShadowNetworkCapabilities.newInstance()
        assertEquals(VideoNetworkType.WIFI, videoNetworkTypeOf(null))
        shadowOf(capabilities).addTransportType(NetworkCapabilities.TRANSPORT_CELLULAR)
        shadowOf(capabilities).removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
        assertEquals(VideoNetworkType.CELLULAR, videoNetworkTypeOf(capabilities))
        shadowOf(capabilities).addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
        assertEquals(VideoNetworkType.CELLULAR, videoNetworkTypeOf(capabilities))
        shadowOf(capabilities).addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
        assertEquals(VideoNetworkType.WIFI, videoNetworkTypeOf(capabilities))
    }

    // Cards

    @Test
    fun videoCardsShowTheirMarks() {
        render(state())
        composeRule.waitUntil(5_000L) {
            composeRule.onAllNodes(androidx.compose.ui.test.hasTestTag("file_block_v1_play"), useUnmergedTree = true)
                .fetchSemanticsNodes().isNotEmpty()
        }
        val card = bounds("file_block_v1")
        val badge = bounds("file_block_v1_play")
        assertEquals(38f, badge.width.value, 0.5f)
        assertEquals(card.left.value + 68f, badge.left.value + 19f, 0.5f)
        assertEquals(card.top.value + 68f, badge.top.value + 19f, 0.5f)
        composeRule.onNodeWithTag("file_block_v1_duration", useUnmergedTree = true).assertTextEquals("03:45")
        assertMissing("file_block_p1_play")
        capture("video-card", "file_block_v1")
        assertCleanText()
    }

    @Test
    fun videoWithoutThumbnailStillOpens() {
        render(state().let { s -> s.copy(bundles = s.bundles.map { it.copy(files = files.takeLast(1)) }) })
        assertMissing("file_block_v2_play")
        composeRule.onNodeWithTag("file_ext_v2", useUnmergedTree = true).assertTextEquals("MKV")
        tap("file_preview_v2")
        assertShown("lightbox_video")
        assertShown("video_big_button")
    }

    // Lightbox

    @Test
    fun picturesAndVideosShareTheLightboxWithoutPreloadingVideos() {
        render(state())
        tap("file_preview_p1")
        assertShown("lightbox_image")
        composeRule.onNodeWithTag("lightbox_counter", useUnmergedTree = true).assertTextEquals("1 / 3")

        tap("lightbox_next_button")
        assertShown("lightbox_video")
        composeRule.onNodeWithTag("lightbox_filename", useUnmergedTree = true).assertTextEquals("ariel_stage_clip.mp4")
        composeRule.onNodeWithTag("video_time", useUnmergedTree = true).assertTextEquals("00:00 / 03:45")
        val stage = bounds("lightbox_video")
        assertEquals(16f / 9f, stage.width / stage.height, 0.02f)
        assertCleanText()
        capture("video-lightbox", "lightbox_dialog")

        tap("lightbox_next_button")
        composeRule.onNodeWithTag("lightbox_counter", useUnmergedTree = true).assertTextEquals("3 / 3")
        assertShown("lightbox_video")
        assertEquals("Videos must never be fetched as a preview", listOf("p1"), previewRequests.distinct())

        tap("lightbox_close_button")
        assertMissing("lightbox_dialog")
    }

    private fun renderPortrait() =
        render(
            state().let { s ->
                val tall = files.map { if (it.id == "v1") it.copy(width = 1080, height = 1920) else it }
                s.copy(bundles = s.bundles.map { it.copy(files = tall) })
            },
        )

    @Test
    fun portraitVideoFillsTheSpaceOfAPicture() {
        renderPortrait()
        tap("file_preview_p1")
        // The page beside the current one already has its final size.
        assertEquals(9f / 16f, bounds("lightbox_video_page_1").run { width / height }, 0.01f)
        tap("lightbox_next_button")
        val area = bounds("lightbox_pager")
        val stage = bounds("lightbox_video")
        assertEquals(9f / 16f, stage.width / stage.height, 0.01f)
        assertEquals(area.width.value, stage.width.value, 1f)
        assertTrue(stage.top >= area.top && stage.bottom <= area.bottom)
        listOf("video_play_button", "video_time", "video_quality_button", "video_fullscreen_button")
            .map(::bounds)
            .onEach { assertTrue(it.left >= stage.left && it.right <= stage.right && it.bottom <= stage.bottom) }
            .zipWithNext { left, right -> assertTrue(left.right <= right.left) }
        capture("video-lightbox-portrait", "lightbox_dialog")
        tap("video_quality_button")
        val menu = bounds("video_quality_menu")
        assertTrue(menu.top >= stage.top && menu.left >= stage.left && menu.right <= stage.right)
        capture("video-lightbox-portrait-menu", "lightbox_dialog")
        tap("lightbox_next_button")
        assertEquals(16f / 9f, bounds("lightbox_video").run { width / height }, 0.02f)
    }

    @Test
    @Config(sdk = [36], qualifiers = "w915dp-h412dp-land-xxhdpi")
    fun portraitVideoKeepsRoomForItsButtonsOnALyingPhone() {
        renderPortrait()
        tap("file_preview_v1")
        val area = bounds("lightbox_pager")
        val stage = bounds("lightbox_video")
        assertEquals(280f, stage.width.value, 0.5f)
        assertEquals(area.height.value, stage.height.value, 0.5f)
        assertTrue(bounds("video_time").right <= bounds("video_quality_button").left)
        capture("video-lightbox-portrait-land", "lightbox_dialog")
    }

    @Test
    fun stageSizeFollowsPortraitVideosOnly() {
        fun size(width: Int, height: Int, ratio: Float) = videoStageSize(width.dp, height.dp, ratio)
        assertEquals(DpSize(320.dp, 180.dp), size(320, 600, 16f / 9f))
        assertEquals(DpSize(320.dp, 180.dp), size(320, 600, 1f))
        assertEquals(DpSize(320.dp, 400.dp), size(320, 600, 0.8f))
        assertEquals(DpSize(300.dp, 600.dp), size(320, 600, 0.5f))
        assertEquals(DpSize(280.dp, 600.dp), size(320, 600, 0.25f))
        assertEquals(DpSize(240.dp, 600.dp), size(240, 600, 0.25f))
    }

    @Test
    fun failedPlaybackShowsANoticeInPlaceOfThePlayButton() {
        // Without a signing client nothing of the server can be played.
        render(state())
        tap("file_preview_v1")
        tap("video_big_button")
        assertShown("video_failed")
        assertMissing("video_big_button")
        tap("video_fullscreen_button")
        composeRule.onNodeWithTag("video_failed").performClick()
        assertShown("video_failed")
        assertCleanText()
    }

    @Test
    fun seekBarDragDoesNotTurnThePage() {
        render(state())
        tap("file_preview_v1")
        composeRule.onNodeWithTag("video_track").performTouchInput {
            down(Offset(width * 0.9f, height / 2f))
            moveTo(Offset(width * 0.5f, height / 2f))
            moveTo(Offset(width * 0.2f, height / 2f))
            up()
        }
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("lightbox_counter", useUnmergedTree = true).assertTextEquals("2 / 3")
        composeRule.onNodeWithTag("video_time", useUnmergedTree = true).assertTextEquals("00:45 / 03:45")
    }

    @Test
    fun qualityMenuOffersEveryQualityAndLeadsToTheSettings() {
        useNetwork(cellular = true)
        render(state())
        tap("file_preview_v1")
        composeRule.onNodeWithTag("video_quality_button").assertTextEquals("720p")
        tap("video_quality_button")
        assertShown("video_quality_menu")
        composeRule.onNodeWithTag("video_quality_original").assertTextEquals("원본 (1080p)")
        listOf("1080p", "720p", "480p", "360p").forEach { composeRule.onNodeWithTag("video_quality_$it").assertTextEquals(it) }
        composeRule.onNodeWithTag("video_quality_720p").assertIsSelected()
        composeRule.onNodeWithTag("video_default_wifi", useUnmergedTree = true).assertTextEquals("원본")
        composeRule.onNodeWithTag("video_default_cellular", useUnmergedTree = true).assertTextEquals("720p")
        assertCleanText()
        capture("video-lightbox-menu", "lightbox_dialog")

        tap("video_quality_original")
        assertMissing("video_quality_menu")
        composeRule.onNodeWithTag("video_quality_button").assertTextEquals("원본")
        tap("video_quality_button")
        tap("video_quality_settings")
        assertEquals(listOf<ArielIntent>(ArielIntent.Navigate(ScreenRoute.SETTINGS)), intents)
    }

    @Test
    fun pickedVideosOpenInTheUploadAndEditLightboxes() {
        val draft = UploadFileDraft("content://test/clip", "clip.mov", "video/quicktime", 2_048L)
        LocalDraftThumbnailCache.clear()
        LocalVideoDurations.put(draft.uriString, 12.0)
        val holder = render(state(ScreenRoute.UPLOAD).copy(uploadFiles = listOf(draft)))
        tap("upload_file_preview_0")
        assertShown("upload_lightbox_dialog")
        assertShown("lightbox_video")
        composeRule.onNodeWithTag("video_time", useUnmergedTree = true).assertTextEquals("00:00 / 00:12")
        composeRule.onNodeWithTag("video_quality_button").assertTextEquals("원본")
        tap("video_quality_button")
        assertMissing("video_quality_settings")
        tap("lightbox_close_button")

        holder.value = state(ScreenRoute.BUNDLE_EDIT).copy(
            bundleEdit = BundleEditUiState(bundleId = "b", existingFiles = files.take(2), newFiles = listOf(draft)),
        )
        composeRule.waitForIdle()
        tap("edit_file_preview_v1")
        assertShown("edit_lightbox_dialog")
        assertShown("lightbox_video")
        tap("video_quality_button")
        assertMissing("video_quality_settings")
        tap("video_quality_button")
        composeRule.onNodeWithTag("lightbox_counter", useUnmergedTree = true).assertTextEquals("2 / 3")
        tap("lightbox_next_button")
        composeRule.onNodeWithTag("lightbox_filename", useUnmergedTree = true).assertTextEquals("clip.mov")
        assertShown("lightbox_video")
    }

    // Full screen

    @Test
    fun backLeavesTheFullScreenBeforeTheLightbox() {
        openFullscreen()
        assertShown("video_fullscreen")
        composeRule.onNodeWithTag("video_title", useUnmergedTree = true).assertTextEquals("ariel_stage_clip.mp4")
        composeRule.onNodeWithTag("video_network_label", useUnmergedTree = true).assertTextEquals("Wi-Fi")
        assertCleanText()
        capture("video-fullscreen-port", "video_fullscreen")

        tap("video_rate_button")
        assertShown("video_rate_menu")
        pressBack()
        assertMissing("video_rate_menu")
        assertShown("video_fullscreen")
        pressBack()
        assertMissing("video_fullscreen")
        assertShown("lightbox_dialog")
        assertShown("lightbox_video")
        composeRule.onNodeWithTag("lightbox_counter", useUnmergedTree = true).assertTextEquals("2 / 3")
        pressBack()
        assertMissing("lightbox_dialog")
    }

    @Test
    fun fullScreenChangesBothWindowsAndPutsThemBack() {
        openFullscreen()
        val activity = composeRule.activity
        val windows = listOf(activity.window, checkNotNull(ShadowDialog.getLatestDialog().window))
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE, activity.requestedOrientation)
        windows.forEach {
            assertEquals(
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES,
                it.attributes.layoutInDisplayCutoutMode,
            )
        }
        composeRule.onNodeWithTag("video_gestures").performTouchInput {
            down(Offset(width * 0.2f, height * 0.3f))
            moveBy(Offset(0f, -height * 0.05f))
            moveBy(Offset(0f, -height * 0.05f))
            up()
        }
        assertShown("video_brightness_level")
        windows.forEach { assertTrue(it.attributes.screenBrightness > 0f) }

        composeRule.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED, activity.requestedOrientation)
        windows.forEach {
            assertEquals(WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE, it.attributes.screenBrightness, 0f)
            assertEquals(0, it.attributes.flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
        composeRule.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        composeRule.waitForIdle()
        assertMissing("video_fullscreen")
        assertShown("lightbox_video")
    }

    @Test
    fun portraitVideoStartsTheFullScreenUpright() {
        renderPortrait()
        tap("file_preview_v1")
        tap("video_fullscreen_button")
        val activity = composeRule.activity
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT, activity.requestedOrientation)
        capture("video-fullscreen-portrait", "video_fullscreen")
        tap("video_rotate_button")
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE, activity.requestedOrientation)
        tap("video_exit_fullscreen_button")
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED, activity.requestedOrientation)
    }

    @Test
    fun pickedPortraitVideoTakesItsShapeFromTheThumbnail() {
        val draft = UploadFileDraft("content://test/tall", "tall.mov", "video/quicktime", 2_048L)
        LocalDraftThumbnailCache.put(draft.uriString, Bitmap.createBitmap(90, 160, Bitmap.Config.ARGB_8888).asImageBitmap())
        render(state(ScreenRoute.UPLOAD).copy(uploadFiles = listOf(draft)))
        tap("upload_file_preview_0")
        assertEquals(9f / 16f, bounds("lightbox_video").run { width / height }, 0.01f)
        tap("video_fullscreen_button")
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT, composeRule.activity.requestedOrientation)
        LocalDraftThumbnailCache.clear()
    }

    @Test
    fun volumeDragChangesTheMediaVolume() {
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
        audio.setStreamVolume(AudioManager.STREAM_MUSIC, max / 2, 0)
        openFullscreen()
        composeRule.onNodeWithTag("video_gestures").performTouchInput {
            down(Offset(width * 0.8f, height * 0.3f))
            repeat(4) { moveBy(Offset(0f, height * 0.15f)) }
            up()
        }
        assertShown("video_volume_level")
        assertEquals(0, audio.getStreamVolume(AudioManager.STREAM_MUSIC))
        assertTrue("0%" in texts())
        composeRule.mainClock.advanceTimeBy(600L)
        assertMissing("video_volume_level")

        tap("video_mute_button")
        assertEquals(max / 2f, audio.getStreamVolume(AudioManager.STREAM_MUSIC).toFloat(), 1f)
    }

    @Test
    fun horizontalDragPreviewsAndThenSeeks() {
        openFullscreen()
        composeRule.onNodeWithTag("video_gestures").performTouchInput {
            down(Offset(width * 0.4f, height * 0.3f))
            moveBy(Offset(width * 0.125f, 0f))
            moveBy(Offset(width * 0.125f, 0f))
        }
        assertShown("video_seek_card")
        composeRule.onNodeWithTag("video_seek_delta", useUnmergedTree = true).assertTextEquals("+30초")
        assertCleanText()
        capture("video-fullscreen-seek", "video_fullscreen")
        composeRule.onNodeWithTag("video_gestures").performTouchInput { up() }
        composeRule.waitForIdle()
        assertMissing("video_seek_card")
        composeRule.onNodeWithTag("video_time", useUnmergedTree = true).assertTextEquals("00:30 / 03:45")
    }

    @Test
    fun tapsHideTheButtonsAndSkip() {
        openFullscreen()
        val gestures = composeRule.onNodeWithTag("video_gestures")
        gestures.performTouchInput { click(Offset(width * 0.9f, height * 0.3f)) }
        composeRule.mainClock.advanceTimeBy(600L)
        assertMissing("video_hud_top")

        gestures.performTouchInput {
            repeat(3) {
                click(Offset(width * 0.9f, height * 0.3f))
                advanceEventTime(120L)
            }
        }
        assertShown("video_skip_mark")
        assertTrue("+20초" in texts())
        composeRule.mainClock.advanceTimeBy(1_500L)
        assertMissing("video_skip_mark")
        gestures.performTouchInput { click(Offset(width * 0.5f, height * 0.3f)) }
        composeRule.mainClock.advanceTimeBy(600L)
        composeRule.onNodeWithTag("video_time", useUnmergedTree = true).assertTextEquals("00:20 / 03:45")
        assertShown("video_hud_top")
    }

    @Test
    fun skipHandleLiesAgainstTheEdgeAndOnlySlidesInOnce() {
        openFullscreen()
        val screen = bounds("video_fullscreen")
        val gestures = composeRule.onNodeWithTag("video_gestures")
        fun tapAt(place: Float, times: Int) = gestures.performTouchInput {
            repeat(times) {
                click(Offset(width * place, height * 0.3f))
                advanceEventTime(100L)
            }
        }
        fun assertCompact(handle: DpRect) {
            // Icon and both paddings: (20 + 11 * 2) * 1.18
            assertEquals(49.56f, handle.height.value, 1f)
            assertTrue("${handle.width}", handle.width < screen.width * 0.35f)
            assertEquals((screen.top + screen.bottom).value / 2f, (handle.top + handle.bottom).value / 2f, 1f)
        }
        composeRule.mainClock.autoAdvance = false

        tapAt(0.9f, times = 2)
        composeRule.mainClock.advanceTimeBy(48L)
        assertTrue("+10초" in texts())
        assertTrue("The handle comes from outside", bounds("video_skip_mark").right > screen.right)
        composeRule.mainClock.advanceTimeBy(250L)
        val right = bounds("video_skip_mark")
        assertEquals(screen.right.value, right.right.value, 0.5f)
        assertCompact(right)
        capture("video-fullscreen-skip-right", "video_fullscreen")

        tapAt(0.9f, times = 1)
        repeat(4) {
            composeRule.mainClock.advanceTimeByFrame()
            assertEquals("The handle stays", screen.right.value, bounds("video_skip_mark").right.value, 0.5f)
        }
        assertTrue("+20초" in texts())

        tapAt(0.1f, times = 2)
        composeRule.mainClock.advanceTimeBy(48L)
        assertTrue("-10초" in texts())
        assertTrue("The other side slides in again", bounds("video_skip_mark").left < screen.left)
        composeRule.mainClock.advanceTimeBy(250L)
        val left = bounds("video_skip_mark")
        assertEquals(screen.left.value, left.left.value, 0.5f)
        assertCompact(left)

        tapAt(0.1f, times = 1)
        repeat(4) {
            composeRule.mainClock.advanceTimeByFrame()
            assertEquals("The handle stays", screen.left.value, bounds("video_skip_mark").left.value, 0.5f)
        }
        assertTrue("-20초" in texts())
        composeRule.mainClock.advanceTimeBy(250L)
        capture("video-fullscreen-skip-left", "video_fullscreen")
        assertCleanText()

        composeRule.mainClock.advanceTimeBy(1_000L)
        assertMissing("video_skip_mark")
    }

    @Test
    fun lockLeavesOnlyTheUnlockButton() {
        openFullscreen()
        tap("video_lock_button")
        composeRule.mainClock.advanceTimeBy(500L)
        assertShown("video_unlock_button")
        listOf("video_hud_top", "video_hud_bottom", "video_big_button").forEach(::assertMissing)
        composeRule.onNodeWithTag("video_gestures").performTouchInput {
            down(Offset(width * 0.4f, height * 0.3f))
            moveBy(Offset(width * 0.3f, 0f))
            up()
        }
        assertMissing("video_seek_card")
        pressBack()
        assertShown("video_unlock_button")
        capture("video-fullscreen-locked", "video_fullscreen")
        tap("video_unlock_button")
        composeRule.mainClock.advanceTimeBy(500L)
        assertShown("video_hud_top")
        composeRule.onNodeWithTag("video_time", useUnmergedTree = true).assertTextEquals("00:00 / 03:45")
    }

    @Test
    @Config(sdk = [36], qualifiers = "w915dp-h412dp-land-xxhdpi")
    fun landscapeFullScreenFitsItsButtonsAndMenus() {
        openFullscreen()
        val screen = bounds("video_fullscreen")
        assertTrue(bounds("video_quality_button").left > bounds("video_network_badge").right)
        capture("video-fullscreen-land", "video_fullscreen")
        tap("video_fit_button")
        assertTrue("채우기" in texts())
        tap("video_quality_button")
        composeRule.mainClock.advanceTimeBy(500L)
        val menu = bounds("video_quality_menu")
        assertEquals(58f, menu.top.value, 0.5f)
        assertEquals(20f, (screen.right - menu.right).value, 0.5f)
        assertTrue(menu.bottom <= screen.bottom)
        capture("video-fullscreen-quality", "video_fullscreen")
        tap("video_quality_480p")
        tap("video_rate_button")
        tap("video_rate_1.5x")
        assertTrue("1.5x" in texts())
        assertCleanText()
        tap("video_rotate_button")
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT, composeRule.activity.requestedOrientation)
        tap("video_exit_fullscreen_button")
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED, composeRule.activity.requestedOrientation)
        composeRule.onNodeWithTag("video_quality_button").assertTextEquals("480p")
    }

    // Quality upgrades

    private fun controller(
        client: OkHttpClient? = null,
        serverUrl: String = "https://drop.example.test",
        network: VideoNetworkType = VideoNetworkType.WIFI,
        load: suspend (String?) -> VideoManifestDto?,
    ) = VideoPlaybackController(
        context = context,
        video = LightboxVideo("v1", "clip.mp4", "/api/v1/files/v1/video/manifest", "/api/v1/files/v1/video/stream", false, 225.0),
        host = VideoPlaybackHost(serverUrl, client, loadManifest = { _, prefer -> load(prefer) }),
        network = network,
    )

    private fun TestScope.advance(ms: Long) {
        advanceTimeBy(ms)
        runCurrent()
    }

    @Test
    fun readyLowerQualityPlaysUntilTheWantedOneIsEncoded() = runTest {
        var encoded = false
        val asked = mutableListOf<String?>()
        val controller = controller(network = VideoNetworkType.CELLULAR) { prefer ->
            asked += prefer
            manifest.copy(
                qualities = listOf(option("original"), option("720p", if (encoded) "ready" else "encoding"), option("360p")),
            )
        }
        val job = launch { controller.followQuality(controller.wantedQuality) }
        runCurrent()
        assertEquals("360p", controller.playingQualityId)
        assertEquals("720p", controller.shownQualityId)
        advance(2_500L)
        assertEquals("360p", controller.playingQualityId)
        encoded = true
        advance(2_400L)
        assertEquals("360p", controller.playingQualityId)
        advance(100L)
        assertEquals("720p", controller.playingQualityId)
        assertTrue("Polling must end with the upgrade", job.isCompleted)
        assertEquals(listOf<String?>("720p", "720p", "720p"), asked)
    }

    @Test
    fun missingManifestFallsBackToTheUploadedFile() = runTest {
        var tries = 0
        val controller = controller {
            tries++
            null
        }
        controller.followQuality(StreamQualityPreference.P720)
        assertEquals(2, tries)
        assertEquals("original", controller.playingQualityId)
        assertNull(controller.manifest)
    }

    @Test
    fun upgradeKeepsPositionSpeedAndPlayback() {
        val server = MockWebServer()
        repeat(8) { server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)) }
        server.start()
        var status = "encoding"
        val controller = controller(OkHttpClient(), server.url("/").toString()) {
            manifest.copy(qualities = listOf(option("original"), option("1080p", status), option("480p")))
        }
        try {
            runTest {
                controller.play()
                controller.changeSpeed(1.5f)
                controller.seekTo(84_000L)
                val job = launch { controller.followQuality(StreamQualityPreference.P1080) }
                runCurrent()
                assertTrue(controller.isPrepared)
                assertEquals("480p", controller.playingQualityId)
                controller.seekTo(90_000L)
                status = "ready"
                advance(2_500L)
                job.join()
                controller.syncPosition()
                assertEquals("1080p", controller.playingQualityId)
                assertEquals(90_000L, controller.positionMs)
                assertEquals(1.5f, controller.speed, 0f)
                assertTrue(controller.wantsPlay)
                assertFalse(controller.hasFailed)
            }
        } finally {
            controller.release()
            server.shutdown()
        }
        assertFalse(controller.isPrepared)
        assertFalse(controller.wantsPlay)
    }

    @Test
    fun upgradePollPrefersResolvedTargetQualityWhenSourceIsSmaller() = runTest {
        var encoded = false
        val asked = mutableListOf<String?>()
        val controller = controller(network = VideoNetworkType.CELLULAR) { prefer ->
            asked += prefer
            manifest.copy(
                qualities = listOf(option("original"), option("480p", if (encoded) "ready" else "pending"), option("360p")),
            )
        }
        val job = launch { controller.followQuality(StreamQualityPreference.P720) }
        runCurrent()
        assertEquals("360p", controller.playingQualityId)
        assertEquals("480p", controller.shownQualityId)
        encoded = true
        advance(2_500L)
        assertEquals("480p", controller.playingQualityId)
        assertTrue(job.isCompleted)
        assertEquals(listOf<String?>("720p", "480p"), asked)
    }

    @Test
    fun hlsFailureFallsBackToOriginalAndStopsPolling() = runTest {
        val controller = controller(network = VideoNetworkType.CELLULAR) {
            manifest.copy(qualities = listOf(option("original"), option("720p", "encoding"), option("360p")))
        }
        val job = launch { controller.followQuality(StreamQualityPreference.P720) }
        runCurrent()
        assertEquals("360p", controller.playingQualityId)
        controller.onHlsFailed()
        assertTrue(controller.isHlsFallbackToOriginal)
        assertEquals("original", controller.playingQualityId)
        assertFalse(controller.hasFailed)
        job.cancel()
        controller.followQuality(StreamQualityPreference.P720)
        assertEquals("original", controller.playingQualityId)
    }
}
