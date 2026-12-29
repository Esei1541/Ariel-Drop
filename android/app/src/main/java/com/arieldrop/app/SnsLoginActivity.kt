package com.arieldrop.app

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Build
import android.os.Bundle
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.lifecycleScope
import com.arieldrop.app.core.contracts.ArielAppDependencies
import com.arieldrop.app.core.contracts.ArielDependenciesRegistry
import com.arieldrop.app.core.createArielCoreDependencies
import com.arieldrop.app.core.model.ArielApiException
import com.arieldrop.app.core.model.DeviceStatus
import com.arieldrop.app.core.model.SnsSessionSaveRequest
import com.arieldrop.app.core.network.snsErrorMessage
import com.arieldrop.app.core.sns.SnsLoginCookies
import com.arieldrop.app.core.sns.SnsLoginProvider
import com.arieldrop.app.ui.components.ArielFramelessIconButton
import com.arieldrop.app.ui.components.ArielIcon
import com.arieldrop.app.ui.components.ArielIconImage
import com.arieldrop.app.ui.components.ArielSpinner
import com.arieldrop.app.ui.screens.InnerTitle
import com.arieldrop.app.ui.theme.ArielColors
import com.arieldrop.app.ui.theme.ArielText
import com.arieldrop.app.ui.theme.ArielTheme
import com.arieldrop.app.ui.theme.PillShape
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

private const val COOKIE_POLL_MS = 500L

/**
 * A login page of X or Pixiv. Once the login cookies appear they are sent to the server, and the window
 * closes. The cookies are never shown or logged, and nothing of the login stays on the device.
 */
class SnsLoginActivity : ComponentActivity() {
    private var webView: WebView? = null
    private var isCleared = false
    private var lastDetectedSession: SnsSessionSaveRequest? = null
    private var address by mutableStateOf("")
    private var isSaving by mutableStateOf(false)
    private val login = CompletableDeferred<SnsSessionSaveRequest>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val barStyle = SystemBarStyle.light(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT)
        enableEdgeToEdge(statusBarStyle = barStyle, navigationBarStyle = barStyle)
        setResult(RESULT_CANCELED)

        val provider = SnsLoginProvider.of(intent.getStringExtra(EXTRA_PROVIDER))
        val deps = runCatching {
            (ArielDependenciesRegistry.factory ?: ::createArielCoreDependencies)(applicationContext)
        }.getOrNull()
        val storedUrl = deps?.preferencesStore?.getServerUrl()?.ifBlank { BuildConfig.DEFAULT_SERVER_URL }.orEmpty()
        val serverUrl = com.arieldrop.app.ui.state.ArielViewModel.normalizeServerUrl(storedUrl, BuildConfig.DEBUG) ?: storedUrl
        val registration = if (serverUrl.isBlank()) null else deps?.preferencesStore?.getDeviceRegistration(serverUrl)
        if (provider == null || deps == null || registration?.status != DeviceStatus.APPROVED) {
            finish()
            return
        }

        val view = createWebView().also { webView = it }
        address = displayedAddress(provider.loginUrl)
        setContent {
            ArielTheme {
                BackHandler {
                    if (!isSaving && view.canGoBack()) view.goBack() else finish()
                }
                LoginScreen(provider, view, address, isSaving, onClose = ::finish)
            }
        }
        // A session left from before would log in by itself and hand over the old account. Cookies are
        // looked at only once those are gone.
        clearBrowserData {
            if (webView !== view) return@clearBrowserData
            isCleared = true
            view.loadUrl(provider.loginUrl)
            lifecycleScope.launch {
                while (!login.isCompleted) {
                    delay(COOKIE_POLL_MS)
                    readSession(provider)
                }
            }
        }
        lifecycleScope.launch {
            val session = login.await()
            save(deps, serverUrl, registration.deviceId, provider, session)
        }
    }

    private fun readSession(provider: SnsLoginProvider) {
        if (!isCleared || login.isCompleted) return
        val cookies = CookieManager.getInstance()
        val detected = SnsLoginCookies.detect(provider, provider.cookieUrls.map { cookies.getCookie(it) })
        // Wait for two matching reads so X finishes rotating its guest ct0 and writing twid.
        if (detected != null && detected == lastDetectedSession) {
            login.complete(detected)
            return
        }
        lastDetectedSession = detected
    }

    private suspend fun save(
        deps: ArielAppDependencies,
        serverUrl: String,
        deviceId: String,
        provider: SnsLoginProvider,
        session: SnsSessionSaveRequest,
    ) {
        isSaving = true
        webView?.stopLoading()
        try {
            deps.backendClient.saveSnsSession(serverUrl, deviceId, provider.id, session)
            setResult(RESULT_OK)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val reason = (e as? ArielApiException)?.let { snsErrorMessage(it.code, provider.label) }
            setResult(
                RESULT_CANCELED,
                Intent().putExtra(EXTRA_ERROR, reason ?: "${provider.label} 로그인 정보를 저장하지 못했어요"),
            )
        }
        finish()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createWebView(): WebView = WebView(this).apply {
        layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
        )
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(this, true)
        webChromeClient = WebChromeClient()
        webViewClient = object : WebViewClient() {
            // Only web pages. A login page must not start other apps or read local files.
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                request.url.scheme != "https"

            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                address = displayedAddress(url)
            }

            override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
                address = displayedAddress(url)
            }
        }
    }

    /** Host and path only, as the query of a login page can hold tokens. */
    private fun displayedAddress(url: String): String =
        url.toHttpUrlOrNull()?.let { it.host + it.encodedPath.trimEnd('/') }.orEmpty()

    /** The app has no other web view, so all of its browser data belong to this window. */
    private fun clearBrowserData(then: () -> Unit) {
        WebStorage.getInstance().deleteAllData()
        CookieManager.getInstance().removeAllCookies {
            CookieManager.getInstance().flush()
            then()
        }
    }

    override fun onDestroy() {
        webView?.let { view ->
            webView = null
            view.stopLoading()
            view.destroy()
            if (!isChangingConfigurations) clearBrowserData {}
        }
        super.onDestroy()
    }

    companion object {
        private const val EXTRA_PROVIDER = "com.arieldrop.app.EXTRA_SNS_PROVIDER"
        const val EXTRA_ERROR = "com.arieldrop.app.EXTRA_SNS_LOGIN_ERROR"

        fun createIntent(context: Context, provider: SnsLoginProvider): Intent =
            Intent(context, SnsLoginActivity::class.java).putExtra(EXTRA_PROVIDER, provider.id)
    }
}

@Composable
private fun LoginScreen(
    provider: SnsLoginProvider,
    webView: WebView,
    address: String,
    isSaving: Boolean,
    onClose: () -> Unit,
) {
    Box(
        Modifier
            .fillMaxSize()
            .background(Color.White),
    ) {
        Column(
            Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.safeDrawing),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(52.dp)
                    .padding(horizontal = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ArielFramelessIconButton(
                    contentDescription = "닫기",
                    onClick = onClose,
                    modifier = Modifier.testTag("sns_login_close_button"),
                ) {
                    ArielIconImage(ArielIcon.CLOSE, ArielColors.GoldDeep, 21.dp)
                }
                InnerTitle("${provider.label} 로그인")
            }
            ArielText(
                text = address,
                size = 12.5f,
                color = Color(0xFF4A5157),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .padding(horizontal = 14.dp, vertical = 8.dp)
                    .fillMaxWidth()
                    .background(Color(0xFFF1F3F4), PillShape)
                    .padding(horizontal = 13.dp, vertical = 8.dp)
                    .testTag("sns_login_address"),
            )
            AndroidView(
                factory = {
                    webView.apply {
                        layoutParams = ViewGroup.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT,
                        )
                    }
                },
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
            )
        }
        if (isSaving) SavingOverlay()
    }
}

@Composable
private fun SavingOverlay() {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0x6B181216))
            // The page below must not take another tap.
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {}
            .testTag("sns_login_saving"),
        contentAlignment = Alignment.Center,
    ) {
        val shape = RoundedCornerShape(22.dp)
        Column(
            modifier = Modifier
                .padding(24.dp)
                .background(Color(0xFFFFFEFA), shape)
                .border(1.dp, ArielColors.GoldLine.copy(alpha = 0.46f), shape)
                .padding(horizontal = 28.dp, vertical = 26.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            ArielSpinner(size = 40.dp)
            ArielText(
                text = "세션을 확인해 저장하고 있어요...",
                size = 15f,
                weight = FontWeight.Bold,
                align = TextAlign.Center,
            )
        }
    }
}
