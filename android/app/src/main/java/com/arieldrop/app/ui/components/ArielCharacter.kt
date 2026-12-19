package com.arieldrop.app.ui.components

import android.content.Context
import android.graphics.BitmapFactory
import android.provider.Settings
import androidx.compose.animation.core.FastOutSlowInEasing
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
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.model.ArielExpression
import com.arieldrop.app.ui.theme.ArielColors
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

@Composable
fun ArielStandingCharacter(
    expression: ArielExpression,
    onTap: () -> Unit,
    modifier: Modifier = Modifier,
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
            initialValue = 6f,
            targetValue = -6f,
            animationSpec = infiniteRepeatable(
                animation = tween(durationMillis = 1800, easing = FastOutSlowInEasing),
                repeatMode = RepeatMode.Reverse,
            ),
            label = "ariel_standing_float_y",
        )
        value
    } else {
        0f
    }
    val interactionSource = remember { MutableInteractionSource() }
    val frame = modifier
        .aspectRatio(700f / 1024f, matchHeightConstraintsFirst = true)
        .graphicsLayer { translationY = floatOffsetDp.dp.toPx() }
        .testTag("ariel_standing")
        .clickable(
            interactionSource = interactionSource,
            indication = null,
            role = Role.Button,
            onClick = onTap,
        )
    if (image != null) {
        Image(
            bitmap = image,
            contentDescription = "아리엘",
            contentScale = ContentScale.Fit,
            alignment = Alignment.BottomStart,
            modifier = frame,
        )
    } else {
        Box(frame)
    }
}

@Composable
fun ArielPortraitDock(
    expression: ArielExpression,
    text: String,
    onTap: () -> Unit,
    modifier: Modifier = Modifier,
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
                val stroke = 1.dp.toPx()
                drawLine(
                    color = ArielColors.PanelBorder,
                    start = Offset(0f, stroke / 2f),
                    end = Offset(size.width, stroke / 2f),
                    strokeWidth = stroke,
                )
            }
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val frame = Modifier
            .testTag("portrait_image")
            .size(62.dp)
            .border(2.dp, ArielColors.GoldLine, CircleShape)
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onTap)
        if (image != null) {
            Image(
                bitmap = image,
                contentDescription = "아리엘",
                contentScale = ContentScale.Crop,
                modifier = frame,
            )
        } else {
            Box(frame)
        }
        Spacer(Modifier.width(8.dp))
        SpeechBubble(
            text = text,
            variant = SpeechBubbleVariant.DOCK,
            onClick = onTap,
            modifier = Modifier.weight(1f),
        )
    }
}
