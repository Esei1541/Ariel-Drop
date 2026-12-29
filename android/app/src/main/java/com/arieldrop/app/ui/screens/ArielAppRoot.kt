package com.arieldrop.app.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.contracts.DocumentLoader
import com.arieldrop.app.core.contracts.VideoHttpClientFactory
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.core.model.VideoManifestDto
import com.arieldrop.app.ui.components.ArielBackground
import com.arieldrop.app.ui.components.ArielFramelessIconButton
import com.arieldrop.app.ui.components.ArielIcon
import com.arieldrop.app.ui.components.ArielIconImage
import com.arieldrop.app.ui.components.ArielPortraitDock
import com.arieldrop.app.ui.components.LocalDocumentLoader
import com.arieldrop.app.ui.components.LocalVideoPlaybackHost
import com.arieldrop.app.ui.components.StoragePickerSheet
import com.arieldrop.app.ui.components.StorageTitle
import com.arieldrop.app.ui.components.VideoPlaybackHost
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.ScreenRoute
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.ArielTheme
import com.arieldrop.app.ui.theme.RoseNotice
import com.arieldrop.app.ui.theme.innerCard

/**
 * System bar, cutout and keyboard insets. Every screen paints its background edge to edge and only
 * moves its content by these insets.
 */
internal val LocalSafeInsets = staticCompositionLocalOf { WindowInsets(0, 0, 0, 0) }

@Composable
fun ArielAppRoot(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    loadThumbnail: suspend (String) -> ByteArray?,
    loadPreview: suspend (FileDto) -> ByteArray? = { null },
    loadDirectThumbnail: suspend (String, String) -> ByteArray? = { _, _ -> null },
    loadDirectPreview: suspend (String, FileDto) -> ByteArray? = { _, _ -> null },
    loadVideoManifest: suspend (path: String, preferQuality: String?) -> VideoManifestDto? = { _, _ -> null },
    videoHttpClientFactory: VideoHttpClientFactory? = null,
    documentLoader: DocumentLoader? = null,
    loadSnsThumbnail: suspend (String) -> ByteArray? = { null },
    loadSnsPreview: suspend (FileDto) -> ByteArray? = { null },
    safeInsets: WindowInsets = WindowInsets.safeDrawing,
) {
    ArielTheme {
        BackHandler(enabled = state.route != ScreenRoute.LOBBY && state.route != ScreenRoute.DIRECT_TRANSFER) {
            onIntent(
                when {
                    state.route == ScreenRoute.BUNDLE_EDIT -> when {
                        state.bundleEdit.isSaving -> ArielIntent.CancelActiveBundleEditSave
                        else -> ArielIntent.CancelBundleEdit
                    }
                    state.searchDropdownOpen -> ArielIntent.SetSearchDropdownOpen(false)
                    state.searchSuggestOpen -> ArielIntent.SetSearchSuggestOpen(false)
                    state.isDeleteMode -> ArielIntent.ExitDeleteMode
                    else -> ArielIntent.GoHome
                },
            )
        }
        val videoHost = rememberVideoHost(state, onIntent, loadVideoManifest, videoHttpClientFactory)
        CompositionLocalProvider(
            LocalSafeInsets provides safeInsets,
            LocalVideoPlaybackHost provides videoHost,
            LocalDocumentLoader provides documentLoader,
        ) {
            ArielBackground(direct = state.route == ScreenRoute.DIRECT_TRANSFER) {
                val screen = Modifier.fillMaxSize()
                when (state.route) {
                    ScreenRoute.LOBBY -> LobbyScreen(state, onIntent, screen)
                    ScreenRoute.CONNECTION -> ConnectionScreen(state, onIntent, screen)
                    ScreenRoute.SETTINGS -> SettingsScreen(state, onIntent, screen)
                    ScreenRoute.UPLOAD -> UploadScreen(state, onIntent, screen, loadSnsThumbnail, loadSnsPreview)
                    ScreenRoute.DOWNLOAD -> DownloadScreen(state, onIntent, loadThumbnail, screen, loadPreview)
                    ScreenRoute.BUNDLE_EDIT -> BundleEditScreen(state, onIntent, loadThumbnail, screen, loadPreview)
                    ScreenRoute.DIRECT_TRANSFER -> DirectTransferScreen(
                        state = state,
                        onIntent = onIntent,
                        modifier = screen,
                        loadThumbnail = loadThumbnail,
                        loadPreview = loadPreview,
                        loadSnsThumbnail = loadSnsThumbnail,
                        loadSnsPreview = loadSnsPreview,
                    )
                    ScreenRoute.DIRECT_RECEIVE -> DirectReceiveScreen(
                        state = state,
                        onIntent = onIntent,
                        loadDirectThumbnail = loadDirectThumbnail,
                        loadDirectPreview = loadDirectPreview,
                        modifier = screen,
                    )
                    ScreenRoute.INBOX -> InboxScreen(
                        state = state,
                        onIntent = onIntent,
                        loadDirectThumbnail = loadDirectThumbnail,
                        loadDirectPreview = loadDirectPreview,
                        modifier = screen,
                    )
                }
            }
            if (state.storagePickerOpen && state.canPickStorage) {
                StoragePickerSheet(
                    storages = state.storages,
                    selectedId = state.pickedStorage?.id,
                    onPick = { onIntent(ArielIntent.PickStorage(it)) },
                    onDismiss = { onIntent(ArielIntent.CloseStoragePicker) },
                    bottomInset = safeInsets.asPaddingValues().calculateBottomPadding(),
                )
            }
            ShareOverlays(
                shares = state.shares,
                onIntent = onIntent,
                bottomInset = safeInsets.asPaddingValues().calculateBottomPadding(),
            )
        }
    }
}

@Composable
private fun rememberVideoHost(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    loadManifest: suspend (String, String?) -> VideoManifestDto?,
    clientFactory: VideoHttpClientFactory?,
): VideoPlaybackHost {
    val currentOnIntent by rememberUpdatedState(onIntent)
    val currentLoadManifest by rememberUpdatedState(loadManifest)
    val signingDevice = state.deviceId.takeIf { state.deviceStatus == DeviceStatus.APPROVED }
    val client = remember(state.serverUrl, signingDevice, clientFactory) {
        signingDevice?.let { clientFactory?.create(state.serverUrl, it) }
    }
    val settings = state.settings
    val canOpenQualitySettings = !state.directTransfer.isSending &&
        state.route in setOf(ScreenRoute.DOWNLOAD, ScreenRoute.INBOX, ScreenRoute.DIRECT_RECEIVE) &&
        !(state.route == ScreenRoute.DOWNLOAD && state.isDeleteMode)
    return remember(
        state.serverUrl,
        client,
        settings.wifiStreamQuality,
        settings.cellularStreamQuality,
        canOpenQualitySettings,
    ) {
        VideoPlaybackHost(
            serverUrl = state.serverUrl,
            signedClient = client,
            loadManifest = { path, prefer -> currentLoadManifest(path, prefer) },
            defaultQuality = settings::streamQuality,
            openQualitySettings = if (canOpenQualitySettings) {
                { currentOnIntent(ArielIntent.Navigate(ScreenRoute.SETTINGS)) }
            } else {
                null
            },
        )
    }
}

@Composable
internal fun InnerTitle(text: String) {
    ArielText(
        text = text,
        size = 20f,
        weight = FontWeight.ExtraBold,
        lineHeight = 24f,
        letterSpacingEm = -0.02f,
        maxLines = 1,
        modifier = Modifier.testTag("screen_title"),
    )
}

/** Name of the storage right of a screen title, once there are several. Where it can be changed it opens the list. */
@Composable
internal fun RowScope.StorageBesideTitle(state: ArielUiState, onIntent: (ArielIntent) -> Unit) {
    if (!state.hasSeveralStorages) return
    val storage = state.pickedStorage ?: return
    StorageTitle(
        name = storage.name,
        isPickerOpen = state.storagePickerOpen,
        onClick = if (state.canPickStorage) {
            { onIntent(ArielIntent.OpenStoragePicker) }
        } else {
            null
        },
        modifier = Modifier.weight(1f, fill = false),
    )
}

/**
 * Shared frame of the screens behind the lobby: header, body, optional bottom bar, portrait dock.
 * [header] takes the place of the back button, the title and the action. The back button sends
 * [backIntent].
 */
@Composable
internal fun InnerScreen(
    title: String,
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier = Modifier,
    besideTitle: (@Composable RowScope.() -> Unit)? = null,
    headerAction: (@Composable () -> Unit)? = null,
    header: (@Composable RowScope.() -> Unit)? = null,
    bottomBar: (@Composable () -> Unit)? = null,
    backIntent: ArielIntent = ArielIntent.GoHome,
    backDescription: String = "홈으로",
    keepHeaderBottomGap: Boolean = false,
    body:@Composable (Modifier) -> Unit,
) {
    val insets = LocalSafeInsets.current
    val sides = Modifier.windowInsetsPadding(insets.only(WindowInsetsSides.Horizontal))
    val headerBottom = if (state.errorMessage != null || keepHeaderBottomGap) 10.dp else 4.dp
    Column(modifier = modifier) {
        Column(
            modifier = Modifier
                .weight(1f)
                .windowInsetsPadding(insets.only(WindowInsetsSides.Top))
                .then(sides),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = headerBottom),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (header != null) {
                    header()
                } else {
                    ArielFramelessIconButton(
                        contentDescription = backDescription,
                        onClick = { onIntent(backIntent) },
                        modifier = Modifier.testTag("back_home_button"),
                    ) {
                        ArielIconImage(ArielIcon.ARROW_LEFT, ArielColors.GoldDeep, 20.dp)
                    }
                    Row(
                        modifier = Modifier.weight(1f),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        InnerTitle(title)
                        besideTitle?.invoke(this)
                    }
                    headerAction?.invoke()
                }
            }
            state.errorMessage?.let {
                RoseNotice(
                    message = it,
                    modifier = Modifier
                        .padding(start = 16.dp, end = 16.dp, bottom = 2.dp)
                        .testTag("error_message"),
                )
            }
            body(
                Modifier
                    .weight(1f)
                    .fillMaxWidth(),
            )
            bottomBar?.invoke()
        }
        ArielPortraitDock(
            expression = state.dialogue.expr,
            text = state.dialogue.text,
            onTap = { onIntent(ArielIntent.TapCharacter) },
            bottomInset = insets.asPaddingValues().calculateBottomPadding(),
            horizontalInsets = insets.only(WindowInsetsSides.Horizontal),
        )
    }
}

/** Card that leads an unapproved device to the connection screen. */
@Composable
internal fun UnapprovedCard(
    onIntent: (ArielIntent) -> Unit,
    buttonTag: String,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .testTag("unapproved_card")
            .fillMaxWidth()
            .innerCard()
            .padding(18.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        ArielText(text = "기기 승인이 필요합니다", size = 15f, weight = FontWeight.Bold)
        ArielButton(
            text = "연결 화면으로 이동",
            onClick = { onIntent(ArielIntent.Navigate(ScreenRoute.CONNECTION)) },
            style = ArielButtonStyle.ROYAL,
            modifier = Modifier
                .fillMaxWidth()
                .testTag(buttonTag),
        )
    }
}
