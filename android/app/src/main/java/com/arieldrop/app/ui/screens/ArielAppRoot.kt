package com.arieldrop.app.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arieldrop.app.core.model.FileDto
import com.arieldrop.app.ui.components.ArielArrowBackIcon
import com.arieldrop.app.ui.components.ArielBackground
import com.arieldrop.app.ui.components.ArielFramelessIconButton
import com.arieldrop.app.ui.components.ArielPortraitDock
import com.arieldrop.app.ui.components.ArielTitleBar
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.ScreenRoute
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielTheme

@Composable
fun ArielAppRoot(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    loadThumbnail: suspend (String) -> ByteArray?,
    loadPreview: suspend (FileDto) -> ByteArray? = { null },
    loadDirectThumbnail: suspend (String, String) -> ByteArray? = { _, _ -> null },
    loadDirectPreview: suspend (String, FileDto) -> ByteArray? = { _, _ -> null },
) {
    ArielTheme {
        BackHandler(enabled = state.route != ScreenRoute.LOBBY && state.route != ScreenRoute.DIRECT_TRANSFER) {
            onIntent(ArielIntent.GoHome)
        }
        ArielBackground {
            if (state.route == ScreenRoute.DIRECT_TRANSFER) {
                DirectTransferScreen(
                    state = state,
                    onIntent = onIntent,
                    modifier = Modifier
                        .fillMaxSize()
                        .safeDrawingPadding(),
                )
            } else {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .safeDrawingPadding(),
                ) {
                    ArielTitleBar(
                        status = state.deviceStatus,
                        onHomeClick = {
                            if (state.route != ScreenRoute.LOBBY) {
                                onIntent(ArielIntent.GoHome)
                            }
                        },
                        onConnectionClick = {
                            if (state.route != ScreenRoute.CONNECTION) {
                                onIntent(ArielIntent.Navigate(ScreenRoute.CONNECTION))
                            }
                        },
                    )
                    val body = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                    when (state.route) {
                        ScreenRoute.LOBBY -> LobbyScreen(state, onIntent, body)
                        ScreenRoute.CONNECTION -> ConnectionScreen(state, onIntent, body)
                        ScreenRoute.SETTINGS -> SettingsScreen(state, onIntent, body)
                        ScreenRoute.UPLOAD -> UploadScreen(state, onIntent, body)
                        ScreenRoute.DOWNLOAD -> DownloadScreen(state, onIntent, loadThumbnail, body, loadPreview)
                        ScreenRoute.DIRECT_RECEIVE -> DirectReceiveScreen(
                            state = state,
                            onIntent = onIntent,
                            loadDirectThumbnail = loadDirectThumbnail,
                            loadDirectPreview = loadDirectPreview,
                            modifier = body,
                        )
                        ScreenRoute.DIRECT_TRANSFER -> Unit
                    }
                }
            }
        }
    }
}

/** Shared frame of the screens behind the lobby: header, body, and the fixed portrait dock. */
@Composable
internal fun InnerScreen(
    title: String,
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier = Modifier,
    titleBadge: (@Composable () -> Unit)? = null,
    headerAction: (@Composable () -> Unit)? = null,
    body: @Composable (Modifier) -> Unit,
) {
    Column(modifier = modifier) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 10.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ArielFramelessIconButton(
                contentDescription = "홈으로",
                onClick = { onIntent(ArielIntent.GoHome) },
                modifier = Modifier.testTag("back_home_button"),
            ) {
                ArielArrowBackIcon(color = ArielColors.RoyalEnd)
            }
            Spacer(Modifier.width(4.dp))
            Row(
                modifier = Modifier.weight(1f),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = title,
                    color = ArielColors.TextPrimary,
                    fontSize = 19.sp,
                    fontWeight = FontWeight.Bold,
                    style = TextStyle(platformStyle = PlatformTextStyle(includeFontPadding = false)),
                )
                if (titleBadge != null) {
                    Spacer(Modifier.width(8.dp))
                    titleBadge()
                }
            }
            headerAction?.invoke()
        }
        state.errorMessage?.let {
            MessageBanner(
                message = it,
                isError = true,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            )
        }
        body(
            Modifier
                .weight(1f)
                .fillMaxWidth(),
        )
        ArielPortraitDock(
            expression = state.dialogue.expr,
            text = state.dialogue.text,
            onTap = { onIntent(ArielIntent.TapCharacter) },
        )
    }
}

@Composable
internal fun MessageBanner(
    message: String,
    isError: Boolean,
    modifier: Modifier = Modifier,
) {
    val shape = RoundedCornerShape(12.dp)
    Box(
        modifier = modifier
            .testTag(if (isError) "error_message" else "notice_message")
            .fillMaxWidth()
            .clip(shape)
            .background(if (isError) ArielColors.RoseSoft else ArielColors.PearlMiddle)
            .border(1.dp, if (isError) ArielColors.Rose.copy(alpha = 0.4f) else ArielColors.CardBorder, shape)
            .padding(horizontal = 12.dp, vertical = 8.dp),
    ) {
        Text(
            text = message,
            color = if (isError) ArielColors.RoseDeep else ArielColors.TextPrimary,
            fontSize = 13.sp,
            lineHeight = 18.sp,
        )
    }
}
