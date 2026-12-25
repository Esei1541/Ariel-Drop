package com.arieldrop.app.ui.theme

import androidx.compose.runtime.Composable
import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.LinearGradientShader
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shader
import androidx.compose.ui.graphics.ShaderBrush
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.addOutline
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.layout.FirstBaseline
import androidx.compose.ui.layout.layout
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

/*
 * The UI design is authored in CSS. These helpers reproduce CSS gradients, shadows and line boxes
 * so that design values can be copied without conversion.
 */

/** CSS `linear-gradient(<angle>deg, ...)`: the gradient line always reaches the box corners. */
fun cssLinearGradient(angleDegrees: Float, vararg stops: Pair<Float, Color>): Brush {
    val radians = Math.toRadians(angleDegrees.toDouble())
    val dx = sin(radians).toFloat()
    val dy = -cos(radians).toFloat()
    val colors = stops.map { it.second }
    val positions = stops.map { it.first }
    return object : ShaderBrush() {
        override fun createShader(size: Size): Shader {
            val half = (abs(size.width * dx) + abs(size.height * dy)) / 2f
            val center = Offset(size.width / 2f, size.height / 2f)
            val reach = Offset(dx * half, dy * half)
            return LinearGradientShader(center - reach, center + reach, colors, positions)
        }
    }
}

/** CSS `box-shadow: 0 <y> <blur> <color>`, which is never painted under the box itself. */
fun Modifier.cssShadow(shape: Shape, y: Dp, blur: Dp, color: Color): Modifier = drawWithCache {
    // CSS blur is two standard deviations; the platform blur radius maps to sigma as 0.57735 * r + 0.5.
    val blurPx = blur.toPx()
    val radius = (((blurPx / 2f) - 0.5f) / 0.57735f).coerceAtLeast(0f).toDp()
    val painter = obtainShadowContext().createDropShadowPainter(
        shape,
        Shadow(radius = radius, color = color, offset = DpOffset(0.dp, y)),
    )
    val box = Path().apply { addOutline(shape.createOutline(size, layoutDirection, this@drawWithCache)) }
    onDrawBehind {
        clipPath(box, ClipOp.Difference) {
            with(painter) { draw(size) }
        }
    }
}

/** Height of a CSS `line-height: normal` line box for Pretendard (ascent 0.952em, descent 0.241em, each rounded). */
fun normalLineHeight(size: Float): Float = ((size * 0.952f).roundToInt() + (size * 0.241f).roundToInt()).toFloat()

/** Style whose line box splits extra leading evenly above and below the glyphs, like CSS. */
fun cssTextStyle(
    size: Float,
    weight: FontWeight = FontWeight.Normal,
    color: Color = ArielColors.Ink,
    lineHeight: Float = normalLineHeight(size),
    letterSpacingEm: Float = 0f,
    align: TextAlign = TextAlign.Unspecified,
    tabular: Boolean = false,
    family: FontFamily = Pretendard,
): TextStyle = TextStyle(
    color = color,
    fontSize = size.sp,
    fontWeight = weight,
    fontFamily = family,
    letterSpacing = letterSpacingEm.em,
    fontFeatureSettings = if (tabular) "tnum" else null,
    textAlign = align,
    lineHeight = maxOf(lineHeight, normalLineHeight(size)).sp,
    lineHeightStyle = LineHeightStyle(
        alignment = LineHeightStyle.Alignment.Center,
        trim = LineHeightStyle.Trim.None,
    ),
)

/**
 * Places the text of [cssTextStyle] on the baseline that CSS computes for [lineHeight] and makes the
 * box exactly as tall as its lines. The platform refuses line boxes shorter than the font itself,
 * which would push single line labels such as buttons and badges down.
 */
fun Modifier.cssLineBox(size: Float, lineHeight: Float): Modifier = layout { measurable, constraints ->
    val placeable = measurable.measure(constraints.copy(minHeight = 0))
    val ascent = (size * 0.952f).roundToInt()
    val descent = (size * 0.241f).roundToInt()
    val platformLine = maxOf(lineHeight, normalLineHeight(size)).sp.toPx()
    val lines = (placeable.height / platformLine).roundToInt().coerceAtLeast(1)
    val baseline = ((lineHeight - ascent - descent) / 2f + ascent).sp.toPx().roundToInt()
    val height = (lineHeight.sp.toPx() * lines).roundToInt()
    layout(placeable.width, height.coerceAtLeast(constraints.minHeight)) {
        placeable.place(0, baseline - placeable[FirstBaseline])
    }
}

/**
 * CSS `text-box: trim-both cap alphabetic` around an [ArielText]: the box reaches from the top of the
 * capitals to the baseline, so that centering it centers what is visible.
 */
fun Modifier.cssCapBox(size: Float): Modifier = layout { measurable, constraints ->
    val placeable = measurable.measure(constraints.copy(minHeight = 0, maxHeight = Constraints.Infinity))
    val height = (size * 0.707f).sp.roundToPx()
    layout(placeable.width, height) {
        placeable.place(0, height - placeable[FirstBaseline])
    }
}

@Composable
fun ArielText(
    text: String,
    size: Float,
    modifier: Modifier = Modifier,
    weight: FontWeight = FontWeight.Normal,
    color: Color = ArielColors.Ink,
    lineHeight: Float = normalLineHeight(size),
    letterSpacingEm: Float = 0f,
    align: TextAlign = TextAlign.Unspecified,
    tabular: Boolean = false,
    family: FontFamily = Pretendard,
    maxLines: Int = Int.MAX_VALUE,
    overflow: TextOverflow = TextOverflow.Clip,
    softWrap: Boolean = maxLines > 1,
    decoration: TextDecoration? = null,
) {
    Text(
        text = text,
        modifier = modifier.cssLineBox(size, lineHeight),
        textDecoration = decoration,
        maxLines = maxLines,
        overflow = overflow,
        softWrap = softWrap,
        style = cssTextStyle(size, weight, color, lineHeight, letterSpacingEm, align, tabular, family),
    )
}

/** Negative CSS `margin-top`: moves the element up and gives the space back to what follows. */
fun Modifier.pullUp(distance: Dp): Modifier = layout { measurable, constraints ->
    val placeable = measurable.measure(constraints)
    val shift = distance.roundToPx()
    layout(placeable.width, (placeable.height - shift).coerceAtLeast(0)) {
        placeable.place(0, -shift)
    }
}
