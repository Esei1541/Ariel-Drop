package com.arieldrop.app.core.direct

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class DirectTransferActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val transferId = intent.getStringExtra(EXTRA_TRANSFER_ID)?.takeIf { it.isNotBlank() } ?: return
        val senderName = intent.getStringExtra(EXTRA_SENDER_NAME)
        when (intent.action) {
            ACTION_ACCEPT -> {
                DirectTransferNotifier.cancelNotification(context, transferId)
                DirectTransferReceiveWorker.enqueue(
                    context = context,
                    transferId = transferId,
                    isAutoReceive = false,
                    senderName = senderName,
                )
            }
            ACTION_REJECT -> {
                DirectTransferNotifier.cancelNotification(context, transferId)
                DirectTransferRejectWorker.enqueue(context, transferId)
            }
        }
    }

    companion object {
        const val ACTION_ACCEPT = "com.arieldrop.app.action.DIRECT_TRANSFER_ACCEPT"
        const val ACTION_REJECT = "com.arieldrop.app.action.DIRECT_TRANSFER_REJECT"
        const val EXTRA_TRANSFER_ID = "transfer_id"
        const val EXTRA_SENDER_NAME = "sender_name"
    }
}
