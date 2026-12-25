package com.arieldrop.app.ui.theme

import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import com.arieldrop.app.R

object ArielColors {
    val Ink = Color(0xFF2E232B)
    val InkSub = Color(0xFF6F5F6B)
    val InkMuted = Color(0xFF948590)
    val InkNote = Color(0xFF5C4D58)
    val GoldDeep = Color(0xFF9E6D17)
    val GoldRoyal = Color(0xFFC58F2E)
    val Rose = Color(0xFFC83E5D)
    val RoseText = Color(0xFF8E344B)
    val RoseStrong = Color(0xFFB83553)
    val RoseSurface = Color(0xFFFFF4F6)
    val RoseLine = Rose.copy(alpha = 0.35f)
    val Green = Color(0xFF2F9E66)
    val OnRoyal = Color(0xFFFFFDF8)

    /** Base of every translucent gold line and tint in the design. */
    val GoldLine = Color(0xFFCEA24E)
    val GoldTint = GoldLine.copy(alpha = 0.14f)

    val CardSurface = Color(0xFFFFFEFB).copy(alpha = 0.95f)
    val PanelSurface = Color(0xFFFFFEFA).copy(alpha = 0.94f)
    val BubbleSurface = Color(0xFFFFFEFB).copy(alpha = 0.96f)
    val DockSurface = Color(0xFFFFFEFC).copy(alpha = 0.95f)
    val FieldSurface = Color(0xFFFFFEFA)
    val NoteSurface = Color(0xFFFFFAF0)
    val ShadowGold = Color(0xFF966C24)

    /** Behind sheets and alerts. */
    val Scrim = Color(24, 18, 22).copy(alpha = 0.42f)
}

object ArielBrushes {
    val RoyalButton: Brush = cssLinearGradient(135f, 0f to Color(0xFFDBAA47), 1f to Color(0xFF9E6D17))
    val PearlButton: Brush = cssLinearGradient(180f, 0f to Color(0xFFFFFEFB), 1f to Color(0xFFFBF0DA))
    val RoseButton: Brush = SolidColor(ArielColors.RoseSurface)
    val RoseStrongButton: Brush = cssLinearGradient(135f, 0f to Color(0xFFD95370), 1f to ArielColors.RoseStrong)
    val RoyalTile: Brush = cssLinearGradient(
        145f,
        0f to Color(0xFFDBAA47),
        0.58f to Color(0xFFBE8925),
        1f to Color(0xFF9E6D17),
    )
    val PearlTile: Brush = cssLinearGradient(
        145f,
        0f to Color(0xFFFFFFFF),
        0.64f to Color(0xFFFFFBF2),
        1f to Color(0xFFF9EED4),
    )
    val Gauge: Brush = Brush.horizontalGradient(listOf(Color(0xFFEED082), Color(0xFFC6902C)))
    val LogoGold: Brush = cssLinearGradient(
        135f,
        0f to Color(0xFFC8932E),
        0.5f to Color(0xFFDEAF4E),
        1f to Color(0xFF9E6C18),
    )
    val Badge: Brush = Brush.verticalGradient(listOf(Color(0xFF43322A), Color(0xFF2A1E1B)))
    val SelectedCard: Brush = cssLinearGradient(135f, 0f to Color(0xFFFFFAF0), 1f to Color(0xFFFCF1D8))
    val DocCard: Brush = cssLinearGradient(160f, 0f to Color(0xFFFFFDF9), 1f to Color(0xFFFCF2DE))
    val ToggleOn: Brush = cssLinearGradient(135f, 0f to Color(0xFFD7A645), 1f to Color(0xFFB47C1D))
}

val Pretendard = FontFamily(
    Font(R.font.pretendard_regular, FontWeight.Normal),
    Font(R.font.pretendard_medium, FontWeight.Medium),
    Font(R.font.pretendard_semibold, FontWeight.SemiBold),
    Font(R.font.pretendard_bold, FontWeight.Bold),
    Font(R.font.pretendard_extrabold, FontWeight.ExtraBold),
)

private val ArielColorScheme = lightColorScheme(
    primary = ArielColors.GoldRoyal,
    onPrimary = ArielColors.OnRoyal,
    secondary = ArielColors.GoldDeep,
    onSecondary = ArielColors.OnRoyal,
    background = Color.White,
    onBackground = ArielColors.Ink,
    surface = ArielColors.FieldSurface,
    onSurface = ArielColors.Ink,
    onSurfaceVariant = ArielColors.InkSub,
    outline = ArielColors.GoldLine,
    error = ArielColors.Rose,
    errorContainer = ArielColors.RoseSurface,
)

private val ArielTypography = Typography().run {
    fun TextStyle.pretendard() = copy(fontFamily = Pretendard)
    Typography(
        displayLarge = displayLarge.pretendard(),
        displayMedium = displayMedium.pretendard(),
        displaySmall = displaySmall.pretendard(),
        headlineLarge = headlineLarge.pretendard(),
        headlineMedium = headlineMedium.pretendard(),
        headlineSmall = headlineSmall.pretendard(),
        titleLarge = titleLarge.pretendard(),
        titleMedium = titleMedium.pretendard(),
        titleSmall = titleSmall.pretendard(),
        bodyLarge = bodyLarge.pretendard(),
        bodyMedium = bodyMedium.pretendard(),
        bodySmall = bodySmall.pretendard(),
        labelLarge = labelLarge.pretendard(),
        labelMedium = labelMedium.pretendard(),
        labelSmall = labelSmall.pretendard(),
    )
}

@Composable
fun ArielTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = ArielColorScheme, typography = ArielTypography) {
        CompositionLocalProvider(
            LocalTextStyle provides TextStyle(fontFamily = Pretendard, color = ArielColors.Ink),
            content = content,
        )
    }
}
