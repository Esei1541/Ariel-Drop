package com.arieldrop.app.ui.screens

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.arieldrop.app.core.model.AppReleaseDto
import com.arieldrop.app.core.model.ArielExpression
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DialogueLine
import com.arieldrop.app.core.model.StorageDto
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.ui.state.AppUpdateUiState
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.ScreenRoute
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w412dp-h915dp-xxhdpi")
class AppUpdateScreenTest {

    @get:Rule
    val composeRule = createComposeRule()

    private val release = AppReleaseDto(
        versionCode = 9,
        versionName = "1.7.0",
        fileName = "arieldrop-v9-1.7.0.apk",
        sha256 = "a".repeat(64),
        size = 5_700_000L,
        changelog = "디바이스 간 직접 전송과 설정 화면 추가",
        publishedAt = 1_766_000_000_000L,
    )

    private fun uiState(route: ScreenRoute, appUpdate: AppUpdateUiState) = ArielUiState(
        route = route,
        dialogue = DialogueLine(ArielExpression.DEFAULT, "안녕하세요!"),
        serverUrl = "https://drop.example.test",
        serverUrlInput = "https://drop.example.test",
        deviceNameInput = "Pixel",
        deviceStatus = DeviceStatus.APPROVED,
        deviceId = "dev-1",
        fingerprint = "0123456789abcdef0123456789abcdef",
        storages = listOf(StorageDto("s1", "기본", 100L, 1000L, 900L, 1, 1, unseenCount = 1, limitBytes = 1000L)),
        appUpdate = appUpdate,
    )

    @Test
    fun lobbyShowsSettingsUpdateBadgeInsteadOfInlineBanner() {
        val intents = mutableListOf<ArielIntent>()
        composeRule.setContent {
            ArielAppRoot(
                state = uiState(
                    ScreenRoute.LOBBY,
                    AppUpdateUiState(
                        currentVersionCode = 8,
                        currentVersionName = "1.6.1",
                        availableRelease = release,
                    ),
                ),
                onIntent = { intents += it },
                loadThumbnail = { null },
            )
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("lobby_update_banner", useUnmergedTree = true).assertDoesNotExist()
        composeRule.onNodeWithTag("settings_update_badge", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithTag("lobby_settings_button").performClick()

        assertEquals(listOf(ArielIntent.Navigate(ScreenRoute.SETTINGS)), intents)
    }

    @Test
    fun settingsScreenUpdateCardShowsCancelActionWhileDownloading() {
        val intents = mutableListOf<ArielIntent>()
        composeRule.setContent {
            ArielAppRoot(
                state = uiState(
                    ScreenRoute.SETTINGS,
                    AppUpdateUiState(
                        currentVersionCode = 8,
                        currentVersionName = "1.6.1",
                        availableRelease = release,
                        isDownloading = true,
                        downloadProgress = TransferProgress(release.fileName, 2_850_000L, release.size),
                    ),
                ),
                onIntent = { intents += it },
                loadThumbnail = { null },
            )
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("settings_update_cancel_button").performScrollTo().assertIsDisplayed().performClick()
        assertEquals(listOf(ArielIntent.CancelAppUpdate), intents)
    }

    @Test
    fun settingsScreenUpdateCardDispatchesManualCheckAndInstall() {
        val intents = mutableListOf<ArielIntent>()
        composeRule.setContent {
            ArielAppRoot(
                state = uiState(
                    ScreenRoute.SETTINGS,
                    AppUpdateUiState(
                        currentVersionCode = 8,
                        currentVersionName = "1.6.1",
                        availableRelease = release,
                    ),
                ),
                onIntent = { intents += it },
                loadThumbnail = { null },
            )
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("settings_update_card").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("settings_current_version").assertTextEquals("현재 버전 v1.6.1")
        composeRule.onNodeWithTag("settings_update_badge_text").assertTextEquals("v1.7.0 새 버전")
        composeRule.onNodeWithTag("settings_update_changelog").assertIsDisplayed()
        composeRule.onNodeWithTag("settings_update_check_button").performScrollTo().performClick()
        composeRule.onNodeWithTag("settings_update_install_button")
            .performScrollTo()
            .assertTextEquals("지금 업데이트")
            .performClick()

        assertEquals(
            listOf(ArielIntent.CheckForAppUpdate, ArielIntent.StartAppUpdate),
            intents,
        )
    }

    @Test
    fun connectionScreenDoesNotShowAppUpdateCard() {
        composeRule.setContent {
            ArielAppRoot(
                state = uiState(
                    ScreenRoute.CONNECTION,
                    AppUpdateUiState(
                        currentVersionCode = 8,
                        currentVersionName = "1.6.1",
                        availableRelease = release,
                    ),
                ),
                onIntent = {},
                loadThumbnail = { null },
            )
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("connection_update_card", useUnmergedTree = true).assertDoesNotExist()
        composeRule.onNodeWithTag("settings_update_card", useUnmergedTree = true).assertDoesNotExist()
    }
}
