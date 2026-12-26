package com.arieldrop.app.ui.state

import com.arieldrop.app.core.model.NewValue
import com.arieldrop.app.core.model.ShareAddressDto
import com.arieldrop.app.core.model.ShareAddressMode
import com.arieldrop.app.core.model.ShareChange
import com.arieldrop.app.core.model.ShareDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ShareUiTest {
    private val hour = 3_600_000L
    private val new = ShareFormUiState("b1", "제목", 0L, fileCount = 1, totalSize = 1L)

    private fun share(max: Int?, used: Int, hasPassword: Boolean = false) = ShareDto(
        id = "sh1",
        code = "code",
        url = "https://files.example.com/share/code",
        bundleId = "b1",
        title = "제목",
        bundleCreatedAt = 0L,
        fileCount = 1,
        totalSize = 1L,
        createdAt = 0L,
        expiresAt = 5 * hour,
        maxDownloads = max,
        usedDownloads = used,
        hasPassword = hasPassword,
    )

    @Test
    fun aNewLinkLastsADayForOneDownload() {
        assertTrue(new.canSubmit)
        assertEquals(24 * hour, new.expiresAt(0L))
        assertEquals(86_400L, new.expiresInSec)
        assertEquals(1, new.maxDownloads)
    }

    @Test
    fun typedTimesReachThirtyDays() {
        val typed = new.copy(expiry = ShareExpiry.CUSTOM, expiryUnit = ShareExpiryUnit.DAYS)
        assertFalse("Nothing is typed", typed.canSubmit)
        assertFalse("Nothing typed is no mistake", typed.exceedsMaxExpiry)
        assertFalse(typed.copy(expiryInput = "0").canSubmit)
        assertEquals(2_592_000L, typed.copy(expiryInput = "30").expiresInSec)
        assertTrue(typed.copy(expiryInput = "30").canSubmit)
        assertTrue(typed.copy(expiryInput = "31").exceedsMaxExpiry)
        assertNull(typed.copy(expiryInput = "31").expiresAt(0L))
        assertTrue(typed.copy(expiryInput = "720", expiryUnit = ShareExpiryUnit.HOURS).canSubmit)
        assertFalse(typed.copy(expiryInput = "721", expiryUnit = ShareExpiryUnit.HOURS).canSubmit)
    }

    @Test
    fun typedLimitsReachNinetyNine() {
        val typed = new.copy(limit = ShareLimit.CUSTOM)
        assertFalse(typed.canSubmit)
        assertFalse(typed.copy(limitInput = "0").canSubmit)
        assertTrue(typed.copy(limitInput = "99").canSubmit)
        assertTrue(typed.copy(limitInput = "100").exceedsMaxDownloads)
        assertFalse(typed.copy(limitInput = "100").canSubmit)
        assertTrue(new.copy(limit = ShareLimit.UNLIMITED).canSubmit)
    }

    @Test
    fun aPasswordThatIsOnHasToBeTyped() {
        assertFalse(new.copy(passwordOn = true).canSubmit)
        assertTrue(new.copy(passwordOn = true, password = "1").canSubmit)
        val kept = share(5, 0, hasPassword = true).toForm()
        assertTrue("The stored one stays", kept.passwordOn && kept.canSubmit)
    }

    @Test
    fun aLimitCannotGoBelowWhatWasUsed() {
        val form = share(max = 5, used = 1).toForm()
        assertEquals(ShareExpiry.KEEP, form.expiry)
        assertEquals(5 * hour, form.expiresAt(hour))
        assertEquals(ShareLimit.FIVE_TIMES, form.limit)
        val once = form.copy(limit = ShareLimit.ONCE)
        assertTrue(once.isLimitBelowUsed)
        assertFalse(once.canSubmit)
        assertTrue("Counting starts again", once.copy(resetDownloads = true).canSubmit)
        assertTrue(form.copy(limit = ShareLimit.UNLIMITED).canSubmit)

        val usedUp = share(max = 1, used = 1).toForm()
        assertFalse("An unchanged limit is fine", usedUp.isLimitBelowUsed)
        assertTrue(usedUp.canSubmit)
        assertEquals("10", share(max = 10, used = 0).toForm().limitInput)
        assertEquals(ShareLimit.UNLIMITED, share(max = null, used = 3).toForm().limit)
    }

    @Test
    fun onlyChangesAreSent() {
        val form = share(max = 5, used = 1, hasPassword = true).toForm()
        assertEquals(ShareChange(), form.change())
        assertEquals(
            ShareChange(3_600L, NewValue(null), NewValue(null), resetDownloads = true),
            form.copy(
                expiry = ShareExpiry.ONE_HOUR,
                limit = ShareLimit.UNLIMITED,
                passwordOn = false,
                resetDownloads = true,
            ).change(),
        )
        assertEquals(ShareChange(password = NewValue("new")), form.copy(password = "new").change())
        assertEquals(
            "A password that never was is not removed",
            ShareChange(),
            share(max = 5, used = 1).toForm().change(),
        )
    }

    @Test
    fun onlyHttpsAddressesAreAccepted() {
        mapOf(
            "https://files.example.com/share" to "https://files.example.com/share",
            "  HTTPS://Files.Example.com/Share//  " to "https://files.example.com/Share",
            "https://files.example.com" to "https://files.example.com",
            "https://files.example.com:443/a/b/" to "https://files.example.com/a/b",
            "https://files.example.com:8443/s" to "https://files.example.com:8443/s",
            "https://[2001:db8::1]:8443/s" to "https://[2001:db8::1]:8443/s",
        ).forEach { (typed, stored) -> assertEquals(typed, stored, parseShareAddress(typed)) }
        listOf(
            "", "https://", "http://files.example.com/share", "files.example.com", "https://user@files.example.com",
            "https://files.example.com/share?x=1", "https://files.example.com/#a", "https://files.example.com/a b",
            "https://files.example.com:99999/",
        ).forEach { assertNull(it, parseShareAddress(it)) }
    }

    @Test
    fun theCardKnowsWhatCanBeSaved() {
        val default = ShareAddressUiState(
            ShareAddressDto(
                defaultUrl = "https://drop.example.com/share",
                mode = ShareAddressMode.DEFAULT,
                connectTarget = "http://127.0.0.1:8781",
            ),
            pickedTab = ShareAddressMode.CUSTOM,
        )
        assertFalse("Nothing to go back from", default.canSave)
        listOf("h", "https://", "HTTPS:/").forEach { assertFalse(it, default.copy(input = it).isInvalid) }
        assertTrue(default.copy(input = "http://files.example.com").isInvalid)
        assertTrue(default.copy(input = "https://files.example.com").canSave)

        val own = "https://files.example.com/share"
        val stored = default.address!!.copy(mode = ShareAddressMode.CUSTOM, customUrl = own, verified = true)
        val inUse = ShareAddressUiState(stored)
        assertEquals(ShareAddressMode.CUSTOM, inUse.tab)
        assertEquals(own, inUse.text)
        assertFalse(inUse.canSave)
        assertTrue("Empty goes back to the default", inUse.copy(input = " ").canSave)
        assertTrue("Unverified can be checked again", ShareAddressUiState(stored.copy(verified = false)).canSave)
        assertTrue(
            "A domain that is stored but not in use can be used again",
            ShareAddressUiState(stored.copy(mode = ShareAddressMode.DEFAULT), ShareAddressMode.CUSTOM).canSave,
        )
        assertFalse(inUse.copy(input = "$own/x", check = ShareAddressCheck.CHECKING).canSave)
    }
}
