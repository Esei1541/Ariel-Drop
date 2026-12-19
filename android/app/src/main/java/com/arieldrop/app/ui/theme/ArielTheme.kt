package com.arieldrop.app.ui.theme

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

object ArielColors {
    val BackgroundTop = Color(0xFFFFFFFF)
    val BackgroundMiddle = Color(0xFFFFFEFC)
    val BackgroundBottom = Color(0xFFFBF9F4)
    val GlowLowerLeft = Color(red = 238, green = 206, blue = 134).copy(alpha = 0.14f)
    val GlowUpperRight = Color(red = 244, green = 224, blue = 174).copy(alpha = 0.10f)
    val BackgroundDot = Color(red = 196, green = 158, blue = 86).copy(alpha = 0.085f)

    val PanelSurface = Color(0xFFFFFEFB).copy(alpha = 0.92f)
    val BubbleSurface = Color(0xFFFFFEFB).copy(alpha = 0.96f)
    val PanelBorder = Color(0xFFCEA24E).copy(alpha = 0.45f)
    val CardSurface = Color(0xFFFFFFFF)
    val CardBorder = Color(0xFFCEA24E).copy(alpha = 0.34f)
    val Divider = Color(0xFFF1EAE0)

    val RoyalStart = Color(0xFFDBAA47)
    val RoyalMiddle = Color(0xFFBE8925)
    val RoyalEnd = Color(0xFF9E6D17)
    val RoyalText = Color(0xFFFFFDF8)
    val RoyalBorder = Color(0xFFFCE8B2).copy(alpha = 0.85f)

    val PearlStart = Color(0xFFFFFFFF)
    val PearlMiddle = Color(0xFFFFFBF2)
    val PearlEnd = Color(0xFFF9EED4)
    val PearlText = Color(0xFF2E232B)
    val PearlBorder = Color(0xFFD4A54A).copy(alpha = 0.72f)

    val GaugeStart = Color(0xFFEED082)
    val GaugeEnd = Color(0xFFC6902C)
    val GaugeTrack = Color(0xFFEFE5D2)

    val Rose = Color(0xFFD64E6D)
    val RoseDeep = Color(0xFFC83E5D)
    val RoseSoft = Color(0xFFFFF1F4)

    val TextPrimary = Color(0xFF2E232B)
    val TextSecondary = Color(0xFF6F5F6B)
    val TextMuted = Color(0xFF948590)

    val BadgeStart = Color(0xFF43322A)
    val BadgeEnd = Color(0xFF2A1E1B)
    val BadgeBorder = Color(0xFFE5C16D)
    val BadgeText = Color(0xFFFCE6A6)

    val GoldLine = Color(0xFFD4A54A)
    val LogoGoldStart = Color(0xFFC8932E)
    val LogoGoldMiddle = Color(0xFFDEAF4E)
    val LogoGoldEnd = Color(0xFF9E6C18)

    val DockSurface = Color(0xFFFFFEFC).copy(alpha = 0.95f)
}

object ArielBrushes {
    val Royal: Brush = Brush.linearGradient(
        0f to ArielColors.RoyalStart,
        0.6f to ArielColors.RoyalMiddle,
        1f to ArielColors.RoyalEnd,
        start = Offset.Zero,
        end = Offset.Infinite,
    )
    val Pearl: Brush = Brush.linearGradient(
        0f to ArielColors.PearlStart,
        0.64f to ArielColors.PearlMiddle,
        1f to ArielColors.PearlEnd,
        start = Offset.Zero,
        end = Offset.Infinite,
    )
    val Gauge: Brush = Brush.horizontalGradient(listOf(ArielColors.GaugeStart, ArielColors.GaugeEnd))
    val LogoGold: Brush = Brush.linearGradient(
        listOf(ArielColors.LogoGoldStart, ArielColors.LogoGoldMiddle, ArielColors.LogoGoldEnd),
    )
    val Badge: Brush = Brush.verticalGradient(listOf(ArielColors.BadgeStart, ArielColors.BadgeEnd))
    val Rose: Brush = Brush.verticalGradient(listOf(ArielColors.Rose, ArielColors.RoseDeep))
}

private val ArielColorScheme = lightColorScheme(
    primary = ArielColors.RoyalMiddle,
    onPrimary = ArielColors.RoyalText,
    primaryContainer = ArielColors.PearlEnd,
    onPrimaryContainer = ArielColors.TextPrimary,
    secondary = ArielColors.RoyalEnd,
    onSecondary = ArielColors.RoyalText,
    secondaryContainer = ArielColors.PearlMiddle,
    onSecondaryContainer = ArielColors.TextPrimary,
    tertiary = ArielColors.RoyalEnd,
    background = ArielColors.BackgroundTop,
    onBackground = ArielColors.TextPrimary,
    surface = ArielColors.CardSurface,
    onSurface = ArielColors.TextPrimary,
    surfaceVariant = ArielColors.PearlMiddle,
    onSurfaceVariant = ArielColors.TextSecondary,
    surfaceContainerHigh = ArielColors.BackgroundMiddle,
    outline = ArielColors.GoldLine,
    outlineVariant = ArielColors.Divider,
    error = ArielColors.RoseDeep,
    errorContainer = ArielColors.RoseSoft,
)

@Composable
fun ArielTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = ArielColorScheme, content = content)
}

fun Modifier.frostedPanel(cornerRadius: Int = 20): Modifier {
    val shape = RoundedCornerShape(cornerRadius.dp)
    return this
        .shadow(
            elevation = 3.dp,
            shape = shape,
            clip = false,
            ambientColor = Color(0x22A77B2A),
            spotColor = Color(0x22A77B2A),
        )
        .clip(shape)
        .background(ArielColors.PanelSurface)
        .border(1.dp, ArielColors.PanelBorder, shape)
}

fun Modifier.innerCard(cornerRadius: Int = 14): Modifier {
    val shape = RoundedCornerShape(cornerRadius.dp)
    return this
        .clip(shape)
        .background(ArielColors.CardSurface)
        .border(1.dp, ArielColors.CardBorder, shape)
}

enum class ArielButtonStyle {
    ROYAL,
    PEARL,
    ROSE,
    ROSE_SOLID,
}

@Composable
fun ArielButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    style: ArielButtonStyle = ArielButtonStyle.PEARL,
    enabled: Boolean = true,
    singleLine: Boolean = false,
    leadingIcon: (@Composable () -> Unit)? = null,
) {
    val shape = RoundedCornerShape(999.dp)
    val brush = when (style) {
        ArielButtonStyle.ROYAL -> ArielBrushes.Royal
        ArielButtonStyle.PEARL -> ArielBrushes.Pearl
        ArielButtonStyle.ROSE -> Brush.verticalGradient(listOf(ArielColors.RoseSoft, ArielColors.RoseSoft))
        ArielButtonStyle.ROSE_SOLID -> Brush.verticalGradient(listOf(ArielColors.RoseDeep, ArielColors.RoseDeep))
    }
    val borderColor = when (style) {
        ArielButtonStyle.ROYAL -> ArielColors.RoyalBorder
        ArielButtonStyle.PEARL -> ArielColors.PearlBorder
        ArielButtonStyle.ROSE -> ArielColors.Rose.copy(alpha = 0.55f)
        ArielButtonStyle.ROSE_SOLID -> ArielColors.RoseDeep
    }
    val textColor = when (style) {
        ArielButtonStyle.ROYAL -> ArielColors.RoyalText
        ArielButtonStyle.PEARL -> ArielColors.PearlText
        ArielButtonStyle.ROSE -> ArielColors.RoseDeep
        ArielButtonStyle.ROSE_SOLID -> Color.White
    }
    Box(
        modifier = modifier
            .alpha(if (enabled) 1f else 0.45f)
            .defaultMinSize(minHeight = 46.dp)
            .clip(shape)
            .background(brush)
            .border(1.dp, borderColor, shape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        contentAlignment = Alignment.Center,
    ) {
        if (leadingIcon != null) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                leadingIcon()
                Text(
                    text = text,
                    color = textColor,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                    textAlign = TextAlign.Center,
                    maxLines = 1,
                    softWrap = false,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        } else {
            Text(
                text = text,
                color = textColor,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                textAlign = TextAlign.Center,
                maxLines = if (singleLine) 1 else 2,
                softWrap = !singleLine,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}
