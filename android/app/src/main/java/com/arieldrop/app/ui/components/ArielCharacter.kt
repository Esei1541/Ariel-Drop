package com.arieldrop.app.ui.components

import android.content.Context
import android.graphics.BitmapFactory
import android.provider.Settings
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.BlurredEdgeTreatment
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.model.ArielExpression
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.cssShadow
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap

enum class DirectPushMood(val assetFileName: String) {
    COMPOSE("ariel_direct_push_m.webp"),
    SUCCESS("ariel_direct_push_success_m.webp"),
    FAILED("ariel_direct_push_failed_m.webp"),
}

object ArielCharacterAssets {
    private val cache = ConcurrentHashMap<String, ImageBitmap>()

    fun standingPath(expr: ArielExpression): String =
        "character/standing/ariel_standing_${expr.assetSuffix}.webp"

    fun portraitPath(expr: ArielExpression): String =
        "character/portraits/ariel_portrait_${expr.assetSuffix}.png"

    fun directPushMobilePath(mood: DirectPushMood): String =
        "character/direct/${mood.assetFileName}"

    fun load(context: Context, path: String): ImageBitmap? {
        cache[path]?.let { return it }
        val decoded = try {
            context.assets.open(path).use { BitmapFactory.decodeStream(it) }
        } catch (e: IOException) {
            null
        } ?: return null
        val image = decoded.asImageBitmap()
        return cache.putIfAbsent(path, image) ?: image
    }

    suspend fun preload(context: Context, paths: List<String>) {
        withContext(Dispatchers.Default) {
            paths.forEach { load(context, it) }
        }
    }
}

private val StandingFloatEasing = CubicBezierEasing(0.42f, 0f, 0.58f, 1f)

@Composable
fun ArielStandingCharacter(
    expression: ArielExpression,
    onTap: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val context = LocalContext.current.applicationContext
    LaunchedEffect(context) {
        ArielCharacterAssets.preload(context, ArielExpression.entries.map(ArielCharacterAssets::standingPath))
    }
    // Decoding in remember (not in an effect) keeps the new expression in the same frame as the state change.
    val image = remember(expression) {
        ArielCharacterAssets.load(context, ArielCharacterAssets.standingPath(expression))
    }
    val animatorsEnabled = remember(context) {
        val scale = try {
            Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
        } catch (_: Throwable) {
            1f
        }
        scale > 0f
    }
    val floatOffsetDp = if (animatorsEnabled) {
        val floatTransition = rememberInfiniteTransition(label = "ariel_standing_float")
        val value by floatTransition.animateFloat(
            initialValue = 0f,
            targetValue = -9f,
            animationSpec = infiniteRepeatable(
                animation = tween(durationMillis = 1800, easing = StandingFloatEasing),
                repeatMode = RepeatMode.Reverse,
            ),
            label = "ariel_standing_float_y",
        )
        value
    } else {
        0f
    }
    Box(
        modifier = modifier
            .aspectRatio(700f / 1024f, matchHeightConstraintsFirst = true)
            .graphicsLayer { translationY = floatOffsetDp.dp.toPx() }
            .testTag("ariel_standing")
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                enabled = enabled,
                role = Role.Button,
                onClick = onTap,
            ),
    ) {
        if (image != null) {
            Image(
                bitmap = image,
                contentDescription = null,
                contentScale = ContentScale.Fit,
                alignment = Alignment.BottomStart,
                colorFilter = ColorFilter.tint(Color(120, 86, 28).copy(alpha = 0.14f)),
                modifier = Modifier
                    .fillMaxSize()
                    .graphicsLayer { translationY = 12.dp.toPx() }
                    .blur(34.dp, BlurredEdgeTreatment.Unbounded),
            )
            Image(
                bitmap = image,
                contentDescription = "아리엘",
                contentScale = ContentScale.Fit,
                alignment = Alignment.BottomStart,
                modifier = Modifier.fillMaxSize(),
            )
        }
    }
}

/**
 * Portrait and bubble fixed at the bottom of every screen behind the lobby.
 * Its background fills [bottomInset] too, so the system navigation bar sits on the same surface.
 */
@Composable
fun ArielPortraitDock(
    expression: ArielExpression,
    text: String,
    onTap: () -> Unit,
    modifier: Modifier = Modifier,
    bottomInset: Dp = 0.dp,
    horizontalInsets: WindowInsets = WindowInsets(0, 0, 0, 0),
) {
    val context = LocalContext.current.applicationContext
    LaunchedEffect(context) {
        ArielCharacterAssets.preload(context, ArielExpression.entries.map(ArielCharacterAssets::portraitPath))
    }
    val image = remember(expression) {
        ArielCharacterAssets.load(context, ArielCharacterAssets.portraitPath(expression))
    }
    Row(
        modifier = modifier
            .testTag("portrait_dock")
            .fillMaxWidth()
            .background(ArielColors.DockSurface)
            .drawBehind {
                drawRect(
                    color = ArielColors.GoldLine.copy(alpha = 0.45f),
                    size = Size(size.width, 1.dp.toPx()),
                )
            }
            .windowInsetsPadding(horizontalInsets)
            .padding(
                start = 16.dp,
                end = 16.dp,
                top = 11.dp,
                bottom = maxOf(20.dp, bottomInset + 4.dp),
            ),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .testTag("portrait_image")
                .size(58.dp)
                .cssShadow(CircleShape, 6.dp, 14.dp, ArielColors.ShadowGold.copy(alpha = 0.14f))
                .clip(CircleShape)
                .background(Color(0xFFFFF6E2))
                .clickable(role = Role.Button, onClick = onTap),
        ) {
            if (image != null) {
                Image(
                    bitmap = image,
                    contentDescription = "아리엘",
                    contentScale = ContentScale.Crop,
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(1.33f.dp)
                        .clip(CircleShape),
                )
            }
            Box(
                Modifier
                    .fillMaxSize()
                    .border(1.33f.dp, ArielColors.GoldLine.copy(alpha = 0.62f), CircleShape),
            )
        }
        SpeechBubble(
            text = text,
            variant = SpeechBubbleVariant.DOCK,
            onClick = onTap,
            modifier = Modifier.weight(1f),
        )
    }
}
