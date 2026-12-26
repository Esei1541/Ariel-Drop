package com.arieldrop.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.arieldrop.app.core.model.ShareDto
import com.arieldrop.app.ui.components.ArielIcon
import com.arieldrop.app.ui.components.ArielIconImage
import com.arieldrop.app.ui.components.ArielSpinner
import com.arieldrop.app.ui.components.CenteredStatus
import com.arieldrop.app.ui.components.CopyIconButton
import com.arieldrop.app.ui.components.formatBytes
import com.arieldrop.app.ui.components.verticalEdgeFade
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.SharesUiState
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.PillShape
import com.arieldrop.app.ui.theme.RoseNotice
import com.arieldrop.app.ui.theme.innerCard
import kotlinx.coroutines.delay

private const val MS_PER_MINUTE = 60_000L

/** Clock of the server, exact to the minute. */
@Composable
internal fun rememberServerNow(clockOffsetMs: Long): Long {
    val lifecycleOwner = LocalLifecycleOwner.current
    var deviceNow by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(lifecycleOwner, clockOffsetMs) {
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                deviceNow = System.currentTimeMillis()
                delay(MS_PER_MINUTE - (deviceNow + clockOffsetMs) % MS_PER_MINUTE)
            }
        }
    }
    return deviceNow + clockOffsetMs
}

/** `23시간 남음` */
internal fun shareTimeLeft(expiresAt: Long, nowMs: Long): String {
    val minutes = ((expiresAt - nowMs) / MS_PER_MINUTE).coerceAtLeast(0L)
    val hours = minutes / 60
    return when {
        minutes < 60 -> "${minutes}분 남음"
        hours < 72 -> "${hours}시간 남음"
        else -> "${hours / 24}일 남음"
    }
}

/** Share tab of the transfer list: every link that can still be opened. */
@Composable
internal fun ShareList(shares: SharesUiState, onIntent: (ArielIntent) -> Unit, modifier: Modifier = Modifier) {
    val listState = rememberLazyListState()
    val nowMs = rememberServerNow(shares.clockOffsetMs)
    val errorMessage = shares.changeError ?: shares.errorMessage
    when {
        shares.isLoading -> CenteredStatus(
            text = "공유 목록을 불러오는 중이에요...",
            above = { ArielSpinner(size = 36.dp, strokeWidth = 3.5.dp) },
            modifier = modifier
                .padding(TransferListPadding)
                .testTag("share_loading")
                .innerCard()
                .padding(18.dp),
        )
        shares.items.isEmpty() && errorMessage == null -> CenteredStatus(
            text = "공유 중인 링크가 없어요",
            modifier = modifier
                .padding(TransferListPadding)
                .testTag("share_empty")
                .innerCard()
                .padding(18.dp),
        )
        else -> LazyColumn(
            state = listState,
            modifier = modifier
                .verticalEdgeFade(listState)
                .testTag("share_list"),
            contentPadding = TransferListPadding,
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            errorMessage?.let {
                item(key = "share_error") {
                    RoseNotice(message = it, modifier = Modifier.testTag("share_error_message"))
                }
            }
            items(shares.items, key = { it.id }) { share ->
                ShareCard(share, nowMs, enabled = share.id !in shares.revokingIds, onIntent = onIntent)
            }
        }
    }
}

@Composable
private fun ShareCard(share: ShareDto, nowMs: Long, enabled: Boolean, onIntent: (ArielIntent) -> Unit) {
    val usedUp = share.remainingDownloads == 0
    Column(
        modifier = Modifier
            .testTag("share_card_${share.id}")
            .fillMaxWidth()
            .innerCard()
            .padding(horizontal = 16.dp, vertical = 14.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .size(40.dp)
                    .background(
                        if (usedUp) ArielColors.InkMuted.copy(alpha = 0.14f) else ArielColors.GoldTint,
                        RoundedCornerShape(12.dp),
                    ),
                contentAlignment = Alignment.Center,
            ) {
                ArielIconImage(ArielIcon.LINK, if (usedUp) ArielColors.InkMuted else ArielColors.GoldDeep, 20.dp)
            }
            Column(Modifier.weight(1f)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    ArielText(
                        text = bundleDisplayTitle(share.title, share.bundleCreatedAt),
                        size = 15.5f,
                        weight = FontWeight.Bold,
                        lineHeight = 20.925f,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("share_title_${share.id}"),
                    )
                    TransferStatusPill(if (usedUp) endedStatusStyle("횟수 소진") else activeStatusStyle("공개 중"))
                }
                Row(
                    modifier = Modifier.padding(top = 3.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    ArielText(
                        text = "${share.fileCount}개 파일, ${formatBytes(share.totalSize)}",
                        size = 12f,
                        color = ArielColors.InkSub,
                        lineHeight = 16.8f,
                        tabular = true,
                        maxLines = 1,
                    )
                    ArielText(
                        text = shareTimeLeft(share.expiresAt, nowMs),
                        size = 11f,
                        weight = FontWeight.Bold,
                        color = ArielColors.GoldDeep,
                        lineHeight = 15.4f,
                        tabular = true,
                        maxLines = 1,
                        modifier = Modifier
                            .testTag("share_left_${share.id}")
                            .background(ArielColors.GoldLine.copy(alpha = 0.16f), PillShape)
                            .padding(horizontal = 8.dp, vertical = 2.dp),
                    )
                }
            }
        }
        ShareFacts(share, Modifier.padding(top = 13.dp))
        CopyLine(
            text = share.url?.removePrefix("https://") ?: "외부 공유 주소 없음",
            copied = share.url,
            contentDescription = "링크 복사",
            tag = "share_link_${share.id}",
            modifier = Modifier.padding(top = 13.dp),
        )
        Row(
            modifier = Modifier
                .padding(top = 12.dp)
                .fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            ArielButton(
                text = "회수",
                onClick = { onIntent(ArielIntent.AskRevokeShare(share.id)) },
                style = ArielButtonStyle.DANGER,
                enabled = enabled,
                height = 42.dp,
                fontSize = 13.5f,
                modifier = Modifier
                    .weight(1f)
                    .testTag("share_revoke_${share.id}"),
            )
            ArielButton(
                text = "수정",
                onClick = { onIntent(ArielIntent.EditShare(share.id)) },
                enabled = enabled,
                height = 42.dp,
                fontSize = 13.5f,
                modifier = Modifier
                    .weight(1f)
                    .testTag("share_edit_${share.id}"),
            )
        }
    }
}

/** Design `.share-facts`: expiry, downloads left and password next to each other. */
@Composable
internal fun ShareFacts(share: ShareDto, modifier: Modifier = Modifier) {
    val remaining = share.remainingDownloads
    Row(
        modifier
            .testTag("share_facts_${share.id}")
            .fillMaxWidth()
            .height(IntrinsicSize.Min),
    ) {
        ShareFact("만료", formatBundleDate(share.expiresAt), Modifier.weight(1.55f))
        ShareFact(
            label = "남은 횟수",
            value = if (remaining == null) ShareUnlimited else "$remaining / ${share.maxDownloads}회",
            modifier = Modifier.weight(1f),
            divided = true,
            isOver = remaining == 0,
        )
        ShareFact("비밀번호", if (share.hasPassword) "있음" else "없음", Modifier.weight(0.9f), divided = true)
    }
}

private const val ShareUnlimited = "무제한"

@Composable
private fun ShareFact(
    label: String,
    value: String,
    modifier: Modifier,
    divided: Boolean = false,
    isOver: Boolean = false,
) {
    Row(modifier) {
        if (divided) {
            Box(
                Modifier
                    .fillMaxHeight()
                    .width(1.dp)
                    .background(ArielColors.GoldLine.copy(alpha = 0.24f)),
            )
        }
        Column(Modifier.padding(start = if (divided) 12.dp else 0.dp)) {
            ArielText(label, size = 11.5f, color = ArielColors.InkSub, lineHeight = 14.95f, maxLines = 1)
            ArielText(
                text = value,
                size = 13f,
                weight = FontWeight.Bold,
                color = if (isOver) ArielColors.Rose else ArielColors.Ink,
                lineHeight = 17.55f,
                tabular = true,
                maxLines = 1,
                modifier = Modifier.padding(top = 3.dp),
            )
        }
    }
}

/** Design `.share-link-row`: [text] with a button that copies [copied]. */
@Composable
internal fun CopyLine(
    text: String,
    copied: String?,
    contentDescription: String,
    tag: String,
    modifier: Modifier = Modifier,
    background: Color = ArielColors.NoteSurface,
) {
    val shape = RoundedCornerShape(11.dp)
    Row(
        modifier = modifier
            .testTag(tag)
            .fillMaxWidth()
            .background(background, shape)
            .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.3f), shape)
            .heightIn(min = 42.dp)
            .padding(start = 13.dp, end = 5.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ArielText(
            text = text,
            size = 12f,
            color = ArielColors.InkSub,
            letterSpacingEm = -0.01f,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
                .weight(1f)
                .testTag("${tag}_text"),
        )
        CopyIconButton(copied, contentDescription, tag = "${tag}_copy")
    }
}
