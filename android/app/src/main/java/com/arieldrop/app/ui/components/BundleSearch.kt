package com.arieldrop.app.ui.components

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.arieldrop.app.core.model.BundleSearchCategory
import com.arieldrop.app.core.model.TagSuggestion
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.cssShadow
import com.arieldrop.app.ui.theme.cssTextStyle

internal val SearchBarHeight = 44.dp

private val SearchShape = RoundedCornerShape(12.dp)

/** Category button, search field and clear button in one frame. Its menus are placed by the screen. */
@Composable
internal fun BundleSearchBar(
    state: ArielUiState,
    onIntent: (ArielIntent) -> Unit,
    modifier: Modifier = Modifier,
) {
    var focused by remember { mutableStateOf(false) }
    val focusRequests = remember { SearchFocusRequests(state.searchFocusTick) }
    val chevronAngle by animateFloatAsState(if (state.searchDropdownOpen) 180f else 0f, label = "search_chevron")

    // Only a change of the focus opens or closes the suggestions: a picked tag closes them while typing goes on.
    LaunchedEffect(focused) {
        val open = focused && state.searchCategory == BundleSearchCategory.TAG
        if (open != state.searchSuggestOpen) onIntent(ArielIntent.SetSearchSuggestOpen(open))
    }

    Row(
        modifier = modifier
            .testTag("bundle_search_bar")
            .fillMaxWidth()
            .height(SearchBarHeight)
            .clip(SearchShape)
            .background(ArielColors.FieldSurface)
            .border(
                1.1.dp,
                if (focused) ArielColors.GoldRoyal else ArielColors.GoldLine.copy(alpha = 0.38f),
                SearchShape,
            ),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            modifier = Modifier
                .testTag("search_category_btn")
                .width(84.dp)
                .fillMaxHeight()
                .clickable(role = Role.DropdownList) {
                    onIntent(ArielIntent.SetSearchDropdownOpen(!state.searchDropdownOpen))
                },
            horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterHorizontally),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ArielText(
                text = state.searchCategory.label,
                size = 13f,
                weight = FontWeight.Bold,
                color = ArielColors.InkSub,
                maxLines = 1,
            )
            ArielIconImage(
                icon = ArielIcon.CHEVRON_DOWN,
                color = ArielColors.InkSub,
                size = 14.dp,
                modifier = Modifier.graphicsLayer { rotationZ = chevronAngle },
            )
        }
        Box(
            Modifier
                .width(1.dp)
                .height(20.dp)
                .background(ArielColors.GoldLine.copy(alpha = 0.38f)),
        )
        ArielIconImage(
            icon = ArielIcon.SEARCH,
            color = ArielColors.InkMuted,
            size = 16.dp,
            modifier = Modifier.padding(start = 10.dp),
        )
        Box(
            Modifier
                .weight(1f)
                .fillMaxHeight()
                .onFocusChanged { focused = it.hasFocus },
        ) {
            if (state.searchCategory == BundleSearchCategory.TAG) {
                TagSearchEditor(
                    state = state,
                    onIntent = onIntent,
                    focused = focused,
                    focusRequests = focusRequests,
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(start = 8.dp),
                )
            } else {
                QueryField(state, onIntent)
            }
        }
        if (state.hasSearchInput) {
            ArielFramelessIconButton(
                contentDescription = "검색어 지우기",
                onClick = { onIntent(ArielIntent.ClearSearchQuery) },
                touchSize = 30.dp,
                modifier = Modifier
                    .padding(end = 6.dp)
                    .testTag("search_clear_btn"),
            ) {
                ArielIconImage(ArielIcon.CLOSE, ArielColors.InkMuted, 14.dp)
            }
        }
    }
}

/** The field of every category except the tags. */
@Composable
private fun QueryField(state: ArielUiState, onIntent: (ArielIntent) -> Unit) {
    val focusManager = LocalFocusManager.current
    BasicTextField(
        value = state.searchQuery,
        onValueChange = { onIntent(ArielIntent.SearchQueryChanged(it)) },
        singleLine = true,
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { focusManager.clearFocus() }),
        cursorBrush = SolidColor(ArielColors.GoldDeep),
        textStyle = cssTextStyle(13.5f),
        modifier = Modifier
            .testTag("bundle_search_input")
            .fillMaxSize(),
        decorationBox = { field ->
            Box(
                modifier = Modifier
                    .fillMaxHeight()
                    .padding(horizontal = 8.dp),
                contentAlignment = Alignment.CenterStart,
            ) {
                if (state.searchQuery.isEmpty()) {
                    ArielText(
                        text = state.searchCategory.placeholder,
                        size = 13.5f,
                        color = Color(0xFF757575),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                field()
            }
        },
    )
}

private fun Modifier.menuSurface(): Modifier = this
    .cssShadow(SearchShape, 8.dp, 22.dp, ArielColors.ShadowGold.copy(alpha = 0.18f))
    .clip(SearchShape)
    .background(ArielColors.FieldSurface)
    .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.42f), SearchShape)

@Composable
internal fun SearchCategoryMenu(
    selected: BundleSearchCategory,
    onPick: (BundleSearchCategory) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier
            .testTag("search_category_menu")
            .width(136.dp)
            .menuSurface()
            .padding(6.dp),
    ) {
        BundleSearchCategory.entries.forEach { category ->
            val active = category == selected
            Row(
                modifier = Modifier
                    .testTag("search_category_${category.name}")
                    .fillMaxWidth()
                    .height(38.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(if (active) ArielColors.GoldTint else Color.Transparent)
                    .clickable(role = Role.Button) { onPick(category) }
                    .padding(horizontal = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ArielText(
                    text = category.label,
                    size = 13.5f,
                    weight = if (active) FontWeight.Bold else FontWeight.SemiBold,
                    color = if (active) ArielColors.GoldDeep else ArielColors.Ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (active) {
                    ArielIconImage(ArielIcon.CHECK, ArielColors.GoldDeep, 14.dp)
                }
            }
        }
    }
}

/** Known tags that contain the typed text, each with the number of its bundles. */
@Composable
internal fun TagSuggestionMenu(
    suggestions: List<TagSuggestion>,
    onPick: (String) -> Unit,
    modifier: Modifier = Modifier,
    maxHeight: Dp = 246.dp,
) {
    LazyColumn(
        modifier
            .testTag("tag_suggestion_menu")
            .fillMaxWidth()
            .heightIn(max = maxHeight)
            .menuSurface()
            .padding(6.dp),
    ) {
        items(suggestions, key = { it.tag }) { suggestion ->
            Row(
                modifier = Modifier
                    .testTag("tag_suggestion_${suggestion.tag}")
                    .fillMaxWidth()
                    .height(38.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .clickable(role = Role.Button) { onPick(suggestion.tag) }
                    .padding(horizontal = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ArielIconImage(ArielIcon.TAG, ArielColors.GoldDeep, 14.dp)
                ArielText(
                    text = suggestion.tag,
                    size = 13.5f,
                    weight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                ArielText(
                    text = "${suggestion.count}",
                    size = 12f,
                    color = ArielColors.InkMuted,
                    tabular = true,
                    maxLines = 1,
                )
            }
        }
    }
}
