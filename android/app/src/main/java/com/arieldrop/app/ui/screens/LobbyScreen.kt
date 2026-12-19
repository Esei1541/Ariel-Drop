package com.arieldrop.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.ui.components.ArielStandingCharacter
import com.arieldrop.app.ui.components.FloatingCountBadge
import com.arieldrop.app.ui.components.SpeechBubble
import com.arieldrop.app.ui.components.SpeechBubbleVariant
import com.arieldrop.app.ui.components.StorageBar
import com.arieldrop.app.ui.state.AppUpdateUiState
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.ScreenRoute
import com.arieldrop.app.ui.theme.ArielBrushes
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors

private const val LOBBY_AUTO_DIALOGUE_INTERVAL_MS = 10_000L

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

    Column(modifier = modifier.fillMaxSize()) {
        StorageBar(
            storage = state.storage,
            isLoading = state.isLoadingData ||
                (state.deviceStatus == DeviceStatus.APPROVED && state.errorMessage == null),
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp),
        )

        Spacer(Modifier.height(16.dp))

        Row(
            modifier = Modifier
                .testTag("lobby_menu_grid")
                .fillMaxWidth()
                .padding(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            MenuTile(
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
                MenuTile(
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

        state.errorMessage?.let {
            MessageBanner(
                message = it,
                isError = true,
                modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 10.dp),
            )
        }

        if (state.appUpdate.showLobbyBanner) {
            LobbyUpdateBanner(
                update = state.appUpdate,
                onIntent = onIntent,
                modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 10.dp),
            )
        }

        BoxWithConstraints(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
        ) {
            val bubbleTopPadding = 14.dp
            val bubbleSlot = (maxHeight * 0.24f).coerceIn(108.dp, 156.dp)
            val bubbleMaxHeight = (bubbleSlot - bubbleTopPadding - 8.dp).coerceAtLeast(84.dp)
            val standingHeight = minOf(
                maxHeight - bubbleSlot,
                maxWidth * 0.78f * (1024f / 700f),
            ).coerceAtLeast(0.dp)
            ArielStandingCharacter(
                expression = state.dialogue.expr,
                onTap = { onIntent(ArielIntent.TapCharacter) },
                modifier = Modifier
                    .align(Alignment.BottomStart)
                    .height(standingHeight),
            )
            SpeechBubble(
                text = state.dialogue.text,
                variant = SpeechBubbleVariant.LOBBY,
                maxBubbleHeight = bubbleMaxHeight,
                onClick = { onIntent(ArielIntent.TapCharacter) },
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .padding(start = 20.dp, end = 20.dp, top = bubbleTopPadding),
            )
        }
    }
}

@Composable
private fun LobbyUpdateBanner(
    update: AppUpdateUiState,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier = Modifier,
) {
    val release = update.availableRelease ?: return
    val shape = RoundedCornerShape(16.dp)
    Column(
        modifier = modifier
            .testTag("lobby_update_banner")
            .fillMaxWidth()
            .clip(shape)
            .background(ArielColors.PearlMiddle)
            .border(1.dp, ArielColors.RoyalBorder, shape)
            .padding(horizontal = 12.dp, vertical = 10.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "새 버전 v${release.versionName}",
                    color = ArielColors.TextPrimary,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                )
                val subtitle = when {
                    update.isDownloading -> {
                        val p = update.downloadProgress
                        if (p != null && p.totalBytes > 0L) {
                            val pct = ((p.bytesTransferred * 100L) / p.totalBytes).coerceIn(0L, 100L)
                            "다운로드 중 $pct%"
                        } else {
                            "업데이트 APK를 내려받는 중입니다"
                        }
                    }
                    update.errorMessage != null -> update.errorMessage
                    !release.changelog.isNullOrBlank() -> release.changelog
                    else -> "지금 바로 앱을 업데이트할 수 있습니다"
                }
                Text(
                    text = subtitle,
                    color = if (update.errorMessage != null && !update.isDownloading) {
                        ArielColors.RoseDeep
                    } else {
                        ArielColors.TextSecondary
                    },
                    fontSize = 12.sp,
                    lineHeight = 16.sp,
                    maxLines = 2,
                )
            }
            if (update.isDownloading) {
                ArielButton(
                    text = "취소",
                    onClick = { onIntent(ArielIntent.CancelAppUpdate) },
                    modifier = Modifier.testTag("lobby_update_cancel_button"),
                )
            } else {
                ArielButton(
                    text = if (update.readyVersionCode == release.versionCode && update.readyApkPath != null) {
                        "설치"
                    } else {
                        "업데이트"
                    },
                    onClick = { onIntent(ArielIntent.StartAppUpdate) },
                    style = ArielButtonStyle.ROYAL,
                    enabled = !update.isChecking,
                    modifier = Modifier.testTag("lobby_update_action_button"),
                )
                ArielButton(
                    text = "닫기",
                    onClick = { onIntent(ArielIntent.DismissUpdateBanner) },
                    modifier = Modifier.testTag("lobby_update_dismiss_button"),
                )
            }
        }
        if (update.isDownloading) {
            Spacer(Modifier.height(8.dp))
            val progress = update.downloadProgress
            if (progress != null && progress.totalBytes > 0L) {
                LinearProgressIndicator(
                    progress = { (progress.bytesTransferred.toFloat() / progress.totalBytes.toFloat()).coerceIn(0f, 1f) },
                    modifier = Modifier.fillMaxWidth(),
                    color = ArielColors.RoyalEnd,
                    trackColor = ArielColors.CardBorder,
                )
            } else {
                ArielIndeterminateBar(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(6.dp),
                )
            }
        }
    }
}

@Composable
private fun MenuTile(
    title: String,
    caption: String,
    royal: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val shape = RoundedCornerShape(22.dp)
    val content = if (royal) ArielColors.RoyalText else ArielColors.PearlText
    val ornament = if (royal) ArielColors.RoyalBorder else ArielColors.PearlBorder
    Column(
        modifier = modifier
            .height(116.dp)
            .shadow(
                elevation = 4.dp,
                shape = shape,
                clip = false,
                ambientColor = Color(0x33A77B2A),
                spotColor = Color(0x33A77B2A),
            )
            .clip(shape)
            .background(if (royal) ArielBrushes.Royal else ArielBrushes.Pearl)
            .border(1.dp, ornament, shape)
            .drawBehind {
                drawFiligree(ornament)
                drawTransferIcon(
                    color = if (royal) ArielColors.RoyalText else ArielColors.RoyalEnd,
                    upward = royal,
                )
            }
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.Bottom,
    ) {
        Text(
            text = caption,
            color = content.copy(alpha = 0.78f),
            fontSize = 10.sp,
            lineHeight = 14.sp,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = 1.8.sp,
            maxLines = 1,
        )
        Text(
            text = title,
            color = content,
            fontSize = 19.sp,
            lineHeight = 24.sp,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
        )
    }
}

internal fun DrawScope.drawFiligree(color: Color) {
    val inset = 7.dp.toPx()
    val arm = 17.dp.toPx()
    val stroke = 1.dp.toPx()
    val radius = 16.dp.toPx()
    val inner = Stroke(width = stroke, cap = StrokeCap.Round)

    val topLeft = Path().apply {
        moveTo(inset, inset + radius + arm)
        lineTo(inset, inset + radius)
        quadraticTo(inset, inset, inset + radius, inset)
        lineTo(inset + radius + arm, inset)
    }
    val bottomRight = Path().apply {
        moveTo(size.width - inset, size.height - inset - radius - arm)
        lineTo(size.width - inset, size.height - inset - radius)
        quadraticTo(size.width - inset, size.height - inset, size.width - inset - radius, size.height - inset)
        lineTo(size.width - inset - radius - arm, size.height - inset)
    }
    drawPath(topLeft, color, style = inner)
    drawPath(bottomRight, color, style = inner)
    drawCircle(
        brush = Brush.radialGradient(
            listOf(color.copy(alpha = 0.22f), color.copy(alpha = 0f)),
            center = Offset(size.width * 0.84f, size.height * 0.16f),
            radius = size.width * 0.55f,
        ),
        radius = size.width * 0.55f,
        center = Offset(size.width * 0.84f, size.height * 0.16f),
    )
}

private fun DrawScope.drawTransferIcon(color: Color, upward: Boolean) {
    val box = 34.dp.toPx()
    val origin = Offset(16.dp.toPx(), 16.dp.toPx())
    val stroke = Stroke(width = 2.2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
    fun x(fraction: Float) = origin.x + box * fraction
    fun y(fraction: Float) = origin.y + box * fraction

    drawOval(
        color = color.copy(alpha = 0.65f),
        topLeft = Offset(x(0.24f), y(-0.06f)),
        size = Size(box * 0.52f, box * 0.18f),
        style = Stroke(width = 1.4.dp.toPx()),
    )
    val arrow = Path().apply {
        if (upward) {
            moveTo(x(0.5f), y(0.76f))
            lineTo(x(0.5f), y(0.20f))
            moveTo(x(0.27f), y(0.43f))
            lineTo(x(0.5f), y(0.20f))
            lineTo(x(0.73f), y(0.43f))
        } else {
            moveTo(x(0.5f), y(0.20f))
            lineTo(x(0.5f), y(0.76f))
            moveTo(x(0.27f), y(0.53f))
            lineTo(x(0.5f), y(0.76f))
            lineTo(x(0.73f), y(0.53f))
        }
        moveTo(x(0.10f), y(0.78f))
        lineTo(x(0.10f), y(0.96f))
        lineTo(x(0.90f), y(0.96f))
        lineTo(x(0.90f), y(0.78f))
    }
    drawPath(arrow, color, style = stroke)
}
