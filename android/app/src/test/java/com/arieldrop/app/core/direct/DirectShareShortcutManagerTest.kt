package com.arieldrop.app.core.direct

import android.content.Context
import android.content.Intent
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.test.core.app.ApplicationProvider
import com.arieldrop.app.MainActivity
import com.arieldrop.app.core.model.DirectTransferTargetDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class DirectShareShortcutManagerTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val manager = DirectShareShortcutManager(context)

    private fun targets(vararg ids: String) = ids.map { DirectTransferTargetDto(it, "name-$it") }

    private fun dynamic(): List<ShortcutInfoCompat> =
        ShortcutManagerCompat.getDynamicShortcuts(context).sortedBy { it.rank }

    @Test
    fun publishesAtMostFourDevicesAsShareShortcuts() {
        manager.publish(targets("a", "b", "c", "d", "e", "f"))

        val published = dynamic()
        assertEquals(listOf("direct_target:a", "direct_target:b", "direct_target:c", "direct_target:d"), published.map { it.id })
        val first = published.first()
        assertEquals("name-a", first.shortLabel.toString())
        assertEquals("name-a", first.longLabel.toString())
        assertEquals(setOf(DirectShareShortcutManager.CATEGORY), first.categories)
        assertEquals(Intent.ACTION_VIEW, first.intent.action)
        assertEquals(MainActivity::class.java.name, first.intent.component?.className)
    }

    @Test
    fun aNewListReplacesTheOldOne() {
        manager.publish(targets("a", "b"))
        manager.publish(targets("c"))

        assertEquals(listOf("direct_target:c"), dynamic().map { it.id })
    }

    @Test
    fun clearingAndAnEmptyListLeaveNoShortcut() {
        manager.publish(targets("a", "b"))
        manager.clear()
        assertTrue(dynamic().isEmpty())

        manager.publish(targets("a"))
        manager.publish(emptyList())
        assertTrue(dynamic().isEmpty())
    }
}
