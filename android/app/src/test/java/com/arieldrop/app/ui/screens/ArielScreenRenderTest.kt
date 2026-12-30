package com.arieldrop.app.ui.screens

import android.app.Activity
import android.app.Application
import android.content.ClipData
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color as AndroidColor
import android.net.Uri
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import androidx.activity.ComponentActivity
import androidx.activity.ComponentDialog
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertHeightIsEqualTo
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.assertWidthIsEqualTo
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.click
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.pressKey
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpRect
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import androidx.compose.ui.unit.width
import androidx.core.view.WindowCompat
import androidx.test.core.app.ApplicationProvider
import com.arieldrop.app.GetMultipleMediaContentContract
import com.arieldrop.app.MainActivity
import com.arieldrop.app.core.model.AppReleaseDto
import com.arieldrop.app.core.model.ArielExpression
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.BundleSearchCategory
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DialogueLine
import com.arieldrop.app.core.model.DirectTransferDto
import com.arieldrop.app.core.model.DirectTransferFileDto
import com.arieldrop.app.core.model.DirectTransferStatus
import com.arieldrop.app.core.model.DirectTransferTargetDto
import com.arieldrop.app.core.model.EvictionDto
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.ServerCapacityDto
import com.arieldrop.app.core.model.StorageDto
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.ui.components.ArielCharacterAssets
import com.arieldrop.app.ui.components.DirectPushMood
import com.arieldrop.app.ui.components.LocalDraftThumbnailCache
import com.arieldrop.app.ui.components.PreviewByteCache
import com.arieldrop.app.ui.components.ThumbnailByteCache
import com.arieldrop.app.ui.components.decodeSampledUriBitmapLegacy
import com.arieldrop.app.ui.components.isPotentiallyAnimatedImage
import com.arieldrop.app.ui.state.ActiveDownload
import com.arieldrop.app.ui.state.AppUpdateUiState
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.BundleEditUiState
import com.arieldrop.app.ui.state.DirectInboxUiState
import com.arieldrop.app.ui.state.DirectReceiveUiState
import com.arieldrop.app.ui.state.DirectTransferPhase
import com.arieldrop.app.ui.state.DirectTransferUiState
import com.arieldrop.app.ui.state.ScreenRoute
import com.arieldrop.app.ui.state.SettingsTab
import com.arieldrop.app.ui.state.SettingsUiState
import com.arieldrop.app.ui.state.StorageAlert
import com.arieldrop.app.ui.state.StorageFormUiState
import com.arieldrop.app.ui.state.StorageSettingsUiState
import com.arieldrop.app.ui.state.TransferTab
import com.arieldrop.app.ui.state.withBundleTagSearch
import com.arieldrop.app.ui.state.withClearedSearch
import com.arieldrop.app.ui.state.withCommittedSearchSlot
import com.arieldrop.app.ui.state.withPickedSearchTag
import com.arieldrop.app.ui.state.withSearchCaret
import com.arieldrop.app.ui.state.withSearchCategory
import com.arieldrop.app.ui.state.withSearchSlotText
import com.arieldrop.app.ui.state.withoutSearchTag
import java.io.File
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.sqrt
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w412dp-h915dp-xxhdpi")
class ArielScreenRenderTest {

    @get:Rule
    val composeRule = createComposeRule()

    private val context: Application get() = ApplicationProvider.getApplicationContext()

    private val line = DialogueLine(ArielExpression.DEFAULT, "뭘 할래요?")

    private fun storage(id: String, name: String, used: Long, max: Long, bookmarked: Long = 0L) = StorageDto(
        id = id,
        name = name,
        usedBytes = used,
        maxBytes = max,
        availableBytes = max - used,
        bundleCount = 1,
        fileCount = 1,
        bookmarkedBytes = bookmarked,
        bookmarkedBundleCount = if (bookmarked > 0L) 1 else 0,
        limitBytes = max,
    )

    private fun baseState(
        route: ScreenRoute,
        status: DeviceStatus = DeviceStatus.APPROVED,
        hasDefaultServerUrl: Boolean = true,
    ) = ArielUiState(
        route = route,
        dialogue = line,
        serverUrl = "https://drop.example.test",
        serverUrlInput = "https://drop.example.test",
        hasDefaultServerUrl = hasDefaultServerUrl,
        deviceNameInput = "Pixel",
        registeredDeviceName = if (status == DeviceStatus.UNREGISTERED) null else "Pixel",
        deviceStatus = status,
        deviceId = "device-1",
        fingerprint = "0123456789abcdef0123456789abcdef",
        storages = listOf(
            storage("s1", "기본", used = 1_288_490_189L, max = 32_212_254_720L)
                .copy(bundleCount = 9, unseenCount = 4),
        ),
    )

    private fun render(
        state: ArielUiState,
        loadThumbnail: suspend (String) -> ByteArray? = { null },
        loadPreview: suspend (FileDto) -> ByteArray? = { null },
    ) {
        composeRule.setContent {
            ArielAppRoot(
                state = state,
                onIntent = {},
                loadThumbnail = loadThumbnail,
                loadPreview = loadPreview,
            )
        }
        composeRule.waitForIdle()
    }

    private fun collectTexts(): List<String> {
        val texts = mutableListOf<String>()
        fun visit(node: SemanticsNode) {
            node.config.getOrNull(SemanticsProperties.Text)?.forEach { texts += it.text }
            node.config.getOrNull(SemanticsProperties.EditableText)?.let { texts += it.text }
            node.config.getOrNull(SemanticsProperties.ContentDescription)?.let { texts += it }
            node.children.forEach(::visit)
        }
        composeRule.onAllNodes(isRoot(), useUnmergedTree = true).fetchSemanticsNodes().forEach(::visit)
        return texts
    }

    private fun assertCleanText() {
        val texts = collectTexts()
        assertTrue("No text nodes were collected", texts.isNotEmpty())
        texts.forEach { text ->
            FORBIDDEN_CHARACTERS.forEach { forbidden ->
                assertFalse(
                    "Forbidden character U+%04X in \"%s\"".format(forbidden.code, text),
                    text.contains(forbidden),
                )
            }
            assertFalse("Forbidden badge unit in \"$text\"", Regex("^\\d+\\s*묶음$").matches(text.trim()))
        }
    }

    private fun capture(name: String) {
        val directory = System.getProperty("ariel.render.dir")?.takeIf { it.isNotBlank() } ?: return
        val folder = File(directory).apply { mkdirs() }
        val bitmap = composeRule.onRoot().captureToImage().asAndroidBitmap()
        File(folder, "$name.png").outputStream().use { output ->
            assertTrue(bitmap.compress(Bitmap.CompressFormat.PNG, 100, output))
        }
    }

    private fun bounds(tag: String): DpRect =
        composeRule.onNodeWithTag(tag, useUnmergedTree = true).getUnclippedBoundsInRoot()

    private fun assertPortraitDock(expectedText: String = line.text) {
        composeRule.onNodeWithTag("back_home_button").assertIsDisplayed()
        composeRule.onNodeWithTag("portrait_dock", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithTag("portrait_image", useUnmergedTree = true)
            .assertIsDisplayed()
            .assertWidthIsEqualTo(58.dp)
            .assertHeightIsEqualTo(58.dp)

        val dock = bounds("portrait_dock")
        val portrait = bounds("portrait_image")
        val bubble = bounds("speech_bubble")
        assertTrue(portrait.left >= dock.left)
        assertTrue("Portrait must sit at the left edge of the dock", portrait.left - dock.left <= 24.dp)
        assertTrue(portrait.top >= dock.top && portrait.bottom <= dock.bottom)
        assertTrue("Bubble must be right of the portrait without overlap", bubble.left >= portrait.right)
        assertTrue(bubble.right <= dock.right)
        assertTrue(bubble.top >= dock.top && bubble.bottom <= dock.bottom)
        composeRule.onNodeWithTag("speech_bubble_label", useUnmergedTree = true).assertTextEquals("ARIEL")
        composeRule.onNodeWithTag("speech_bubble_text", useUnmergedTree = true).assertTextEquals(expectedText)
    }

    // Assets

    @Test
    fun standingAssetsDecode() {
        ArielExpression.entries.forEach { expression ->
            val path = ArielCharacterAssets.standingPath(expression)
            val bitmap = context.assets.open(path).use { BitmapFactory.decodeStream(it) }
            assertNotNull(path, bitmap)
            assertEquals(path, 1400, bitmap.height)
            assertTrue(path, abs(bitmap.width.toFloat() / bitmap.height.toFloat() - 700f / 1024f) < 0.01f)
            assertNotNull(path, ArielCharacterAssets.load(context, path))
        }
        DirectPushMood.entries.forEach { mood ->
            val path = ArielCharacterAssets.directPushMobilePath(mood)
            val bitmap = context.assets.open(path).use { BitmapFactory.decodeStream(it) }
            assertNotNull(path, bitmap)
            assertTrue(path, bitmap.width > 0 && bitmap.height > 0)
            assertNotNull(path, ArielCharacterAssets.load(context, path))
        }
    }

    @Test
    fun portraitAssetsDecode() {
        ArielExpression.entries.forEach { expression ->
            val path = ArielCharacterAssets.portraitPath(expression)
            val bitmap = context.assets.open(path).use { BitmapFactory.decodeStream(it) }
            assertNotNull(path, bitmap)
            assertEquals(path, 240, bitmap.width)
            assertEquals(path, 240, bitmap.height)
            assertNotNull(path, ArielCharacterAssets.load(context, path))
        }
    }

    @Test
    fun dialoguesLoad() {
        val raw = context.assets.open("character/dialogues.json").bufferedReader().use { it.readText() }
        val root = Json.parseToJsonElement(raw).jsonObject

        POOL_KEYS.forEach { key -> assertTrue("Missing pool $key", root.containsKey(key)) }
        val actions = root.getValue("actions").jsonObject
        ACTION_KEYS.forEach { key -> assertTrue("Missing action $key", actions.containsKey(key)) }

        val texts = mutableListOf<String>()
        fun visit(element: JsonElement) {
            when (element) {
                is JsonArray -> element.forEach(::visit)
                is JsonObject -> {
                    val text = element["text"]
                    if (text != null) {
                        val expression = element.getValue("expr").jsonPrimitive.content
                        assertTrue(expression, ArielExpression.entries.any { it.assetSuffix == expression })
                        texts += text.jsonPrimitive.content
                    } else {
                        element.values.forEach(::visit)
                    }
                }
                else -> Unit
            }
        }
        visit(root)

        assertTrue("Expected at least 1000 unique lines", texts.toSet().size >= 1000)
        texts.forEach { text ->
            assertTrue(text.isNotBlank())
            FORBIDDEN_CHARACTERS.forEach { assertFalse(text, text.contains(it)) }
        }
    }

    // Lobby

    @Test
    fun lobby() {
        render(baseState(ScreenRoute.LOBBY))

        listOf(
            "storage_bar", "lobby_menu_grid", "upload_tile", "download_tile",
            "download_count_badge", "speech_bubble", "ariel_standing", "title_logo", "header_connection_button",
            "lobby_direct_button", "lobby_settings_button",
        ).forEach { composeRule.onNodeWithTag(it, useUnmergedTree = true).assertIsDisplayed() }

        composeRule.onNodeWithTag("funnel_badge", useUnmergedTree = true).assertDoesNotExist()
        composeRule.onNodeWithTag("lobby_update_banner", useUnmergedTree = true).assertDoesNotExist()
        val storage = bounds("storage_bar")
        val menuGrid = bounds("lobby_menu_grid")
        assertTrue(
            "Storage bar must span full lobby width: storage=${storage.width}, grid=${menuGrid.width}",
            abs((storage.width - menuGrid.width).value) <= 33f,
        )
        composeRule.onNodeWithTag("storage_bar").assertTextEquals("STORAGE", "1.2 GB / 30 GB")

        val upload = bounds("upload_tile")
        val download = bounds("download_tile")
        assertTrue(abs((upload.width - download.width).value) <= 1f)
        assertTrue(abs((upload.top - download.top).value) <= 0.5f)
        assertTrue(upload.right <= download.left)

        val grid = bounds("lobby_menu_grid")
        val standing = bounds("ariel_standing")
        val bubble = bounds("speech_bubble")
        assertTrue("Menu grid must not cover the character", grid.bottom <= standing.top)
        assertTrue("Menu grid must not cover the bubble", grid.bottom <= bubble.top)
        assertTrue("Bubble must not cover the character", bubble.bottom <= standing.top)
        assertTrue("Character must be large", standing.height >= 300.dp)
        assertTrue(abs(standing.width.value / standing.height.value - 700f / 1024f) < 0.02f)
        assertTrue("Character must be anchored to the left", standing.left <= 24.dp)
        assertTrue(
            "Bubble must start at 16% of the character width",
            abs((bubble.left - (standing.left + standing.width * 0.16f)).value) <= 1f,
        )
        assertTrue(bubble.width >= 144.dp)

        val badge = bounds("download_count_badge")
        assertTrue(badge.top < download.top && badge.bottom > download.top)
        assertTrue(badge.left < download.right && badge.right > download.right)
        assertTrue(badge.height >= 22.dp)
        assertTrue(badge.width >= 24.dp)
        composeRule.onNodeWithTag("download_count_badge").assertTextEquals("4")
        assertTrue(collectTexts().contains("미확인 다운로드 4건"))
        val visibleBadge = composeRule.onNodeWithTag("download_count_badge").getBoundsInRoot()
        assertTrue("Badge must not be clipped", abs((visibleBadge.width - badge.width).value) <= 0.5f)
        assertTrue("Badge must not be clipped", abs((visibleBadge.height - badge.height).value) <= 0.5f)

        composeRule.onNodeWithTag("speech_bubble_label", useUnmergedTree = true).assertTextEquals("ARIEL")
        val bubbleTexts = mutableListOf<String>()
        fun visit(node: SemanticsNode) {
            node.config.getOrNull(SemanticsProperties.Text)?.forEach { bubbleTexts += it.text }
            node.children.forEach(::visit)
        }
        visit(composeRule.onNodeWithTag("speech_bubble", useUnmergedTree = true).fetchSemanticsNode())
        assertEquals(listOf("ARIEL", line.text), bubbleTexts)

        composeRule.onNodeWithTag("header_connection_button").assertTextEquals("연결됨")
        assertCleanText()
        capture("lobby")
    }

    private fun renderLobby(
        statusBar: Int,
        navigationBar: Int = 0,
        text: String = line.text,
        errorMessage: String? = null,
        onIntent: (ArielIntent) -> Unit = {},
    ) {
        composeRule.setContent {
            ArielAppRoot(
                state = baseState(ScreenRoute.LOBBY).copy(
                    dialogue = DialogueLine(ArielExpression.DEFAULT, text),
                    errorMessage = errorMessage,
                ),
                onIntent = onIntent,
                loadThumbnail = { null },
                safeInsets = WindowInsets(0.dp, statusBar.dp, 0.dp, navigationBar.dp),
            )
        }
        composeRule.waitForIdle()
    }

    /** The direct button hangs under the download tile, right-aligned, and nothing in the stage reaches it. */
    private fun assertDirectButtonUnderTiles() {
        val download = bounds("download_tile")
        val direct = bounds("lobby_direct_button")
        assertEquals(download.bottom.value + 12f, direct.top.value, 0.5f)
        assertEquals(download.right.value, direct.right.value, 0.5f)
        assertTrue("$direct is wider than $download", direct.left >= download.left - 0.5.dp)
        assertTrue("$direct", direct.bottom <= bounds("speech_bubble").top)
        assertTrue(bounds("speech_bubble").bottom <= bounds("ariel_standing").top)
    }

    @Test
    fun lobbyDirectButtonMatchesDesignCanvas() {
        val intents = mutableListOf<ArielIntent>()
        renderLobby(
            statusBar = 36,
            text = "그렇게 조심스럽게 다루지 않아도 돼요. 난 생각보다 튼튼해요.",
            onIntent = { intents += it },
        )

        assertDirectButtonUnderTiles()
        val direct = bounds("lobby_direct_button")
        assertEquals(156f, direct.width.value, 0.5f)
        assertEquals(54f, direct.height.value, 0.5f)
        assertEquals(444f, bounds("ariel_standing").height.value, 0.5f)

        composeRule.onNodeWithTag("lobby_direct_button").performClick()
        assertEquals(listOf<ArielIntent>(ArielIntent.Navigate(ScreenRoute.DIRECT_TRANSFER)), intents)
    }

    @Test
    @Config(sdk = [36], qualifiers = "w360dp-h740dp-xxhdpi")
    fun lobbyDirectButtonClearsBubbleOnShortPhone() {
        renderLobby(statusBar = 24, text = "짧은 화면에서도 두 줄로 내려가는 대사가 버튼에 닿지 않아야 해요.")
        assertDirectButtonUnderTiles()
    }

    @Test
    @Config(sdk = [36], qualifiers = "w320dp-h700dp-xxhdpi")
    fun lobbyDirectButtonStaysWithinTileOnNarrowPhone() {
        renderLobby(statusBar = 24)
        assertDirectButtonUnderTiles()
    }

    /** Ariel and her bubble stand left of the buttons, and everything is inside the window without overlapping. */
    private fun assertLandscapeLobby() {
        val root = composeRule.onRoot().getBoundsInRoot()
        val standing = bounds("ariel_standing")
        val bubble = bounds("speech_bubble")
        val upload = bounds("upload_tile")
        val download = bounds("download_tile")
        val direct = bounds("lobby_direct_button")
        val inbox = bounds("lobby_inbox_button")
        val settings = bounds("lobby_settings_button")
        assertTrue("$standing $upload", standing.right <= upload.left)
        assertTrue("$bubble $standing", bubble.bottom <= standing.top)
        assertTrue("$bubble", bubble.top >= bounds("title_logo").bottom)
        assertTrue("$bubble $upload", bubble.right <= upload.left || bubble.bottom <= upload.top)
        assertEquals(upload.top.value, download.top.value, 0.5f)
        assertTrue("$upload", upload.top >= bounds("storage_bar").bottom)
        assertTrue("$direct $download", direct.top >= download.bottom)
        assertTrue("$settings $direct", settings.top >= direct.bottom || settings.left >= direct.right)
        assertTrue("$inbox", inbox.width >= 44.dp && inbox.height >= 60.dp)
        assertTrue("$settings", settings.width >= 44.dp && settings.height >= 60.dp)
        listOf(standing, bubble, upload, download, direct, inbox, settings).forEach {
            assertTrue("$it $root", it.left >= root.left && it.right <= root.right && it.bottom <= root.bottom + 0.5.dp)
        }
        assertCleanText()
    }

    @Test
    @Config(sdk = [36], qualifiers = "w915dp-h412dp-land-xxhdpi")
    fun lobbyLandscape() {
        val intents = mutableListOf<ArielIntent>()
        renderLobby(
            statusBar = 24,
            text = "가로 화면에서 두 줄로 내려가는 길이의 대사예요. 말풍선은 아리엘 머리 위에 있어요.",
            onIntent = { intents += it },
        )
        capture("lobby-landscape")
        assertLandscapeLobby()
        // Shares of the desktop lobby in the design: Ariel 68% of the height, buttons from 45.9% to 96.2% of the width.
        val content = 412f - 24f
        assertEquals(0.68f, bounds("ariel_standing").height.value / content, 0.02f)
        assertEquals(0.459f, bounds("upload_tile").left.value / 915f, 0.005f)
        assertEquals(0.962f, bounds("download_tile").right.value / 915f, 0.005f)
        assertEquals(0.962f, bounds("lobby_direct_button").right.value / 915f, 0.005f)
        assertEquals(0.302f, bounds("upload_tile").height.value / content, 0.005f)
        assertEquals(0.316f, (bounds("upload_tile").top.value - 24f) / content, 0.005f)

        composeRule.onNodeWithTag("lobby_direct_button").performClick()
        composeRule.onNodeWithTag("lobby_settings_button").performClick()
        assertEquals(
            listOf<ArielIntent>(
                ArielIntent.Navigate(ScreenRoute.DIRECT_TRANSFER),
                ArielIntent.Navigate(ScreenRoute.SETTINGS),
            ),
            intents,
        )
    }

    @Test
    @Config(sdk = [36], qualifiers = "w780dp-h360dp-land-xxhdpi")
    fun lobbyLandscapeOnLowPhone() {
        val text = mutableStateOf("")
        composeRule.setContent {
            ArielAppRoot(
                state = baseState(ScreenRoute.LOBBY).copy(dialogue = DialogueLine(ArielExpression.DEFAULT, text.value)),
                onIntent = {},
                loadThumbnail = { null },
                safeInsets = WindowInsets(0.dp, 24.dp, 0.dp, 24.dp),
            )
        }
        listOf(
            "한 줄 길이의 대사예요.",
            "낮은 가로 화면에서도 두 줄로 내려가는 대사가 로고나 타일에 닿지 않아야 해요.",
            "낮은 가로 화면에서 세 줄로 내려가는 대사는 말풍선 안에서 스크롤돼요. 이때도 로고나 타일에 닿지 않고 아리엘의 크기도 그대로여야 해요. " +
                "세 줄이 넘는지 확인하려고 문장을 하나 더 붙였어요.",
        ).forEachIndexed { index, line ->
            text.value = line
            composeRule.waitForIdle()
            capture("lobby-landscape-low-${index + 1}")
            assertLandscapeLobby()
        }
    }

    @Test
    @Config(sdk = [36], qualifiers = "w412dp-h457dp-xxhdpi")
    fun lobbyInSplitScreenUsesLandscapeLayout() {
        renderLobby(statusBar = 0, navigationBar = 48)
        capture("lobby-split")
        assertTrue(bounds("speech_bubble_text").height >= 20.dp)
        assertLandscapeLobby()
    }

    @Test
    fun lobbyErrorNoticeFollowsDirectButton() {
        renderLobby(statusBar = 36, errorMessage = "네트워크 오류가 발생했습니다")
        assertDirectButtonUnderTiles()
        assertTrue(bounds("lobby_direct_button").bottom <= bounds("error_message").top)
    }

    @Test
    fun lobbyStandingSizeIsIndependentOfDialogueLines() {
        val stateHolder = androidx.compose.runtime.mutableStateOf(
            baseState(ScreenRoute.LOBBY).copy(dialogue = DialogueLine(ArielExpression.DEFAULT, "뭘 할래요?")),
        )
        composeRule.setContent {
            ArielAppRoot(state = stateHolder.value, onIntent = {}, loadThumbnail = { null })
        }
        composeRule.waitForIdle()
        val shortStanding = bounds("ariel_standing")

        stateHolder.value = stateHolder.value.copy(
            dialogue = DialogueLine(
                ArielExpression.SMILE,
                "대사가 아주 길어져서 세 줄이나 네 줄로 줄바꿈이 일어나더라도 아리엘 스탠딩 이미지의 가로와 세로 크기는 단 1픽셀도 달라지지 않고 항상 일정하게 유지되어야 해요.",
            ),
        )
        composeRule.waitForIdle()
        val longStanding = bounds("ariel_standing")

        assertTrue(
            "Standing height changed: short=${shortStanding.height}, long=${longStanding.height}",
            abs((shortStanding.height - longStanding.height).value) <= 0.5f,
        )
        assertTrue(
            "Standing width changed: short=${shortStanding.width}, long=${longStanding.width}",
            abs((shortStanding.width - longStanding.width).value) <= 0.5f,
        )
        val longBubble = bounds("speech_bubble")
        assertTrue("Long bubble must not overlap standing", longBubble.bottom <= longStanding.top)
    }

    @Test
    fun lobbyStorageBarFallsBackToUnknownOnLoadError() {
        render(
            baseState(ScreenRoute.LOBBY).copy(
                storages = emptyList(),
                isLoadingData = false,
                errorMessage = "네트워크 오류가 발생했습니다",
            ),
        )
        composeRule.onNodeWithTag("storage_bar").assertTextEquals("STORAGE", "용량 미확인")
        assertCleanText()
    }

    @Test
    @Config(sdk = [36], qualifiers = "w360dp-h740dp-xxhdpi")
    fun lobbyShortScreenKeepsStandingFixedWithoutBubbleOverlap() {
        val stateHolder = androidx.compose.runtime.mutableStateOf(
            baseState(ScreenRoute.LOBBY).copy(dialogue = DialogueLine(ArielExpression.DEFAULT, "뭘 할래요?")),
        )
        composeRule.setContent {
            ArielAppRoot(state = stateHolder.value, onIntent = {}, loadThumbnail = { null })
        }
        composeRule.waitForIdle()
        val shortStanding = bounds("ariel_standing")

        stateHolder.value = stateHolder.value.copy(
            dialogue = DialogueLine(
                ArielExpression.SMILE,
                "짧은 화면에서 네 줄 이상 길게 내려가는 대사가 나와도 말풍선이 스탠딩 상단을 가리지 않고 스탠딩 크기가 항상 일정해야 합니다.",
            ),
        )
        composeRule.waitForIdle()
        val longStanding = bounds("ariel_standing")
        val longBubble = bounds("speech_bubble")

        assertTrue(abs((shortStanding.height - longStanding.height).value) <= 0.5f)
        assertTrue("Bubble overlapped standing on short screen", longBubble.bottom <= longStanding.top)
    }

    // Upload

    @Test
    fun upload() {
        render(
            baseState(ScreenRoute.UPLOAD).copy(
                uploadFiles = listOf(
                    UploadFileDraft("content://test/1", "travel.png", "image/png", 2_516_582L),
                    UploadFileDraft("content://test/2", "notes.pdf", "application/pdf", 184_320L),
                ),
                titleInput = "여행 사진",
                memoInput = "집에서 열어 볼 것",
            ),
        )

        assertPortraitDock()
        listOf(
            "upload_pick_button", "upload_file_list", "upload_file_rail", "upload_file_block_0",
            "upload_file_block_1", "upload_remove_0", "upload_remove_1",
            "upload_title_input", "upload_memo_input", "upload_submit_button", "upload_bottom_action_bar",
        ).forEach { composeRule.onNodeWithTag(it, useUnmergedTree = true).assertExists() }
        composeRule.onNodeWithTag("upload_title_count", useUnmergedTree = true).assertTextEquals("5 / 200")
        composeRule.onNodeWithTag("upload_submit_button").assertIsDisplayed()

        // Verify redesigned vertical order: file list -> title -> memo -> file pick button -> pinned upload button -> portrait dock
        val fileListBounds = bounds("upload_file_list")
        val titleBounds = bounds("upload_title_input")
        val memoBounds = bounds("upload_memo_input")
        val pickBounds = bounds("upload_pick_button")
        val submitBounds = bounds("upload_submit_button")
        val dockBounds = bounds("portrait_dock")
        assertTrue("File list must sit above title", fileListBounds.bottom <= titleBounds.top + 4.dp)
        assertTrue("Title must sit above memo", titleBounds.bottom <= memoBounds.top + 4.dp)
        assertTrue("Memo must sit above file pick button", memoBounds.bottom <= pickBounds.top + 4.dp)
        assertTrue("Pinned upload button must sit above portrait dock", submitBounds.bottom <= dockBounds.top + 2.dp)
        assertCleanText()
        capture("upload")
    }

    @Test
    fun koreanPhotoNameWrapsToTwoLines() {
        val name = "주말여행사진모음집원본파일모두모음최종본.png"
        LocalDraftThumbnailCache.put(
            "content://test/korean",
            Bitmap.createBitmap(8, 8, Bitmap.Config.ARGB_8888).asImageBitmap(),
        )
        render(
            baseState(ScreenRoute.UPLOAD).copy(
                uploadFiles = listOf(UploadFileDraft("content://test/korean", name, "image/png", 1_024L)),
            ),
        )

        val layouts = mutableListOf<TextLayoutResult>()
        composeRule.onNodeWithText(name, useUnmergedTree = true)
            .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layouts) }
        assertEquals(2, layouts.single().lineCount)
    }

    @Test
    fun uploadEmptyPlaceholderAndBottomSheetDispatchFileAndMediaIntents() {
        val intents = mutableListOf<ArielIntent>()
        composeRule.setContent {
            ArielAppRoot(
                state = baseState(ScreenRoute.UPLOAD),
                onIntent = { intents += it },
                loadThumbnail = { null },
            )
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("upload_empty_file_placeholder").assertIsDisplayed()
        composeRule.onNodeWithTag("upload_submit_button").assertIsDisplayed().assertIsNotEnabled()
        assertCleanText()

        // Open bottom sheet via file pick button -> select '파일'
        composeRule.onNodeWithTag("upload_pick_button").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("upload_sheet_title", useUnmergedTree = true)
            .assertIsDisplayed()
            .assertTextEquals("어떤 파일을 올릴래요?")
        composeRule.onNodeWithTag("upload_sheet_file_card").assertIsDisplayed()
        composeRule.onNodeWithTag("upload_sheet_photo_card").assertIsDisplayed()
        assertCleanText()

        composeRule.onNodeWithTag("upload_sheet_file_card").performClick()
        composeRule.waitForIdle()
        assertEquals(listOf(ArielIntent.PickFiles), intents)

        // Open bottom sheet via empty placeholder -> select '사진'
        composeRule.onNodeWithTag("upload_empty_file_placeholder").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("upload_sheet_photo_card").performClick()
        composeRule.waitForIdle()
        assertEquals(listOf(ArielIntent.PickFiles, ArielIntent.PickMedia), intents)
    }

    @Test
    fun uploadImageCardOpensLightboxAndRemovesFromList() {
        val stateHolder = mutableStateOf(
            baseState(ScreenRoute.UPLOAD).copy(
                uploadFiles = listOf(
                    UploadFileDraft("content://test/img1", "sunset.jpg", "image/jpeg", 1_500_000L),
                    UploadFileDraft("content://test/zip1", "archive.zip", "application/zip", 250_000L),
                ),
            ),
        )
        val removedUris = mutableListOf<String>()
        composeRule.setContent {
            ArielAppRoot(
                state = stateHolder.value,
                onIntent = { intent ->
                    if (intent is ArielIntent.RemoveFile) {
                        removedUris += intent.uriString
                        stateHolder.value = stateHolder.value.copy(
                            uploadFiles = stateHolder.value.uploadFiles.filterNot { it.uriString == intent.uriString },
                        )
                    }
                },
                loadThumbnail = { null },
            )
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("upload_file_preview_0", useUnmergedTree = true).performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("upload_lightbox_dialog", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithTag("lightbox_filename", useUnmergedTree = true).assertTextEquals("sunset.jpg")
        composeRule.onNodeWithTag("upload_lightbox_remove_button").assertIsDisplayed().performClick()
        composeRule.waitForIdle()

        assertEquals(listOf("content://test/img1"), removedUris)
        composeRule.onNodeWithTag("upload_lightbox_dialog", useUnmergedTree = true).assertDoesNotExist()
        assertCleanText()
    }

    @Test
    fun uploadMultiImageLightboxRemovesFirstAndLastWithoutCrash() {
        val stateHolder = mutableStateOf(
            baseState(ScreenRoute.UPLOAD).copy(
                uploadFiles = listOf(
                    UploadFileDraft("content://test/a", "a.jpg", "image/jpeg", 100L),
                    UploadFileDraft("content://test/b", "b.jpg", "image/jpeg", 200L),
                    UploadFileDraft("content://test/c", "c.jpg", "image/jpeg", 300L),
                ),
            ),
        )
        composeRule.setContent {
            ArielAppRoot(
                state = stateHolder.value,
                onIntent = { intent ->
                    if (intent is ArielIntent.RemoveFile) {
                        stateHolder.value = stateHolder.value.copy(
                            uploadFiles = stateHolder.value.uploadFiles.filterNot { it.uriString == intent.uriString },
                        )
                    }
                },
                loadThumbnail = { null },
            )
        }
        composeRule.waitForIdle()

        // Open on A (index 0) and remove A -> stays at index 0 which is now B (1 / 2)
        composeRule.onNodeWithTag("upload_file_preview_0", useUnmergedTree = true).performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("lightbox_filename", useUnmergedTree = true).assertTextEquals("a.jpg")
        composeRule.onNodeWithTag("upload_lightbox_remove_button").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("lightbox_filename", useUnmergedTree = true).assertTextEquals("b.jpg")
        composeRule.onNodeWithTag("lightbox_counter", useUnmergedTree = true).assertTextEquals("1 / 2")

        // Move to last image C (index 1) and remove C -> clamps to index 0 (B, 1 / 1) without IndexOutOfBoundsException
        composeRule.onNodeWithTag("lightbox_next_button").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("lightbox_filename", useUnmergedTree = true).assertTextEquals("c.jpg")
        composeRule.onNodeWithTag("upload_lightbox_remove_button").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("lightbox_filename", useUnmergedTree = true).assertTextEquals("b.jpg")
        composeRule.onNodeWithTag("lightbox_counter", useUnmergedTree = true).assertTextEquals("1 / 1")

        // Remove final image B -> closes lightbox
        composeRule.onNodeWithTag("upload_lightbox_remove_button").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("upload_lightbox_dialog", useUnmergedTree = true).assertDoesNotExist()
    }

    @Test
    fun legacyLocalDraftBitmapDecoderReadsAndDownsamplesPngStream() {
        val tmp = File.createTempFile("ariel-legacy-thumb-", ".png", context.cacheDir)
        try {
            val src = Bitmap.createBitmap(64, 48, Bitmap.Config.ARGB_8888)
            tmp.outputStream().use { out ->
                assertTrue(src.compress(Bitmap.CompressFormat.PNG, 100, out))
            }
            val decoded = decodeSampledUriBitmapLegacy(context, Uri.fromFile(tmp), maxDimension = 32)
            assertNotNull(decoded)
            assertTrue("Expected downsampled width <= 32, got ${decoded!!.width}", decoded.width <= 32)
            assertTrue("Expected downsampled height <= 32, got ${decoded.height}", decoded.height <= 32)
        } finally {
            tmp.delete()
        }
    }

    @Test
    fun mediaContentContractConfiguresChooserAndParsesMultipleUris() {
        val contract = GetMultipleMediaContentContract()
        val chooser = contract.createIntent(context, Unit)
        assertEquals(Intent.ACTION_CHOOSER, chooser.action)
        @Suppress("DEPRECATION")
        val target = chooser.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
        assertNotNull(target)
        assertEquals(Intent.ACTION_GET_CONTENT, target!!.action)
        assertEquals("*/*", target.type)
        assertTrue(target.getBooleanExtra(Intent.EXTRA_ALLOW_MULTIPLE, false))
        assertEquals(listOf("image/*", "video/*"), target.getStringArrayExtra(Intent.EXTRA_MIME_TYPES)?.toList())

        val uri1 = Uri.parse("content://media/external/images/media/1")
        val uri2 = Uri.parse("content://media/external/video/media/2")
        val clip = ClipData.newRawUri("media", uri1).apply { addItem(ClipData.Item(uri2)) }
        val clipResult = Intent().apply { clipData = clip }
        assertEquals(listOf(uri1, uri2), contract.parseResult(Activity.RESULT_OK, clipResult))

        val singleResult = Intent().apply { data = uri1 }
        assertEquals(listOf(uri1), contract.parseResult(Activity.RESULT_OK, singleResult))
        assertEquals(emptyList<Uri>(), contract.parseResult(Activity.RESULT_CANCELED, clipResult))
    }

    @Test
    fun uploadInProgress() {
        render(
            baseState(ScreenRoute.UPLOAD).copy(
                uploadFiles = listOf(UploadFileDraft("content://test/1", "travel.png", "image/png", 2_516_582L)),
                isUploading = true,
                uploadProgress = TransferProgress("travel.png", 1_048_576L, 2_516_582L),
            ),
        )

        composeRule.onNodeWithTag("upload_progress", useUnmergedTree = true).assertExists()
        composeRule.onNodeWithTag("upload_submit_button").assertDoesNotExist()
        assertTrue(collectTexts().contains("업로드 중 41%"))
        composeRule.onNodeWithTag("upload_remove_0", useUnmergedTree = true).assertDoesNotExist()
        composeRule.onNodeWithTag("upload_cancel_button").assertExists()
        composeRule.onNodeWithTag("upload_pick_button").assertIsNotEnabled()
        assertCleanText()
    }

    @Test
    fun uploadOversizeRendersInline() {
        render(
            baseState(ScreenRoute.UPLOAD).copy(
                storages = listOf(storage("s1", "기본", used = 800L, max = 1_000L)),
                uploadFiles = listOf(UploadFileDraft("content://test/1", "big.bin", "application/octet-stream", 1_200L)),
            ),
        )

        composeRule.onNodeWithTag("upload_clear_button").assertExists()
        composeRule.onNodeWithTag("upload_oversize_banner", useUnmergedTree = true).assertExists()
        assertCleanText()
    }

    private fun assertAlert(tag: String, title: String, text: String?, confirm: String) {
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("${tag}_title").assertIsDisplayed().assertTextEquals(title)
        if (text == null) {
            composeRule.onNodeWithTag("${tag}_text").assertDoesNotExist()
        } else {
            composeRule.onNodeWithTag("${tag}_text").assertIsDisplayed().assertTextEquals(text)
        }
        composeRule.onNodeWithTag("${tag}_cancel").assertIsDisplayed().assertTextEquals("취소")
        composeRule.onNodeWithTag("${tag}_confirm").assertIsDisplayed().assertTextEquals(confirm)
        val panel = bounds(tag)
        assertEquals(328f, panel.width.value, 0.5f)
        assertEquals("Centered", 206f, (panel.left.value + panel.right.value) / 2f, 0.5f)
        assertCleanText()
    }

    @Test
    fun uploadThatDeletesBundlesAsksInADialog() {
        val (_, intents) = renderChanging(
            baseState(ScreenRoute.UPLOAD).copy(
                uploadFiles = listOf(UploadFileDraft("content://test/1", "a.bin", "application/octet-stream", 300L)),
                uploadEviction = EvictionDto(bundleCount = 2, totalBytes = 1_288_490_189L),
            ),
        )
        assertAlert(
            tag = "upload_eviction",
            title = "오래된 묶음을 삭제하고 업로드할까요?",
            text = "용량 상한을 넘어 묶음 2개, 1.2 GB가 삭제됩니다.",
            confirm = "삭제하고 업로드",
        )
        composeRule.onNodeWithTag("upload_submit_button").assertExists()
        composeRule.onNodeWithTag("upload_eviction_confirm").performClick()
        composeRule.onNodeWithTag("upload_eviction_cancel").performClick()
        assertEquals(
            listOf<ArielIntent>(ArielIntent.ConfirmUploadEviction, ArielIntent.CancelUploadEviction),
            intents,
        )
    }

    @Test
    fun uploadTagsCanBeAddedAndRemoved() {
        val (state, intents) = renderChanging(
            baseState(ScreenRoute.UPLOAD).copy(uploadTags = listOf("여행", "바다"), uploadTagInput = "산"),
        )
        composeRule.onNodeWithText("태그", useUnmergedTree = true).assertExists()
        assertTrue(collectTexts().containsAll(listOf("#여행", "#바다")))
        val input = bounds("upload_tag_input")
        val add = bounds("upload_tag_add_button")
        assertTrue(bounds("upload_memo_input").bottom <= input.top)
        assertEquals(input.right.value + 8f, add.left.value, 0.5f)
        assertEquals(input.top.value, add.top.value, 0.5f)
        assertEquals(input.bottom.value + 8f, bounds("upload_tag_list").top.value, 0.5f)
        capture("upload_tags")

        composeRule.onNodeWithTag("upload_tag_add_button").performScrollTo().assertTextEquals("추가").performClick()
        composeRule.onNodeWithTag("tag_remove_바다").performScrollTo().performClick()
        composeRule.onNodeWithTag("upload_tag_input").performScrollTo().performClick()
        composeRule.onNodeWithTag("upload_tag_input").performImeAction()
        assertEquals(
            listOf(ArielIntent.AddUploadTag, ArielIntent.RemoveUploadTag("바다"), ArielIntent.AddUploadTag),
            intents,
        )

        state.value = state.value.copy(uploadTagInput = "", uploadTagError = "태그는 20개까지 추가할 수 있습니다")
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("upload_tag_error", useUnmergedTree = true).assertExists()
        assertTrue(collectTexts().contains("태그 입력"))

        state.value = state.value.copy(isUploading = true)
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("upload_tag_add_button").assertIsNotEnabled()
        composeRule.onNodeWithTag("tag_remove_여행").assertIsNotEnabled()
        assertCleanText()
    }

    @Test
    fun uploadIsBlockedWhileBookmarksLeaveNoRoom() {
        fun storages(bookmarked: Long) = listOf(storage("s1", "기본", used = 1_000L, max = 1_000L, bookmarked))
        val (state, _) = renderChanging(
            baseState(ScreenRoute.UPLOAD).copy(
                storages = storages(bookmarked = 1_000L),
                uploadFiles = listOf(UploadFileDraft("content://test/1", "a.bin", "application/octet-stream", 300L)),
                uploadEviction = EvictionDto(1, 100L),
            ),
        )
        fun assertBlocked(message: String, amount: String) {
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("upload_bookmark_banner", useUnmergedTree = true).assertExists()
            assertTrue("${collectTexts()}", collectTexts().containsAll(listOf(message, amount)))
            composeRule.onNodeWithTag("upload_eviction").assertDoesNotExist()
            composeRule.onNodeWithTag("upload_submit_button").assertIsDisplayed().assertIsNotEnabled()
            assertCleanText()
        }
        assertBlocked("북마크된 묶음으로 저장 공간이 가득 차 업로드할 수 없습니다", "북마크 1000 B / 1000 B")
        capture("upload_bookmark_full")

        state.value = state.value.copy(storages = storages(bookmarked = 800L))
        assertBlocked("북마크된 묶음으로 저장 공간이 부족해 업로드할 수 없습니다", "북마크 800 B / 1000 B")

        state.value = state.value.copy(storages = storages(bookmarked = 700L))
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("upload_bookmark_banner", useUnmergedTree = true).assertDoesNotExist()
        composeRule.onNodeWithTag("upload_eviction").assertIsDisplayed()
    }

    // Storages

    private val gb = 1024L * 1024L * 1024L

    private fun gigabytes(value: Double): Long = (value * gb).toLong()

    /** The numbers of the UI design: the default storage, the picked one and a small one. */
    private fun storagesState(route: ScreenRoute) = baseState(route).copy(
        storages = listOf(
            storage("s1", "기본", gigabytes(5.4), 30 * gb).copy(bundleCount = 3, unseenCount = 2, limitBytes = 108 * gb),
            storage("s2", "업무", gigabytes(12.8), 50 * gb, bookmarked = gigabytes(4.2))
                .copy(bundleCount = 4, unseenCount = 1, limitBytes = 128 * gb),
            storage("s3", "개인", gigabytes(3.1), 20 * gb, bookmarked = gigabytes(1.6))
                .copy(bundleCount = 3, unseenCount = 1, limitBytes = 98 * gb),
        ),
        serverCapacity = ServerCapacityDto(
            totalBytes = gigabytes(192.7),
            freeBytes = gigabytes(157.6),
            otherBytes = gigabytes(13.8),
            assignableBytes = 78 * gb,
        ),
        selectedStorageId = "s2",
        // The storages lie on the server tab of the settings.
        settings = SettingsUiState(selectedTab = SettingsTab.SERVER),
    )

    private fun assertVerticallyCentered(tag: String, otherTag: String) {
        val (first, second) = bounds(tag) to bounds(otherTag)
        assertEquals(
            "$tag and $otherTag",
            (first.top + first.bottom).value / 2f,
            (second.top + second.bottom).value / 2f,
            0.5f,
        )
    }

    @Test
    fun lobbyNamesTheStorageAndOpensTheList() {
        val (state, intents) = renderChanging(baseState(ScreenRoute.LOBBY))
        val single = bounds("storage_bar")
        composeRule.onNodeWithTag("storage_chevron", useUnmergedTree = true).assertDoesNotExist()
        assertTrue(composeRule.onNodeWithTag("storage_bar").fetchSemanticsNode().config.getOrNull(SemanticsActions.OnClick) == null)

        state.value = storagesState(ScreenRoute.LOBBY)
        composeRule.waitForIdle()
        assertEquals("The card keeps its height", single, bounds("storage_bar"))
        val texts = collectTexts()
        assertFalse(texts.contains("STORAGE"))
        assertTrue("$texts", texts.containsAll(listOf("업무", "12.8 GB / 50 GB", "스토리지 변경, 현재 업무")))
        composeRule.onNodeWithTag("download_count_badge").assertTextEquals("1")
        assertVerticallyCentered("storage_name", "storage_chevron")
        capture("storage_lobby")
        composeRule.onNodeWithTag("storage_bar").performClick()
        assertEquals(listOf<ArielIntent>(ArielIntent.OpenStoragePicker), intents)

        intents.clear()
        state.value = state.value.copy(storagePickerOpen = true)
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("storage_picker_sheet").assertIsDisplayed()
        composeRule.onNodeWithTag("storage_option_s2").assertIsSelected().assertTextEquals("업무", "12.8 GB / 50 GB")
        composeRule.onNodeWithTag("storage_option_s1").assertTextEquals("기본", "5.4 GB / 30 GB")
        composeRule.onNodeWithTag("storage_option_s3").performClick()
        assertEquals(listOf<ArielIntent>(ArielIntent.PickStorage("s3")), intents)
        assertCleanText()

        intents.clear()
        backInDialog()
        assertEquals("Back only closes the list", listOf<ArielIntent>(ArielIntent.CloseStoragePicker), intents)
    }

    @Test
    fun lobbyHidesTheBadgeWithoutUnseenBundles() {
        val state = storagesState(ScreenRoute.LOBBY)
        render(state.copy(storages = state.storages.map { it.copy(unseenCount = 0) }))
        composeRule.onNodeWithTag("download_count_badge").assertDoesNotExist()
    }

    @Test
    fun titlesNameTheStorageUntilItIsFixed() {
        val (state, intents) = renderChanging(storagesState(ScreenRoute.DOWNLOAD).copy(bundles = fixtureBundles()))
        fun show(next: ArielUiState) {
            state.value = next
            composeRule.waitForIdle()
        }
        fun assertPicker(name: String) {
            composeRule.onNodeWithTag("storage_name", useUnmergedTree = true).assertTextEquals(name)
            composeRule.onNodeWithTag("storage_chevron", useUnmergedTree = true).assertIsDisplayed()
            assertEquals(bounds("screen_title").right.value + 8f, bounds("storage_title").left.value, 0.5f)
            assertVerticallyCentered("screen_title", "storage_title")
            assertVerticallyCentered("storage_name", "storage_chevron")
        }
        fun assertFixed(name: String) {
            composeRule.onNodeWithTag("storage_name", useUnmergedTree = true).assertTextEquals(name)
            composeRule.onNodeWithTag("storage_chevron", useUnmergedTree = true).assertDoesNotExist()
        }
        assertPicker("업무")
        composeRule.onNodeWithTag("storage_title").performClick()
        assertEquals(listOf<ArielIntent>(ArielIntent.OpenStoragePicker), intents)

        show(state.value.copy(storages = state.value.storages.map { it.copy(name = "열글자로지은긴별명임") }))
        assertPicker("열글자로지은긴별명임")
        assertTrue(bounds("storage_title").right <= bounds("bulk_delete_mode_btn").left)

        show(storagesState(ScreenRoute.DOWNLOAD).copy(bundles = fixtureBundles(), isDeleteMode = true))
        composeRule.onNodeWithTag("storage_chevron", useUnmergedTree = true).assertDoesNotExist()

        show(storagesState(ScreenRoute.UPLOAD).copy(viewStorageId = "s3"))
        assertPicker("개인")
        show(state.value.copy(isUploading = true, uploadStorageId = "s1"))
        assertFixed("기본")

        val edit = editState { it.copy(sourceStorageId = "s2", storageId = "s3") }.bundleEdit
        show(storagesState(ScreenRoute.BUNDLE_EDIT).copy(bundleEdit = edit))
        assertPicker("개인")
        show(state.value.copy(bundleEdit = edit.copy(isSaving = true)))
        assertFixed("개인")

        show(baseState(ScreenRoute.UPLOAD))
        composeRule.onNodeWithTag("storage_title").assertDoesNotExist()
        assertCleanText()
    }

    @Test
    fun editRevealsWhyThePickedStorageIsTooSmall() {
        val small = storagesState(ScreenRoute.BUNDLE_EDIT).let { state ->
            state.copy(storages = state.storages.map { if (it.id == "s3") it.copy(maxBytes = 1_000L, bookmarkedBytes = 0L) else it })
        }
        val edit = editState {
            it.copy(
                sourceStorageId = "s2",
                storageId = "s2",
                memoInput = "긴 메모\n".repeat(12),
                tags = (1..18).map { tag -> "태그 번호 $tag" },
            )
        }.bundleEdit
        val (state, _) = renderChanging(small.copy(bundleEdit = edit))
        state.value = state.value.copy(bundleEdit = edit.copy(storageId = "s3"))
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("edit_oversize_banner").assertIsDisplayed()
        assertEquals(
            "Clear of the faded edge",
            bounds("edit_bottom_action_bar").top.value - 16f,
            bounds("edit_oversize_banner").bottom.value,
            0.5f,
        )
        composeRule.onNodeWithTag("edit_submit_button").assertIsNotEnabled()
    }

    @Test
    fun settingsListTheStoragesFirstOnTheServerTab() {
        val (_, intents) = renderChanging(storagesState(ScreenRoute.SETTINGS))
        composeRule.onNodeWithTag("settings_storage_card").performScrollTo()
        val card = bounds("settings_storage_card")
        val shareCard = bounds("settings_share_card")
        assertEquals(card.bottom.value + 12f, shareCard.top.value, 0.5f)
        val snsCard = bounds("settings_sns_card")
        assertEquals(shareCard.bottom.value + 12f, snsCard.top.value, 0.5f)
        assertTrue("$card", card.top >= bounds("settings_tab_server").bottom)
        composeRule.onNodeWithTag("settings_update_card").assertDoesNotExist()
        composeRule.onNodeWithTag("settings_video_card").assertDoesNotExist()
        composeRule.onNodeWithTag("server_free").assertTextEquals("서버 용량", "158 GB", "남음")
        composeRule.onNodeWithTag("server_assignable").assertTextEquals("배정 가능", "78 GB")
        val gauge = bounds("server_gauge_assigned")
        val whole = card.width.value - 34f
        assertEquals(whole * (13.8f + 100f) / 192.7f, gauge.width.value, 1f)
        assertEquals(whole * (192.7f - 157.6f) / 192.7f, bounds("server_gauge_used").width.value, 1f)
        assertTrue(collectTexts().containsAll(listOf("기본", "5.4 GB / 30 GB", "개인", "3.1 GB / 20 GB")))
        capture("storage_settings")

        composeRule.onNodeWithTag("storage_edit_s2").performScrollTo().performClick()
        composeRule.onNodeWithTag("storage_delete_s3").performScrollTo().performClick()
        composeRule.onNodeWithTag("storage_add_button").performScrollTo().assertTextEquals("스토리지 추가").performClick()
        assertEquals(
            listOf(
                ArielIntent.OpenStorageForm("s2"),
                ArielIntent.AskDeleteStorage("s3"),
                ArielIntent.OpenStorageForm(null),
            ),
            intents,
        )
        assertCleanText()
    }

    @Test
    fun onlyStorageCannotBeDeletedAndAFullServerTakesNoOther() {
        val state = storagesState(ScreenRoute.SETTINGS)
        render(
            state.copy(
                storages = state.storages.take(1),
                serverCapacity = state.serverCapacity?.copy(assignableBytes = 0L),
            ),
        )
        composeRule.onNodeWithTag("storage_edit_s1").assertExists()
        composeRule.onNodeWithTag("storage_delete_s1").assertDoesNotExist()
        composeRule.onNodeWithTag("storage_add_button").assertIsNotEnabled()
        composeRule.onNodeWithTag("server_assignable").assertTextEquals("배정 가능", "0 B")
    }

    @Test
    fun storageFormExplainsWhatCannotBeSaved() {
        fun edit(state: ArielUiState, name: String, capacity: String, error: String? = null) = state.copy(
            storageSettings = StorageSettingsUiState(
                form = StorageFormUiState(state.findStorage("s2"), name, capacity, error),
            ),
        )
        val initial = storagesState(ScreenRoute.SETTINGS)
        val (state, intents) = renderChanging(edit(initial, "업무", "200"))
        fun show(next: ArielUiState) {
            state.value = next
            composeRule.waitForIdle()
        }
        composeRule.onNodeWithTag("storage_name_input").assertIsFocused().assertTextEquals("업무")
        composeRule.onNodeWithTag("storage_form_save").assertIsDisplayed().assertIsNotEnabled().assertTextEquals("저장")
        composeRule.onNodeWithTag("storage_item_s2").assertDoesNotExist()
        composeRule.onNodeWithTag("storage_name_count").assertTextEquals("2 / 10")
        composeRule.onNodeWithTag("storage_capacity_limit").assertTextEquals("최대 128 GB")
        composeRule.onNodeWithTag("storage_form_notice").assertDoesNotExist()
        composeRule.onNodeWithTag("storage_add_button").assertExists()

        show(edit(initial, "업무", "3"))
        assertTrue(collectTexts().containsAll(listOf("북마크된 묶음보다 작게 줄일 수 없습니다", "북마크 4.2 GB")))
        composeRule.onNodeWithTag("storage_form_save").assertIsNotEnabled()
        show(edit(initial, "업무", "60", error = "서버 용량보다 크게 저장할 수 없습니다"))
        assertTrue(collectTexts().contains("서버 용량보다 크게 저장할 수 없습니다"))
        composeRule.onNodeWithTag("storage_form_save").performScrollTo().assertIsEnabled().performClick()
        composeRule.onNodeWithTag("storage_form_cancel").performScrollTo().performClick()
        composeRule.onNodeWithTag("storage_name_input").performScrollTo().performTextInput("용")
        composeRule.onNodeWithTag("storage_capacity_input").performScrollTo().performTextInput("5")
        assertEquals(ArielIntent.SubmitStorageForm, intents[0])
        assertEquals(ArielIntent.CloseStorageForm, intents[1])
        assertTrue("$intents", intents.any { it is ArielIntent.StorageNameChanged && it.value.contains("용") })
        assertTrue("$intents", intents.any { it is ArielIntent.StorageCapacityChanged && it.value.contains("5") })

        show(initial.copy(storageSettings = StorageSettingsUiState(form = StorageFormUiState(capacity = "30"))))
        composeRule.onNodeWithTag("storage_name_count").assertTextEquals("0 / 10")
        composeRule.onNodeWithTag("storage_capacity_limit").assertTextEquals("최대 78 GB")
        composeRule.onNodeWithTag("storage_form_save").assertIsDisplayed().assertIsNotEnabled().assertTextEquals("추가")
        composeRule.onNodeWithTag("storage_add_button").assertDoesNotExist()
        assertCleanText()
    }

    @Test
    fun storageAlertsNameWhatIsDeleted() {
        val initial = storagesState(ScreenRoute.SETTINGS)
        fun alert(alert: StorageAlert) = initial.copy(storageSettings = StorageSettingsUiState(alert = alert))
        val (state, intents) = renderChanging(alert(StorageAlert.Delete("s3")))
        assertAlert(
            tag = "storage_alert",
            title = "'개인' 스토리지를 삭제할까요?",
            text = "저장된 묶음 3개, 3.1 GB도 함께 삭제됩니다.",
            confirm = "삭제 확인",
        )
        assertTrue(collectTexts().contains("북마크 1개 포함"))
        composeRule.onNodeWithTag("storage_alert_confirm").performClick()
        backInDialog()
        assertEquals(listOf<ArielIntent>(ArielIntent.ConfirmStorageAlert, ArielIntent.CancelStorageAlert), intents)

        state.value = alert(StorageAlert.Shrink("s2", "10", EvictionDto(1, gigabytes(2.1))))
        assertAlert(
            tag = "storage_alert",
            title = "'업무' 용량을 10 GB로 줄일까요?",
            text = "오래된 묶음 1개, 2.1 GB가 바로 삭제됩니다.",
            confirm = "삭제하고 저장",
        )
        composeRule.onNodeWithTag("storage_alert_note").assertDoesNotExist()

        state.value = alert(StorageAlert.Delete("s1")).let { empty ->
            empty.copy(storages = empty.storages.map { it.copy(bundleCount = 0, usedBytes = 0L) })
        }
        assertAlert("storage_alert", "'기본' 스토리지를 삭제할까요?", text = null, confirm = "삭제 확인")
    }

    @Test
    fun settingsWithoutStorageListSayWhy() {
        val missing = baseState(ScreenRoute.SETTINGS).copy(
            storages = emptyList(),
            settings = SettingsUiState(selectedTab = SettingsTab.SERVER),
        )
        val (state, _) = renderChanging(missing.copy(isLoadingData = true))
        composeRule.onNodeWithTag("settings_storage_card").assertExists()
        composeRule.onNodeWithTag("settings_storage_error").assertDoesNotExist()

        state.value = missing
        composeRule.waitForIdle()
        assertTrue(
            collectTexts().containsAll(listOf("STORAGE", "스토리지 설정", "스토리지 정보를 불러오지 못했습니다")),
        )
        assertCleanText()

        state.value = storagesState(ScreenRoute.SETTINGS).copy(deviceStatus = DeviceStatus.PENDING)
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("settings_storage_card").assertDoesNotExist()
    }

    @Test
    fun settingsAreSplitIntoAGeneralAndAServerTab() {
        val general = storagesState(ScreenRoute.SETTINGS).copy(settings = SettingsUiState())
        val (state, intents) = renderChanging(general)
        val generalCards = listOf("settings_direct_card", "settings_video_card", "settings_update_card")
        val serverCards = listOf("settings_storage_card", "settings_share_card", "settings_sns_card")

        composeRule.onNodeWithTag("settings_tab_general").assertIsSelected().assertTextEquals("일반")
        composeRule.onNodeWithTag("settings_tab_server").assertTextEquals("서버")
        generalCards.forEach { composeRule.onNodeWithTag(it).assertExists() }
        serverCards.forEach { composeRule.onNodeWithTag(it).assertDoesNotExist() }
        val generalTab = bounds("settings_tab_general")
        val serverTab = bounds("settings_tab_server")
        assertEquals(38f, generalTab.height.value, 0.5f)
        assertEquals(16f, generalTab.left.value, 0.5f)
        assertEquals(8f, (serverTab.left - generalTab.right).value, 0.5f)
        assertEquals(generalTab.width.value, serverTab.width.value, 0.5f)
        assertEquals(composeRule.onRoot().getBoundsInRoot().right.value - 16f, serverTab.right.value, 0.5f)
        capture("settings_tab_general")

        composeRule.onNodeWithTag("settings_tab_server").performClick()
        assertEquals(listOf<ArielIntent>(ArielIntent.SetSettingsTab(SettingsTab.SERVER)), intents)
        state.value = general.copy(settings = SettingsUiState(selectedTab = SettingsTab.SERVER))
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("settings_tab_server").assertIsSelected()
        serverCards.forEach { composeRule.onNodeWithTag(it).assertExists() }
        generalCards.forEach { composeRule.onNodeWithTag(it).assertDoesNotExist() }
        composeRule.onNodeWithTag("settings_sns_card").performScrollTo()
        assertEquals("The tabs do not scroll", serverTab.top.value, bounds("settings_tab_server").top.value, 0.5f)
        capture("settings_tab_server")
    }

    // Locked lobby

    private val lockedLines = mapOf(
        DeviceStatus.UNREGISTERED to "내 도움이 필요해요? 그럼 먼저 서버에 연결해둬요.",
        DeviceStatus.PENDING to "어라, 아직 통과가 안 됐네요. 먼저 기기 승인부터 해 둬요.",
        DeviceStatus.REVOKED to "차단된 기기인데요. ...내가 아는 당신 맞나요?",
    )

    private val lockedTags = listOf(
        "upload_tile", "download_tile", "lobby_direct_button", "lobby_inbox_button", "lobby_settings_button",
    )

    /** Has something for every badge of the lobby. */
    private fun badgedLobby(status: DeviceStatus) = storagesState(ScreenRoute.LOBBY).copy(
        deviceStatus = status,
        pendingIncomingTransfers = listOf(
            DirectTransferDto(
                id = "tr-1",
                senderName = "Galaxy Tab S9",
                targetDeviceId = "device-1",
                totalSize = 1024L,
                fileCount = 1,
                createdAt = 1L,
                expiresAt = 2L,
            ),
        ),
        appUpdate = AppUpdateUiState(
            currentVersionCode = 1,
            availableRelease = AppReleaseDto(
                versionCode = 2,
                versionName = "9.9.9",
                fileName = "ariel.apk",
                size = 1L,
                sha256 = "0".repeat(64),
                changelog = "",
                publishedAt = 1L,
            ),
        ),
    )

    private val badgeTags = listOf("download_count_badge", "lobby_inbox_badge", "settings_update_badge")

    private fun assertLocked() {
        lockedTags.forEach { composeRule.onNodeWithTag(it).assertIsNotEnabled() }
        composeRule.onNodeWithTag("storage_bar").assertHasNoClickAction()
        badgeTags.forEach { composeRule.onNodeWithTag(it, useUnmergedTree = true).assertDoesNotExist() }
    }

    @Test
    fun unapprovedLobbyOnlyOpensTheConnectionScreen() {
        val (state, intents) = renderChanging(badgedLobby(DeviceStatus.APPROVED))
        lockedTags.forEach { composeRule.onNodeWithTag(it).assertIsEnabled() }
        composeRule.onNodeWithTag("storage_bar").assertHasClickAction()
        badgeTags.forEach { composeRule.onNodeWithTag(it, useUnmergedTree = true).assertExists() }

        for ((status, text) in lockedLines) {
            state.value = badgedLobby(status)
            composeRule.waitForIdle()
            assertLocked()
            composeRule.onNodeWithTag("speech_bubble_text", useUnmergedTree = true).assertTextEquals(text)
            intents.clear()
            (lockedTags + listOf("storage_bar", "speech_bubble", "ariel_standing")).forEach {
                composeRule.onNodeWithTag(it).performClick()
            }
            composeRule.mainClock.advanceTimeBy(30_000)
            assertEquals("$status", emptyList<ArielIntent>(), intents)
            composeRule.onNodeWithTag("header_connection_button").assertIsEnabled().performClick()
            assertEquals(listOf<ArielIntent>(ArielIntent.Navigate(ScreenRoute.CONNECTION)), intents)
            capture("lobby_locked_${status.name.lowercase()}")
        }

        // Once approved, the dialogue rotates again.
        intents.clear()
        state.value = badgedLobby(DeviceStatus.APPROVED)
        composeRule.waitForIdle()
        composeRule.mainClock.advanceTimeBy(10_100)
        assertTrue("$intents", ArielIntent.AutoRotateLobbyDialogue in intents)
    }

    @Test
    @Config(sdk = [36], qualifiers = "w915dp-h412dp-land-xxhdpi")
    fun unapprovedLandscapeLobbyIsLocked() {
        render(badgedLobby(DeviceStatus.PENDING))
        assertLocked()
        capture("lobby_locked_landscape")
    }

    @Test
    @Config(sdk = [36], qualifiers = "w412dp-h450dp-xxhdpi")
    fun unapprovedShortWindowLobbyIsLocked() {
        render(badgedLobby(DeviceStatus.REVOKED))
        assertLocked()
    }

    // Download

    private fun fixtureBundles(): List<BundleDto> {
        fun file(
            id: String,
            bundleId: String,
            name: String,
            order: Int,
            mimeType: String = "application/octet-stream",
            width: Int? = null,
            height: Int? = null,
        ) = FileDto(
            id = id,
            bundleId = bundleId,
            originalName = name,
            mimeType = mimeType,
            size = 734_003L,
            sha256 = "hash-$id",
            hasThumbnail = false,
            width = width,
            height = height,
            sortOrder = order,
            createdAt = 1_797_553_800_000L,
            downloadUrl = "/files/$id",
        )
        return listOf(
            BundleDto(
                id = "alpha",
                title = "여행 사진",
                memo = "바다 쪽 컷만",
                totalSize = 1_468_006L,
                fileCount = 2,
                createdAt = 1_797_553_800_000L,
                archiveUrl = "/bundles/alpha/archive",
                files = listOf(
                    file("a1", "alpha", "beach.png", 0, mimeType = "image/png", width = 800, height = 600),
                    file("a2", "alpha", "sunset.jpg", 1, mimeType = "image/jpeg", width = 1200, height = 900),
                ),
            ),
            BundleDto(
                id = "beta",
                totalSize = 734_003L,
                fileCount = 1,
                createdAt = 1_797_467_400_000L,
                archiveUrl = "/bundles/beta/archive",
                files = listOf(file("b1", "beta", "notes.pdf", 0, mimeType = "application/pdf")),
            ),
        )
    }

    @Test
    fun download() {
        val bundles = fixtureBundles()
        render(baseState(ScreenRoute.DOWNLOAD).copy(bundles = bundles))

        assertPortraitDock()
        composeRule.onNodeWithTag("bundle_card_alpha").assertIsDisplayed()
        composeRule.onNodeWithTag("bundle_file_rail_alpha").assertIsDisplayed()
        composeRule.onNodeWithTag("file_ext_a1", useUnmergedTree = true).assertTextEquals("PNG")
        listOf("bulk_delete_mode_btn", "bookmark_filter_btn", "download_refresh_button").forEach {
            composeRule.onNodeWithTag(it).assertIsDisplayed().assertIsEnabled()
        }
        composeRule.onNodeWithTag("bundle_search_bar").assertIsDisplayed().assertHeightIsEqualTo(44.dp)
        composeRule.onNodeWithTag("bundle_delete_alpha").assertDoesNotExist()
        composeRule.onNodeWithTag("delete_confirm_bar").assertDoesNotExist()

        // The bookmark sits on the line of the title, and the action buttons sit below the file rail.
        val titleBounds = bounds("bundle_title_alpha")
        val bookmarkBounds = bounds("bundle_bookmark_alpha")
        val railBounds = bounds("bundle_file_rail_alpha")
        val actionsBounds = bounds("bundle_actions_alpha")
        val titleMidY = (titleBounds.top + titleBounds.bottom) / 2f
        val bookmarkMidY = (bookmarkBounds.top + bookmarkBounds.bottom) / 2f
        assertTrue(
            "Bookmark must align with title: titleMid=$titleMidY, bookmarkMid=$bookmarkMidY",
            abs((titleMidY - bookmarkMidY).value) <= 4f,
        )
        assertTrue(
            "ZIP/Save All row must sit below horizontal file rail: railBottom=${railBounds.bottom}, actionsTop=${actionsBounds.top}",
            actionsBounds.top >= railBounds.bottom,
        )

        composeRule.onNodeWithTag("bundle_zip_alpha").assertTextEquals("ZIP으로 다운로드")
        composeRule.onNodeWithTag("bundle_save_all_alpha").assertTextEquals("한 번에 다운로드")
        assertCleanText()
        capture("download")
        bundles.forEach { bundle ->
            composeRule.onNodeWithTag("bundle_list").performScrollToNode(hasTestTag("bundle_card_${bundle.id}"))
            composeRule.onNodeWithTag("bundle_card_${bundle.id}").assertExists()
            assertCleanText()
        }
        assertFalse(collectTexts().contains("제목 없음"))
    }

    @Test
    fun downloadUnapprovedShowsConnectionPrompt() {
        render(baseState(ScreenRoute.DOWNLOAD, DeviceStatus.PENDING).copy(bundles = emptyList()))

        assertPortraitDock()
        composeRule.onNodeWithTag("unapproved_card", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithTag("download_go_connection_button").assertIsDisplayed()
        assertCleanText()
    }

    @Test
    fun downloadRendersSignedThumbnailWhenAvailable() {
        val sampleBmp = Bitmap.createBitmap(48, 48, Bitmap.Config.ARGB_8888).apply {
            eraseColor(android.graphics.Color.rgb(219, 170, 71))
        }
        val pngBytes = java.io.ByteArrayOutputStream().use { out ->
            sampleBmp.compress(Bitmap.CompressFormat.PNG, 100, out)
            out.toByteArray()
        }
        val thumbBundle = fixtureBundles().first().let { b ->
            b.copy(files = b.files.mapIndexed { idx, f -> if (idx == 0) f.copy(hasThumbnail = true) else f })
        }
        val requestedIds = mutableListOf<String>()
        render(
            state = baseState(ScreenRoute.DOWNLOAD).copy(bundles = listOf(thumbBundle)),
            loadThumbnail = { fileId ->
                requestedIds += fileId
                pngBytes
            },
        )
        composeRule.waitForIdle()
        assertTrue(requestedIds.contains("a1"))
        assertCleanText()
    }

    @Test
    fun downloadZipWithUnknownLength() {
        render(
            baseState(ScreenRoute.DOWNLOAD).copy(
                bundles = fixtureBundles().take(1),
                activeDownload = ActiveDownload(1L, "alpha", TransferProgress("alpha.zip", 4_096L, -1L)),
            ),
        )

        composeRule.onNodeWithTag("transfer_indeterminate", useUnmergedTree = true).assertExists()
        assertTrue(collectTexts().contains("4.0 KB 전송됨"))
        assertCleanText()
    }

    /** Shows whatever the returned state holds and collects the intents it causes. */
    private fun renderChanging(initial: ArielUiState): Pair<MutableState<ArielUiState>, MutableList<ArielIntent>> {
        val holder = mutableStateOf(initial)
        val intents = mutableListOf<ArielIntent>()
        composeRule.setContent {
            ArielAppRoot(state = holder.value, onIntent = { intents += it }, loadThumbnail = { null })
        }
        composeRule.waitForIdle()
        return holder to intents
    }

    /** The first bundle is bookmarked and tagged, the second one is neither. */
    private fun taggedState() = baseState(ScreenRoute.DOWNLOAD).copy(
        bundles = fixtureBundles().mapIndexed { index, bundle ->
            if (index == 0) bundle.copy(bookmarked = true, tags = listOf("여행", "바다")) else bundle
        },
    )

    /** The card reaches from the header or the search bar down to the dock, with the text in its middle. */
    private fun assertCenteredStatus(tag: String, text: String, extraHeight: Float = 0f) {
        val card = bounds(tag)
        val label = composeRule.onNodeWithText(text, useUnmergedTree = true).getUnclippedBoundsInRoot()
        val dock = bounds("portrait_dock")
        assertEquals("$tag reaches the dock", dock.top.value - 14f, card.bottom.value, 1f)
        assertTrue("$tag fills the height: $card", card.height >= 400.dp)
        assertEquals("$tag: horizontal", (card.left + card.right).value / 2, (label.left + label.right).value / 2, 1f)
        // A picture above the text or a button below it moves the text by half of its height and gap.
        assertEquals(
            "$tag: vertical",
            (card.top + card.bottom).value / 2 + extraHeight / 2,
            (label.top + label.bottom).value / 2,
            1f,
        )
    }

    @Test
    fun downloadCardShowsBookmarkAndTags() {
        val (_, intents) = renderChanging(taggedState())

        composeRule.onNodeWithTag("bundle_tags_alpha", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithTag("bundle_tags_beta", useUnmergedTree = true).assertDoesNotExist()
        assertTrue(collectTexts().containsAll(listOf("#여행", "#바다")))
        composeRule.onNodeWithTag("tag_remove_여행", useUnmergedTree = true).assertDoesNotExist()
        assertTrue(bounds("bundle_memo_alpha").top <= bounds("bundle_tags_alpha").top)
        assertTrue(bounds("bundle_tags_alpha").bottom <= bounds("bundle_file_rail_alpha").top)

        composeRule.onNodeWithTag("bundle_bookmark_alpha").performClick()
        composeRule.onNodeWithTag("bookmark_filter_btn").performClick()
        composeRule.onNodeWithTag("bulk_delete_mode_btn").performClick()
        assertEquals(
            listOf(
                ArielIntent.ToggleBundleBookmark("alpha"),
                ArielIntent.ToggleBookmarkFilter,
                ArielIntent.EnterDeleteMode,
            ),
            intents,
        )
        assertCleanText()
        capture("download_tags")
    }

    @Test
    fun downloadDeleteModeSelectsWholeCards() {
        val (state, intents) = renderChanging(
            taggedState().copy(isDeleteMode = true, selectedBundleIds = setOf("alpha")),
        )

        composeRule.onNodeWithTag("screen_title", useUnmergedTree = true).assertTextEquals("삭제하기")
        composeRule.onNodeWithTag("back_home_button").assertDoesNotExist()
        composeRule.onNodeWithTag("bulk_delete_mode_btn").assertDoesNotExist()
        composeRule.onNodeWithTag("bundle_search_bar").assertIsDisplayed()
        composeRule.onNodeWithTag("bundle_card_alpha").assertIsOn()
        listOf("bundle_actions_alpha", "bundle_bookmark_alpha", "file_save_a1").forEach {
            composeRule.onNodeWithTag(it, useUnmergedTree = true).assertDoesNotExist()
        }
        composeRule.onNodeWithTag("bundle_bookmark_mark_alpha", useUnmergedTree = true).assertIsDisplayed()

        // The mark is centered on the left side of the card, and the title is centered in the header.
        val card = bounds("bundle_card_alpha")
        val mark = bounds("bundle_check_alpha")
        assertEquals(22f, mark.width.value, 0.5f)
        assertEquals((card.top + card.bottom).value / 2, (mark.top + mark.bottom).value / 2, 1f)
        assertEquals(mark.right.value + 12f, bounds("bundle_title_alpha").left.value, 0.5f)
        val title = bounds("screen_title")
        assertEquals(206f, (title.left + title.right).value / 2, 1f)

        composeRule.onNodeWithTag("delete_bookmarked_count", useUnmergedTree = true)
            .assertTextEquals("북마크 1개 포함")
        composeRule.onNodeWithTag("delete_confirm_button")
            .assertTextEquals("1개 삭제 확인")
            .assertIsEnabled()
            .assertHeightIsEqualTo(48.dp)
        assertTrue(bounds("delete_confirm_bar").bottom <= bounds("portrait_dock").top)
        assertTrue(bounds("bundle_list").bottom <= bounds("delete_confirm_bar").top)
        assertCleanText()
        capture("download_delete_mode")

        composeRule.onNodeWithTag("delete_mode_cancel_btn").assertTextEquals("취소").performClick()
        composeRule.onNodeWithTag("delete_select_all_btn").assertTextEquals("전체 선택").performClick()
        composeRule.onNodeWithTag("delete_confirm_button").performClick()
        // A picture selects its card instead of opening.
        composeRule.onNodeWithTag("file_preview_a1").performClick()
        composeRule.onNodeWithTag("lightbox_dialog").assertDoesNotExist()
        composeRule.onNodeWithTag("bundle_list").performScrollToNode(hasTestTag("bundle_card_beta"))
        composeRule.onNodeWithTag("bundle_card_beta").assertIsOff().performClick()
        assertEquals(
            listOf(
                ArielIntent.ExitDeleteMode,
                ArielIntent.ToggleSelectAllVisible,
                ArielIntent.ConfirmBatchDelete,
                ArielIntent.ToggleBundleSelection("alpha"),
                ArielIntent.ToggleBundleSelection("beta"),
            ),
            intents,
        )

        state.value = state.value.copy(selectedBundleIds = setOf("alpha", "beta"))
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("delete_select_all_btn").assertTextEquals("선택 해제")

        state.value = state.value.copy(selectedBundleIds = emptySet(), searchQuery = "없는 이름")
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("delete_select_all_btn").assertTextEquals("전체 선택").assertIsNotEnabled()
        composeRule.onNodeWithTag("delete_confirm_button").assertTextEquals("삭제 확인").assertIsNotEnabled()
        composeRule.onNodeWithTag("delete_bookmarked_count", useUnmergedTree = true).assertDoesNotExist()
        assertCleanText()
    }

    // Bundle edit

    @Test
    fun downloadCardOpensItsEditFromTheButtonBesideTheBookmark() {
        val (state, intents) = renderChanging(taggedState())
        val bookmark = bounds("bundle_bookmark_alpha")
        val more = bounds("bundle_more_btn_alpha")
        assertEquals(30f, more.width.value, 0.5f)
        assertEquals(30f, more.height.value, 0.5f)
        assertEquals(bookmark.right.value + 2f, more.left.value, 0.5f)
        assertEquals(bookmark.top.value, more.top.value, 0.5f)
        assertTrue(bounds("bundle_title_alpha").right <= bookmark.left)
        composeRule.onNodeWithTag("bundle_edit_btn_alpha").assertDoesNotExist()

        composeRule.onNodeWithTag("bundle_more_btn_alpha").performClick()
        composeRule.onNodeWithTag("bundle_edit_btn_alpha").performClick()
        assertEquals(listOf<ArielIntent>(ArielIntent.OpenBundleEdit(state.value.bundles.first())), intents)

        composeRule.onNodeWithTag("bundle_more_btn_alpha").performClick()
        composeRule.onNodeWithTag("bundle_direct_btn_alpha").performClick()
        assertEquals(
            listOf<ArielIntent>(
                ArielIntent.OpenBundleEdit(state.value.bundles.first()),
                ArielIntent.OpenBundleDirectTransfer(state.value.bundles.first()),
            ),
            intents,
        )

        state.value = state.value.copy(isDeleteMode = true)
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("bundle_more_btn_alpha").assertDoesNotExist()
        composeRule.onNodeWithTag("bundle_edit_btn_alpha").assertDoesNotExist()
        assertCleanText()
    }

    private fun editState(change: (BundleEditUiState) -> BundleEditUiState = { it }): ArielUiState {
        val bundle = fixtureBundles().first()
        return baseState(ScreenRoute.BUNDLE_EDIT).copy(
            bundles = fixtureBundles(),
            bundleEdit = change(
                BundleEditUiState(
                    bundleId = bundle.id,
                    sourceStorageId = "s1",
                    storageId = "s1",
                    originalTotalBytes = bundle.totalSize,
                    existingFiles = bundle.files,
                    titleInput = "여행 사진",
                    memoInput = "바다 쪽 컷만",
                    tags = listOf("여행"),
                ),
            ),
        )
    }

    private val newPhoto = UploadFileDraft("content://test/new-photo", "new.png", "image/png", 1_024L)
    private val newDocument = UploadFileDraft("content://test/new-doc", "list.xlsx", "application/zip", 1_024L)

    @Test
    fun bundleEditShowsStoredAndNewFiles() {
        LocalDraftThumbnailCache.put(
            newPhoto.uriString,
            Bitmap.createBitmap(8, 8, Bitmap.Config.ARGB_8888).asImageBitmap(),
        )
        val (_, intents) = renderChanging(
            editState { it.copy(existingFiles = it.existingFiles.take(1), newFiles = listOf(newPhoto, newDocument)) },
        )

        assertPortraitDock()
        composeRule.onNodeWithTag("screen_title", useUnmergedTree = true).assertTextEquals("수정하기")
        composeRule.onNodeWithTag("edit_file_count", useUnmergedTree = true).assertTextEquals("3개")
        composeRule.onNodeWithTag("edit_removed_count", useUnmergedTree = true).assertDoesNotExist()
        composeRule.onNodeWithTag("edit_title_count", useUnmergedTree = true).assertTextEquals("5 / 200")
        composeRule.onNodeWithTag("edit_submit_button").assertIsDisplayed().assertIsEnabled().assertTextEquals("저장")
        assertTrue(bounds("edit_submit_button").bottom <= bounds("portrait_dock").top + 2.dp)
        composeRule.onNodeWithTag("edit_file_block_a1_new", useUnmergedTree = true).assertDoesNotExist()

        composeRule.onNodeWithTag("edit_file_rail").performScrollToNode(hasTestTag("edit_new_file_block_0"))
        composeRule.onNodeWithTag("edit_new_file_block_0_new", useUnmergedTree = true).assertTextEquals("New")
        val photo = bounds("edit_new_file_block_0")
        val photoBadge = bounds("edit_new_file_block_0_new")
        assertEquals(photo.left.value + 7f, photoBadge.left.value, 0.5f)
        assertEquals(photo.top.value + 7f, photoBadge.top.value, 0.5f)

        // On a document the badge stays right of the 34dp icon that starts 13dp inside the card.
        composeRule.onNodeWithTag("edit_file_rail").performScrollToNode(hasTestTag("edit_new_file_block_1"))
        val document = bounds("edit_new_file_block_1")
        val documentBadge = bounds("edit_new_file_block_1_new")
        assertTrue(documentBadge.left >= document.left + 47.dp)
        assertTrue(documentBadge.right <= document.right - 12.dp)
        assertCleanText()
        capture("bundle_edit")

        composeRule.onNodeWithTag("edit_new_remove_1", useUnmergedTree = true).performClick()
        composeRule.onNodeWithTag("edit_clear_button").performClick()
        composeRule.onNodeWithTag("edit_submit_button").performClick()
        composeRule.onNodeWithTag("back_home_button").performClick()
        assertEquals(
            listOf(
                ArielIntent.RemoveNewEditFile(newDocument.uriString),
                ArielIntent.ClearEditFiles,
                ArielIntent.RequestSaveBundleEdit,
                ArielIntent.CancelBundleEdit,
            ),
            intents,
        )
    }

    @Test
    fun bundleEditMarksFilesForDeletionAndRestoresThem() {
        val (state, intents) = renderChanging(editState { it.copy(markedForDeleteIds = setOf("a1")) })
        composeRule.onNodeWithTag("edit_file_count", useUnmergedTree = true).assertTextEquals("1개")
        composeRule.onNodeWithTag("edit_removed_count", useUnmergedTree = true).assertTextEquals("1개 삭제 예정")
        composeRule.onNodeWithTag("edit_file_block_a1_marked", useUnmergedTree = true).assertExists()
        composeRule.onNodeWithTag("edit_file_block_a2_marked", useUnmergedTree = true).assertDoesNotExist()
        assertTrue(collectTexts().containsAll(listOf("beach.png 삭제 취소", "sunset.jpg 제거", "전체 비우기")))
        capture("bundle_edit_marked")
        composeRule.onNodeWithTag("edit_file_toggle_a1", useUnmergedTree = true).performClick()
        assertEquals(listOf<ArielIntent>(ArielIntent.ToggleExistingFileDelete("a1")), intents)

        intents.clear()
        state.value = editState { it.copy(markedForDeleteIds = setOf("a1", "a2")) }
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("edit_submit_button").assertIsNotEnabled()
        composeRule.onNodeWithTag("edit_clear_button").assertDoesNotExist()
        composeRule.onNodeWithTag("edit_restore_all_button").assertTextEquals("전체 되돌리기").performClick()
        assertEquals(listOf<ArielIntent>(ArielIntent.RestoreAllEditFiles), intents)
        assertCleanText()
    }

    @Test
    fun bundleEditExplainsWhyItCannotBeSaved() {
        fun storages(used: Long, bookmarked: Long) =
            listOf(storage("s1", "기본", used, max = 2_000_000L, bookmarked))
        val (state, intents) = renderChanging(
            editState { it.copy(newFiles = listOf(newPhoto.copy(sizeBytes = 1_000_000L)), eviction = EvictionDto(1, 100L)) }
                .copy(storages = storages(used = 1_900_000L, bookmarked = 0L)),
        )
        composeRule.onNodeWithTag("edit_oversize_banner", useUnmergedTree = true).assertExists()
        assertTrue(collectTexts().contains("단일 묶음 상한을 초과했습니다 (413)"))
        composeRule.onNodeWithTag("edit_submit_button").assertIsNotEnabled()
        composeRule.onNodeWithTag("edit_eviction").assertDoesNotExist()
        capture("bundle_edit_oversize")

        state.value = editState { it.copy(eviction = EvictionDto(1, 100L)) }
            .copy(storages = storages(used = 2_000_000L, bookmarked = 2_000_000L))
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("edit_oversize_banner", useUnmergedTree = true).assertDoesNotExist()
        composeRule.onNodeWithTag("edit_bookmark_banner", useUnmergedTree = true).assertExists()
        assertTrue(collectTexts().contains("북마크된 묶음으로 저장 공간이 가득 차 저장할 수 없습니다"))
        composeRule.onNodeWithTag("edit_submit_button").assertIsNotEnabled()
        capture("bundle_edit_bookmark_full")

        state.value = editState { it.copy(newFiles = listOf(newPhoto), eviction = EvictionDto(1, 100L)) }
            .copy(storages = storages(used = 2_000_000L, bookmarked = 0L))
        assertAlert(
            tag = "edit_eviction",
            title = "오래된 묶음을 삭제하고 저장할까요?",
            text = "용량 상한을 넘어 묶음 1개, 100 B가 삭제됩니다.",
            confirm = "삭제하고 저장",
        )
        composeRule.onNodeWithTag("edit_eviction_cancel").performClick()
        composeRule.onNodeWithTag("edit_eviction_confirm").performClick()
        assertEquals(
            listOf<ArielIntent>(ArielIntent.CancelBundleEditEviction, ArielIntent.ConfirmBundleEditEviction),
            intents,
        )
        assertCleanText()
    }

    @Test
    fun bundleEditInProgressLocksTheForm() {
        val (_, intents) = renderChanging(
            editState {
                it.copy(
                    newFiles = listOf(newPhoto),
                    isSaving = true,
                    saveProgress = TransferProgress("new.png", 512L, 1_024L),
                )
            },
        )
        assertTrue(collectTexts().contains("저장 중 50%"))
        composeRule.onNodeWithTag("edit_submit_button").assertDoesNotExist()
        composeRule.onNodeWithTag("edit_file_toggle_a1", useUnmergedTree = true).assertDoesNotExist()
        composeRule.onNodeWithTag("edit_clear_button").assertIsNotEnabled()
        composeRule.onNodeWithTag("edit_pick_button").assertIsNotEnabled()
        composeRule.onNodeWithTag("edit_cancel_button").assertTextEquals("취소").performClick()
        assertEquals(listOf<ArielIntent>(ArielIntent.CancelActiveBundleEditSave), intents)
        assertCleanText()
        capture("bundle_edit_progress")
    }

    @Test
    fun bundleEditLightboxMarksStoredPicturesAndRemovesNewOnes() {
        val holder = mutableStateOf(editState { it.copy(newFiles = listOf(newPhoto)) })
        val intents = mutableListOf<ArielIntent>()
        composeRule.setContent {
            ArielAppRoot(
                state = holder.value,
                onIntent = { intent ->
                    intents += intent
                    val edit = holder.value.bundleEdit
                    if (intent is ArielIntent.ToggleExistingFileDelete) {
                        val marked = edit.markedForDeleteIds
                        holder.value = holder.value.copy(
                            bundleEdit = edit.copy(
                                markedForDeleteIds = if (intent.fileId in marked) marked - intent.fileId else marked + intent.fileId,
                            ),
                        )
                    } else if (intent is ArielIntent.RemoveNewEditFile) {
                        holder.value = holder.value.copy(bundleEdit = edit.copy(newFiles = emptyList()))
                    }
                },
                loadThumbnail = { null },
            )
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("edit_file_preview_a2", useUnmergedTree = true).performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("lightbox_counter", useUnmergedTree = true).assertTextEquals("2 / 3")
        composeRule.onNodeWithTag("edit_lightbox_marked_badge", useUnmergedTree = true).assertDoesNotExist()
        composeRule.onNodeWithTag("edit_lightbox_action_button").assertTextEquals("삭제 예정으로 표시").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("edit_lightbox_marked_badge", useUnmergedTree = true).assertTextEquals("삭제 예정")
        composeRule.onNodeWithTag("lightbox_counter", useUnmergedTree = true).assertTextEquals("2 / 3")
        composeRule.onNodeWithTag("edit_lightbox_action_button").assertTextEquals("삭제 취소")

        composeRule.onNodeWithTag("lightbox_next_button").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("lightbox_filename", useUnmergedTree = true).assertTextEquals("new.png")
        composeRule.onNodeWithTag("edit_lightbox_action_button").assertTextEquals("목록에서 제거").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("lightbox_counter", useUnmergedTree = true).assertTextEquals("2 / 2")
        assertEquals(
            listOf(ArielIntent.ToggleExistingFileDelete("a2"), ArielIntent.RemoveNewEditFile(newPhoto.uriString)),
            intents,
        )
        assertCleanText()
    }

    /** Back while a dialog window has the focus. */
    private fun backInDialog() {
        composeRule.waitForIdle()
        composeRule.runOnIdle {
            (ShadowDialog.getLatestDialog() as ComponentDialog).onBackPressedDispatcher.onBackPressed()
        }
        composeRule.waitForIdle()
    }

    @Test
    fun backEndsTheSaveThenTheQuestionThenTheEdit() {
        val holder = mutableStateOf(editState { it.copy(isSaving = true) })
        val intents = mutableListOf<ArielIntent>()
        lateinit var activity: ComponentActivity
        composeRule.setContent {
            activity = LocalActivity.current as ComponentActivity
            ArielAppRoot(state = holder.value, onIntent = { intents += it }, loadThumbnail = { null })
        }
        fun back() {
            composeRule.waitForIdle()
            composeRule.runOnIdle { activity.onBackPressedDispatcher.onBackPressed() }
            composeRule.waitForIdle()
        }
        back()
        holder.value = editState { it.copy(eviction = EvictionDto(1, 100L)) }
        backInDialog()
        holder.value = editState()
        back()
        assertEquals(
            listOf(
                ArielIntent.CancelActiveBundleEditSave,
                ArielIntent.CancelBundleEditEviction,
                ArielIntent.CancelBundleEdit,
            ),
            intents,
        )
    }

    @Test
    fun downloadSearchMenusLieOverTheListAndCloseOnOutsideTouch() {
        val (state, intents) = renderChanging(taggedState())
        composeRule.onNodeWithTag("search_category_btn").assertTextEquals("전체").assertWidthIsEqualTo(84.dp)
        assertTrue(collectTexts().contains("검색어 입력"))
        composeRule.onNodeWithTag("search_clear_btn").assertDoesNotExist()
        composeRule.onNodeWithTag("search_category_btn").performClick()
        composeRule.onNodeWithTag("bundle_search_input").performTextInput("여행")
        assertEquals(
            listOf(ArielIntent.SetSearchDropdownOpen(true), ArielIntent.SearchQueryChanged("여행")),
            intents,
        )

        intents.clear()
        state.value = state.value.copy(searchDropdownOpen = true, isDeleteMode = true)
        composeRule.waitForIdle()
        BundleSearchCategory.entries.forEach {
            composeRule.onNodeWithTag("search_category_${it.name}").assertIsDisplayed().assertTextEquals(it.label)
        }
        assertTrue(bounds("search_category_menu").top >= bounds("bundle_search_bar").bottom)
        assertTrue("The menu lies over the list", bounds("search_category_menu").bottom > bounds("bundle_card_alpha").top)
        capture("download_search_category")
        composeRule.onNodeWithTag("search_category_TAG").performClick()
        assertEquals(listOf<ArielIntent>(ArielIntent.SearchCategoryChanged(BundleSearchCategory.TAG)), intents)

        intents.clear()
        composeRule.onNodeWithTag("bundle_card_alpha").performClick()
        assertTrue("$intents", ArielIntent.SetSearchDropdownOpen(false) in intents)
        assertTrue("The touch must not reach the card: $intents", intents.none { it is ArielIntent.ToggleBundleSelection })
        assertCleanText()
    }

    @Test
    fun downloadTagSearchSuggestsTagsWithCounts() {
        val (_, intents) = renderChanging(
            taggedState().copy(
                searchCategory = BundleSearchCategory.TAG,
                searchSlots = listOf("#여"),
                searchSuggestOpen = true,
            ),
        )
        composeRule.onNodeWithTag("search_category_btn").assertTextEquals("태그")
        composeRule.onNodeWithTag("tag_suggestion_바다").assertDoesNotExist()
        composeRule.onNodeWithTag("tag_suggestion_여행").assertIsDisplayed().assertTextEquals("여행", "1")
        val menu = bounds("tag_suggestion_menu")
        assertEquals("The menu begins behind the category button", 100f, menu.left.value, 0.5f)
        assertEquals(bounds("bundle_search_bar").right.value, menu.right.value, 0.5f)
        capture("download_tag_suggestions")
        composeRule.onNodeWithTag("tag_suggestion_여행").performClick()
        composeRule.onNodeWithTag("search_clear_btn").performClick()
        assertTrue("$intents", ArielIntent.PickTagSuggestion("여행") in intents)
        assertTrue("$intents", ArielIntent.ClearSearchQuery in intents)
        assertCleanText()
    }

    /** Like [renderChanging], but the intents of the tag search also change the state, as the app does. */
    private fun renderSearching(initial: ArielUiState): Pair<MutableState<ArielUiState>, MutableList<ArielIntent>> {
        val holder = mutableStateOf(initial)
        val intents = mutableListOf<ArielIntent>()
        composeRule.setContent {
            composeView = LocalView.current
            ArielAppRoot(
                state = holder.value,
                onIntent = { intent ->
                    intents += intent
                    val old = holder.value
                    holder.value = when (intent) {
                        is ArielIntent.SearchSlotChanged ->
                            old.withSearchSlotText(intent.slot, intent.text, intent.caret, intent.composing)
                        is ArielIntent.SearchSlotFocused -> old.copy(searchActiveSlot = intent.slot)
                        is ArielIntent.MoveSearchCaret -> old.withSearchCaret(intent.slot, intent.offset)
                        ArielIntent.CommitSearchSlot -> old.withCommittedSearchSlot()
                        is ArielIntent.RemoveSearchTag -> old.withoutSearchTag(intent.tag, intent.focus)
                        is ArielIntent.PickTagSuggestion -> old.withPickedSearchTag(intent.tag)
                        is ArielIntent.ClickBundleTag -> old.withBundleTagSearch(intent.tag)
                        is ArielIntent.SearchCategoryChanged -> old.withSearchCategory(intent.category)
                        ArielIntent.ClearSearchQuery -> old.withClearedSearch()
                        is ArielIntent.SetSearchSuggestOpen -> old.copy(searchSuggestOpen = intent.open)
                        is ArielIntent.SetSearchDropdownOpen -> old.copy(searchDropdownOpen = intent.open)
                        else -> old
                    }
                },
                loadThumbnail = { null },
            )
        }
        composeRule.waitForIdle()
        return holder to intents
    }

    private lateinit var composeView: View

    private fun tagSearchState(vararg tags: String) = taggedState().copy(
        searchCategory = BundleSearchCategory.TAG,
        searchTags = tags.toList(),
        searchSlots = List(tags.size + 1) { "" },
        searchActiveSlot = tags.size,
    )

    private fun activeSlot() = composeRule.onNodeWithTag("tag_search_active_slot")

    private fun editorScroll(): Float = composeRule.onNode(
        SemanticsMatcher.keyIsDefined(SemanticsProperties.HorizontalScrollAxisRange) and
            hasAnyAncestor(hasTestTag("tag_search_editor")),
        useUnmergedTree = true,
    ).fetchSemanticsNode().config[SemanticsProperties.HorizontalScrollAxisRange].value()

    /** The connection a software keyboard types through. */
    private fun keyboard(type: InputConnection.() -> Unit) {
        composeRule.waitForIdle()
        composeRule.runOnIdle {
            val connection = composeView.onCreateInputConnection(EditorInfo())
            assertNotNull("The keyboard is not connected", connection)
            connection!!.type()
        }
        composeRule.waitForIdle()
    }

    @Test
    fun threeSearchPillsStayInViewOnAPhone() {
        val (state, _) = renderSearching(tagSearchState("여행", "바다", "사진"))
        fun assertAllVisible() {
            assertEquals(0f, editorScroll(), 0f)
            val editor = bounds("tag_search_editor")
            val pills = listOf("여행", "바다", "사진").map { bounds("search_pill_$it") }
            assertEquals(editor.left.value, pills.first().left.value, 0.5f)
            assertTrue("$pills in $editor", pills.last().right <= editor.right)
            // Nothing but the gap of a pill lies between two of them: an empty slot takes no room.
            pills.zipWithNext { a, b -> assertEquals(a.right.value, b.left.value, 0.5f) }
        }
        composeRule.onNodeWithTag("bundle_search_bar").assertHeightIsEqualTo(44.dp)
        assertAllVisible()
        assertFalse(collectTexts().contains("태그 검색"))
        composeRule.onNodeWithTag("search_clear_btn").assertIsDisplayed()
        activeSlot().assertIsNotFocused()
        assertCleanText()
        capture("download_tag_search_three_pills")

        // The cursor behind the last pill still fits.
        composeRule.onNodeWithTag("tag_search_editor").performTouchInput { click(centerRight - Offset(2f, 0f)) }
        composeRule.waitForIdle()
        activeSlot().assertIsFocused()
        assertAllVisible()
        assertTrue(bounds("tag_search_active_slot").width <= 4.dp)
        capture("download_tag_search_three_pills_focused")

        // More pills than fit scroll to the cursor once something is typed.
        listOf("아리엘", "작업", "회의").forEach { activeSlot().performTextInput("$it ") }
        composeRule.waitForIdle()
        assertEquals(6, state.value.searchTags.size)
        assertTrue(editorScroll() > 0f)
        assertTrue(bounds("tag_search_active_slot").right <= bounds("tag_search_editor").right)
        capture("download_tag_search_scrolled")
    }

    @Test
    fun typedTagsBecomePillsAndTheKeyboardCanRemoveThem() {
        val (state, intents) = renderSearching(tagSearchState())
        assertTrue(collectTexts().contains("태그 검색"))
        composeRule.onNodeWithTag("search_clear_btn").assertDoesNotExist()
        activeSlot().performClick()

        // A syllable is composed step by step, and the space ends the tag.
        keyboard {
            listOf("ㅇ", "여", "영").forEach { setComposingText(it, 1) }
        }
        assertEquals(listOf("영"), state.value.searchSlots)
        assertTrue(intents.filterIsInstance<ArielIntent.SearchSlotChanged>().all { it.composing })
        assertFalse(collectTexts().contains("태그 검색"))
        keyboard { setComposingText("여", 1); setComposingText("여행", 1) }
        assertEquals(listOf("여행"), state.value.searchSlots)
        keyboard { commitText("여행 ", 1) }
        assertEquals(listOf("여행"), state.value.searchTags)
        assertEquals(listOf("", ""), state.value.searchSlots)
        activeSlot().assertIsFocused()

        // The next composition starts behind the guard character and is not disturbed by it.
        keyboard { setComposingText("ㅂ", 1) }
        keyboard { setComposingText("바", 1) }
        keyboard { setComposingText("바ㄷ", 1) }
        keyboard { setComposingText("바다", 1) }
        assertEquals(listOf("", "바다"), state.value.searchSlots)
        keyboard { finishComposingText() }
        assertEquals(listOf("", "바다"), state.value.searchSlots)
        assertTrue(state.value.searchSlots.none { '\u200B' in it })
        keyboard { commitText(",", 1) }
        assertEquals(listOf("여행", "바다"), state.value.searchTags)

        // Backspace in an empty slot removes the pill before it, one at a time.
        keyboard { deleteSurroundingText(1, 0) }
        assertEquals(listOf("여행"), state.value.searchTags)
        activeSlot().assertIsFocused()
        keyboard { commitText("산", 1) }
        assertEquals(listOf("", "산"), state.value.searchSlots)
        keyboard { deleteSurroundingText(1, 0) }
        assertEquals("Only the letter is gone", listOf("여행"), state.value.searchTags)
        keyboard { deleteSurroundingText(1, 0) }
        assertTrue(state.value.searchTags.isEmpty())
        activeSlot().assertIsFocused()
        assertTrue(collectTexts().contains("태그 검색"))

        // The search key adds the typed text as well.
        activeSlot().performTextInput("업무")
        activeSlot().performImeAction()
        composeRule.waitForIdle()
        assertEquals(listOf("업무"), state.value.searchTags)
        assertFalse(state.value.searchSuggestOpen)
        composeRule.onNodeWithTag("search_clear_btn").performClick()
        composeRule.waitForIdle()
        assertTrue(state.value.searchTags.isEmpty())
        activeSlot().assertIsFocused()
    }

    @OptIn(ExperimentalTestApi::class)
    @Test
    fun hardwareKeysMoveAcrossPillsAndRemoveThem() {
        val (state, _) = renderSearching(tagSearchState("가", "나", "다"))
        fun press(key: Key) {
            activeSlot().performKeyInput { pressKey(key) }
            composeRule.waitForIdle()
            activeSlot().assertIsFocused()
        }
        composeRule.onNodeWithTag("tag_search_editor").performTouchInput { click(centerRight - Offset(2f, 0f)) }
        composeRule.waitForIdle()
        assertEquals(3, state.value.searchActiveSlot)
        press(Key.DirectionLeft)
        assertEquals(2, state.value.searchActiveSlot)
        press(Key.DirectionLeft)
        press(Key.DirectionRight)
        assertEquals(2, state.value.searchActiveSlot)

        activeSlot().performTextInput("xy")
        press(Key.DirectionLeft)
        assertEquals("The cursor is still inside the text", 2, state.value.searchActiveSlot)
        press(Key.Backspace)
        assertEquals(listOf("", "", "y", ""), state.value.searchSlots)
        press(Key.Backspace)
        assertEquals("One key removes one pill", listOf("가", "다"), state.value.searchTags)
        assertEquals(listOf("", "y", ""), state.value.searchSlots)
        press(Key.DirectionRight)
        press(Key.Delete)
        assertEquals(listOf("가"), state.value.searchTags)

        press(Key.MoveHome)
        assertEquals(0, state.value.searchActiveSlot)
        press(Key.MoveEnd)
        assertEquals(1, state.value.searchActiveSlot)
        activeSlot().performTextInput("z")
        assertEquals(listOf("", "yz"), state.value.searchSlots)
        press(Key.MoveHome)
        press(Key.Delete)
        assertTrue(state.value.searchTags.isEmpty())
        assertEquals(listOf("yz"), state.value.searchSlots)
    }

    @Test
    fun tapsOnAPillPlaceTheCursorButItsRemoveButtonLeavesTheKeyboardClosed() {
        val (state, intents) = renderSearching(tagSearchState("여행", "바다"))
        composeRule.onNodeWithTag("search_pill_remove_여행", useUnmergedTree = true).performClick()
        composeRule.waitForIdle()
        assertEquals(listOf("바다"), state.value.searchTags)
        assertTrue(ArielIntent.RemoveSearchTag("여행", focus = false) in intents)
        activeSlot().assertIsNotFocused()
        assertFalse(state.value.searchSuggestOpen)

        composeRule.onNodeWithTag("search_pill_바다").performTouchInput { click(centerLeft + Offset(12f, 0f)) }
        composeRule.waitForIdle()
        assertEquals(0, state.value.searchActiveSlot)
        activeSlot().assertIsFocused()
        assertTrue(state.value.searchSuggestOpen)
        activeSlot().performTextInput("앞")
        composeRule.onNodeWithText("#바다", useUnmergedTree = true).performTouchInput { click(centerRight) }
        composeRule.waitForIdle()
        assertEquals(1, state.value.searchActiveSlot)
        activeSlot().assertIsFocused()

        // While typing goes on, the removed pill leaves the cursor between the texts it joined.
        activeSlot().performTextInput("뒤")
        composeRule.onNodeWithTag("search_pill_remove_바다", useUnmergedTree = true).performClick()
        composeRule.waitForIdle()
        assertEquals(listOf("앞뒤"), state.value.searchSlots)
        activeSlot().assertIsFocused()
        activeSlot().performTextInput("중")
        assertEquals(listOf("앞중뒤"), state.value.searchSlots)
    }

    @Test
    fun pickedSuggestionKeepsTheKeyboardAndTheTagCategoryTakesTheFocus() {
        val (state, _) = renderSearching(taggedState().copy(searchQuery = "여", searchDropdownOpen = true))
        composeRule.onNodeWithTag("search_category_TAG").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("bundle_search_input").assertDoesNotExist()
        activeSlot().assertIsFocused()
        composeRule.onNodeWithTag("tag_suggestion_여행").performClick()
        composeRule.waitForIdle()
        assertEquals(listOf("여행"), state.value.searchTags)
        activeSlot().assertIsFocused()
        composeRule.onNodeWithTag("tag_suggestion_menu").assertDoesNotExist()
        activeSlot().performTextInput("바")
        composeRule.onNodeWithTag("tag_suggestion_바다").assertIsDisplayed()
        capture("download_tag_search_pill_and_text")
    }

    @Test
    fun tappedCardTagsAddUpExceptInDeleteMode() {
        val (state, intents) = renderSearching(taggedState())
        fun chip(tag: String) = composeRule.onNode(
            hasText("#$tag") and hasAnyAncestor(hasTestTag("bundle_tags_alpha")),
            useUnmergedTree = true,
        )
        composeRule.onNodeWithTag("tag_chip_여행").assertHasClickAction()
        chip("여행").performClick()
        chip("바다").performClick()
        composeRule.waitForIdle()
        assertEquals(BundleSearchCategory.TAG, state.value.searchCategory)
        assertEquals(listOf("여행", "바다"), state.value.searchTags)
        composeRule.onNodeWithTag("search_pill_바다").assertIsDisplayed()
        composeRule.onNodeWithTag("bundle_card_alpha").assertIsDisplayed()
        composeRule.onNodeWithTag("bundle_card_beta").assertDoesNotExist()
        composeRule.onNodeWithTag("tag_suggestion_menu").assertDoesNotExist()
        activeSlot().assertIsNotFocused()
        assertCleanText()
        capture("download_card_tag_search")

        intents.clear()
        state.value = state.value.copy(isDeleteMode = true)
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("tag_chip_여행").assertDoesNotExist()
        chip("여행").performClick()
        assertEquals(listOf<ArielIntent>(ArielIntent.ToggleBundleSelection("alpha")), intents)
        val bar = bounds("delete_confirm_bar")
        val button = bounds("delete_confirm_button")
        // 6dp around the panel, whose border and padding are 1dp, 1dp and 12dp.
        assertTrue("$bar $button", bar.bottom - button.bottom >= 18.dp && bar.bottom - button.bottom <= 20.dp)
    }

    @Test
    fun uploadSuggestsStoredTagsAboveTheField() {
        val (state, intents) = renderChanging(
            baseState(ScreenRoute.UPLOAD).copy(bundles = taggedState().bundles, uploadTags = listOf("바다")),
        )
        assertTagSuggestions("upload_tag_input", intents, ArielIntent.PickUploadTagSuggestion("여행"), "upload_tag_suggestions") {
            state.value = state.value.copy(uploadTagInput = it)
        }
    }

    @Test
    fun editSuggestsStoredTagsAboveTheField() {
        val bundles = taggedState().bundles
        val (state, intents) = renderChanging(editState { it.copy(tags = listOf("바다")) }.copy(bundles = bundles))
        assertTagSuggestions("edit_tag_input", intents, ArielIntent.PickEditTagSuggestion("여행"), "edit_tag_suggestions") {
            state.value = state.value.copy(bundleEdit = state.value.bundleEdit.copy(tagInput = it))
        }
    }

    private fun assertTagSuggestions(
        input: String,
        intents: MutableList<ArielIntent>,
        pick: ArielIntent,
        name: String,
        type: (String) -> Unit,
    ) {
        val menu = composeRule.onNodeWithTag("tag_suggestion_menu")
        composeRule.onNodeWithTag(input).performScrollTo().performClick()
        menu.assertDoesNotExist()
        fun typed(text: String) {
            composeRule.onNodeWithTag(input).performTextInput(text)
            type(text)
            composeRule.waitForIdle()
        }
        // A tag that is already added is not suggested.
        typed("바")
        menu.assertDoesNotExist()
        typed("여")
        menu.assertIsDisplayed()
        val field = bounds(input)
        assertEquals(field.top.value - 6f, bounds("tag_suggestion_menu").bottom.value, 0.5f)
        assertEquals(field.left.value, bounds("tag_suggestion_menu").left.value, 0.5f)
        assertEquals(field.width.value, bounds("tag_suggestion_menu").width.value, 0.5f)
        composeRule.onNodeWithTag(input).assertIsFocused()
        assertCleanText()
        capture(name)

        // A touch elsewhere closes the menu, typing opens it again.
        composeRule.onNodeWithTag("screen_title", useUnmergedTree = true).performTouchInput { click() }
        composeRule.waitForIdle()
        menu.assertDoesNotExist()
        typed("여")
        menu.assertIsDisplayed()

        intents.clear()
        composeRule.onNodeWithTag("tag_suggestion_여행").performClick()
        composeRule.waitForIdle()
        assertEquals(listOf(pick), intents)
        menu.assertDoesNotExist()
        composeRule.onNodeWithTag(input).assertIsFocused()
    }

    @Test
    fun scrolledUploadFadesAboveItsActionBar() {
        render(
            baseState(ScreenRoute.UPLOAD).copy(
                bundles = taggedState().bundles,
                uploadFiles = listOf(UploadFileDraft("content://test/1", "travel.png", "image/png", 2_516_582L)),
                uploadTags = (1..20).map { "긴태그이름$it" },
                memoInput = List(7) { "메모" }.joinToString("\n"),
            ),
        )
        composeRule.onNodeWithTag("upload_title_input").performTouchInput { swipeUp(startY = 40f, endY = -60f) }
        composeRule.waitForIdle()
        val bar = bounds("upload_bottom_action_bar")
        val button = bounds("upload_submit_button")
        assertEquals("Gap above the button", 6f, (button.top - bar.top).value, 0.5f)
        assertEquals("Gap below the button", 4f, (bar.bottom - button.bottom).value, 0.5f)
        assertCleanText()
        capture("upload_scrolled_fade")

        // The left edge of the card, beside its content, dissolves into the background within 14dp.
        val pixels = composeRule.onRoot().captureToImage().toPixelMap()
        val density = context.resources.displayMetrics.density
        fun pixel(x: Float, y: Float) = pixels[(x * density).toInt(), (y * density).toInt()]
        fun distance(a: Color, b: Color) = abs(a.red - b.red) + abs(a.green - b.green) + abs(a.blue - b.blue)
        val edge = bar.top.value
        val card = pixel(24f, edge - 40f)
        assertTrue("Opaque above the fade", distance(card, pixel(24f, edge - 15f)) < 0.02f)
        val halfway = distance(card, pixel(24f, edge - 7f))
        val end = distance(card, pixel(24f, edge - 0.5f))
        assertTrue("The card fades out: halfway=$halfway end=$end", halfway > 0.01f && end > halfway * 1.4f)
    }

    @Test
    fun downloadBookmarkFilterShowsOnlyBookmarkedBundles() {
        render(taggedState().copy(bookmarkOnly = true))
        composeRule.onNodeWithTag("bookmark_filter_btn").assertIsSelected()
        composeRule.onNodeWithTag("bundle_card_alpha").assertIsDisplayed()
        composeRule.onNodeWithTag("bundle_card_beta").assertDoesNotExist()
        assertCleanText()
    }

    @Test
    fun downloadStatusCardsFillTheScreenAndCenterTheirText() {
        val (state, intents) = renderChanging(
            baseState(ScreenRoute.DOWNLOAD).copy(bundles = emptyList(), isLoadingData = true),
        )

        assertPortraitDock()
        // 36dp spinner and 14dp gap above the text.
        assertCenteredStatus("download_loading", "목록을 불러오는 중이에요...", extraHeight = 50f)
        composeRule.onNodeWithTag("bundle_search_bar").assertDoesNotExist()
        composeRule.onNodeWithTag("bulk_delete_mode_btn").assertIsNotEnabled()
        composeRule.onNodeWithTag("bookmark_filter_btn").assertIsNotEnabled()
        capture("download_loading")

        state.value = baseState(ScreenRoute.DOWNLOAD).copy(bundles = emptyList())
        composeRule.waitForIdle()
        assertCenteredStatus("download_empty", "저장된 파일 묶음이 없어요")
        composeRule.onNodeWithTag("bundle_search_bar").assertDoesNotExist()
        composeRule.onNodeWithTag("bulk_delete_mode_btn").assertIsNotEnabled()
        composeRule.onNodeWithTag("bookmark_filter_btn").assertIsNotEnabled()

        // 44dp button and 14dp gap below the text.
        state.value = baseState(ScreenRoute.DOWNLOAD).copy(bundles = fixtureBundles(), bookmarkOnly = true)
        composeRule.waitForIdle()
        assertCenteredStatus("download_bookmark_empty", "북마크된 파일 묶음이 없어요", extraHeight = -58f)
        composeRule.onNodeWithTag("bundle_search_bar").assertIsDisplayed()
        composeRule.onNodeWithTag("bookmark_show_all_btn").assertTextEquals("전체 보기").performClick()

        state.value = taggedState().copy(searchQuery = "없는 이름")
        composeRule.waitForIdle()
        assertCenteredStatus("download_search_empty", "검색 결과가 없어요", extraHeight = -58f)
        composeRule.onNodeWithTag("search_reset_btn").assertTextEquals("검색 초기화").performClick()
        assertEquals(listOf(ArielIntent.ClearBookmarkFilter, ArielIntent.ResetSearch), intents)
        assertCleanText()
        capture("download_search_empty")

        // A search without results says so even when no bundle is bookmarked.
        state.value = baseState(ScreenRoute.DOWNLOAD)
            .copy(bundles = fixtureBundles(), bookmarkOnly = true, searchQuery = "없는 이름")
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("download_search_empty").assertIsDisplayed()
        composeRule.onNodeWithTag("download_bookmark_empty").assertDoesNotExist()
    }

    @Test
    fun downloadRefreshKeepsTheListAndTheSearchBar() {
        render(taggedState().copy(isLoadingData = true))
        composeRule.onNodeWithTag("download_loading").assertDoesNotExist()
        composeRule.onNodeWithTag("bundle_search_bar").assertIsDisplayed()
        composeRule.onNodeWithTag("bundle_card_alpha").assertIsDisplayed()
        composeRule.onNodeWithTag("download_refresh_button").assertIsNotEnabled()
        assertCleanText()
    }

    @Test
    fun backClosesSearchMenuThenDeleteModeThenDownloads() {
        val holder = mutableStateOf(taggedState().copy(isDeleteMode = true, searchDropdownOpen = true))
        val intents = mutableListOf<ArielIntent>()
        lateinit var activity: ComponentActivity
        composeRule.setContent {
            activity = LocalActivity.current as ComponentActivity
            ArielAppRoot(state = holder.value, onIntent = { intents += it }, loadThumbnail = { null })
        }
        fun back() {
            composeRule.waitForIdle()
            composeRule.runOnIdle { activity.onBackPressedDispatcher.onBackPressed() }
            composeRule.waitForIdle()
        }
        back()
        holder.value = holder.value.copy(searchDropdownOpen = false)
        back()
        holder.value = holder.value.copy(isDeleteMode = false)
        back()
        assertEquals(
            listOf(ArielIntent.SetSearchDropdownOpen(false), ArielIntent.ExitDeleteMode, ArielIntent.GoHome),
            intents,
        )
    }

    @Test
    fun downloadLightboxOpensNavigatesAndCloses() {
        PreviewByteCache.clear(context.cacheDir)
        // Another test may have cached a thumbnail for the same file id.
        fixtureBundles().flatMap { it.files }.forEach { ThumbnailByteCache.remove(ThumbnailByteCache.key(it)) }
        val sampleBmp = Bitmap.createBitmap(160, 120, Bitmap.Config.ARGB_8888).apply {
            eraseColor(android.graphics.Color.rgb(219, 170, 71))
        }
        val pngBytes = java.io.ByteArrayOutputStream().use { out ->
            sampleBmp.compress(Bitmap.CompressFormat.PNG, 100, out)
            out.toByteArray()
        }
        val requestedPreviewIds = mutableListOf<String>()
        render(
            state = baseState(ScreenRoute.DOWNLOAD).copy(bundles = fixtureBundles().take(1)),
            loadPreview = { file ->
                requestedPreviewIds += file.id
                pngBytes
            },
        )

        val secondImage = fixtureBundles().first().files.first { it.id == "a2" }
        composeRule.onNodeWithTag("file_preview_a1").performClick()
        composeRule.waitUntil(3_000L) {
            composeRule.onAllNodesWithTag("lightbox_image").fetchSemanticsNodes().isNotEmpty() &&
                PreviewByteCache.getMemory(PreviewByteCache.key(secondImage)) != null
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("lightbox_dialog").assertIsDisplayed()
        composeRule.onNodeWithTag("lightbox_image").assertIsDisplayed()
        composeRule.onNodeWithTag("lightbox_filename", useUnmergedTree = true).assertTextEquals("beach.png")
        composeRule.onNodeWithTag("lightbox_counter", useUnmergedTree = true).assertTextEquals("1 / 2")
        composeRule.onNodeWithTag("lightbox_save_button").assertTextEquals("다운로드")
        composeRule.onNodeWithTag("lightbox_download_icon", useUnmergedTree = true).assertIsDisplayed()

        // Left/right arrows sit in separate columns outside the image pager without overlapping.
        val prevBounds = bounds("lightbox_prev_button")
        val pagerBounds = bounds("lightbox_pager")
        val nextBounds = bounds("lightbox_next_button")
        assertTrue(
            "Prev arrow must not overlap pager: prevRight=${prevBounds.right}, pagerLeft=${pagerBounds.left}",
            prevBounds.right <= pagerBounds.left + 0.5.dp,
        )
        assertTrue(
            "Next arrow must not overlap pager: pagerRight=${pagerBounds.right}, nextLeft=${nextBounds.left}",
            nextBounds.left >= pagerBounds.right - 0.5.dp,
        )

        // Adjacent slide prefetch warms the next image into cache.
        assertTrue("Expected a1 preview fetch", requestedPreviewIds.contains("a1"))
        assertTrue("Expected adjacent a2 preview prefetch", requestedPreviewIds.contains("a2"))
        assertFalse("Bottom previous text button must be removed", collectTexts().contains("이전"))
        assertFalse("Bottom next text button must be removed", collectTexts().contains("다음"))

        capture("lightbox")

        // Navigate via right chevron, then left chevron, then horizontal swipe. Arrows stop at both ends.
        composeRule.onNodeWithTag("lightbox_prev_button").assertIsNotEnabled()
        composeRule.onNodeWithTag("lightbox_next_button").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("lightbox_next_button").assertIsNotEnabled()
        composeRule.onNodeWithTag("lightbox_counter", useUnmergedTree = true).assertTextEquals("2 / 2")
        composeRule.onNodeWithTag("lightbox_filename", useUnmergedTree = true).assertTextEquals("sunset.jpg")

        composeRule.onNodeWithTag("lightbox_prev_button").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("lightbox_counter", useUnmergedTree = true).assertTextEquals("1 / 2")

        composeRule.onNodeWithTag("lightbox_pager", useUnmergedTree = true).performTouchInput { swipeLeft() }
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("lightbox_counter", useUnmergedTree = true).assertTextEquals("2 / 2")

        // Cached previews must not trigger redundant network calls when navigating back and forth.
        assertEquals(1, requestedPreviewIds.count { it == "a1" })
        assertEquals(1, requestedPreviewIds.count { it == "a2" })

        composeRule.onNodeWithTag("lightbox_close_button").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("lightbox_dialog").assertDoesNotExist()
        PreviewByteCache.clear(context.cacheDir)
        assertCleanText()
    }

    @Test
    fun downloadLightboxDisablesArrowsForSingleImage() {
        PreviewByteCache.clear(context.cacheDir)
        val singleImageBundle = fixtureBundles().first().let { b ->
            b.copy(fileCount = 1, files = b.files.take(1))
        }
        render(
            state = baseState(ScreenRoute.DOWNLOAD).copy(bundles = listOf(singleImageBundle)),
            loadPreview = { null },
        )

        composeRule.onNodeWithTag("file_preview_a1").performClick()
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("lightbox_dialog").assertIsDisplayed()
        composeRule.onNodeWithTag("lightbox_prev_button").assertIsNotEnabled()
        composeRule.onNodeWithTag("lightbox_next_button").assertIsNotEnabled()
        composeRule.onNodeWithTag("lightbox_counter", useUnmergedTree = true).assertTextEquals("1 / 1")
        assertCleanText()
    }

    @Test
    fun animatedHeaderDetectionHandlesGifWebpAndStaticPng() {
        assertTrue(isPotentiallyAnimatedImage("GIF89a123456".toByteArray(Charsets.US_ASCII)))
        assertTrue(isPotentiallyAnimatedImage("GIF87a123456".toByteArray(Charsets.US_ASCII)))
        assertTrue(isPotentiallyAnimatedImage("RIFF\u0010\u0000\u0000\u0000WEBPVP8X".toByteArray(Charsets.ISO_8859_1)))
        assertFalse(isPotentiallyAnimatedImage(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)))
    }

    @Test
    fun downloadDisabledSaveButtonOnImageDoesNotOpenLightbox() {
        render(
            state = baseState(ScreenRoute.DOWNLOAD).copy(
                bundles = fixtureBundles().take(1),
                activeDownload = ActiveDownload(1L, "alpha", TransferProgress("beach.png", 512L, 1024L)),
            ),
        )

        composeRule.onNodeWithTag("file_save_a1").assertIsNotEnabled().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("lightbox_dialog").assertDoesNotExist()
        assertCleanText()
    }

    @Test
    fun downloadShowsAllFilesInHorizontalRailWithoutCollapse() {
        val manyFiles = (0 until 7).map { idx ->
            FileDto(
                id = "f$idx",
                bundleId = "many",
                originalName = "doc-$idx.txt",
                mimeType = "text/plain",
                size = 100L,
                sha256 = "h$idx",
                hasThumbnail = false,
                sortOrder = idx,
                createdAt = 1_797_553_800_000L,
                downloadUrl = "/files/f$idx",
            )
        }
        val manyBundle = BundleDto(
            id = "many",
            title = "많은 파일",
            totalSize = 700L,
            fileCount = 7,
            createdAt = 1_797_553_800_000L,
            archiveUrl = "/bundles/many/archive",
            files = manyFiles,
        )
        render(baseState(ScreenRoute.DOWNLOAD).copy(bundles = listOf(manyBundle)))

        composeRule.onNodeWithTag("bundle_file_rail_many").assertIsDisplayed()
        composeRule.onNodeWithTag("file_ext_f0", useUnmergedTree = true).assertTextEquals("TXT")
        composeRule.onNodeWithTag("bundle_file_rail_many").performScrollToNode(hasTestTag("file_block_f6"))
        composeRule.onNodeWithTag("file_save_f6").assertExists()
        assertCleanText()
    }

    @Test
    fun downloadPartialFailureMessage() {
        render(
            baseState(ScreenRoute.DOWNLOAD).copy(
                bundles = fixtureBundles(),
                errorMessage = "3개 중 1개 다운로드\n실패: beach.png, sunset.jpg",
            ),
        )

        composeRule.onNodeWithTag("error_message", useUnmergedTree = true).assertIsDisplayed()
        assertCleanText()
    }

    // Connection

    @Test
    fun connectionPending() {
        render(
            baseState(ScreenRoute.CONNECTION, DeviceStatus.PENDING).copy(
                storages = emptyList(),
                pendingSharedFiles = listOf(UploadFileDraft("content://test/1", "travel.png", "image/png", 10L)),
            ),
        )

        assertPortraitDock()
        composeRule.onNodeWithTag("title_logo").assertDoesNotExist()
        composeRule.onNodeWithTag("connection_status_badge").assertTextEquals("대기")
        composeRule.onNodeWithTag("connection_register_button").assertExists()
        composeRule.onNodeWithTag("connection_refresh_button").assertExists()
        composeRule.onNodeWithTag("connection_pending_files", useUnmergedTree = true)
            .assertTextEquals("대기 중인 파일 1개")
        assertCleanText()
        capture("connection_pending")
    }

    @Test
    fun connectionApproved() {
        val stateHolder = androidx.compose.runtime.mutableStateOf(
            baseState(ScreenRoute.CONNECTION, DeviceStatus.APPROVED),
        )
        val intents = mutableListOf<com.arieldrop.app.ui.state.ArielIntent>()
        composeRule.setContent {
            ArielAppRoot(
                state = stateHolder.value,
                onIntent = { intents += it },
                loadThumbnail = { null },
            )
        }
        composeRule.waitForIdle()

        assertPortraitDock()
        composeRule.onNodeWithTag("connection_status_badge").assertTextEquals("승인됨")
        composeRule.onNodeWithTag("connection_revoked_panel", useUnmergedTree = true).assertDoesNotExist()
        composeRule.onNodeWithTag("connection_register_button").assertDoesNotExist()
        composeRule.onNodeWithTag("connection_server_input").assertDoesNotExist()
        composeRule.onNodeWithTag("connection_advanced_toggle").assertIsDisplayed().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("connection_server_input").assertIsDisplayed()
        composeRule.onNodeWithTag("connection_server_save_button").performClick()
        assertTrue(intents.contains(ArielIntent.SaveServerUrl))

        // Renaming happens in place: the field stays open until the server accepted the new name.
        composeRule.onNodeWithTag("connection_name_input").assertDoesNotExist()
        composeRule.onNodeWithTag("connection_rename_button").assertIsDisplayed().performClick()
        composeRule.waitForIdle()
        stateHolder.value = stateHolder.value.copy(deviceNameInput = "새 기기 이름")
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("connection_name_save_button").performClick()
        composeRule.waitForIdle()
        assertTrue(intents.contains(ArielIntent.RenameDevice))
        composeRule.onNodeWithTag("connection_name_input").assertIsDisplayed()
        stateHolder.value = stateHolder.value.copy(registeredDeviceName = "새 기기 이름")
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("connection_name_input").assertDoesNotExist()
        composeRule.onNodeWithTag("connection_device_name", useUnmergedTree = true).assertTextEquals("새 기기 이름")

        assertCleanText()
        capture("connection_approved")
    }

    @Test
    fun connectionFirstLaunchWithoutDefaultServerUrlShowsDirectInput() {
        render(
            baseState(ScreenRoute.CONNECTION, DeviceStatus.UNREGISTERED, hasDefaultServerUrl = false).copy(
                serverUrl = "",
                serverUrlInput = "",
                deviceId = null,
                fingerprint = null,
                storages = emptyList(),
            ),
        )

        assertPortraitDock()
        composeRule.onNodeWithTag("connection_advanced_toggle").assertDoesNotExist()
        composeRule.onNodeWithTag("connection_server_setup_hint").assertIsDisplayed()
        composeRule.onNodeWithTag("connection_server_input").assertIsDisplayed()
        composeRule.onNodeWithTag("connection_register_button").assertIsDisplayed().assertIsEnabled()
        assertCleanText()
    }

    @Test
    fun connectionApprovedWithoutDefaultServerUrlEditsAddressInAdvancedCard() {
        val stateHolder = mutableStateOf(
            baseState(ScreenRoute.CONNECTION, DeviceStatus.APPROVED, hasDefaultServerUrl = false),
        )
        composeRule.setContent {
            ArielAppRoot(
                state = stateHolder.value,
                onIntent = {},
                loadThumbnail = { null },
            )
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("connection_server_setup_hint").assertDoesNotExist()
        composeRule.onNodeWithTag("connection_server_input").assertDoesNotExist()
        composeRule.onNodeWithTag("connection_advanced_toggle").assertIsDisplayed().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("connection_server_input").assertIsDisplayed()
        composeRule.onNodeWithTag("connection_server_save_button").assertIsDisplayed().assertIsEnabled()
        assertCleanText()
    }

    @Test
    fun portraitDockSurfaceContinuesBehindNavigationBar() {
        composeRule.setContent {
            ArielAppRoot(
                state = baseState(ScreenRoute.SETTINGS),
                onIntent = {},
                loadThumbnail = { null },
                safeInsets = WindowInsets(0.dp, 36.dp, 0.dp, 48.dp),
            )
        }
        composeRule.waitForIdle()

        val root = composeRule.onRoot().getUnclippedBoundsInRoot()
        val dock = bounds("portrait_dock")
        assertTrue("Dock must reach the screen bottom", abs((root.bottom - dock.bottom).value) <= 0.5f)
        assertTrue("Dock content must clear the navigation bar", bounds("speech_bubble").bottom <= root.bottom - 48.dp)

        val image = composeRule.onRoot().captureToImage().asAndroidBitmap()
        val aboveBar = image.getPixel(12, image.height - 160)
        val insideBar = image.getPixel(12, image.height - 20)
        listOf<(Int) -> Int>(
            android.graphics.Color::red,
            android.graphics.Color::green,
            android.graphics.Color::blue,
        ).forEach { channel -> assertTrue(abs(channel(aboveBar) - channel(insideBar)) <= 2) }
    }

    @Test
    @Config(sdk = [36], qualifiers = "w412dp-h915dp-night-xxhdpi")
    fun mainActivityKeepsLightSystemBarsInNightMode() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        try {
            val activity = controller.get()
            val insetsController = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
            assertTrue("Status bar must stay light in night mode", insetsController.isAppearanceLightStatusBars)
            assertTrue("Navigation bar must stay light in night mode", insetsController.isAppearanceLightNavigationBars)
        } finally {
            controller.pause().stop().destroy()
        }
    }

    @Test
    fun connectionRevoked() {
        render(baseState(ScreenRoute.CONNECTION, DeviceStatus.REVOKED))

        assertPortraitDock()
        composeRule.onNodeWithTag("connection_status_badge").assertTextEquals("차단")
        composeRule.onNodeWithTag("connection_register_button").assertIsNotEnabled()
        composeRule.onNodeWithTag("connection_revoked_panel").assertTextEquals("차단된 기기입니다")
        assertCleanText()
        capture("connection_revoked")
    }

    // Settings, Direct Transfer, Direct Receive

    @Test
    fun settingsScreenRendersWithoutForbiddenTexts() {
        render(
            baseState(ScreenRoute.SETTINGS).copy(
                settings = SettingsUiState(
                    directReceiveEnabled = true,
                    saveFolderTreeUri = "content://tree/ariel",
                    saveFolderLabel = "Download/ArielDrop",
                ),
            ),
        )
        assertPortraitDock()
        composeRule.onNodeWithTag("settings_direct_card").assertIsDisplayed()
        composeRule.onNodeWithTag("settings_auto_receive_switch").assertIsDisplayed()
        composeRule.onNodeWithTag("settings_folder_button").assertIsDisplayed()
        composeRule.onNodeWithTag("settings_update_card").performScrollTo().assertIsDisplayed()

        val allTexts = collectTexts()
        assertFalse("Must not contain FCM badge", allTexts.any { it.contains("FCM 연결됨") })
        assertFalse("Must not contain (1), (2) filename hint", allTexts.any { it.contains("(1), (2)") })
        assertCleanText()
        capture("settings")
    }

    @Test
    fun directTransferStep1RendersCleanly() {
        val sampleFiles = listOf(
            UploadFileDraft("content://test/1", "vacation.jpg", "image/jpeg", 2_400_000L),
            UploadFileDraft("content://test/2", "notes.pdf", "application/pdf", 420_000L),
        )
        val targets = listOf(
            DirectTransferTargetDto("dev-2", "Galaxy Tab S9", "SM-X710", directReceiveEnabled = true, hasFcmToken = true),
            DirectTransferTargetDto("dev-3", "Work Phone", "Pixel 9", directReceiveEnabled = false, hasFcmToken = true),
        )
        render(
            baseState(ScreenRoute.DIRECT_TRANSFER).copy(
                directTransfer = DirectTransferUiState(
                    step = 1,
                    phase = DirectTransferPhase.COMPOSE,
                    files = sampleFiles,
                    targets = targets,
                    selectedTargetId = "dev-2",
                ),
            ),
        )
        composeRule.onNodeWithTag("direct_step1_title", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithTag("direct_file_rail").assertIsDisplayed()
        composeRule.onNodeWithTag("direct_hand_caption", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithTag("direct_thought_dots", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithTag("direct_character_image", useUnmergedTree = true).assertIsDisplayed()
        assertFalse("Must not contain recent list", collectTexts().any { it.contains("최근 직접 전송") })
        assertCleanText()
        capture("direct_step1")
    }

    @Test
    fun directTransferStep2RendersCleanly() {
        val sampleFiles = listOf(
            UploadFileDraft("content://test/1", "vacation.jpg", "image/jpeg", 2_400_000L),
            UploadFileDraft("content://test/2", "notes.pdf", "application/pdf", 420_000L),
        )
        val targets = listOf(
            DirectTransferTargetDto("dev-2", "Galaxy Tab S9", "SM-X710", directReceiveEnabled = true, hasFcmToken = true),
            DirectTransferTargetDto("dev-3", "Work Phone", "Pixel 9", directReceiveEnabled = false, hasFcmToken = true),
        )
        render(
            baseState(ScreenRoute.DIRECT_TRANSFER).copy(
                directTransfer = DirectTransferUiState(
                    step = 2,
                    phase = DirectTransferPhase.COMPOSE,
                    files = sampleFiles,
                    targets = targets,
                    selectedTargetId = "dev-2",
                ),
            ),
        )
        composeRule.onNodeWithTag("direct_step2_title", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithTag("direct_target_dev-2").assertIsDisplayed()
        composeRule.onNodeWithTag("direct_submit_button").assertIsDisplayed()
        assertCleanText()
        capture("direct_step2")
    }

    @Test
    fun directTransferSuccessStateMatchesSpec() {
        val sampleFiles = listOf(
            UploadFileDraft("content://test/1", "vacation.jpg", "image/jpeg", 2_400_000L),
        )
        render(
            baseState(ScreenRoute.DIRECT_TRANSFER).copy(
                directTransfer = DirectTransferUiState(
                    phase = DirectTransferPhase.SUCCESS,
                    sentFiles = sampleFiles,
                    lastTargetName = "Galaxy Tab S9",
                ),
            ),
        )
        composeRule.onNodeWithTag("direct_success_title", useUnmergedTree = true)
            .assertTextEquals("Galaxy Tab S9로 파일을 보냈어요.")
        composeRule.onNodeWithTag("direct_success_confirm_button").assertIsDisplayed()
        composeRule.onNodeWithTag("direct_thought_dots", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithTag("direct_hand_caption", useUnmergedTree = true).assertDoesNotExist()
        assertFalse("Must not show '더 보내기' button", collectTexts().any { it.contains("더 보내기") })
        assertCleanText()
        capture("direct_success")
    }

    @Test
    fun directTransferFailedStateMatchesSpec() {
        val sampleFiles = listOf(
            UploadFileDraft("content://test/1", "vacation.jpg", "image/jpeg", 2_400_000L),
        )
        render(
            baseState(ScreenRoute.DIRECT_TRANSFER).copy(
                directTransfer = DirectTransferUiState(
                    phase = DirectTransferPhase.FAILED,
                    files = sampleFiles,
                    lastTargetName = "Galaxy Tab S9",
                    errorMessage = "네트워크 연결이 불안정하거나 서버 응답이 지연됐어요.",
                ),
            ),
        )
        composeRule.onNodeWithTag("direct_failed_title", useUnmergedTree = true)
            .assertTextEquals("전송 요청이 실패했어요...")
        composeRule.onNodeWithTag("direct_failed_device_button").assertIsDisplayed()
        composeRule.onNodeWithTag("direct_failed_retry_button").assertIsDisplayed()
        composeRule.onNodeWithTag("direct_thought_dots", useUnmergedTree = true).assertDoesNotExist()
        composeRule.onNodeWithTag("direct_hand_caption", useUnmergedTree = true).assertDoesNotExist()
        assertCleanText()
        capture("direct_failed")
    }

    @Test
    fun directSendingViewReplacesTheCloudContentAndOnlyCancelWorks() {
        val phase = mutableStateOf(DirectTransferPhase.COMPOSE)
        val intents = mutableListOf<ArielIntent>()
        lateinit var activity: ComponentActivity
        composeRule.setContent {
            activity = LocalActivity.current as ComponentActivity
            ArielAppRoot(
                state = baseState(ScreenRoute.DIRECT_TRANSFER).copy(
                    directTransfer = DirectTransferUiState(
                        step = 2,
                        phase = phase.value,
                        files = listOf(UploadFileDraft("content://test/1", "vacation.jpg", "image/jpeg", 2_400_000L)),
                        lastTargetName = "Galaxy Tab S9",
                        isSending = true,
                    ),
                ),
                onIntent = { intents += it },
                loadThumbnail = { null },
                loadPreview = { null },
                safeInsets = WindowInsets(0.dp, 36.dp, 0.dp, 0.dp),
            )
        }
        DirectTransferPhase.entries.filter { it != DirectTransferPhase.SUCCESS }.forEach { current ->
            phase.value = current
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("direct_sending_text", useUnmergedTree = true)
                .assertIsDisplayed()
                .assertTextEquals("전송 중이에요...")
            composeRule.onNodeWithTag("direct_sending_spinner", useUnmergedTree = true).assertIsDisplayed()
            composeRule.onNodeWithTag("direct_hand_caption", useUnmergedTree = true).assertIsDisplayed()
            composeRule.onNodeWithTag("direct_thought_dots", useUnmergedTree = true).assertIsDisplayed()
            listOf("direct_pager", "direct_step_dots", "direct_failed_view").forEach {
                composeRule.onNodeWithTag(it).assertDoesNotExist()
            }
            composeRule.onNodeWithTag("direct_back_button").assertIsNotEnabled()

            intents.clear()
            composeRule.runOnIdle { activity.onBackPressedDispatcher.onBackPressed() }
            composeRule.waitForIdle()
            assertTrue("Back must do nothing: $intents", intents.isEmpty() && !activity.isFinishing)
            composeRule.onNodeWithTag("direct_cancel_button").performClick()
            assertEquals(listOf<ArielIntent>(ArielIntent.CancelDirectTransfer), intents)
        }
        assertCleanText()
        capture("direct_sending")
    }

    /** Whether any visible pixel of Ariel lies inside [area], in root coordinates. */
    private fun characterMeets(area: DpRect, mood: DirectPushMood = DirectPushMood.COMPOSE): Boolean {
        val art = requireNotNull(
            ArielCharacterAssets.load(context, ArielCharacterAssets.directPushMobilePath(mood)),
        ).asAndroidBitmap()
        val box = bounds("direct_character_image")
        fun column(x: Dp) = ((x - box.left) / box.width * art.width).toInt().coerceIn(0, art.width)
        fun row(y: Dp) = ((y - box.top) / box.height * art.height).toInt().coerceIn(0, art.height)
        return (row(area.top) until row(area.bottom)).any { y ->
            (column(area.left) until column(area.right)).any { x -> AndroidColor.alpha(art.getPixel(x, y)) > 40 }
        }
    }

    private fun renderDirect(phase: State<DirectTransferPhase>, statusBar: Int = 0, fontScale: Float = 1f) {
        composeRule.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale)) {
                ArielAppRoot(
                    state = baseState(ScreenRoute.DIRECT_TRANSFER).copy(
                        directTransfer = DirectTransferUiState(
                            step = 1,
                            phase = phase.value,
                            lastTargetName = "Galaxy Tab S9",
                        ),
                    ),
                    onIntent = {},
                    loadThumbnail = { null },
                    loadPreview = { null },
                    safeInsets = WindowInsets(0.dp, statusBar.dp, 0.dp, 0.dp),
                )
            }
        }
        composeRule.waitForIdle()
    }

    /** The caption and the dots stay next to Ariel, as on the 412x915 design canvas. */
    private fun assertThoughtStaysBesideCharacter(
        name: String,
        statusBar: Int = 0,
        fontScale: Float = 1f,
    ) {
        val phase = mutableStateOf(DirectTransferPhase.COMPOSE)
        renderDirect(phase, statusBar, fontScale)
        val root = composeRule.onRoot().getUnclippedBoundsInRoot()
        val caption = bounds("direct_hand_caption")
        val dots = dotBounds()
        capture("direct_thought_$name")
        assertFalse("$name: caption $caption meets Ariel", characterMeets(caption))
        assertTrue(
            "$name: caption $caption is far from Ariel",
            characterMeets(caption.copy(right = caption.right + 40.dp)),
        )
        assertTrue("$name: caption $caption leaves $root", caption.left >= 19.5.dp && caption.bottom <= root.bottom)
        assertTrue(
            "$name: caption $caption meets dots $dots",
            dots.none {
                it.left < caption.right && it.right > caption.left && it.top < caption.bottom && it.bottom > caption.top
            },
        )
        assertTrue("$name: dots $dots meet Ariel", dots.none { characterMeets(it) })
        assertDotsFollowCharacter(name)

        phase.value = DirectTransferPhase.SUCCESS
        composeRule.waitForIdle()
        capture("direct_thought_${name}_success")
        assertDotsFollowCharacter("$name success")
        // On the design canvas the last dot already brushes the sparkle, which larger screens keep.
        if (bounds("direct_character_image").height < 250.dp) {
            assertTrue("$name success: dots meet Ariel", dotBounds().none { characterMeets(it, DirectPushMood.SUCCESS) })
        }
    }

    /** Circles of the thought dots, from the one at the cloud to the one at Ariel. */
    private fun dotBounds(): List<DpRect> {
        val origin = bounds("direct_thought_dots")
        return listOf(Triple(2f, 0f, 17f), Triple(22f, 19f, 12f), Triple(37f, 34f, 7.5f)).map { (x, y, size) ->
            DpRect(
                left = origin.left + x.dp,
                top = origin.top + y.dp,
                right = origin.left + (x + size).dp,
                bottom = origin.top + (y + size).dp,
            )
        }
    }

    private fun assertDotsFollowCharacter(name: String) {
        val character = bounds("direct_character_image")
        val end = dotBounds().last().right
        assertTrue("$name: dots are away from Ariel", end - character.left in (-1).dp..84.dp)
        assertTrue("$name: dots leave the screen", end <= composeRule.onRoot().getUnclippedBoundsInRoot().right)
    }

    @Test
    fun directThoughtKeepsDesignPositionOnDesignCanvas() {
        assertThoughtStaysBesideCharacter("412x915")
        val dots = bounds("direct_thought_dots")
        assertEquals(114f, dots.left.value, 0.5f)
        assertEquals(633f, dots.top.value, 0.5f)
    }

    @Test
    fun directCaptionKeepsDesignPositionOnDesignCanvas() {
        render(baseState(ScreenRoute.DIRECT_TRANSFER))
        val caption = bounds("direct_hand_caption")
        assertEquals(20f, caption.left.value, 0.5f)
        assertEquals(655.1f, caption.top.value, 0.5f)
    }

    @Test
    @Config(sdk = [36], qualifiers = "w360dp-h740dp-xxhdpi")
    fun directThoughtShortPhone() = assertThoughtStaysBesideCharacter("360x740")

    @Test
    @Config(sdk = [36], qualifiers = "w360dp-h915dp-xxhdpi")
    fun directCaptionRisesAboveWingOnNarrowTallPhone() = assertCaptionClearsWingAtLeftEdge("360x915")

    @Test
    @Config(sdk = [36], qualifiers = "w360dp-h880dp-xxhdpi")
    fun directCaptionRisesAboveWingOnNarrowPhone() = assertCaptionClearsWingAtLeftEdge("360x880")

    @Test
    @Config(sdk = [36], qualifiers = "w344dp-h882dp-xxhdpi")
    fun directCaptionRisesAboveWingOnCoverScreen() = assertCaptionClearsWingAtLeftEdge("344x882")

    @Test
    @Config(sdk = [36], qualifiers = "w320dp-h800dp-xxhdpi")
    fun directCaptionRisesAboveWingOnNarrowestPhone() = assertCaptionClearsWingAtLeftEdge("320x800")

    @Test
    @Config(sdk = [36], qualifiers = "w360dp-h915dp-xxhdpi")
    fun directCaptionRisesAboveWingUnderTallStatusBar() =
        assertCaptionClearsWingAtLeftEdge("360x915_inset", statusBar = 48)

    @Test
    @Config(sdk = [36], qualifiers = "w360dp-h915dp-xxhdpi")
    fun directDotsGiveWayToLargeCaptionOnNarrowPhone() {
        renderDirect(mutableStateOf(DirectTransferPhase.COMPOSE), fontScale = 1.3f)
        capture("direct_thought_360x915_font")
        val caption = bounds("direct_hand_caption")
        val glyphs = DpRect(caption.left, caption.top + 5.2.dp, caption.right, caption.bottom)
        assertTrue("$glyphs ${dotBounds()}", dotBounds().none { circleMeets(it, glyphs) })
    }

    @Test
    fun directThoughtKeepsDesignPositionWithLargeFont() {
        renderDirect(mutableStateOf(DirectTransferPhase.COMPOSE), fontScale = 1.4f)
        val caption = bounds("direct_hand_caption")
        assertEquals(20f, caption.left.value, 0.5f)
        assertEquals(655.1f, caption.top.value, 0.5f)
        assertEquals(114f, bounds("direct_thought_dots").left.value, 0.5f)
        assertEquals(633f, bounds("direct_thought_dots").top.value, 0.5f)
    }

    private fun assertCaptionClearsWingAtLeftEdge(name: String, statusBar: Int = 0) {
        val phase = mutableStateOf(DirectTransferPhase.COMPOSE)
        renderDirect(phase, statusBar)
        capture("direct_thought_$name")
        val caption = bounds("direct_hand_caption")
        assertEquals(20f, caption.left.value, 0.5f)
        // The box is taller than the glyphs, which start 4dp below its top and end 51.5dp below it.
        val glyphs = DpRect(caption.left, caption.top + 4.dp, caption.right, caption.top + 51.5.dp)
        assertFalse("$name: glyphs $glyphs meet Ariel", characterMeets(glyphs))
        dotBounds().forEach { dot ->
            assertFalse("$name: dot $dot hides behind Ariel", circleMeetsCharacter(dot, DirectPushMood.COMPOSE))
            assertFalse("$name: dot $dot meets glyphs $glyphs", circleMeets(dot, glyphs))
        }

        phase.value = DirectTransferPhase.SUCCESS
        composeRule.waitForIdle()
        capture("direct_thought_${name}_success")
        dotBounds().forEach { dot ->
            assertFalse("$name success: dot $dot hides", circleMeetsCharacter(dot, DirectPushMood.SUCCESS))
        }
    }

    private fun circleMeets(circle: DpRect, area: DpRect): Boolean {
        val radius = circle.width.value / 2
        val x = circle.left.value + radius
        val y = circle.top.value + radius
        return hypot(
            x - x.coerceIn(area.left.value, area.right.value),
            y - y.coerceIn(area.top.value, area.bottom.value),
        ) < radius
    }

    /** Checks the circle in rows, since the corners of its box are empty. */
    private fun circleMeetsCharacter(circle: DpRect, mood: DirectPushMood): Boolean {
        val radius = circle.width.value / 2
        val x = circle.left.value + radius
        val y = circle.top.value + radius
        return (0 until 16).any { row ->
            val top = -radius + radius * row / 8
            val middle = top + radius / 16
            val half = sqrt(radius * radius - middle * middle)
            characterMeets(DpRect((x - half).dp, (y + top).dp, (x + half).dp, (y + top + radius / 8).dp), mood)
        }
    }

    @Test
    @Config(sdk = [36], qualifiers = "w384dp-h832dp-xxhdpi")
    fun directThoughtSmallPhone() = assertThoughtStaysBesideCharacter("384x832")

    @Test
    @Config(sdk = [36], qualifiers = "w430dp-h932dp-xxhdpi")
    fun directThoughtLargePhone() = assertThoughtStaysBesideCharacter("430x932")

    @Test
    @Config(sdk = [36], qualifiers = "w448dp-h998dp-xxhdpi")
    fun directThoughtTallPhone() = assertThoughtStaysBesideCharacter("448x998")

    @Test
    @Config(sdk = [36], qualifiers = "w640dp-h1024dp-xhdpi")
    fun directThoughtTablet() = assertThoughtStaysBesideCharacter("640x1024", statusBar = 24)

    @Test
    @Config(sdk = [36], qualifiers = "w640dp-h1024dp-xhdpi")
    fun directThoughtTabletLargeFont() = assertThoughtStaysBesideCharacter("640x1024_font", fontScale = 1.3f)

    @Test
    @Config(sdk = [36], qualifiers = "w800dp-h1280dp-xhdpi")
    fun directThoughtLargeTablet() = assertThoughtStaysBesideCharacter("800x1280")

    @Test
    @Config(sdk = [36], qualifiers = "w1024dp-h640dp-land-xhdpi")
    fun directThoughtTabletLandscape() = assertThoughtStaysBesideCharacter("1024x640")

    @Test
    @Config(sdk = [36], qualifiers = "w1024dp-h640dp-land-xhdpi")
    fun directThoughtTabletLandscapeTallStatusBar() =
        assertThoughtStaysBesideCharacter("1024x640_inset", statusBar = 48)

    @Test
    @Config(sdk = [36], qualifiers = "w960dp-h600dp-land-xhdpi")
    fun directThoughtSmallTabletLandscape() = assertThoughtStaysBesideCharacter("960x600", statusBar = 24)

    @Test
    @Config(sdk = [36], qualifiers = "w1024dp-h590dp-land-xhdpi")
    fun directThoughtShortWindow() = assertThoughtStaysBesideCharacter("1024x590", statusBar = 36)

    @Test
    @Config(sdk = [36], qualifiers = "w1024dp-h620dp-land-xhdpi")
    fun directThoughtShortTabletLandscape() = assertThoughtStaysBesideCharacter("1024x620")

    @Test
    @Config(sdk = [36], qualifiers = "w360dp-h640dp-xhdpi")
    fun directThoughtOldPhone() = assertThoughtStaysBesideCharacter("360x640", statusBar = 24)

    @Test
    @Config(sdk = [36], qualifiers = "w1024dp-h540dp-land-xhdpi")
    fun directThoughtKeepsLeftWhenCharacterIsTiny() {
        render(baseState(ScreenRoute.DIRECT_TRANSFER))
        assertEquals(20f, bounds("direct_hand_caption").left.value, 0.5f)
        assertEquals(114f, bounds("direct_thought_dots").left.value, 0.5f)
    }

    @Test
    fun directReceiveScreenRendersTopAlignedCard() {
        val transfer = DirectTransferDto(
            id = "tr-1",
            senderName = "Galaxy Tab S9",
            targetDeviceId = "device-1",
            status = DirectTransferStatus.PENDING,
            totalSize = 6_400_000L,
            fileCount = 2,
            createdAt = 1_797_553_800_000L,
            expiresAt = 1_797_813_000_000L,
            files = listOf(
                DirectTransferFileDto("f1", "tr-1", "photo.jpg", "image/jpeg", 4_000_000L, "a".repeat(64), sortOrder = 0),
                DirectTransferFileDto("f2", "tr-1", "schedule.pdf", "application/pdf", 2_400_000L, "b".repeat(64), sortOrder = 1),
            ),
        )
        render(
            baseState(ScreenRoute.DIRECT_RECEIVE).copy(
                settings = SettingsUiState(saveFolderLabel = "Download/ArielDrop"),
                directReceive = DirectReceiveUiState(transferId = "tr-1", transfer = transfer),
            ),
        )
        assertPortraitDock()
        composeRule.onNodeWithTag("direct_receive_card").assertIsDisplayed()
        composeRule.onNodeWithTag("direct_receive_accept_button").assertIsDisplayed()
        composeRule.onNodeWithTag("direct_receive_reject_button").assertIsDisplayed()
        val cardBounds = bounds("direct_receive_card")
        assertTrue("Receive card must be top-aligned, top=${cardBounds.top}", cardBounds.top <= 160.dp)
        assertCleanText()
        capture("direct_receive")
    }

    @Test
    fun directReceiveWithoutTransferFillsTheScreenAndCentersItsMessage() {
        val (state, _) = renderChanging(
            baseState(ScreenRoute.DIRECT_RECEIVE).copy(
                directReceive = DirectReceiveUiState(transferId = "tr-1", isLoading = true),
            ),
        )
        fun assertCentered(tag: String, text: String) {
            composeRule.waitForIdle()
            assertPortraitDock()
            val card = bounds("direct_receive_card")
            val message = bounds(tag)
            assertEquals(bounds("portrait_dock").top.value - 14f, card.bottom.value, 1f)
            assertTrue("Card fills the height: $card", card.height >= 400.dp)
            assertEquals((card.top + card.bottom).value / 2, (message.top + message.bottom).value / 2, 1f)
            assertEquals((card.left + card.right).value / 2, (message.left + message.right).value / 2, 1f)
            composeRule.onNodeWithText(text, useUnmergedTree = true).assertIsDisplayed()
            val kicker = composeRule.onNodeWithText("INCOMING TRANSFER", useUnmergedTree = true).getUnclippedBoundsInRoot()
            assertTrue("$kicker $card", kicker.top - card.top <= 24.dp && kicker.left - card.left <= 20.dp)
            assertCleanText()
        }
        assertCentered("direct_receive_loading", "전송 정보를 불러오는 중이에요...")
        capture("direct_receive_loading")

        state.value = state.value.copy(directReceive = DirectReceiveUiState(transferId = "tr-1"))
        assertCentered("direct_receive_error", "전송 정보를 찾을 수 없어요.")
        capture("direct_receive_missing")

        state.value = state.value.copy(
            directReceive = DirectReceiveUiState(transferId = "tr-1", errorMessage = "대상을 찾을 수 없습니다 (404)"),
        )
        assertCentered("direct_receive_error", "대상을 찾을 수 없습니다 (404)")
    }

    @Test
    fun directTargetsLoadInDashedCardAndPagerReachesTheScreenEdges() {
        render(
            baseState(ScreenRoute.DIRECT_TRANSFER).copy(
                directTransfer = DirectTransferUiState(
                    step = 2,
                    files = listOf(UploadFileDraft("content://test/1", "vacation.jpg", "image/jpeg", 2_400_000L)),
                    isLoadingTargets = true,
                ),
            ),
        )
        val pager = bounds("direct_pager")
        assertEquals(0f, pager.left.value, 0.5f)
        assertEquals(412f, pager.right.value, 0.5f)
        val card = bounds("direct_targets_loading")
        assertEquals(24f, card.left.value, 0.5f)
        assertEquals(388f, card.right.value, 0.5f)
        assertEquals(136f, card.height.value, 0.5f)
        val label = composeRule.onNodeWithText("전송할 수 있는 기기를 불러오는 중...", useUnmergedTree = true)
            .assertIsDisplayed()
            .getUnclippedBoundsInRoot()
        assertEquals(206f, (label.left + label.right).value / 2, 1f)
        // 34dp spinner and 10dp gap above the text.
        assertEquals((card.top + card.bottom).value / 2 + 22f, (label.top + label.bottom).value / 2, 1f)
        composeRule.onNodeWithTag("direct_submit_button").assertIsEnabled()
        assertCleanText()
        capture("direct_targets_loading")
    }

    @Test
    fun lobbyShowsInboxCircularButtonAboveSettingsWithRoseCountBadge() {
        val pendingTransfer = DirectTransferDto(
            id = "tr-1",
            senderName = "Galaxy Tab S9",
            targetDeviceId = "device-1",
            status = DirectTransferStatus.PENDING,
            totalSize = 1024L,
            fileCount = 1,
            createdAt = 1_797_553_800_000L,
            expiresAt = 1_797_813_000_000L,
        )
        val (state, intents) = renderChanging(
            baseState(ScreenRoute.LOBBY).copy(
                pendingIncomingTransfers = listOf(pendingTransfer, pendingTransfer.copy(id = "tr-2")),
            ),
        )
        composeRule.onNodeWithTag("lobby_inbox_button").assertIsDisplayed()
        composeRule.onNodeWithTag("lobby_inbox_badge").assertIsDisplayed()
        composeRule.onNodeWithText("2", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithText("전송 목록", useUnmergedTree = true).assertIsDisplayed()
        val inboxBounds = bounds("lobby_inbox_button")
        val settingsBounds = bounds("lobby_settings_button")
        assertTrue(
            "Inbox circular button must sit above settings: inbox=$inboxBounds settings=$settingsBounds",
            inboxBounds.bottom < settingsBounds.top,
        )
        assertEquals(settingsBounds.left.value, inboxBounds.left.value, 2f)
        assertCleanText()
        capture("lobby_inbox_badge")

        composeRule.onNodeWithTag("lobby_inbox_button").performClick()
        assertTrue(intents.contains(ArielIntent.Navigate(ScreenRoute.INBOX)))

        state.value = state.value.copy(deviceStatus = DeviceStatus.PENDING)
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("lobby_inbox_badge").assertDoesNotExist()
        capture("lobby_inbox_unapproved")
    }

    @Test
    fun inboxScreenRendersAllFourStatesAndReadOnlyHistoryExpand() {
        val pendingItem = DirectTransferDto(
            id = "in-1",
            senderName = "Galaxy Tab S9",
            targetDeviceId = "device-1",
            status = DirectTransferStatus.PENDING,
            totalSize = 6_400_000L,
            fileCount = 2,
            createdAt = 1_798_074_300_000L,
            expiresAt = System.currentTimeMillis() + 71L * 3_600_000L,
            files = listOf(
                DirectTransferFileDto("f1", "in-1", "photo.jpg", "image/jpeg", 4_000_000L, "a".repeat(64), sortOrder = 0),
                DirectTransferFileDto("f2", "in-1", "schedule.pdf", "application/pdf", 2_400_000L, "b".repeat(64), sortOrder = 1),
            ),
        )
        val receivedItem = DirectTransferDto(
            id = "hi-1",
            senderName = "Pixel 9 Pro",
            targetDeviceId = "device-1",
            status = DirectTransferStatus.RECEIVED,
            totalSize = 14_200_000L,
            fileCount = 2,
            createdAt = 1_798_000_000_000L,
            expiresAt = 1_798_259_200_000L,
            completedAt = 1_798_031_700_000L,
            files = listOf(
                DirectTransferFileDto("hf1", "hi-1", "IMG_20261223_2210.png", "image/png", 8_000_000L, "c".repeat(64), sortOrder = 0),
                DirectTransferFileDto("hf2", "hi-1", "receipt_scan.pdf", "application/pdf", 6_200_000L, "d".repeat(64), sortOrder = 1),
            ),
        )
        val rejectedItem = receivedItem.copy(
            id = "hi-2",
            senderName = "MacBook Pro",
            status = DirectTransferStatus.REJECTED,
        )
        val (state, intents) = renderChanging(
            baseState(ScreenRoute.INBOX).copy(
                dialogue = DialogueLine(ArielExpression.SURPRISED, "아직 안 받은 파일이 있어요. 여기서 바로 받을 수 있어요."),
                transferTab = TransferTab.RECEIVE,
                pendingIncomingTransfers = listOf(pendingItem),
                directInbox = DirectInboxUiState(
                    pending = listOf(pendingItem),
                    history = listOf(receivedItem, rejectedItem),
                    effectiveSaveLocationLabel = "Download/ArielDrop",
                ),
            ),
        )
        assertPortraitDock("아직 안 받은 파일이 있어요. 여기서 바로 받을 수 있어요.")
        composeRule.onNodeWithTag("screen_title").assertTextEquals("전송 목록")
        composeRule.onNodeWithTag("transfer_tab_receive").assertIsSelected().assertTextEquals("수신", "1")
        composeRule.onNodeWithTag("transfer_tab_share").assertTextEquals("공유")
        composeRule.onNodeWithTag("inbox_pending_card_in-1").assertIsDisplayed()
        composeRule.onNodeWithTag("inbox_accept_btn_in-1").assertIsDisplayed()
        composeRule.onNodeWithTag("inbox_reject_btn_in-1").assertIsDisplayed()
        assertCleanText()
        capture("inbox_all")

        state.value = state.value.copy(
            dialogue = DialogueLine(ArielExpression.DEFAULT, "대기 중인 건 없고, 최근 기록만 남아 있어요."),
            directInbox = DirectInboxUiState(
                pending = emptyList(),
                history = listOf(receivedItem, rejectedItem),
                expandedHistoryIds = setOf("hi-1"),
            ),
        )
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("inbox_history_card_hi-1").assertIsDisplayed()
        composeRule.onNodeWithTag("inbox_history_files_hi-1", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithText("receipt_scan.pdf", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithTag("inbox_history_card_hi-1").performClick()
        assertTrue(intents.contains(ArielIntent.ToggleInboxHistoryExpand("hi-1")))
        assertCleanText()
        capture("inbox_history_expanded")

        state.value = state.value.copy(
            dialogue = DialogueLine(ArielExpression.DEFAULT, "아직 도착한 직접 전송이 없어요."),
            pendingIncomingTransfers = emptyList(),
            directInbox = DirectInboxUiState(),
        )
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("inbox_empty").assertIsDisplayed()
        composeRule.onNodeWithText("받은 전송이 없어요", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithTag("transfer_tab_receive").assertTextEquals("수신")
        assertCleanText()
        capture("inbox_empty")

        state.value = state.value.copy(
            dialogue = DialogueLine(ArielExpression.DEFAULT, "잠깐만요, 목록을 확인하고 있어요."),
            directInbox = DirectInboxUiState(isLoading = true),
        )
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("inbox_loading").assertIsDisplayed()
        composeRule.onNodeWithText("받은 전송을 불러오는 중이에요...", useUnmergedTree = true).assertIsDisplayed()
        assertCleanText()
        capture("inbox_loading")
    }

    private companion object {
        val FORBIDDEN_CHARACTERS = listOf(0x00B7, 0x2022, 0x2014, 0x2013).map { it.toChar() }

        val POOL_KEYS = listOf(
            "idle", "dawn", "morning", "afternoon", "evening", "night",
            "monday", "tuesday", "wednesday", "thursday", "friday", "weekend",
            "spring", "summer", "autumn", "winter",
            "newyear", "seollal", "valentine", "whiteday", "aprilfools", "chuseok",
            "halloween", "pepero", "christmas", "yearend", "actions",
        )

        val ACTION_KEYS = listOf(
            "enterUpload", "enterDownload", "uploadSuccess", "uploadFail", "manyFiles", "emptyUpload",
            "dlZip", "dlAll", "dlOne", "askDelete", "cancelDelete", "doneDelete",
            "pendingDevice", "devicesIdle", "approveDevice", "revokeDevice",
            "androidPending", "androidApproved", "storageHigh", "returnHome", "enterDeleteMode",
        )
    }
}
