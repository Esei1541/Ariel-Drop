package com.arieldrop.app.ui.components

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.model.TagSuggestion
import kotlin.math.roundToInt

private val MenuGap = 6.dp
private val MenuMaxHeight = 166.dp

/** One suggestion with the padding of the menu. Less room than this shows no menu. */
private val MenuMinHeight = 50.dp

/**
 * Connects a tag field in a scrolled form with the suggestions above it. They are drawn beside the scrolled
 * content instead of in a popup, so that the field keeps the focus and its keyboard.
 */
@Stable
internal class TagSuggestionAnchor {
    internal var screen: LayoutCoordinates? = null
    internal var area: LayoutCoordinates? = null
    internal var field: LayoutCoordinates? = null
    internal var menu: LayoutCoordinates? = null

    /** Whether the field is being typed in and nothing has closed the suggestions since. */
    var isOpen by mutableStateOf(false)

    var fieldBounds by mutableStateOf(Rect.Zero)
        private set

    internal fun updateFieldBounds() {
        val area = area?.takeIf { it.isAttached } ?: return
        val field = field?.takeIf { it.isAttached } ?: return
        fieldBounds = area.localBoundingBoxOf(field, clipBounds = false)
    }

    internal fun closeOnTouchBeside(position: Offset) {
        if (isOpen && !isInside(field, position) && !isInside(menu, position)) isOpen = false
    }

    private fun isInside(target: LayoutCoordinates?, position: Offset): Boolean {
        val screen = screen?.takeIf { it.isAttached } ?: return false
        if (target == null || !target.isAttached) return false
        return screen.localBoundingBoxOf(target).contains(position)
    }
}

/** For the whole screen: a touch beside the field and the menu closes the menu, and still does its own work. */
internal fun Modifier.tagSuggestionScreen(anchor: TagSuggestionAnchor): Modifier = this
    .onGloballyPositioned { anchor.screen = it }
    .pointerInput(anchor) {
        awaitEachGesture {
            anchor.closeOnTouchBeside(awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial).position)
        }
    }

/** For the box around the scrolled form, in which the menu is placed. */
internal fun Modifier.tagSuggestionArea(anchor: TagSuggestionAnchor): Modifier = onGloballyPositioned {
    anchor.area = it
    anchor.updateFieldBounds()
}

internal fun Modifier.tagSuggestionField(anchor: TagSuggestionAnchor): Modifier = this
    .onFocusChanged { anchor.isOpen = it.hasFocus }
    .onGloballyPositioned {
        anchor.field = it
        anchor.updateFieldBounds()
    }

/** Suggestions whose lower edge is right above the field. Placed at the top left of the area of [anchor]. */
@Composable
internal fun TagSuggestionOverlay(
    anchor: TagSuggestionAnchor,
    scrollState: ScrollState,
    suggestions: List<TagSuggestion>,
    onPick: (String) -> Unit,
) {
    LaunchedEffect(anchor, scrollState) {
        // Only a finger that scrolls: the form also moves on its own when the keyboard opens.
        scrollState.interactionSource.interactions.collect { if (it is DragInteraction.Start) anchor.isOpen = false }
    }
    val bounds = anchor.fieldBounds
    val density = LocalDensity.current
    val room = with(density) { bounds.top.toDp() } - MenuGap
    if (!anchor.isOpen || suggestions.isEmpty() || room < MenuMinHeight) return
    Box(
        modifier = Modifier
            .offset { IntOffset(bounds.left.roundToInt(), 0) }
            .width(with(density) { bounds.width.toDp() })
            .height(room),
        contentAlignment = Alignment.BottomStart,
    ) {
        TagSuggestionMenu(
            suggestions = suggestions,
            onPick = {
                anchor.isOpen = false
                onPick(it)
            },
            modifier = Modifier.onGloballyPositioned { anchor.menu = it },
            maxHeight = MenuMaxHeight,
        )
    }
}
