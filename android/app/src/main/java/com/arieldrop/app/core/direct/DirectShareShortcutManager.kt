package com.arieldrop.app.core.direct

import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.Person
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import com.arieldrop.app.MainActivity
import com.arieldrop.app.R
import com.arieldrop.app.core.contracts.DirectShareShortcuts
import com.arieldrop.app.core.model.DirectTransferTargetDto

/** Publishes each device a file can be sent to as a Direct Share entry of the share sheet. */
class DirectShareShortcutManager(context: Context) : DirectShareShortcuts {
    private val appContext = context.applicationContext

    override fun publish(targets: List<DirectTransferTargetDto>) {
        if (targets.isEmpty()) {
            clear()
            return
        }
        try {
            val limit = ShortcutManagerCompat.getMaxShortcutCountPerActivity(appContext).coerceIn(1, MAX_SHORTCUTS)
            val shortcuts = targets.take(limit).mapIndexed { rank, device -> shortcutFor(device, rank) }
            removeLongLived(keep = shortcuts.map { it.id }.toSet())
            ShortcutManagerCompat.setDynamicShortcuts(appContext, shortcuts)
        } catch (e: Exception) {
            Log.w(TAG, "Could not publish the direct share shortcuts", e)
        }
    }

    override fun clear() {
        try {
            removeLongLived(keep = emptySet())
            ShortcutManagerCompat.removeAllDynamicShortcuts(appContext)
        } catch (e: Exception) {
            Log.w(TAG, "Could not remove the direct share shortcuts", e)
        }
    }

    /** The system keeps a long-lived shortcut cached after it stops being dynamic, so it is removed by ID. */
    private fun removeLongLived(keep: Set<String>) {
        val flags = ShortcutManagerCompat.FLAG_MATCH_DYNAMIC or
            ShortcutManagerCompat.FLAG_MATCH_CACHED or
            ShortcutManagerCompat.FLAG_MATCH_PINNED
        val stale = ShortcutManagerCompat.getShortcuts(appContext, flags)
            .map { it.id }
            .filter { it.startsWith(SHORTCUT_ID_PREFIX) && it !in keep }
        if (stale.isNotEmpty()) ShortcutManagerCompat.removeLongLivedShortcuts(appContext, stale)
    }

    private fun shortcutFor(device: DirectTransferTargetDto, rank: Int): ShortcutInfoCompat =
        ShortcutInfoCompat.Builder(appContext, SHORTCUT_ID_PREFIX + device.id)
            .setShortLabel(device.name)
            .setLongLabel(device.name)
            .setLongLived(true)
            .setRank(rank)
            .setCategories(setOf(CATEGORY))
            .setPerson(Person.Builder().setName(device.name).setKey(device.id).build())
            .setIcon(IconCompat.createWithResource(appContext, R.mipmap.ic_launcher))
            // Only the launcher's long-press menu opens this; a share goes to the share target's activity.
            .setIntent(Intent(Intent.ACTION_VIEW).setClass(appContext, MainActivity::class.java))
            .build()

    companion object {
        const val SHARE_ACTIVITY_CLASS = "com.arieldrop.app.DirectTransferShareActivity"
        const val SHORTCUT_ID_PREFIX = "direct_target:"
        const val CATEGORY = "com.arieldrop.app.category.DIRECT_TRANSFER_TARGET"
        private const val MAX_SHORTCUTS = 4
        private const val TAG = "ArielDrop"
    }
}
