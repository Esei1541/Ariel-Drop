package com.arieldrop.app.ui.theme

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

val PillShape = RoundedCornerShape(999.dp)

enum class ArielButtonStyle {
    ROYAL,
    PEARL,
    DANGER,
    ROSE_STRONG,
}

@Composable
fun ArielButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    style: ArielButtonStyle = ArielButtonStyle.PEARL,
    enabled: Boolean = true,
    height: Dp = 44.dp,
    fontSize: Float = 14f,
    horizontalPadding: Dp = 18.dp,
    iconGap: Dp = 7.dp,
    icon: (@Composable (Color) -> Unit)? = null,
) {
    val background: Brush
    val content: Color
    val border: Color?
    when (style) {
        ArielButtonStyle.ROYAL -> {
            background = ArielBrushes.RoyalButton
            content = ArielColors.OnRoyal
            border = null
        }
        ArielButtonStyle.PEARL -> {
            background = ArielBrushes.PearlButton
            content = ArielColors.Ink
            border = ArielColors.GoldLine.copy(alpha = 0.56f)
        }
        ArielButtonStyle.DANGER -> {
            background = ArielBrushes.RoseButton
            content = ArielColors.Rose
            border = ArielColors.RoseLine
        }
        ArielButtonStyle.ROSE_STRONG -> {
            background = ArielBrushes.RoseStrongButton
            content = Color.White
            border = null
        }
    }
    val opacity = if (enabled) 1f else 0.45f
    val shadow = when (style) {
        ArielButtonStyle.ROYAL ->
            Modifier.cssShadow(PillShape, 8.dp, 18.dp, ArielColors.GoldDeep.copy(alpha = 0.28f * opacity))
        ArielButtonStyle.PEARL ->
            Modifier.cssShadow(PillShape, 4.dp, 12.dp, ArielColors.ShadowGold.copy(alpha = 0.08f * opacity))
        ArielButtonStyle.DANGER -> Modifier
        ArielButtonStyle.ROSE_STRONG ->
            Modifier.cssShadow(PillShape, 8.dp, 18.dp, ArielColors.RoseStrong.copy(alpha = 0.28f * opacity))
    }
    Row(
        modifier = modifier
            .height(height)
            // A translucent layer clips to its bounds, so the shadow is faded separately outside it.
            .then(shadow)
            .alpha(opacity)
            .clip(PillShape)
            .background(background)
            .then(if (border != null) Modifier.border(1.dp, border, PillShape) else Modifier)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = horizontalPadding),
        horizontalArrangement = Arrangement.spacedBy(iconGap, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        icon?.invoke(content)
        ArielText(
            text = text,
            size = fontSize,
            weight = FontWeight.Bold,
            color = content,
            lineHeight = fontSize,
            maxLines = 1,
        )
    }
}

/** Design `.inner-card`. */
fun Modifier.innerCard(
    background: Color = ArielColors.CardSurface,
    borderColor: Color = ArielColors.GoldLine.copy(alpha = 0.34f),
): Modifier {
    val shape = RoundedCornerShape(18.dp)
    return this
        .cssShadow(shape, 8.dp, 24.dp, ArielColors.ShadowGold.copy(alpha = 0.07f))
        .clip(shape)
        .background(background)
        .border(1.dp, borderColor, shape)
        .padding(1.dp)
}

/** Design `.frosted-panel`. */
fun Modifier.frostedPanel(): Modifier {
    val shape = RoundedCornerShape(16.dp)
    return this
        .cssShadow(shape, 8.dp, 24.dp, ArielColors.ShadowGold.copy(alpha = 0.07f))
        .clip(shape)
        .background(ArielColors.PanelSurface)
        .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.36f), shape)
        .padding(1.dp)
}

@Composable
fun SectionKicker(text: String, modifier: Modifier = Modifier) {
    ArielText(
        text = text,
        size = 10.5f,
        weight = FontWeight.ExtraBold,
        color = ArielColors.GoldDeep,
        letterSpacingEm = 0.14f,
        maxLines = 1,
        modifier = modifier,
    )
}

/** Design `.ariel-input` (single line) and `.ariel-textarea` (multi line). */
@Composable
fun ArielTextField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    singleLine: Boolean = true,
    height: Dp = 44.dp,
    isError: Boolean = false,
    suffix: String? = null,
    tabular: Boolean = suffix != null,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
    visualTransformation: VisualTransformation = VisualTransformation.None,
) {
    val interaction = remember { MutableInteractionSource() }
    val focused by interaction.collectIsFocusedAsState()
    val shape = RoundedCornerShape(12.dp)
    val borderColor = when {
        isError -> ArielColors.Rose
        focused -> ArielColors.GoldRoyal
        else -> ArielColors.GoldLine.copy(alpha = 0.38f)
    }
    BasicTextField(
        value = value,
        onValueChange = onValueChange,
        enabled = enabled,
        singleLine = singleLine,
        maxLines = if (singleLine) 1 else 7,
        keyboardOptions = keyboardOptions,
        keyboardActions = keyboardActions,
        visualTransformation = visualTransformation,
        interactionSource = interaction,
        cursorBrush = SolidColor(ArielColors.GoldDeep),
        textStyle = cssTextStyle(13.5f, tabular = tabular),
        modifier = modifier.fillMaxWidth(),
        decorationBox = { field ->
            Box(
                modifier = Modifier
                    .then(if (singleLine) Modifier.height(height) else Modifier.heightIn(min = 68.dp))
                    .fillMaxWidth()
                    .clip(shape)
                    .background(ArielColors.FieldSurface)
                    .border(1.dp, borderColor, shape)
                    .padding(
                        start = 14.dp,
                        end = if (suffix == null) 14.dp else 13.dp,
                        top = if (singleLine) 0.dp else 11.dp,
                        bottom = if (singleLine) 0.dp else 11.dp,
                    ),
                contentAlignment = if (singleLine) Alignment.CenterStart else Alignment.TopStart,
            ) {
                if (value.isEmpty()) {
                    ArielText(
                        text = placeholder,
                        size = 13.5f,
                        color = Color(0xFF757575),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (suffix == null) {
                    field()
                } else {
                    Box(Modifier.padding(end = 28.dp)) { field() }
                    ArielText(
                        text = suffix,
                        size = 13f,
                        weight = FontWeight.Bold,
                        color = ArielColors.InkSub,
                        maxLines = 1,
                        modifier = Modifier.align(Alignment.CenterEnd),
                    )
                }
            }
        },
    )
}

/** Design `.filter-tab`: one chip of a row in which a single one is picked. */
@Composable
fun FilterTab(
    text: String,
    active: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    role: Role = Role.RadioButton,
    height: Dp = 38.dp,
    fontSize: Float = 12.5f,
    count: Int? = null,
) {
    Row(
        modifier = modifier
            .height(height)
            .clip(PillShape)
            .background(if (active) ArielBrushes.SelectedCard else SolidColor(ArielColors.FieldSurface))
            .border(
                width = if (active) 1.33f.dp else 1.dp,
                color = if (active) ArielColors.GoldRoyal else ArielColors.GoldLine.copy(alpha = 0.36f),
                shape = PillShape,
            )
            .selectable(selected = active, enabled = enabled, role = role, onClick = onClick),
        horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ArielText(
            text = text,
            size = fontSize,
            weight = FontWeight.Bold,
            color = if (active) ArielColors.Ink else ArielColors.InkSub,
            maxLines = 1,
        )
        if (count != null) {
            ArielText(
                text = count.toString(),
                size = fontSize,
                weight = FontWeight.Bold,
                color = if (active) ArielColors.GoldDeep else ArielColors.InkMuted,
                tabular = true,
                maxLines = 1,
            )
        }
    }
}

/** Design `.toggle-switch`. */
@Composable
fun ArielToggle(
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val knobX by animateDpAsState(if (checked) 23.dp else 3.dp, label = "toggle_knob")
    val offTrack by animateColorAsState(
        if (checked) Color.Transparent else Color(0xFFDFD6CB),
        label = "toggle_track",
    )
    Box(
        modifier = modifier
            .size(width = 48.dp, height = 28.dp)
            .clip(PillShape)
            .background(ArielBrushes.ToggleOn, alpha = if (checked) 1f else 0f)
            .background(offTrack)
            .toggleable(
                value = checked,
                enabled = enabled,
                role = Role.Switch,
                onValueChange = onCheckedChange,
            ),
    ) {
        Box(
            Modifier
                .offset(x = knobX, y = 3.dp)
                .size(22.dp)
                .cssShadow(CircleShape, 2.dp, 5.dp, ArielColors.Ink.copy(alpha = 0.24f))
                .background(Color.White, CircleShape),
        )
    }
}

/** Design `.gauge-track` with `.gauge-fill`. */
@Composable
fun ArielGauge(fraction: Float, modifier: Modifier = Modifier, height: Dp = 6.dp) {
    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(height)
            .clip(PillShape)
            .background(ArielColors.GoldLine.copy(alpha = 0.2f)),
    ) {
        if (fraction > 0f) {
            Box(
                Modifier
                    .testTag("gauge_fill")
                    .fillMaxWidth(fraction.coerceIn(0f, 1f))
                    .fillMaxHeight()
                    .background(ArielBrushes.Gauge, PillShape),
            )
        }
    }
}

/** Design `.notice-banner.rose`, used for every inline error. */
@Composable
fun RoseNotice(message: String, modifier: Modifier = Modifier, trailing: String? = null) {
    val shape = RoundedCornerShape(12.dp)
    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(shape)
            .background(ArielColors.RoseSurface)
            .border(1.dp, ArielColors.RoseLine, shape)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.Start),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ArielText(
            text = message,
            size = 12.5f,
            color = ArielColors.RoseText,
            lineHeight = 18.75f,
            modifier = Modifier.weight(1f),
        )
        if (trailing != null) {
            ArielText(
                text = trailing,
                size = 12.5f,
                weight = FontWeight.SemiBold,
                color = ArielColors.InkSub,
                lineHeight = 18.75f,
                tabular = true,
                maxLines = 1,
            )
        }
    }
}

/** Shared frame for a progress line: label on the left, amount on the right, gauge below. */
@Composable
fun ProgressBlock(
    label: String,
    amount: String,
    modifier: Modifier = Modifier,
    gauge: @Composable () -> Unit,
) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ArielText(
                text = label,
                size = 12.5f,
                weight = FontWeight.Bold,
                lineHeight = 12.5f,
                maxLines = 1,
                overflow = TextOverflow.MiddleEllipsis,
                modifier = Modifier.weight(1f),
            )
            ArielText(
                text = amount,
                size = 12.5f,
                weight = FontWeight.SemiBold,
                color = ArielColors.InkSub,
                lineHeight = 12.5f,
                tabular = true,
                maxLines = 1,
            )
        }
        gauge()
    }
}
