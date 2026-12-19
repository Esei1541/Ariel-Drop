package com.arieldrop.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.ui.components.ArielFolderIcon
import com.arieldrop.app.ui.state.AppUpdateUiState
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.frostedPanel
import java.util.Locale

@Composable
fun SettingsScreen(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier = Modifier,
) {
    val busy = state.isRegistering || state.isRenamingDevice || state.isRefreshing || state.isRotatingKey
    val settings = state.settings

    InnerScreen(title = "설정", state = state, onIntent = onIntent, modifier = modifier) { bodyModifier ->
        Column(
            modifier = bodyModifier
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // Card 1: Direct Transfer Auto-Receive & Folder Selection
            Column(
                modifier = Modifier
                    .testTag("settings_direct_card")
                    .fillMaxWidth()
                    .frostedPanel()
                    .padding(16.dp),
            ) {
                Text(
                    text = "DIRECT TRANSFER",
                    color = ArielColors.RoyalEnd,
                    fontSize = 10.5.sp,
                    fontWeight = FontWeight.ExtraBold,
                    letterSpacing = 1.4.sp,
                )
                Spacer(Modifier.height(10.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = "직접 전송 자동 수신",
                            color = ArielColors.TextPrimary,
                            fontSize = 15.5.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        Spacer(Modifier.height(3.dp))
                        Text(
                            text = "다른 기기에서 보낸 파일을 즉시 수신",
                            color = ArielColors.TextSecondary,
                            fontSize = 12.5.sp,
                            lineHeight = 17.sp,
                        )
                    }
                    Switch(
                        checked = settings.directReceiveEnabled,
                        onCheckedChange = { onIntent(ArielIntent.ToggleDirectReceive(it)) },
                        enabled = !settings.isSyncingDirectReceive,
                        colors = SwitchDefaults.colors(
                            checkedThumbColor = Color.White,
                            checkedTrackColor = ArielColors.RoyalMiddle,
                            uncheckedThumbColor = Color.White,
                            uncheckedTrackColor = Color(0xFFDFD6CB),
                            uncheckedBorderColor = Color.Transparent,
                        ),
                        modifier = Modifier.testTag("settings_auto_receive_switch"),
                    )
                }

                Spacer(Modifier.height(14.dp))
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(1.dp)
                        .background(ArielColors.CardBorder),
                )
                Spacer(Modifier.height(14.dp))

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(36.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(Color(0x24CEA24E)),
                        contentAlignment = Alignment.Center,
                    ) {
                        ArielFolderIcon(color = ArielColors.RoyalEnd)
                    }
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = "저장 폴더",
                            color = ArielColors.TextSecondary,
                            fontSize = 12.sp,
                        )
                        Spacer(Modifier.height(2.dp))
                        Text(
                            text = settings.saveFolderLabel ?: "미지정 (Download/ArielDrop)",
                            color = ArielColors.TextPrimary,
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.testTag("settings_folder_label"),
                        )
                    }
                    ArielButton(
                        text = if (settings.saveFolderTreeUri != null) "변경" else "선택",
                        onClick = { onIntent(ArielIntent.PickDirectReceiveFolder) },
                        singleLine = true,
                        modifier = Modifier.testTag("settings_folder_button"),
                    )
                }

                settings.errorMessage?.let { err ->
                    Spacer(Modifier.height(10.dp))
                    Text(
                        text = err,
                        color = ArielColors.RoseDeep,
                        fontSize = 12.sp,
                        lineHeight = 17.sp,
                        modifier = Modifier.testTag("settings_direct_error"),
                    )
                }
            }

            // Card 2: App Update (moved from ConnectionScreen)
            SettingsAppUpdateCard(
                update = state.appUpdate,
                canCheck = state.deviceStatus == DeviceStatus.APPROVED && !busy,
                onIntent = onIntent,
            )
        }
    }
}

@Composable
private fun SettingsAppUpdateCard(
    update: AppUpdateUiState,
    canCheck: Boolean,
    onIntent: (ArielIntent) -> Unit,
) {
    Column(
        modifier = Modifier
            .testTag("settings_update_card")
            .fillMaxWidth()
            .frostedPanel()
            .padding(16.dp),
    ) {
        Text(
            text = "APP UPDATE",
            color = ArielColors.RoyalEnd,
            fontSize = 10.5.sp,
            fontWeight = FontWeight.ExtraBold,
            letterSpacing = 1.4.sp,
        )
        Spacer(Modifier.height(8.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Column {
                Text(
                    text = "앱 업데이트",
                    color = ArielColors.TextPrimary,
                    fontSize = 15.5.sp,
                    fontWeight = FontWeight.Bold,
                )
                Spacer(Modifier.height(2.dp))
                Text(
                    text = "현재 v${update.currentVersionName} (${update.currentVersionCode})",
                    color = ArielColors.TextSecondary,
                    fontSize = 12.sp,
                    modifier = Modifier.testTag("settings_current_version"),
                )
            }
            val release = update.availableRelease
            if (release != null && update.hasUpdate) {
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(ArielColors.RoseSoft)
                        .border(1.dp, ArielColors.Rose.copy(alpha = 0.3f), RoundedCornerShape(999.dp))
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                ) {
                    Text(
                        text = "v${release.versionName} 새 버전",
                        color = ArielColors.RoseDeep,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
            }
        }

        val release = update.availableRelease
        if (release != null && update.hasUpdate) {
            Spacer(Modifier.height(10.dp))
            Text(
                text = "최신 버전 v${release.versionName} (${release.versionCode}, ${formatApkSize(release.size)})",
                color = ArielColors.TextPrimary,
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.testTag("settings_update_latest"),
            )
            if (!release.changelog.isNullOrBlank()) {
                Spacer(Modifier.height(6.dp))
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(ArielColors.PearlMiddle)
                        .border(1.dp, ArielColors.CardBorder, RoundedCornerShape(12.dp))
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                ) {
                    Text(
                        text = release.changelog,
                        color = ArielColors.TextSecondary,
                        fontSize = 12.5.sp,
                        lineHeight = 18.sp,
                        modifier = Modifier.testTag("settings_update_changelog"),
                    )
                }
            }
        }

        if (update.isDownloading) {
            Spacer(Modifier.height(10.dp))
            val progress = update.downloadProgress
            if (progress != null && progress.totalBytes > 0L) {
                val pct = ((progress.bytesTransferred * 100L) / progress.totalBytes).coerceIn(0L, 100L)
                LinearProgressIndicator(
                    progress = { (progress.bytesTransferred.toFloat() / progress.totalBytes.toFloat()).coerceIn(0f, 1f) },
                    modifier = Modifier.fillMaxWidth(),
                    color = ArielColors.RoyalEnd,
                    trackColor = ArielColors.CardBorder,
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    text = "다운로드 중 $pct% (${formatApkSize(progress.bytesTransferred)} / ${formatApkSize(progress.totalBytes)})",
                    color = ArielColors.TextSecondary,
                    fontSize = 12.sp,
                )
            } else {
                ArielIndeterminateBar(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(6.dp),
                )
            }
        }

        update.errorMessage?.let { message ->
            Spacer(Modifier.height(8.dp))
            Text(
                text = message,
                color = ArielColors.RoseDeep,
                fontSize = 12.sp,
                lineHeight = 17.sp,
                modifier = Modifier.testTag("settings_update_error"),
            )
        } ?: update.statusMessage?.let { message ->
            Spacer(Modifier.height(8.dp))
            Text(
                text = message,
                color = ArielColors.TextSecondary,
                fontSize = 12.sp,
                lineHeight = 17.sp,
                modifier = Modifier.testTag("settings_update_status"),
            )
        }

        Spacer(Modifier.height(12.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (update.isDownloading) {
                ArielButton(
                    text = "다운로드 취소",
                    onClick = { onIntent(ArielIntent.CancelAppUpdate) },
                    singleLine = true,
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("settings_update_cancel_button"),
                )
            } else {
                ArielButton(
                    text = if (update.isChecking) "확인 중" else "업데이트 확인",
                    onClick = { onIntent(ArielIntent.CheckForAppUpdate) },
                    enabled = canCheck && !update.isChecking,
                    singleLine = true,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("settings_update_check_button"),
                )
                if (release != null && update.hasUpdate) {
                    val ready = update.readyVersionCode == release.versionCode && update.readyApkPath != null
                    ArielButton(
                        text = if (ready) "설치하기" else "업데이트 설치",
                        onClick = { onIntent(ArielIntent.StartAppUpdate) },
                        style = ArielButtonStyle.ROYAL,
                        enabled = canCheck && !update.isChecking,
                        singleLine = true,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("settings_update_install_button"),
                    )
                }
            }
        }
    }
}

private fun formatApkSize(bytes: Long): String {
    if (bytes < 1024L) return "${bytes}B"
    val kb = bytes / 1024.0
    if (kb < 1024.0) return String.format(Locale.US, "%.1fKB", kb)
    val mb = kb / 1024.0
    return String.format(Locale.US, "%.1fMB", mb)
}
