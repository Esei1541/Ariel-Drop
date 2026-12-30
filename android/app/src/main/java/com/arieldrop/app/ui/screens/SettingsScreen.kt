package com.arieldrop.app.ui.screens

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.TransferProgress
import com.arieldrop.app.core.video.StreamQualityPreference
import com.arieldrop.app.core.video.VideoNetworkType
import com.arieldrop.app.ui.components.ArielIcon
import com.arieldrop.app.ui.components.ArielIconImage
import com.arieldrop.app.ui.components.TransferProgressView
import com.arieldrop.app.ui.components.verticalEdgeFade
import com.arieldrop.app.ui.state.AppUpdateUiState
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.SettingsTab
import com.arieldrop.app.ui.state.SettingsUiState
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.ArielToggle
import com.arieldrop.app.ui.theme.FilterTab
import com.arieldrop.app.ui.theme.PillShape
import com.arieldrop.app.ui.theme.RoseNotice
import com.arieldrop.app.ui.theme.SectionKicker
import com.arieldrop.app.ui.theme.innerCard

/** Folder path as the design writes it: `Download / ArielDrop`. */
internal fun folderPathLabel(path: String): String =
    path.split('/').map { it.trim() }.filter { it.isNotEmpty() }.joinToString(" / ")

@Composable
fun SettingsScreen(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier = Modifier,
) {
    val busy = state.isRegistering || state.isRenamingDevice || state.isRefreshing
    val tab = state.settings.selectedTab
    val tabs = SettingsTab.entries
    val pagerState = rememberPagerState(initialPage = tabs.indexOf(tab).coerceAtLeast(0)) { tabs.size }
    val currentTab by rememberUpdatedState(tab)
    val focusManager = LocalFocusManager.current
    LaunchedEffect(tab) {
        // The pager keeps a page with a focused field, so the keyboard would stay up over the other tab.
        if (tab != SettingsTab.SERVER) focusManager.clearFocus()
        val target = tabs.indexOf(tab).coerceAtLeast(0)
        // A tap that turns back half way leaves currentPage on the target while the pager is between pages.
        if (pagerState.currentPage != target || pagerState.currentPageOffsetFraction != 0f) {
            pagerState.animateScrollToPage(target)
        }
    }
    LaunchedEffect(pagerState.settledPage, pagerState.isScrollInProgress) {
        // A tap during an animation stops the pager between two pages for a moment. Nobody chose that page.
        if (pagerState.isScrollInProgress || pagerState.currentPageOffsetFraction != 0f) return@LaunchedEffect
        val settledTab = tabs.getOrNull(pagerState.settledPage) ?: return@LaunchedEffect
        if (settledTab != currentTab) onIntent(ArielIntent.SetSettingsTab(settledTab))
    }
    InnerScreen(title = "설정", state = state, onIntent = onIntent, modifier = modifier) { bodyModifier ->
        Column(bodyModifier) {
            SettingsTabs(tab, onIntent)
            // The pages bring their own side margins, so that a swipe is not cut off before the screen ends.
            HorizontalPager(
                state = pagerState,
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .testTag("settings_pager"),
            ) { page ->
                // Each tab starts at its top once the pager disposes and re-enters it.
                val scrollState = remember { ScrollState(0) }
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .verticalEdgeFade(scrollState)
                        .verticalScroll(scrollState)
                        .padding(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 14.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    when (tabs[page]) {
                        SettingsTab.GENERAL -> {
                            DirectReceiveCard(state.settings, onIntent)
                            VideoStreamingCard(state.settings, onIntent)
                            AppUpdateCard(
                                update = state.appUpdate,
                                canCheck = state.deviceStatus == DeviceStatus.APPROVED && !busy,
                                onIntent = onIntent,
                            )
                        }
                        SettingsTab.SERVER -> if (state.deviceStatus == DeviceStatus.APPROVED) {
                            StorageSettingsCard(state, onIntent)
                            ShareAddressCard(state.shareAddress, onIntent)
                            SnsMediaSettingsCard(state.snsSettings, onIntent)
                        }
                    }
                }
            }
        }
    }
    StorageAlertDialog(state, onIntent)
}

/** Design `.settings-tabs`: two equal tabs that stay above the scrolling cards. */
@Composable
private fun SettingsTabs(selected: SettingsTab, onIntent: (ArielIntent) -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .selectableGroup()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        SettingsTab.entries.forEach { tab ->
            FilterTab(
                text = tab.label,
                active = tab == selected,
                onClick = { onIntent(ArielIntent.SetSettingsTab(tab)) },
                role = Role.Tab,
                height = 38.dp,
                fontSize = 13.5f,
                modifier = Modifier
                    .weight(1f)
                    .testTag("settings_tab_${tab.name.lowercase()}"),
            )
        }
    }
}

@Composable
private fun DirectReceiveCard(settings: SettingsUiState, onIntent: (ArielIntent) -> Unit) {
    Column(
        modifier = Modifier
            .testTag("settings_direct_card")
            .fillMaxWidth()
            .innerCard()
            .padding(16.dp),
    ) {
        SectionKicker("DIRECT TRANSFER", Modifier.padding(bottom = 10.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                ArielText("직접 전송 자동 수신", size = 15.5f, weight = FontWeight.Bold)
                ArielText("다른 기기에서 보낸 파일을 즉시 수신", size = 12.5f, color = ArielColors.InkSub)
            }
            ArielToggle(
                checked = settings.directReceiveEnabled,
                onCheckedChange = { onIntent(ArielIntent.ToggleDirectReceive(it)) },
                enabled = !settings.isSyncingDirectReceive,
                modifier = Modifier.testTag("settings_auto_receive_switch"),
            )
        }
        CardDivider()
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .size(36.dp)
                    .background(ArielColors.GoldTint, RoundedCornerShape(10.dp)),
                contentAlignment = Alignment.Center,
            ) {
                ArielIconImage(ArielIcon.FOLDER, ArielColors.GoldDeep, 18.dp)
            }
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                ArielText("저장 폴더", size = 12f, color = ArielColors.InkSub)
                ArielText(
                    text = folderPathLabel(settings.saveFolderLabel ?: "Download/ArielDrop"),
                    size = 13.5f,
                    weight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.testTag("settings_folder_label"),
                )
            }
            ArielButton(
                text = "변경",
                onClick = { onIntent(ArielIntent.PickDirectReceiveFolder) },
                height = 34.dp,
                fontSize = 12.5f,
                horizontalPadding = 15.dp,
                modifier = Modifier.testTag("settings_folder_button"),
            )
        }
        settings.errorMessage?.let {
            RoseNotice(
                message = it,
                modifier = Modifier
                    .padding(top = 12.dp)
                    .testTag("settings_direct_error"),
            )
        }
    }
}

@Composable
internal fun CardDivider() {
    Box(
        Modifier
            .padding(vertical = 14.dp)
            .fillMaxWidth()
            .height(1.dp)
            .background(ArielColors.GoldLine.copy(alpha = 0.22f)),
    )
}

@Composable
private fun VideoStreamingCard(settings: SettingsUiState, onIntent: (ArielIntent) -> Unit) {
    Column(
        modifier = Modifier
            .testTag("settings_video_card")
            .fillMaxWidth()
            .innerCard()
            .padding(16.dp),
    ) {
        SectionKicker("VIDEO STREAMING", Modifier.padding(bottom = 10.dp))
        VideoNetworkType.entries.forEachIndexed { index, network ->
            if (index > 0) CardDivider()
            val label = "${network.label} 기본 화질"
            ArielText(label, size = 15.5f, weight = FontWeight.Bold, modifier = Modifier.padding(bottom = 9.dp))
            QualityTabs(
                label = label,
                tagPrefix = "settings_quality_${network.name.lowercase()}",
                selected = settings.streamQuality(network),
                onSelect = { onIntent(ArielIntent.SetStreamQuality(network, it)) },
            )
        }
    }
}

/** Design `.quality-tabs`: five equal chips that stay on one line. */
@Composable
private fun QualityTabs(
    label: String,
    tagPrefix: String,
    selected: StreamQualityPreference,
    onSelect: (StreamQualityPreference) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .semantics { contentDescription = label }
            .selectableGroup()
            .testTag(tagPrefix),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        StreamQualityPreference.entries.forEach { quality ->
            FilterTab(
                text = quality.label,
                active = quality == selected,
                onClick = { onSelect(quality) },
                height = 34.dp,
                modifier = Modifier
                    .weight(1f)
                    .testTag("${tagPrefix}_${quality.id}"),
            )
        }
    }
}

@Composable
private fun AppUpdateCard(
    update: AppUpdateUiState,
    canCheck: Boolean,
    onIntent: (ArielIntent) -> Unit,
) {
    val release = update.availableRelease?.takeIf { update.hasUpdate }
    Column(
        modifier = Modifier
            .testTag("settings_update_card")
            .fillMaxWidth()
            .innerCard()
            .padding(16.dp),
    ) {
        SectionKicker("APP UPDATE", Modifier.padding(bottom = 10.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                ArielText("앱 업데이트", size = 15.5f, weight = FontWeight.Bold)
                ArielText(
                    text = "현재 버전 v${update.currentVersionName}",
                    size = 12.5f,
                    color = ArielColors.InkSub,
                    modifier = Modifier.testTag("settings_current_version"),
                )
            }
            if (release != null) {
                ArielText(
                    text = "v${release.versionName} 새 버전",
                    size = 11.5f,
                    weight = FontWeight.Bold,
                    color = ArielColors.Rose,
                    maxLines = 1,
                    modifier = Modifier
                        .background(ArielColors.Rose.copy(alpha = 0.1f), PillShape)
                        .padding(horizontal = 10.dp, vertical = 4.dp)
                        .testTag("settings_update_badge_text"),
                )
            }
        }
        release?.changelog?.takeIf { it.isNotBlank() }?.let { changelog ->
            ArielText(
                text = changelog,
                size = 12.5f,
                color = ArielColors.InkNote,
                lineHeight = 18.75f,
                modifier = Modifier
                    .padding(top = 12.dp)
                    .fillMaxWidth()
                    .background(ArielColors.NoteSurface, RoundedCornerShape(12.dp))
                    .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.28f), RoundedCornerShape(12.dp))
                    .padding(horizontal = 14.dp, vertical = 12.dp)
                    .testTag("settings_update_changelog"),
            )
        }
        update.errorMessage?.let {
            RoseNotice(
                message = it,
                modifier = Modifier
                    .padding(top = 12.dp)
                    .testTag("settings_update_error"),
            )
        }
        if (update.isDownloading) {
            TransferProgressView(
                progress = update.downloadProgress ?: TransferProgress("다운로드 중", 0L, -1L),
                label = "다운로드 중",
                modifier = Modifier
                    .padding(top = 14.dp)
                    .testTag("settings_update_progress"),
            )
            ArielButton(
                text = "다운로드 취소",
                onClick = { onIntent(ArielIntent.CancelAppUpdate) },
                modifier = Modifier
                    .padding(top = 12.dp)
                    .fillMaxWidth()
                    .testTag("settings_update_cancel_button"),
            )
        } else {
            Row(
                modifier = Modifier
                    .padding(top = 14.dp)
                    .fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (release != null) {
                    val ready = update.readyVersionCode == release.versionCode && update.readyApkPath != null
                    ArielButton(
                        text = if (ready) "설치하기" else "지금 업데이트",
                        onClick = { onIntent(ArielIntent.StartAppUpdate) },
                        style = ArielButtonStyle.ROYAL,
                        enabled = canCheck && !update.isChecking,
                        icon = { ArielIconImage(ArielIcon.DOWNLOAD, it, 16.dp) },
                        modifier = Modifier
                            .weight(1f)
                            .testTag("settings_update_install_button"),
                    )
                }
                ArielButton(
                    text = "다시 확인",
                    onClick = { onIntent(ArielIntent.CheckForAppUpdate) },
                    enabled = canCheck && !update.isChecking,
                    modifier = Modifier
                        .then(if (release == null) Modifier.weight(1f) else Modifier)
                        .testTag("settings_update_check_button"),
                )
            }
        }
    }
}
