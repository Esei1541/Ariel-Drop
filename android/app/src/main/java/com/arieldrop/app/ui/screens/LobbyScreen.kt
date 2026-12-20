package com.arieldrop.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.innerShadow
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow as TextShadow
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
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
import com.arieldrop.app.ui.components.SpeechBubble
import com.arieldrop.app.ui.components.SpeechBubbleVariant
import com.arieldrop.app.ui.components.StorageBar
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.ScreenRoute
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.RoseNotice
import com.arieldrop.app.ui.theme.cssLineBox
import com.arieldrop.app.ui.theme.cssShadow
import com.arieldrop.app.ui.theme.cssTextStyle
import kotlinx.coroutines.delay

private const val LOBBY_AUTO_DIALOGUE_INTERVAL_MS = 10_000L

/** From this width on, the direct button fits beside the bubble and takes no height from the character. */
private val WideLobbyWidth = 600.dp

@Composable
fun LobbyScreen(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier = Modifier,
) {
    val lifecycleOwner = LocalLifecycleOwner.current
    val currentOnIntent by rememberUpdatedState(onIntent)
    LaunchedEffect(state.dialogue, lifecycleOwner) {
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                delay(LOBBY_AUTO_DIALOGUE_INTERVAL_MS)
                currentOnIntent(ArielIntent.AutoRotateLobbyDialogue)
            }
        }
    }

    val insets = LocalSafeInsets.current
    val bottomInset = insets.asPaddingValues().calculateBottomPadding()
    Column(
        modifier = modifier.windowInsetsPadding(
            insets.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal),
        ),
    ) {
        ArielTitleBar(
            status = state.deviceStatus,
            onConnectionClick = { onIntent(ArielIntent.Navigate(ScreenRoute.CONNECTION)) },
        )
        StorageBar(
            storage = state.storage,
            isLoading = state.isLoadingData ||
                (state.deviceStatus == DeviceStatus.APPROVED && state.errorMessage == null),
            modifier = Modifier
                .padding(horizontal = 16.dp)
                .fillMaxWidth(),
        )
        Row(
            modifier = Modifier
                .padding(start = 16.dp, end = 16.dp, top = 16.dp)
                .testTag("lobby_menu_grid")
                .fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            LobbyMenuTile(
                title = "업로드",
                caption = "UPLOAD",
                royal = true,
                onClick = { onIntent(ArielIntent.Navigate(ScreenRoute.UPLOAD)) },
                modifier = Modifier
                    .weight(1f)
                    .testTag("upload_tile"),
            )
            // The badge is a sibling of the clipped tile so its overhang is not cut off.
            Box(modifier = Modifier.weight(1f)) {
                LobbyMenuTile(
                    title = "다운로드",
                    caption = "DOWNLOAD",
                    royal = false,
                    onClick = { onIntent(ArielIntent.Navigate(ScreenRoute.DOWNLOAD)) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("download_tile"),
                )
                FloatingCountBadge(
                    count = state.bundleTotal,
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = 6.dp, y = (-8).dp),
                )
            }
        }

        val noticeFollows = state.errorMessage != null
        Row(
            modifier = Modifier
                .layout { measurable, constraints ->
                    val placeable = measurable.measure(constraints)
                    val besideBubble = !noticeFollows && constraints.maxWidth >= WideLobbyWidth.roundToPx()
                    layout(placeable.width, if (besideBubble) 0 else placeable.height) {
                        placeable.place(0, 0)
                    }
                }
                .padding(start = 16.dp, end = 16.dp, top = 12.dp)
                .fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Spacer(Modifier.weight(1f))
            // Half of the row, so the button never gets wider than the download tile above it.
            Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
                LobbyRectButton(
                    title = "직접 전송",
                    caption = "DIRECT",
                    icon = ArielIcon.SEND,
                    onClick = { onIntent(ArielIntent.Navigate(ScreenRoute.DIRECT_TRANSFER)) },
                    modifier = Modifier.testTag("lobby_direct_button"),
                )
            }
        }

        state.errorMessage?.let {
            RoseNotice(
                message = it,
                modifier = Modifier
                    .padding(start = 16.dp, end = 16.dp, top = 10.dp)
                    .testTag("error_message"),
            )
        }

        BoxWithConstraints(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
        ) {
            // 444dp on the 412dp wide design canvas; short screens give way to the bubble first.
            // Larger fonts need the slot to grow with them, or lines that used to fit would scroll.
            val fontScale = LocalDensity.current.fontScale.coerceAtLeast(1f)
            val bubbleSlot = ((maxHeight * 0.28f).coerceIn(106.dp, 126.dp) * fontScale).coerceAtMost(200.dp)
            val standingHeight = minOf(maxWidth * (444f / 412f), maxHeight - bubbleSlot).coerceAtLeast(0.dp)
            val bubbleStart = standingHeight * (700f / 1024f) * 0.16f
            val bubbleGap = 10.dp

            // Her aspect ratio would turn a zero height into the full width, as on a phone held sideways.
            if (standingHeight > 0.dp) {
                ArielStandingCharacter(
                    expression = state.dialogue.expr,
                    onTap = { onIntent(ArielIntent.TapCharacter) },
                    modifier = Modifier
                        .align(Alignment.BottomStart)
                        .height(standingHeight),
                )
            }
            SpeechBubble(
                text = state.dialogue.text,
                variant = SpeechBubbleVariant.LOBBY,
                maxHeight = maxHeight - standingHeight - bubbleGap * 2,
                maxWidth = minOf(348.dp, maxWidth - bubbleStart - 15.dp),
                onClick = { onIntent(ArielIntent.TapCharacter) },
                modifier = Modifier
                    .align(Alignment.BottomStart)
                    .padding(start = bubbleStart, bottom = standingHeight + bubbleGap),
            )

            val besideDirectButton = !noticeFollows && maxWidth >= WideLobbyWidth
            LobbySideButton(
                label = "설정",
                icon = ArielIcon.SETTINGS,
                onClick = { onIntent(ArielIntent.Navigate(ScreenRoute.SETTINGS)) },
                showUpdateBadge = state.appUpdate.hasUpdate,
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(
                        // Keeps a short stage from pushing it up over the direct button.
                        top = if (besideDirectButton) 65.dp else 0.dp,
                        end = 14.dp,
                        bottom = maxOf(34.dp, bottomInset + 14.dp),
                    )
                    .testTag("lobby_settings_button"),
            )
        }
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
) {
    Column(
        modifier = modifier.clickable(
            interactionSource = remember { MutableInteractionSource() },
            indication = null,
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
