package com.arieldrop.app.ui.screens

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.model.SnsProviderSessionDto
import com.arieldrop.app.core.sns.SnsLoginProvider
import com.arieldrop.app.ui.components.rememberRevealRequester
import com.arieldrop.app.ui.components.revealTarget
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.SnsSettingsUiState
import com.arieldrop.app.ui.theme.ArielButton
import com.arieldrop.app.ui.theme.ArielButtonStyle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.PillShape
import com.arieldrop.app.ui.theme.RoseNotice
import com.arieldrop.app.ui.theme.SectionKicker
import com.arieldrop.app.ui.theme.innerCard
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private const val X_LOGO =
    "M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932Z" +
        "M17.61 20.644h2.039L6.486 3.24H4.298Z"

private const val PIXIV_LOGO =
    "M4.935 0A4.924 4.924 0 0 0 0 4.935v14.13A4.924 4.924 0 0 0 4.935 24h14.13A4.924 4.924 0 0 0 24 19.065V4.935" +
        "A4.924 4.924 0 0 0 19.065 0zm7.81 4.547c2.181 0 4.058.676 5.399 1.847a6.118 6.118 0 0 1 2.116 4.66" +
        "c.005 1.854-.88 3.476-2.257 4.563-1.375 1.092-3.225 1.697-5.258 1.697-2.314 0-4.46-.842-4.46-.842v2.718" +
        "c.397.116 1.048.365.635.779H5.79c-.41-.41.19-.65.644-.779V7.666c-1.053.81-1.593 1.51-1.868 2.031" +
        ".32 1.02-.284.969-.284.969l-1.09-1.73s3.868-4.39 9.553-4.39z" +
        "m-.19.971c-1.423-.003-3.184.473-4.27 1.244v8.646c.988.487 2.484.832 4.26.832h.01" +
        "c1.596 0 2.98-.593 3.93-1.533.952-.948 1.486-2.183 1.492-3.683-.005-1.54-.504-2.864-1.42-3.86" +
        "-.918-.992-2.274-1.645-4.002-1.646Z"

private val ConnectedGreen = Color(0xFF24794E)

/** The filled brand mark of a service. */
@Composable
internal fun SnsLogo(provider: SnsLoginProvider, color: Color, size: Dp) {
    val path = remember(provider) {
        PathParser().parsePathString(if (provider == SnsLoginProvider.X) X_LOGO else PIXIV_LOGO).toPath()
    }
    Canvas(Modifier.size(size)) {
        scale(this.size.width / 24f, pivot = androidx.compose.ui.geometry.Offset.Zero) { drawPath(path, color) }
    }
}

/** Design `.sns-set`: the logins the server reads restricted posts with. */
@Composable
internal fun SnsMediaSettingsCard(state: SnsSettingsUiState, onIntent: (ArielIntent) -> Unit) {
    val reveal = rememberRevealRequester()
    // The cards above grow once their data arrive, so the card is brought into view again after that.
    LaunchedEffect(state.reveal, state.sessions != null) {
        if (!state.reveal) return@LaunchedEffect
        reveal.reveal()
        if (state.sessions != null) onIntent(ArielIntent.SnsSettingsRevealed)
    }
    Column(
        modifier = Modifier
            .revealTarget(reveal)
            .testTag("settings_sns_card")
            .fillMaxWidth()
            .innerCard()
            .padding(16.dp),
    ) {
        SectionKicker("SNS MEDIA", Modifier.padding(bottom = 10.dp))
        ArielText("SNS 로그인 연동", size = 15.5f, weight = FontWeight.Bold)
        ArielText(
            text = "비공개나 성인 제한 게시물, Pixiv 원본을 가져올 때 사용해요.",
            size = 12.5f,
            color = ArielColors.InkSub,
            lineHeight = 18.1f,
            modifier = Modifier.padding(top = 3.dp),
        )
        SnsLoginProvider.entries.forEach { provider ->
            CardDivider()
            SnsSessionRow(
                provider = provider,
                session = state.sessions?.let { if (provider == SnsLoginProvider.X) it.x else it.pixiv },
                enabled = state.busyProvider == null,
                onIntent = onIntent,
            )
        }
        state.errorMessage?.let {
            RoseNotice(
                message = it,
                modifier = Modifier
                    .padding(top = 12.dp)
                    .testTag("settings_sns_error"),
            )
        }
    }
}

@Composable
private fun SnsSessionRow(
    provider: SnsLoginProvider,
    session: SnsProviderSessionDto?,
    enabled: Boolean,
    onIntent: (ArielIntent) -> Unit,
) {
    val tag = "settings_sns_${provider.id}"
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .testTag(tag),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .size(36.dp)
                .background(ArielColors.GoldTint, RoundedCornerShape(10.dp)),
            contentAlignment = Alignment.Center,
        ) {
            SnsLogo(provider, ArielColors.GoldDeep, 17.dp)
        }
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(7.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ArielText(provider.fullName, size = 14.5f, weight = FontWeight.Bold, maxLines = 1)
                if (session != null) ConnectionPill(session.connected, "${tag}_status")
            }
            if (session?.connected == true) {
                val updated = session.updatedAt?.let { "${SimpleDateFormat("M월 d일", Locale.KOREA).format(Date(it))} 갱신" }
                val account = listOfNotNull(session.accountHint, updated).joinToString(", ")
                if (account.isNotEmpty()) {
                    ArielText(
                        text = account,
                        size = 12f,
                        color = ArielColors.InkSub,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        tabular = true,
                        modifier = Modifier.testTag("${tag}_account"),
                    )
                }
            }
        }
        if (session?.connected == true) {
            ArielButton(
                text = "해제",
                onClick = { onIntent(ArielIntent.DisconnectSnsSession(provider)) },
                enabled = enabled,
                height = 34.dp,
                fontSize = 12.5f,
                horizontalPadding = 15.dp,
                modifier = Modifier
                    .testTag("${tag}_disconnect")
                    .semantics { contentDescription = "${provider.fullName} 연결 해제" },
            )
        } else {
            ArielButton(
                text = "로그인",
                onClick = { onIntent(ArielIntent.OpenSnsLogin(provider)) },
                style = ArielButtonStyle.ROYAL,
                enabled = enabled,
                height = 34.dp,
                fontSize = 12.5f,
                horizontalPadding = 15.dp,
                modifier = Modifier
                    .testTag("${tag}_login")
                    .semantics { contentDescription = "${provider.fullName} 로그인" },
            )
        }
    }
}

@Composable
private fun ConnectionPill(connected: Boolean, tag: String) {
    val tint = if (connected) Color(0xFF2F9E66) else Color(0xFF948590)
    Row(
        modifier = Modifier
            .height(23.dp)
            .clip(PillShape)
            .background(tint.copy(alpha = 0.1f))
            .border(1.dp, tint.copy(alpha = 0.35f), PillShape)
            .padding(horizontal = 9.dp)
            .testTag(tag),
        horizontalArrangement = Arrangement.spacedBy(5.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier
                .size(6.dp)
                .background(tint, CircleShape),
        )
        ArielText(
            text = if (connected) "연결됨" else "미연결",
            size = 11f,
            weight = FontWeight.Bold,
            color = if (connected) ConnectedGreen else ArielColors.InkSub,
            lineHeight = 11f,
            maxLines = 1,
        )
    }
}
