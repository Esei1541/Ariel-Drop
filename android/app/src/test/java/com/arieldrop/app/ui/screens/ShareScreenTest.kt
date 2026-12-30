package com.arieldrop.app.ui.screens

import android.content.ClipboardManager
import android.graphics.Bitmap
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.unit.DpRect
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import com.arieldrop.app.core.model.ArielExpression
import com.arieldrop.app.core.model.BundleDto
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.DialogueLine
import com.arieldrop.app.core.model.DirectTransferDto
import com.arieldrop.app.core.model.DirectTransferStatus
import com.arieldrop.app.core.model.ServerCapacityDto
import com.arieldrop.app.core.model.ShareAddressDto
import com.arieldrop.app.core.model.ShareAddressMode
import com.arieldrop.app.core.model.ShareDto
import com.arieldrop.app.core.model.StorageDto
import com.arieldrop.app.ui.state.ArielIntent
import com.arieldrop.app.ui.state.ArielUiState
import com.arieldrop.app.ui.state.ScreenRoute
import com.arieldrop.app.ui.state.SettingsTab
import com.arieldrop.app.ui.state.SettingsUiState
import com.arieldrop.app.ui.state.ShareAddressCheck
import com.arieldrop.app.ui.state.ShareAddressUiState
import com.arieldrop.app.ui.state.ShareExpiry
import com.arieldrop.app.ui.state.ShareExpiryUnit
import com.arieldrop.app.ui.state.ShareFormUiState
import com.arieldrop.app.ui.state.ShareLimit
import com.arieldrop.app.ui.state.SharesUiState
import com.arieldrop.app.ui.state.TransferTab
import com.arieldrop.app.ui.state.toForm
import java.io.File
import java.time.LocalDateTime
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The samples of the design, shown at the time of the design. */
internal object ShareSamples {
    private const val MB = 1024L * 1024L
    const val DOMAIN = "https://files.example.com/share"
    const val DEFAULT_URL = "https://ariel.example.com:10000/share"

    private fun at(day: Int, hour: Int): Long =
        LocalDateTime.of(2026, 12, day, hour, 20).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()

    val now = at(25, 17)

    private fun share(
        id: String,
        code: String,
        title: String,
        files: Int,
        size: Double,
        expiresAt: Long,
        max: Int?,
        used: Int,
        hasPassword: Boolean = false,
    ) = ShareDto(
        id = id,
        code = code,
        url = "$DOMAIN/$code",
        bundleId = "b-$id",
        title = title,
        bundleCreatedAt = now,
        fileCount = files,
        totalSize = (size * MB).toLong(),
        createdAt = now,
        // Some seconds of the last minute are left.
        expiresAt = expiresAt + 30_000L,
        maxDownloads = max,
        usedDownloads = used,
        hasPassword = hasPassword,
    )

    val trip = share("sh1", "7Kq2xV9mTb", "주말 여행 사진 모음", 6, 88.4, at(26, 16), max = 5, used = 1)
    val papers = share("sh2", "Rw84nHc3Lz", "연말 정리 문서", 9, 9.0, at(31, 17), max = null, used = 2, hasPassword = true)
    val backup = share("sh3", "p6YdQ1sJ0e", "아리엘 캐릭터 시트 백업", 1, 5.4, at(25, 22), max = 1, used = 1)

    val list: SharesUiState get() = clock.copy(items = listOf(trip, papers, backup))
    val clock: SharesUiState get() = SharesUiState(clockOffsetMs = now + 1_000L - System.currentTimeMillis())

    val newForm = ShareFormUiState("b1", trip.title, now, trip.fileCount, trip.totalSize)
    val typedForm = newForm.copy(
        expiry = ShareExpiry.CUSTOM,
        expiryInput = "3",
        expiryUnit = ShareExpiryUnit.DAYS,
        limit = ShareLimit.CUSTOM,
        limitInput = "10",
        passwordOn = true,
        password = "1225",
    )

    val defaultAddress = ShareAddressDto(
        defaultUrl = DEFAULT_URL,
        mode = ShareAddressMode.DEFAULT,
        url = DEFAULT_URL,
        connectTarget = "http://127.0.0.1:8781",
    )
    val ownAddress = defaultAddress.copy(
        mode = ShareAddressMode.CUSTOM,
        customUrl = DOMAIN,
        verified = true,
        url = DOMAIN,
    )

    /** A new domain that is typed or checked while the default address is in use. */
    fun typed(text: String, check: ShareAddressCheck? = null) =
        ShareAddressUiState(defaultAddress, pickedTab = ShareAddressMode.CUSTOM, input = text, check = check)

    fun state(route: ScreenRoute, dialogue: String = "뭘 할래요?") = ArielUiState(
        route = route,
        dialogue = DialogueLine(ArielExpression.DEFAULT, dialogue),
        serverUrl = "https://drop.example.com",
        serverUrlInput = "https://drop.example.com",
        hasDefaultServerUrl = true,
        deviceNameInput = "Phone",
        registeredDeviceName = "Phone",
        deviceStatus = DeviceStatus.APPROVED,
        deviceId = "device-1",
        storages = listOf(StorageDto("s1", "기본", 0L, 30L shl 30, 30L shl 30, 0, 0, limitBytes = 30L shl 30)),
        serverCapacity = ServerCapacityDto(200L shl 30, 174L shl 30, 0L, 148L shl 30),
        pendingIncomingTransfers = listOf("in-1", "in-2").map {
            DirectTransferDto(
                id = it,
                senderName = "Tablet",
                targetDeviceId = "device-1",
                status = DirectTransferStatus.PENDING,
                totalSize = 1L,
                fileCount = 1,
                createdAt = now,
                expiresAt = now,
            )
        },
    )

    fun transfers(shares: SharesUiState) = state(ScreenRoute.INBOX).copy(
        transferTab = TransferTab.SHARE,
        shares = shares,
        dialogue = DialogueLine(ArielExpression.DEFAULT, "지금 밖으로 열어 둔 링크예요. 다 썼으면 닫아요."),
    )

    fun downloads(shares: SharesUiState = clock) = state(ScreenRoute.DOWNLOAD).copy(
        bundles = listOf(
            BundleDto(
                id = "b1",
                title = trip.title,
                totalSize = trip.totalSize,
                fileCount = trip.fileCount,
                createdAt = now,
                archiveUrl = "/api/v1/bundles/b1/archive",
            ),
        ),
        shares = shares,
    )

    fun settings(address: ShareAddressUiState) = state(ScreenRoute.SETTINGS).copy(
        shareAddress = address,
        settings = SettingsUiState(selectedTab = SettingsTab.SERVER),
    )
}

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w412dp-h915dp-xxhdpi")
class ShareScreenTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun render(initial: ArielUiState): Pair<MutableState<ArielUiState>, MutableList<ArielIntent>> {
        val holder = mutableStateOf(initial)
        val intents = mutableListOf<ArielIntent>()
        composeRule.setContent {
            ArielAppRoot(
                state = holder.value,
                onIntent = { intents += it },
                loadThumbnail = { null },
                safeInsets = WindowInsets(0.dp, 36.dp, 0.dp, 0.dp),
            )
        }
        composeRule.waitForIdle()
        return holder to intents
    }

    private fun MutableState<ArielUiState>.show(state: ArielUiState) {
        value = state
        composeRule.waitForIdle()
    }

    private fun node(tag: String) = composeRule.onNodeWithTag(tag, useUnmergedTree = true)

    private fun bounds(tag: String): DpRect = node(tag).getUnclippedBoundsInRoot()

    /** Left, top, width and height as the design has them. */
    private fun assertPlace(tag: String, left: Float, top: Float, width: Float, height: Float, tolerance: Float = 0.7f) {
        val place = bounds(tag)
        val actual = listOf(place.left, place.top, place.right - place.left, place.bottom - place.top).map { it.value }
        listOf(left, top, width, height).zip(actual).forEach { (expected, value) ->
            assertEquals("$tag is at $actual", expected, value, tolerance)
        }
    }

    private fun capture(name: String) {
        val directory = System.getProperty("ariel.render.dir")?.takeIf { it.isNotBlank() } ?: return
        val folder = File(directory).apply { mkdirs() }
        val bitmap = composeRule.onAllNodes(isRoot()).onLast().captureToImage().asAndroidBitmap()
        File(folder, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun clipboardText(): String? = ApplicationProvider.getApplicationContext<android.app.Application>()
        .getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.text?.toString()

    @Test
    fun everyBundleCanBeShared() {
        val (state, intents) = render(ShareSamples.downloads())
        val bookmark = bounds("bundle_bookmark_b1")
        assertPlace("bundle_more_btn_b1", bookmark.right.value + 2f, bookmark.top.value, 30f, 30f)
        node("bundle_more_btn_b1").performClick()
        node("bundle_share_btn_b1").performClick()
        assertEquals(listOf<ArielIntent>(ArielIntent.OpenShareForm(state.value.bundles.single())), intents)

        state.show(state.value.copy(isDeleteMode = true))
        node("bundle_more_btn_b1").assertDoesNotExist()
        node("bundle_share_btn_b1").assertDoesNotExist()
    }

    @Test
    fun theSheetMakesALink() {
        val (state, intents) = render(ShareSamples.downloads(ShareSamples.clock.copy(form = ShareSamples.newForm)))
        node("share_sheet_title").assertTextEquals("외부 공유")
        node("share_target_meta").assertTextEquals("6개, 88.4 MB")
        node("share_expiry_hint").assertTextEquals("2026-12-26 17:20까지")
        node("share_expiry_one_day").assertIsSelected()
        node("share_expiry_keep").assertDoesNotExist()
        node("share_limit_once").assertIsSelected()
        node("share_limit_hint").assertDoesNotExist()
        node("share_password_switch").assertIsOff()
        assertPlace("share_sheet", 0f, 526.88f, 412f, 388.13f, tolerance = 1.5f)
        assertPlace("share_expiry_one_hour", 20f, 651f, 88.5f, 38f)
        assertPlace("share_limit_custom", 303.5f, 735f, 88.5f, 38f)
        assertPlace("share_password_switch", 344f, 791f, 48f, 28f)
        assertPlace("share_form_submit", 174.67f, 841f, 217.33f, 46f)
        capture("share_new")

        node("share_expiry_custom").performClick()
        node("share_limit_unlimited").performClick()
        node("share_password_switch").performClick()
        node("share_form_submit").performClick()
        assertEquals(
            listOf(
                ArielIntent.SetShareExpiry(ShareExpiry.CUSTOM),
                ArielIntent.SetShareLimit(ShareLimit.UNLIMITED),
                ArielIntent.SetSharePasswordOn(true),
                ArielIntent.SubmitShareForm,
            ),
            intents,
        )

        state.show(ShareSamples.downloads(ShareSamples.clock.copy(form = ShareSamples.typedForm)))
        node("share_expiry_hint").assertTextEquals("2026-12-28 17:20까지")
        node("share_password_switch").assertIsOn()
        assertPlace("share_sheet", 0f, 370.88f, 412f, 544.13f, tolerance = 1.5f)
        assertPlace("share_expiry_input", 20f, 541f, 182f, 44f)
        assertPlace("share_unit_days", 304f, 544f, 88f, 38f)
        assertPlace("share_limit_input", 20f, 677f, 372f, 44f)
        assertPlace("share_password_input", 20f, 775f, 372f, 44f)
        node("share_password_input").assertIsFocused()
        capture("share_new_typed")

        val tooMuch = ShareSamples.typedForm.copy(expiryInput = "31", limitInput = "100", password = "")
        state.show(ShareSamples.downloads(ShareSamples.clock.copy(form = tooMuch)))
        node("share_expiry_hint").assertTextEquals("최대 30일")
        node("share_limit_hint").assertTextEquals("최대 99회")
        composeRule.onNodeWithText("비밀번호 입력", useUnmergedTree = true).assertIsDisplayed()
        node("share_form_submit").assertIsNotEnabled()

        state.show(
            ShareSamples.downloads(
                ShareSamples.clock.copy(form = ShareSamples.newForm.copy(errorMessage = "네트워크 오류가 발생했습니다")),
            ),
        )
        node("share_form_notice").assertIsDisplayed()
    }

    @Test
    fun aFieldThatWasNotOpenedByTouchHasNoFocus() {
        render(ShareSamples.downloads(ShareSamples.clock.copy(form = ShareSamples.typedForm)))
        listOf("share_expiry_input", "share_limit_input", "share_password_input").forEach {
            node(it).assertIsNotFocused()
        }
    }

    @Test
    fun aNewLinkCanBeCopied() {
        val created = ShareSamples.trip.copy(usedDownloads = 0, maxDownloads = 1)
        val (_, intents) = render(ShareSamples.downloads(ShareSamples.clock.copy(created = created)))
        node("share_sheet_title").assertTextEquals("링크를 만들었어요")
        composeRule.onNodeWithText("1 / 1회", useUnmergedTree = true).assertIsDisplayed()
        assertPlace("share_sheet", 0f, 567.14f, 412f, 347.86f, tolerance = 1.5f)
        assertPlace("share_created_icon", 183f, 600.14f, 46f, 46f)
        assertPlace("share_created_url", 20f, 721.27f, 372f, 46.25f)
        assertPlace("share_facts_sh1", 20f, 783.52f, 372f, 35.48f)
        assertPlace("share_created_copy", 174.67f, 841f, 217.33f, 46f)
        capture("share_created")

        composeRule.mainClock.autoAdvance = false
        node("share_created_copy").performClick()
        composeRule.mainClock.advanceTimeBy(100L)
        assertEquals(created.url, clipboardText())
        composeRule.onNodeWithTag("share_created_copy").assertTextEquals("복사됨")
        composeRule.mainClock.advanceTimeBy(1_700L)
        composeRule.onNodeWithTag("share_created_copy").assertTextEquals("링크 복사")
        composeRule.mainClock.autoAdvance = true
        node("share_sheet_close").performClick()
        assertEquals(listOf<ArielIntent>(ArielIntent.CloseShareSheet), intents)
    }

    @Test
    fun withoutAnAddressTheQuestionLeadsToTheSettings() {
        val (_, intents) = render(ShareSamples.downloads(ShareSamples.clock.copy(needsAddress = true)))
        node("share_address_notice_title").assertTextEquals("외부 공유 주소를 먼저 정해 주세요")
        assertPlace("share_address_notice", 42f, 363.59f, 328f, 187.8f, tolerance = 1f)
        composeRule.onNodeWithTag("share_address_notice_confirm").assertTextEquals("설정").performClick()
        node("share_address_notice_cancel").performClick()
        assertEquals(
            listOf(ArielIntent.OpenShareAddressSettings, ArielIntent.CloseShareAddressNotice),
            intents,
        )
        capture("share_no_address")
    }

    @Test
    fun theShareTabListsEveryLink() {
        val (state, intents) = render(ShareSamples.transfers(ShareSamples.list))
        node("screen_title").assertTextEquals("전송 목록")
        composeRule.onNodeWithTag("transfer_tab_share").assertIsSelected().assertTextEquals("공유", "3")
        composeRule.onNodeWithTag("transfer_tab_receive").assertTextEquals("수신", "2")
        assertPlace("transfer_tab_share", 16f, 90f, 186f, 38f)
        assertPlace("transfer_tab_receive", 210f, 90f, 186f, 38f)
        assertPlace("share_card_sh1", 16f, 138f, 380f, 233.88f)
        assertPlace("share_card_sh2", 16f, 383.88f, 380f, 233.88f)
        assertPlace("share_facts_sh1", 33f, 212.39f, 346f, 35.48f)
        assertPlace("share_link_sh1", 33f, 260.88f, 346f, 42f)
        assertPlace("share_link_sh1_copy", 340f, 264.88f, 34f, 34f)
        assertPlace("share_edit_sh1", 211f, 314.88f, 168f, 42f)
        node("share_left_sh1").assertTextEquals("23시간 남음")
        node("share_left_sh2").assertTextEquals("6일 남음")
        node("share_link_sh1_text").assertTextEquals("files.example.com/share/7Kq2xV9mTb")
        listOf("4 / 5회", "무제한").forEach {
            composeRule.onNodeWithText(it, useUnmergedTree = true).assertIsDisplayed()
        }
        capture("share_list")

        node("share_link_sh1_copy").performClick()
        composeRule.waitForIdle()
        assertEquals(ShareSamples.trip.url, clipboardText())
        node("share_edit_sh1").performClick()
        node("share_revoke_sh1").performClick()
        node("inbox_refresh_button").performClick()
        node("transfer_tab_receive").performClick()
        assertEquals(
            listOf(
                ArielIntent.EditShare("sh1"),
                ArielIntent.AskRevokeShare("sh1"),
                ArielIntent.RefreshTransfers,
                ArielIntent.SetTransferTab(TransferTab.RECEIVE),
            ),
            intents,
        )

        node("share_list").performScrollToNode(hasTestTag("share_card_sh3"))
        composeRule.onNodeWithText("횟수 소진", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithText("0 / 1회", useUnmergedTree = true).assertIsDisplayed()

        state.show(ShareSamples.transfers(ShareSamples.clock.copy(items = listOf(ShareSamples.trip.copy(url = null)))))
        node("share_link_sh1_text").assertTextEquals("외부 공유 주소 없음")
        node("share_link_sh1_copy").assertIsNotEnabled()

        state.show(ShareSamples.transfers(ShareSamples.list.copy(revokingIds = setOf("sh1"))))
        node("share_revoke_sh1").assertIsNotEnabled()

        state.show(ShareSamples.transfers(SharesUiState()))
        assertPlace("share_empty", 16f, 138f, 380f, bounds("share_empty").let { (it.bottom - it.top).value })
        composeRule.onNodeWithText("공유 중인 링크가 없어요", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithTag("transfer_tab_share").assertTextEquals("공유")
        capture("share_empty")
        state.show(ShareSamples.transfers(SharesUiState(isLoading = true)))
        composeRule.onNodeWithText("공유 목록을 불러오는 중이에요...", useUnmergedTree = true).assertIsDisplayed()
        node("inbox_refresh_button").assertIsNotEnabled()
        state.show(ShareSamples.transfers(SharesUiState(errorMessage = "네트워크 오류가 발생했습니다")))
        node("share_error_message").assertIsDisplayed()
    }

    @Test
    fun theSheetChangesALink() {
        fun editing(form: ShareFormUiState) = ShareSamples.transfers(ShareSamples.list.copy(form = form))
        val (state, intents) = render(editing(ShareSamples.backup.toForm()))
        node("share_sheet_title").assertTextEquals("공유 수정")
        node("share_expiry_keep").assertIsSelected()
        node("share_expiry_hint").assertTextEquals("2026-12-25 22:20까지")
        node("share_limit_hint").assertTextEquals("남은 횟수 0회")
        assertPlace("share_sheet", 0f, 468.88f, 412f, 446.13f, tolerance = 1.5f)
        assertPlace("share_expiry_keep", 20f, 593f, 69.6f, 38f)
        assertPlace("share_used", 20f, 725f, 372f, 48f)
        assertPlace("share_used_reset", 305f, 733f, 79f, 32f, tolerance = 1f)
        composeRule.onNodeWithTag("share_form_submit").assertTextEquals("저장").assertIsEnabled()
        capture("share_edit_used_up")
        node("share_used_reset").performClick()
        assertEquals(listOf<ArielIntent>(ArielIntent.ToggleShareReset), intents)

        state.show(editing(ShareSamples.backup.toForm().copy(resetDownloads = true)))
        node("share_used_count").assertTextEquals("0회")
        node("share_limit_hint").assertTextEquals("남은 횟수 1회")
        composeRule.onNodeWithTag("share_used_reset").assertTextEquals("되돌리기")

        state.show(editing(ShareSamples.trip.toForm().copy(limit = ShareLimit.ONCE)))
        node("share_limit_hint").assertTextEquals("이미 1회 받았어요")
        node("share_form_submit").assertIsNotEnabled()

        state.show(editing(ShareSamples.papers.toForm()))
        composeRule.onNodeWithText("바꿀 때만 입력", useUnmergedTree = true).assertIsDisplayed()
        node("share_limit_hint").assertDoesNotExist()

        state.show(editing(ShareSamples.trip.copy(usedDownloads = 0).toForm()))
        node("share_used_reset").assertDoesNotExist()
    }

    @Test
    fun revokingIsAskedFirst() {
        val (_, intents) = render(ShareSamples.transfers(ShareSamples.list.copy(revokeTarget = ShareSamples.trip)))
        node("share_revoke_alert_title").assertTextEquals("'주말 여행 사진 모음' 링크를 회수할까요?")
        node("share_revoke_alert_text").assertTextEquals("이 링크로는 더 이상 받을 수 없게 됩니다.")
        assertPlace("share_revoke_alert", 42f, 350.47f, 328f, 214.05f, tolerance = 1f)
        node("share_revoke_alert_confirm").performClick()
        node("share_revoke_alert_cancel").performClick()
        assertEquals(listOf(ArielIntent.ConfirmRevokeShare, ArielIntent.CancelRevokeShare), intents)
        capture("share_revoke")
    }

    @Test
    fun theSettingsCardShowsWhichAddressIsUsed() {
        val (state, intents) = render(ShareSamples.settings(ShareAddressUiState(ShareSamples.defaultAddress)))
        node("settings_share_card").performScrollTo()
        val card = bounds("settings_share_card")
        assertTrue("Below the storages", bounds("settings_storage_card").bottom <= card.top)
        assertTrue("Above the SNS login", card.bottom <= bounds("settings_sns_card").top)
        assertEquals(183f, (card.bottom - card.top).value, 0.7f)
        assertPlace("share_address_tab_default", 33f, card.top.value + 76f, 170f, 38f)
        assertPlace("share_default_url", 33f, card.top.value + 124f, 346f, 42f)
        composeRule.onNodeWithText(ShareSamples.DEFAULT_URL, useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithTag("share_address_status").assertTextEquals("연결됨")
        capture("share_address_default")
        node("share_address_tab_custom").performClick()
        assertEquals(listOf<ArielIntent>(ArielIntent.SetShareAddressTab(ShareAddressMode.CUSTOM)), intents)

        state.show(ShareSamples.settings(ShareAddressUiState(ShareSamples.defaultAddress.copy(defaultUrl = null, url = null))))
        composeRule.onNodeWithText("승인된 앱이 외부에서 접속하면 정해져요", useUnmergedTree = true).assertIsDisplayed()
        node("share_address_status").assertDoesNotExist()
        capture("share_address_unknown")

        state.show(ShareSamples.settings(ShareAddressUiState(ShareSamples.ownAddress)))
        composeRule.onNodeWithTag("share_address_status").assertTextEquals("연결됨")
        composeRule.onNodeWithTag("share_address_save").assertTextEquals("저장").assertIsNotEnabled()
        val top = bounds("settings_share_card").top.value
        assertPlace("share_address_input", 33f, top + 124f, 250f, 42f)
        assertPlace("share_address_save", 291f, top + 124f, 88f, 42f)

        state.show(ShareSamples.settings(ShareAddressUiState(ShareSamples.ownAddress.copy(verified = false))))
        composeRule.onNodeWithTag("share_address_status").assertTextEquals("확인 불가")
        composeRule.onNodeWithTag("share_address_save").assertTextEquals("다시 확인").assertIsEnabled()

        state.show(ShareSamples.settings(ShareAddressUiState(errorMessage = "네트워크 오류가 발생했습니다")))
        node("share_address_error").assertIsDisplayed()
        node("share_address_tab_default").assertDoesNotExist()

        state.show(state.value.copy(deviceStatus = DeviceStatus.PENDING))
        node("settings_share_card").assertDoesNotExist()
    }

    @Test
    fun aDomainIsTypedCheckedAndKept() {
        val (state, intents) = render(ShareSamples.settings(ShareSamples.typed("")))
        node("share_address_save").assertIsNotEnabled()
        node("share_address_input").performTextReplacement("https://a")
        assertEquals(listOf<ArielIntent>(ArielIntent.ShareAddressInputChanged("https://a")), intents)

        state.show(ShareSamples.settings(ShareSamples.typed("http://files.example.com/share")))
        node("share_address_hint").assertTextEquals("https 주소를 입력해 주세요")
        node("share_address_save").assertIsNotEnabled()
        node("share_address_status").assertDoesNotExist()

        intents.clear()
        state.show(ShareSamples.settings(ShareSamples.typed(ShareSamples.DOMAIN)))
        node("share_address_save").performClick()
        node("share_address_input").performImeAction()
        assertEquals(listOf<ArielIntent>(ArielIntent.SaveShareAddress, ArielIntent.SaveShareAddress), intents)

        state.show(ShareSamples.settings(ShareSamples.typed(ShareSamples.DOMAIN, ShareAddressCheck.CHECKING)))
        composeRule.onNodeWithTag("share_address_status").assertTextEquals("확인 중")
        composeRule.onNodeWithTag("share_address_save").assertTextEquals("확인 중").assertIsNotEnabled()

        intents.clear()
        state.show(ShareSamples.settings(ShareSamples.typed(ShareSamples.DOMAIN, ShareAddressCheck.PRIVATE)))
        composeRule.onNodeWithTag("share_address_status").assertTextEquals("연결 불가")
        composeRule.onNodeWithTag("share_address_save").assertTextEquals("다시 확인").assertIsEnabled()
        composeRule.onNodeWithText("외부에서 접속할 수 없는 주소예요", useUnmergedTree = true).assertIsDisplayed()
        val card = bounds("settings_share_card")
        assertEquals("The answer is scrolled into view", 363f, (card.bottom - card.top).value, 0.7f)
        assertPlace("share_address_failure", 33f, card.top.value + 176f, 346f, 170f)
        assertPlace("share_connect_target", 48f, card.top.value + 239f, 316f, 42f)
        assertPlace("share_address_keep", 48f, card.top.value + 291f, 316f, 40f)
        node("share_address_keep").assertIsDisplayed()
        capture("share_address_private")
        node("share_connect_target_copy").performClick()
        composeRule.waitForIdle()
        assertEquals("http://127.0.0.1:8781", clipboardText())
        node("share_address_keep").performClick()
        assertEquals(listOf<ArielIntent>(ArielIntent.KeepShareAddress), intents)

        val stored = ShareAddressUiState(ShareSamples.ownAddress.copy(verified = false), check = ShareAddressCheck.OTHER)
        state.show(ShareSamples.settings(stored))
        composeRule.onNodeWithText("이 서버로 연결되지 않는 주소예요", useUnmergedTree = true).assertIsDisplayed()
        node("share_address_keep").assertDoesNotExist()
    }

    @Test
    fun theQuestionForAnAddressOpensTheField() {
        render(ShareSamples.settings(ShareSamples.typed("").copy(focusInput = true)))
        node("share_address_input").assertIsFocused().assertIsDisplayed()
    }

    @Test
    fun timeLeftIsRoundedDown() {
        val minute = 60_000L
        mapOf(
            -minute to "0분 남음",
            59 * minute + 59_999 to "59분 남음",
            60 * minute to "1시간 남음",
            72 * 60 * minute - 1 to "71시간 남음",
            72 * 60 * minute to "3일 남음",
        ).forEach { (left, text) -> assertEquals(text, shareTimeLeft(left, 0L)) }
    }
}
