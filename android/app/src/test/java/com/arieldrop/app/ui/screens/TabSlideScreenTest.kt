package com.arieldrop.app.ui.screens

import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.isFocused
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeRight
import androidx.compose.ui.unit.DpRect
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.model.DirectTransferDto
import com.arieldrop.app.core.model.DirectTransferFileDto
import com.arieldrop.app.core.model.DirectTransferStatus
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.DirectInboxUiState
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.ScreenRoute
import com.arieldrop.app.ui.state.SettingsTab
import com.arieldrop.app.ui.state.SettingsUiState
import com.arieldrop.app.ui.state.TransferTab
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w412dp-h915dp-xxhdpi")
class TabSlideScreenTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val intents = mutableListOf<ArielIntent>()

    /** Picks tabs the way the view model does, so that the screen follows its own intents. */
    private fun render(initial: ArielUiState): MutableState<ArielUiState> {
        val holder = mutableStateOf(initial)
        composeRule.setContent {
            ArielAppRoot(
                state = holder.value,
                onIntent = { intent ->
                    intents += intent
                    val state = holder.value
                    holder.value = when (intent) {
                        is ArielIntent.SetSettingsTab ->
                            state.copy(settings = state.settings.copy(selectedTab = intent.tab))
                        is ArielIntent.SetTransferTab -> state.copy(transferTab = intent.tab)
                        else -> state
                    }
                },
                loadThumbnail = { null },
                safeInsets = WindowInsets(0.dp, 36.dp, 0.dp, 0.dp),
            )
        }
        composeRule.waitForIdle()
        return holder
    }

    private fun settings(tab: SettingsTab = SettingsTab.GENERAL) =
        ShareSamples.state(ScreenRoute.SETTINGS).copy(settings = SettingsUiState(selectedTab = tab))

    private fun transfers(tab: TransferTab) =
        ShareSamples.transfers(ShareSamples.list).copy(transferTab = tab)

    private fun node(tag: String) = composeRule.onNodeWithTag(tag, useUnmergedTree = true)

    private fun bounds(tag: String): DpRect = node(tag).getUnclippedBoundsInRoot()

    private fun assertMissing(tag: String) = node(tag).assertDoesNotExist()

    private fun swipe(tag: String, toLeft: Boolean) {
        node(tag).performTouchInput { if (toLeft) swipeLeft() else swipeRight() }
        composeRule.waitForIdle()
    }

    private fun assertSides(tag: String, left: Float, right: Float) {
        val place = bounds(tag)
        assertEquals("$tag starts at ${place.left}", left, place.left.value, 0.5f)
        assertEquals("$tag ends at ${place.right}", right, place.right.value, 0.5f)
    }

    private fun screenWidth() = composeRule.onNode(isRoot()).getUnclippedBoundsInRoot().right.value

    // Settings

    @Test
    fun theSettingsPagesReachTheScreenEdgesAndKeepTheCardMargins() {
        render(settings())
        val width = screenWidth()
        assertSides("settings_pager", 0f, width)
        assertSides("settings_direct_card", 16f, width - 16f)
        // The server page is not composed until it is on its way in.
        assertMissing("settings_storage_card")
        assertEquals(emptyList<ArielIntent>(), intents)

        // Half way, each card has left the pager's side margin and reaches the edge of the screen.
        node("settings_pager").performTouchInput {
            down(center)
            moveBy(center.copy(x = -width / 4f * density, y = 0f))
        }
        composeRule.waitForIdle()
        val leaving = bounds("settings_direct_card")
        val coming = bounds("settings_storage_card")
        assertEquals("The cards keep their margins between each other", 32f, coming.left.value - leaving.right.value, 0.5f)
        assertTrue("$leaving $coming", leaving.left.value < 0f && coming.right.value > width)
        node("settings_pager").performTouchInput { up() }
    }

    @Test
    fun swipingChangesTheSettingsTab() {
        render(settings())

        swipe("settings_pager", toLeft = true)
        assertEquals(listOf<ArielIntent>(ArielIntent.SetSettingsTab(SettingsTab.SERVER)), intents)
        node("settings_tab_server").assertIsSelected()
        node("settings_storage_card").assertIsDisplayed()
        assertSides("settings_storage_card", 16f, screenWidth() - 16f)

        intents.clear()
        swipe("settings_pager", toLeft = false)
        assertEquals(listOf<ArielIntent>(ArielIntent.SetSettingsTab(SettingsTab.GENERAL)), intents)
        node("settings_tab_general").assertIsSelected()
        node("settings_direct_card").assertIsDisplayed()
    }

    @Test
    fun theSettingsCanOpenOnTheServerTab() {
        render(settings(SettingsTab.SERVER))

        node("settings_storage_card").assertIsDisplayed()
        assertSides("settings_storage_card", 16f, screenWidth() - 16f)
        assertMissing("settings_direct_card")
        assertEquals(emptyList<ArielIntent>(), intents)
    }

    // Transfer list

    @Test
    fun swipingChangesTheTransferTab() {
        render(transfers(TransferTab.SHARE))
        val width = screenWidth()
        assertSides("transfer_pager", 0f, width)
        assertSides("share_card_sh1", 16f, width - 16f)
        assertMissing("inbox_empty")
        assertEquals(emptyList<ArielIntent>(), intents)

        swipe("transfer_pager", toLeft = true)
        assertEquals(listOf<ArielIntent>(ArielIntent.SetTransferTab(TransferTab.RECEIVE)), intents)
        node("transfer_tab_receive").assertIsSelected()
        node("inbox_empty").assertIsDisplayed()
        assertSides("inbox_empty", 16f, width - 16f)

        intents.clear()
        swipe("transfer_pager", toLeft = false)
        assertEquals(listOf<ArielIntent>(ArielIntent.SetTransferTab(TransferTab.SHARE)), intents)
        node("transfer_tab_share").assertIsSelected()
        node("share_card_sh1").assertIsDisplayed()
    }

    @Test
    fun theTransferListCanOpenOnTheReceiveTab() {
        render(transfers(TransferTab.RECEIVE))

        node("inbox_empty").assertIsDisplayed()
        assertMissing("share_list")
        assertEquals(emptyList<ArielIntent>(), intents)
    }

    // Turning back

    /** Taps [away], waits until [card] is on its way out, then taps [back] before the pager is half way. */
    private fun tapAwayAndBack(away: String, back: String, card: String) {
        composeRule.mainClock.autoAdvance = false
        node(away).performClick()
        var frames = 0
        while (bounds(card).left.value > -60f && frames++ < 60) composeRule.mainClock.advanceTimeByFrame()
        assertTrue("The pager has not moved: ${bounds(card)}", bounds(card).left.value in -190f..-60f)
        node(back).performClick()
        composeRule.mainClock.autoAdvance = true
        composeRule.waitForIdle()
    }

    @Test
    fun tappingBackHalfWayReturnsToTheFirstSettingsTab() {
        render(settings())

        tapAwayAndBack("settings_tab_server", "settings_tab_general", "settings_direct_card")

        node("settings_tab_general").assertIsSelected()
        assertSides("settings_direct_card", 16f, screenWidth() - 16f)
        assertEquals(
            listOf<ArielIntent>(
                ArielIntent.SetSettingsTab(SettingsTab.SERVER),
                ArielIntent.SetSettingsTab(SettingsTab.GENERAL),
            ),
            intents,
        )
    }

    @Test
    fun tappingBackHalfWayReturnsToTheFirstTransferTab() {
        render(transfers(TransferTab.SHARE))

        tapAwayAndBack("transfer_tab_receive", "transfer_tab_share", "share_card_sh1")

        node("transfer_tab_share").assertIsSelected()
        assertSides("share_card_sh1", 16f, screenWidth() - 16f)
        assertEquals(
            listOf<ArielIntent>(
                ArielIntent.SetTransferTab(TransferTab.RECEIVE),
                ArielIntent.SetTransferTab(TransferTab.SHARE),
            ),
            intents,
        )
    }

    // Focus

    @Test
    fun leavingTheServerTabDropsTheFocusOfItsInput() {
        render(settings(SettingsTab.SERVER).copy(shareAddress = ShareSamples.typed("https://files.example.com")))
        node("share_address_input").performClick()
        node("share_address_input").assertIsFocused()

        swipe("settings_pager", toLeft = false)

        composeRule.onAllNodes(isFocused(), useUnmergedTree = true).assertCountEquals(0)
    }

    // File rail inside receive tab

    private fun pendingTransfer(fileCount: Int): DirectTransferDto {
        val files = List(fileCount) { idx ->
            DirectTransferFileDto(
                id = "f$idx",
                transferId = "tr-1",
                originalName = "file_$idx.pdf",
                mimeType = "application/pdf",
                size = 1_024_000L,
                sha256 = "a".repeat(64),
                sortOrder = idx,
            )
        }
        return DirectTransferDto(
            id = "tr-1",
            senderName = "Galaxy Tab S9",
            targetDeviceId = "device-1",
            status = DirectTransferStatus.PENDING,
            totalSize = files.sumOf { it.size },
            fileCount = files.size,
            createdAt = 1_797_553_800_000L,
            expiresAt = 1_797_813_800_000L,
            files = files,
        )
    }

    @Test
    fun draggingSingleFileRailInReceiveTabDoesNotSwitchToShareTab() {
        val transfer = pendingTransfer(1)
        render(
            transfers(TransferTab.RECEIVE).copy(
                directInbox = DirectInboxUiState(pending = listOf(transfer)),
            ),
        )
        node("inbox_file_rail_tr-1").assertIsDisplayed()

        swipe("inbox_file_rail_tr-1", toLeft = false)

        assertEquals(emptyList<ArielIntent>(), intents)
        node("transfer_tab_receive").assertIsSelected()
        node("inbox_pending_card_tr-1").assertIsDisplayed()
        assertSides("inbox_pending_card_tr-1", 16f, screenWidth() - 16f)
    }

    @Test
    fun draggingMultiFileRailInReceiveTabDoesNotSwitchToShareTab() {
        val transfer = pendingTransfer(5)
        render(
            transfers(TransferTab.RECEIVE).copy(
                directInbox = DirectInboxUiState(pending = listOf(transfer)),
            ),
        )
        node("inbox_file_rail_tr-1").assertIsDisplayed()

        // Swipe right at the start of the rail, then scroll down the rail and swipe right back to the start.
        swipe("inbox_file_rail_tr-1", toLeft = false)
        swipe("inbox_file_rail_tr-1", toLeft = true)
        swipe("inbox_file_rail_tr-1", toLeft = false)

        assertEquals(emptyList<ArielIntent>(), intents)
        node("transfer_tab_receive").assertIsSelected()
        node("inbox_pending_card_tr-1").assertIsDisplayed()
        assertSides("inbox_pending_card_tr-1", 16f, screenWidth() - 16f)
    }
}
