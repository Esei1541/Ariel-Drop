package com.arieldrop.app.ui.screens

import android.graphics.Bitmap
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.arieldrop.app.core.model.ArielExpression
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DialogueLine
import com.arieldrop.app.core.model.SnsProviderSessionDto
import com.arieldrop.app.core.model.SnsSessionsResponse
import com.arieldrop.app.core.model.SnsStagedFileDto
import com.arieldrop.app.core.model.UploadFileDraft
import com.arieldrop.app.core.sns.SnsLoginProvider
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.DirectTransferUiState
import com.arieldrop.app.ui.state.ScreenRoute
import com.arieldrop.app.ui.state.SettingsTab
import com.arieldrop.app.ui.state.SettingsUiState
import com.arieldrop.app.ui.state.SnsPickUiState
import com.arieldrop.app.ui.state.SnsSettingsUiState
import com.arieldrop.app.ui.state.SnsStagedItem
import java.io.File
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
class SnsScreenTest {

    @get:Rule
    val composeRule = createComposeRule()

    private val intents = mutableListOf<ArielIntent>()

    private val local = UploadFileDraft("content://files/a", "color_palette_memo.png", "image/png", 1_800_000L)

    private val extracted = SnsPickUiState(
        files = (1..3).map {
            SnsStagedItem(
                "job-1",
                "https://x.com/a/status/1",
                SnsStagedFileDto("f$it", "sample_artist_0$it.jpg", "image/jpeg", 2_900_000L, "s$it"),
            )
        },
    )

    private fun state(route: ScreenRoute) = ArielUiState(
        route = route,
        dialogue = DialogueLine(ArielExpression.DEFAULT, "뭘 할래요?"),
        serverUrl = "https://drop.example.test",
        serverUrlInput = "https://drop.example.test",
        hasDefaultServerUrl = true,
        deviceNameInput = "Pixel",
        deviceStatus = DeviceStatus.APPROVED,
        deviceId = "device-1",
    )

    private fun render(initial: ArielUiState): androidx.compose.runtime.MutableState<ArielUiState> {
        val state = mutableStateOf(initial)
        composeRule.setContent { ArielAppRoot(state.value, { intents += it }, loadThumbnail = { null }) }
        composeRule.waitForIdle()
        return state
    }

    private fun capture(name: String) {
        val directory = System.getProperty("ariel.render.dir")?.takeIf { it.isNotBlank() } ?: return
        val folder = File(directory).apply { mkdirs() }
        val bitmap = composeRule.onRoot().captureToImage().asAndroidBitmap()
        File(folder, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun bounds(tag: String) = composeRule.onNodeWithTag(tag, useUnmergedTree = true).getUnclippedBoundsInRoot()

    @Test
    fun theSettingsCardStandsLastOnTheServerTabAndOffersLoginOrDisconnect() {
        render(
            state(ScreenRoute.SETTINGS).copy(
                settings = SettingsUiState(selectedTab = SettingsTab.SERVER),
                snsSettings = SnsSettingsUiState(
                    sessions = SnsSessionsResponse(
                        x = SnsProviderSessionDto(true, "user_42", 1_796_000_000_000L),
                    ),
                ),
            ),
        )
        composeRule.onNodeWithTag("settings_sns_card").performScrollTo()
        composeRule.onNodeWithTag("settings_update_card").assertDoesNotExist()
        assertEquals(bounds("settings_share_card").bottom.value + 12f, bounds("settings_sns_card").top.value, 0.5f)
        composeRule.onNodeWithTag("settings_sns_card").performScrollTo()
        capture("sns-settings")

        composeRule.onNodeWithTag("settings_sns_x_disconnect").performScrollTo().performClick()
        composeRule.onNodeWithTag("settings_sns_pixiv_login").performScrollTo().performClick()
        assertEquals(
            listOf(
                ArielIntent.DisconnectSnsSession(SnsLoginProvider.X),
                ArielIntent.OpenSnsLogin(SnsLoginProvider.PIXIV),
            ),
            intents.filter { it is ArielIntent.DisconnectSnsSession || it is ArielIntent.OpenSnsLogin },
        )
    }

    @Test
    fun theUploadScreenKeepsThePickedFilesWhileItReadsALink() {
        val state = render(
            state(ScreenRoute.UPLOAD).copy(
                uploadFiles = listOf(local),
                uploadSns = SnsPickUiState(isExtracting = true),
            ),
        )
        composeRule.onNodeWithTag("upload_file_rail").assertIsDisplayed()
        composeRule.onNodeWithTag("upload_sns_loading").assertIsDisplayed()
        composeRule.onNodeWithTag("upload_submit_button").assertIsNotEnabled()
        capture("sns-upload-loading")
        composeRule.onNodeWithTag("upload_sns_cancel_button").performClick()
        assertTrue(ArielIntent.CancelSnsExtract in intents)

        state.value = state.value.copy(uploadFiles = listOf(local), uploadSns = extracted)
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("upload_file_count", useUnmergedTree = true).assertTextEquals("4개")
        composeRule.onNodeWithTag("upload_submit_button").assertIsEnabled()
        capture("sns-upload-ready")
    }

    @Test
    fun theDirectTransferShowsTheLoadingBoxAndLocksTheDeviceStep() {
        val state = render(
            state(ScreenRoute.DIRECT_TRANSFER).copy(
                directTransfer = DirectTransferUiState(sns = SnsPickUiState(isExtracting = true)),
            ),
        )
        composeRule.onNodeWithTag("direct_sns_loading").assertIsDisplayed()
        composeRule.onNodeWithTag("direct_next_step_button").assertIsNotEnabled()
        capture("sns-direct-loading")

        state.value = state.value.copy(
            directTransfer = DirectTransferUiState(
                files = listOf(local),
                sns = extracted.copy(isExtracting = true),
            ),
        )
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("direct_file_rail").assertIsDisplayed()
        composeRule.onNodeWithTag("direct_sns_cancel_button").assertIsDisplayed()
        capture("sns-direct-loading-with-files")

        state.value = state.value.copy(
            directTransfer = DirectTransferUiState(
                files = listOf(local),
                sns = extracted.copy(errorMessage = "로그인이 필요한 게시물이에요. 설정에서 X 로그인을 연결해 주세요"),
            ),
        )
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("direct_sns_error").assertIsDisplayed()
        composeRule.onNodeWithTag("direct_pick_button").assertIsDisplayed()
        capture("sns-direct-error")
    }
}
