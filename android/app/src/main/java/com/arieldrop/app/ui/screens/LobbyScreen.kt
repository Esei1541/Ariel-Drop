package com.arieldrop.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.innerShadow
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.Paint
import androidx.compose.ui.graphics.Shadow as TextShadow
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.ui.components.ArielIcon
import com.arieldrop.app.ui.components.ArielIconImage
import com.arieldrop.app.ui.components.ArielStandingCharacter
import com.arieldrop.app.ui.components.ArielTitleBar
import com.arieldrop.app.ui.components.FloatingCountBadge
import com.arieldrop.app.ui.components.LobbyMenuTile
import com.arieldrop.app.ui.components.LobbyRectButton
import com.arieldrop.app.ui.components.LobbyWideTile
import com.arieldrop.app.ui.components.SpeechBubble
import com.arieldrop.app.ui.components.SpeechBubbleVariant
import com.arieldrop.app.ui.components.StorageBar
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.ScreenRoute
import com.arieldrop.app.ui.state.lockedLobbyText
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.RoseNotice
import com.arieldrop.app.ui.theme.cssLineBox
import com.arieldrop.app.ui.theme.cssShadow
import com.arieldrop.app.ui.theme.cssTextStyle
import kotlinx.coroutines.delay

private const val LOBBY_AUTO_DIALOGUE_INTERVAL_MS = 10_000L

/** Windows lower than this, as in split screen, leave no room for Ariel under the tiles. */
private val PortraitMinHeight = 520.dp

/** Width from which the logo, the bubble and the storage bar of the landscape lobby fit next to each other. */
private val LandscapeMinWidth = 600.dp

private const val STANDING_ASPECT = 700f / 1024f

/** Design `.lobby-locked`: until the device is approved, only the connection button answers. */
private const val LOBBY_LOCKED_ALPHA = 0.42f
private const val LOBBY_LOCKED_SATURATION = 0.65f

private val ArielUiState.isLobbyLocked: Boolean
    get() = deviceStatus != DeviceStatus.APPROVED

/**
 * Fades and partially desaturates the whole element at once, like CSS opacity and grayscale(0.35).
 * The layer reaches past the bounds, since `Modifier.alpha` would cut the shadows off in a rectangle.
 */
private fun Modifier.dimmedWhen(locked: Boolean): Modifier = if (locked) {
    drawWithContent {
        val bleed = ShadowBleed.toPx()
        drawIntoCanvas { canvas ->
            canvas.saveLayer(
                Rect(-bleed, -bleed, size.width + bleed, size.height + bleed),
                Paint().apply {
                    alpha = LOBBY_LOCKED_ALPHA
                    colorFilter = ColorFilter.colorMatrix(ColorMatrix().apply { setToSaturation(LOBBY_LOCKED_SATURATION) })
                },
            )
            drawContent()
            canvas.restore()
        }
    }
} else {
    this
}

/** Room for the largest shadow of the lobby tiles. */
private val ShadowBleed = 40.dp

@Composable
fun LobbyScreen(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier = Modifier,
) {
    val lifecycleOwner = LocalLifecycleOwner.current
    val currentOnIntent by rememberUpdatedState(onIntent)
    val locked = state.isLobbyLocked
    LaunchedEffect(state.dialogue, locked, lifecycleOwner) {
        if (locked) return@LaunchedEffect
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                delay(LOBBY_AUTO_DIALOGUE_INTERVAL_MS)
                currentOnIntent(ArielIntent.AutoRotateLobbyDialogue)
            }
        }
    }

    BoxWithConstraints(
        modifier = modifier.windowInsetsPadding(
            LocalSafeInsets.current.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal),
        ),
    ) {
        when {
            maxWidth <= maxHeight && maxHeight >= PortraitMinHeight -> LobbyPortrait(state, onIntent)
            maxWidth >= LandscapeMinWidth -> LobbyLandscape(state, onIntent)
            else -> LobbyShortWindow(state, onIntent)
        }
    }
}

@Composable
private fun LobbyPortrait(state: ArielUiState, onIntent: (ArielIntent) -> Unit) {
    val bottomInset = LocalSafeInsets.current.asPaddingValues().calculateBottomPadding()
    Column(Modifier.fillMaxSize()) {
        ArielTitleBar(
            status = state.deviceStatus,
            onConnectionClick = { onIntent(ArielIntent.Navigate(ScreenRoute.CONNECTION)) },
        )
        LobbyStorageBar(
            state = state,
            onIntent = onIntent,
            modifier = Modifier
                .padding(horizontal = 16.dp)
                .fillMaxWidth(),
        )
        LobbyTiles(
            state = state,
            onIntent = onIntent,
            modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp),
        )
        Row(
            modifier = Modifier
                .padding(start = 16.dp, end = 16.dp, top = 12.dp)
                .fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Spacer(Modifier.weight(1f))
            // Half of the row, so the button never gets wider than the download tile above it.
            Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
                LobbyDirectButton(state, onIntent)
            }
        }
        LobbyErrorNotice(state.errorMessage)

        BoxWithConstraints(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
        ) {
            // 444dp on the 412dp wide design canvas; short screens give way to the bubble first.
            val bubbleSlot = (maxHeight * 0.28f).coerceIn(106.dp, 125.dp)
            val standingHeight = minOf(maxWidth * (444f / 412f), maxHeight - bubbleSlot).coerceAtLeast(96.dp)
            val bubbleStart = standingHeight * STANDING_ASPECT * 0.16f
            LobbyCharacter(
                state = state,
                onIntent = onIntent,
                standingHeight = standingHeight,
                bubbleStart = bubbleStart,
                bubbleMaxWidth = minOf(348.dp, maxWidth - bubbleStart - 15.dp),
                bubbleMaxHeight = maxHeight - standingHeight - 20.dp,
            )
            Column(
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(end = 14.dp, bottom = maxOf(34.dp, bottomInset + 14.dp)),
                verticalArrangement = Arrangement.spacedBy(14.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                LobbyInboxButton(state = state, onIntent = onIntent)
                LobbySettingsButton(state = state, onIntent = onIntent)
            }
        }
    }
}

/**
 * The desktop lobby of the design for a phone held sideways. Positions are its shares of the 1280x820 canvas; text
 * and touch targets stop shrinking where a phone could no longer use them.
 */
@Composable
private fun LobbyLandscape(state: ArielUiState, onIntent: (ArielIntent) -> Unit) {
    val bottomInset = LocalSafeInsets.current.asPaddingValues().calculateBottomPadding()
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val width = maxWidth
        val height = maxOf(maxHeight, 300.dp)
        val scale = height / 820.dp
        val side = width * 0.038f
        val columnWidth = width * 0.379f
        val storageWidth = maxOf(width * 0.258f, 200.dp)
        Box(
            modifier = Modifier
                .then(if (maxHeight < height) Modifier.verticalScroll(rememberScrollState()) else Modifier)
                .fillMaxWidth()
                .height(height),
        ) {
            // Ariel fills 68% of the height, as long as two lines of text fit between her and the logo.
            val standingBottom = height * 0.022f
            val bubbleTop = 40.dp
            val twoLineBubble = 69.dp
            val bubbleGap = 8.dp
            val standingHeight = minOf(
                height * 0.68f,
                height - standingBottom - bubbleGap - twoLineBubble - bubbleTop,
                columnWidth / STANDING_ASPECT,
            )
            val standingWidth = standingHeight * STANDING_ASPECT
            val standingStart = side + (columnWidth - standingWidth) / 2
            // The tail hangs 55dp into the bubble and points at her head.
            val bubbleStart = (standingStart + standingWidth * 0.4f - 55.dp).coerceAtLeast(side)
            val bubbleBottom = standingBottom + standingHeight + bubbleGap
            LobbyCharacter(
                state = state,
                onIntent = onIntent,
                standingHeight = standingHeight,
                standingStart = standingStart,
                standingBottom = standingBottom,
                bubbleStart = bubbleStart,
                bubbleBottom = bubbleBottom,
                bubbleMaxWidth = minOf(440.dp, width - side - storageWidth - 12.dp - bubbleStart),
                bubbleMaxHeight = height - bubbleBottom - bubbleTop,
                bubblePadding = 7.dp,
            )

            ArielTitleBar(
                status = state.deviceStatus,
                onConnectionClick = { onIntent(ArielIntent.Navigate(ScreenRoute.CONNECTION)) },
                modifier = Modifier
                    .offset(y = (-4).dp)
                    .padding(start = (side - 16.dp).coerceAtLeast(0.dp)),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            )
            LobbyStorageBar(
                state = state,
                onIntent = onIntent,
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(top = 4.dp, end = side)
                    .width(storageWidth),
            )

            // The bubble reaches over the upload tile, so on low screens the tiles start right under it.
            val tilesTop = maxOf(height * 0.316f, bubbleTop + twoLineBubble + 5.dp)
            val tileHeight = height * 0.618f - tilesTop
            val rowGap = maxOf(20.dp * scale, 8.dp)
            val directHeight = maxOf(height * 0.0976f, 44.dp)
            Column(
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(top = tilesTop, end = side)
                    .width(width * 0.503f)
                    .fillMaxHeight(),
                horizontalAlignment = Alignment.End,
            ) {
                LobbyTilePair(state, spacing = maxOf(20.dp * scale, 12.dp)) { download, modifier ->
                    LobbyWideTile(
                        title = if (download) "다운로드" else "업로드",
                        caption = if (download) "DOWNLOAD" else "UPLOAD",
                        royal = !download,
                        onClick = {
                            onIntent(ArielIntent.Navigate(if (download) ScreenRoute.DOWNLOAD else ScreenRoute.UPLOAD))
                        },
                        scale = scale,
                        modifier = modifier.height(tileHeight),
                        enabled = !state.isLobbyLocked,
                    )
                }
                Spacer(Modifier.height(rowGap))
                LobbyDirectButton(
                    state = state,
                    onIntent = onIntent,
                    modifier = Modifier.widthIn(min = width * 0.183f),
                    scale = maxOf(directHeight / 54.dp, 1f),
                    minHeight = directHeight,
                )
                // Low screens move the settings button down, so that it stays clear of the direct button.
                val spaceBelowButtons = height - tilesTop - tileHeight - rowGap - directHeight
                val settingsBottom = minOf(maxOf(34.dp, bottomInset + 14.dp), spaceBelowButtons - 69.dp)
                Row(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .padding(bottom = settingsBottom.coerceAtLeast(0.dp)),
                    horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End),
                ) {
                    LobbyErrorNotice(
                        message = state.errorMessage,
                        modifier = Modifier
                            .weight(1f)
                            .padding(top = 8.dp),
                    )
                    LobbyInboxButton(state, onIntent, Modifier.align(Alignment.Bottom))
                    LobbySettingsButton(state, onIntent, Modifier.align(Alignment.Bottom))
                }
            }
        }
    }
}

/** Split screen windows that are too low for the portrait lobby and too narrow for the landscape one. */
@Composable
private fun LobbyShortWindow(state: ArielUiState, onIntent: (ArielIntent) -> Unit) {
    val bottomInset = LocalSafeInsets.current.asPaddingValues().calculateBottomPadding()
    Column(Modifier.fillMaxSize()) {
        ArielTitleBar(
            status = state.deviceStatus,
            onConnectionClick = { onIntent(ArielIntent.Navigate(ScreenRoute.CONNECTION)) },
        )
        LobbyStorageBar(
            state = state,
            onIntent = onIntent,
            modifier = Modifier
                .padding(horizontal = 16.dp)
                .fillMaxWidth(),
        )
        LobbyErrorNotice(state.errorMessage)

        BoxWithConstraints(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .padding(horizontal = 16.dp),
        ) {
            val width = maxWidth
            val buttonsBottom = maxOf(16.dp, bottomInset + 8.dp)
            val height = maxOf(maxHeight, buttonsBottom + 300.dp)
            Box(
                modifier = Modifier
                    .then(if (maxHeight < height) Modifier.verticalScroll(rememberScrollState()) else Modifier)
                    .fillMaxWidth()
                    .height(height),
            ) {
                // The two tiles get enough width for their titles first.
                val characterWidth = (width - 224.dp).coerceIn(80.dp, 142.dp)
                val standingHeight = minOf(characterWidth / STANDING_ASPECT, height - 106.dp)
                // The bubble is wider than Ariel's column, so it stays above the tiles.
                val bubbleBottom = maxOf(standingHeight + 10.dp, buttonsBottom + 209.dp)
                LobbyCharacter(
                    state = state,
                    onIntent = onIntent,
                    standingHeight = standingHeight,
                    bubbleStart = characterWidth * 0.16f,
                    bubbleBottom = bubbleBottom,
                    bubbleMaxWidth = minOf(348.dp, width - characterWidth * 0.16f),
                    bubbleMaxHeight = height - bubbleBottom - 8.dp,
                )
                Column(
                    modifier = Modifier
                        .align(Alignment.BottomEnd)
                        .padding(bottom = buttonsBottom)
                        .width(width - characterWidth - 8.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    horizontalAlignment = Alignment.End,
                ) {
                    LobbyTiles(state, onIntent, spacing = 8.dp)
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        LobbyDirectButton(
                            state = state,
                            onIntent = onIntent,
                            modifier = Modifier.weight(1f),
                            scale = 0.85f,
                        )
                        LobbyInboxButton(state, onIntent)
                        LobbySettingsButton(state, onIntent)
                    }
                }
            }
        }
    }
}

/** Ariel standing at the bottom with her bubble above her. */
@Composable
private fun BoxScope.LobbyCharacter(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    standingHeight: Dp,
    bubbleStart: Dp,
    bubbleMaxWidth: Dp,
    bubbleMaxHeight: Dp,
    standingStart: Dp = 0.dp,
    standingBottom: Dp = 0.dp,
    bubbleBottom: Dp = standingHeight + 10.dp,
    bubblePadding: Dp = 14.dp,
) {
    val locked = state.isLobbyLocked
    ArielStandingCharacter(
        expression = state.dialogue.expr,
        onTap = { onIntent(ArielIntent.TapCharacter) },
        enabled = !locked,
        modifier = Modifier
            .align(Alignment.BottomStart)
            .padding(start = standingStart, bottom = standingBottom)
            .height(standingHeight),
    )
    SpeechBubble(
        text = lockedLobbyText(state.deviceStatus) ?: state.dialogue.text,
        variant = SpeechBubbleVariant.LOBBY,
        enabled = !locked,
        maxHeight = bubbleMaxHeight,
        maxWidth = bubbleMaxWidth,
        verticalPadding = bubblePadding,
        onClick = { onIntent(ArielIntent.TapCharacter) },
        modifier = Modifier
            .align(Alignment.BottomStart)
            .padding(start = bubbleStart, bottom = bubbleBottom),
    )
}

@Composable
private fun LobbyStorageBar(state: ArielUiState, onIntent: (ArielIntent) -> Unit, modifier: Modifier = Modifier) {
    StorageBar(
        storage = state.storage,
        isLoading = state.isLoadingData ||
            (state.deviceStatus == DeviceStatus.APPROVED && state.errorMessage == null),
        name = state.storage?.name?.takeIf { state.hasSeveralStorages },
        isPickerOpen = state.storagePickerOpen,
        onClick = if (state.canPickStorage && !state.isLobbyLocked) {
            { onIntent(ArielIntent.OpenStoragePicker) }
        } else {
            null
        },
        modifier = modifier.dimmedWhen(state.isLobbyLocked),
    )
}

@Composable
private fun LobbyTiles(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier = Modifier,
    spacing: Dp = 12.dp,
) {
    LobbyTilePair(state, spacing, modifier) { download, tileModifier ->
        LobbyMenuTile(
            title = if (download) "다운로드" else "업로드",
            caption = if (download) "DOWNLOAD" else "UPLOAD",
            royal = !download,
            onClick = {
                onIntent(ArielIntent.Navigate(if (download) ScreenRoute.DOWNLOAD else ScreenRoute.UPLOAD))
            },
            modifier = tileModifier,
            enabled = !state.isLobbyLocked,
        )
    }
}

/** Upload and download tiles of equal width, with the number of unseen bundles on the download tile. */
@Composable
private fun LobbyTilePair(
    state: ArielUiState,
    spacing: Dp,
    modifier: Modifier = Modifier,
    tile: @Composable (download: Boolean, modifier: Modifier) -> Unit,
) {
    val locked = state.isLobbyLocked
    val unseenCount = if (locked) 0 else state.unseenBundleCount
    Row(
        modifier = modifier
            .testTag("lobby_menu_grid")
            .fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(spacing),
    ) {
        Box(modifier = Modifier.weight(1f)) {
            tile(false, Modifier.fillMaxWidth().testTag("upload_tile").dimmedWhen(locked))
        }
        // The badge is a sibling of the clipped tile so its overhang is not cut off.
        Box(modifier = Modifier.weight(1f)) {
            tile(true, Modifier.fillMaxWidth().testTag("download_tile").dimmedWhen(locked))
            if (unseenCount > 0) {
                FloatingCountBadge(
                    count = unseenCount,
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = 6.dp, y = (-8).dp)
                        .semantics { contentDescription = "미확인 다운로드 ${unseenCount}건" },
                )
            }
        }
    }
}

@Composable
private fun LobbyDirectButton(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier = Modifier,
    scale: Float = 1f,
    minHeight: Dp = 54.dp,
) {
    LobbyRectButton(
        title = "직접 전송",
        caption = "DIRECT",
        icon = ArielIcon.SEND,
        onClick = { onIntent(ArielIntent.Navigate(ScreenRoute.DIRECT_TRANSFER)) },
        modifier = modifier.testTag("lobby_direct_button").dimmedWhen(state.isLobbyLocked),
        scale = scale,
        minHeight = minHeight,
        enabled = !state.isLobbyLocked,
    )
}

@Composable
private fun LobbyInboxButton(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier = Modifier,
) {
    LobbySideButton(
        label = "전송 목록",
        icon = ArielIcon.ARROW_LEFT_RIGHT,
        onClick = { onIntent(ArielIntent.Navigate(ScreenRoute.INBOX)) },
        countBadge = if (state.isLobbyLocked) 0 else state.pendingTransferCount,
        countBadgeTag = "lobby_inbox_badge",
        enabled = !state.isLobbyLocked,
        modifier = modifier.testTag("lobby_inbox_button").dimmedWhen(state.isLobbyLocked),
    )
}

@Composable
private fun LobbySettingsButton(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier = Modifier,
) {
    LobbySideButton(
        label = "설정",
        icon = ArielIcon.SETTINGS,
        onClick = { onIntent(ArielIntent.Navigate(ScreenRoute.SETTINGS)) },
        showUpdateBadge = state.appUpdate.hasUpdate && !state.isLobbyLocked,
        enabled = !state.isLobbyLocked,
        modifier = modifier.testTag("lobby_settings_button").dimmedWhen(state.isLobbyLocked),
    )
}

@Composable
private fun LobbyErrorNotice(
    message: String?,
    modifier: Modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 10.dp),
) {
    message?.let {
        RoseNotice(message = it, modifier = modifier.testTag("error_message"))
    }
}

private val SideActionBrush = Brush.verticalGradient(
    listOf(Color(46, 35, 43).copy(alpha = 0.56f), Color(28, 20, 26).copy(alpha = 0.68f)),
)

@Composable
private fun LobbySideButton(
    label: String,
    icon: ArielIcon,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    showUpdateBadge: Boolean = false,
    countBadge: Int = 0,
    countBadgeTag: String? = null,
    enabled: Boolean = true,
) {
    Column(
        modifier = modifier.clickable(
            interactionSource = remember { MutableInteractionSource() },
            indication = null,
            enabled = enabled,
            role = Role.Button,
            onClick = onClick,
        ),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        // The badge sits outside the bordered circle so that the border is not drawn across it.
        Box(Modifier.size(44.dp)) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .cssShadow(CircleShape, 6.dp, 16.dp, ArielColors.Ink.copy(alpha = 0.18f))
                    .background(SideActionBrush, CircleShape)
                    .border(1.dp, Color(255, 243, 214).copy(alpha = 0.48f), CircleShape)
                    .padding(1.dp)
                    .innerShadow(
                        CircleShape,
                        Shadow(
                            radius = 0.dp,
                            color = Color.White.copy(alpha = 0.24f),
                            offset = DpOffset(0.dp, 1.dp),
                        ),
                    ),
                contentAlignment = Alignment.Center,
            ) {
                // A 19dp drawing on a 20dp canvas: an odd size would sit half a pixel off the circle's center.
                ArielIconImage(icon, Color(0xFFFFFAF0), 20.dp, Modifier.scale(0.95f))
            }
            if (showUpdateBadge) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = (-2).dp, y = 2.dp)
                        .size(10.dp)
                        .testTag("settings_update_badge")
                        .semantics { contentDescription = "새 업데이트 있음" }
                        .cssShadow(CircleShape, 2.dp, 6.dp, ArielColors.Rose.copy(alpha = 0.5f))
                        .background(ArielColors.Rose, CircleShape)
                        .border(1.33f.dp, ArielColors.OnRoyal, CircleShape),
                )
            }
            if (countBadge > 0) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = 6.dp, y = (-5).dp)
                        .height(18.dp)
                        .widthIn(min = 18.dp)
                        .then(if (countBadgeTag != null) Modifier.testTag(countBadgeTag) else Modifier)
                        .semantics(mergeDescendants = true) {
                            contentDescription = "아직 안 받은 전송 ${countBadge}건"
                        }
                        .cssShadow(CircleShape, 2.dp, 6.dp, ArielColors.Ink.copy(alpha = 0.24f))
                        .background(ArielColors.Rose, CircleShape)
                        .padding(horizontal = 5.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    ArielText(
                        text = countBadge.toString(),
                        size = 10.5f,
                        weight = FontWeight.Bold,
                        color = ArielColors.OnRoyal,
                        lineHeight = 10.5f,
                        tabular = true,
                        maxLines = 1,
                    )
                }
            }
        }
        val density = LocalDensity.current
        Text(
            text = label,
            modifier = Modifier.cssLineBox(10.5f, 11.55f),
            maxLines = 1,
            softWrap = false,
            style = cssTextStyle(
                size = 10.5f,
                weight = FontWeight.Bold,
                color = Color(0xFF3A2D36),
                lineHeight = 11.55f,
                letterSpacingEm = -0.01f,
            ).copy(
                shadow = with(density) {
                    TextShadow(
                        color = Color(0xFFFFFEFA).copy(alpha = 0.96f),
                        offset = Offset(0f, 1.dp.toPx()),
                        blurRadius = 4.dp.toPx(),
                    )
                },
            ),
        )
    }
}
