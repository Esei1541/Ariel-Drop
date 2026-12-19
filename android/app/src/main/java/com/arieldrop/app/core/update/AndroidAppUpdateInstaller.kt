package com.arieldrop.app.core.update

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.arieldrop.app.core.contracts.AppUpdateInstaller
import java.io.File
import java.security.MessageDigest

class AndroidAppUpdateInstaller(
    private val appContext: Context,
) : AppUpdateInstaller {

    private val updatesDir: File
        get() = File(appContext.cacheDir, UPDATES_SUBDIR)

    override fun canRequestPackageInstalls(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
            appContext.packageManager.canRequestPackageInstalls()

    override fun apkFileFor(versionCode: Int): File =
        File(updatesDir, apkFileName(versionCode))

    override fun hasVerifiedApk(versionCode: Int, expectedSha256: String): Boolean {
        val file = apkFileFor(versionCode)
        if (!file.isFile || file.length() <= 0L) return false
        val expected = expectedSha256.trim().lowercase()
        if (expected.length != 64) return false
        return try {
            computeFileSha256(file) == expected
        } catch (_: Exception) {
            false
        }
    }

    override fun cleanupStaleApks(keepVersionCode: Int?) {
        val dir = updatesDir
        if (!dir.isDirectory) return
        val keepName = keepVersionCode?.let(::apkFileName)
        dir.listFiles()?.forEach { entry ->
            if (entry.isFile && entry.name != keepName) {
                entry.delete()
            }
        }
    }

    fun createInstallIntent(apkFile: File): Intent {
        val authority = "${appContext.packageName}.fileprovider"
        val contentUri = FileProvider.getUriForFile(appContext, authority, apkFile)
        return Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(contentUri, APK_MIME_TYPE)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
    }

    fun createUnknownSourcesSettingsIntent(): Intent =
        Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:${appContext.packageName}"),
        )

    companion object {
        private const val UPDATES_SUBDIR = "updates"
        private const val APK_MIME_TYPE = "application/vnd.android.package-archive"
        private const val BUFFER_SIZE = 64 * 1024

        fun apkFileName(versionCode: Int): String = "arieldrop-v$versionCode.apk"

        fun computeFileSha256(file: File): String {
            val digest = MessageDigest.getInstance("SHA-256")
            val buffer = ByteArray(BUFFER_SIZE)
            file.inputStream().use { stream ->
                while (true) {
                    val read = stream.read(buffer)
                    if (read < 0) break
                    if (read > 0) digest.update(buffer, 0, read)
                }
            }
            return digest.digest().joinToString("") { "%02x".format(it) }
        }
    }
}
