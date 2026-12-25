import java.io.File
import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

val signingProps = Properties().apply {
    val signingFilePath = providers.gradleProperty("arielSigningFile").orNull
        ?: System.getenv("ARIEL_SIGNING_FILE")
        ?: File(System.getProperty("user.home"), ".config/ariel-drop/signing.properties").path
    val file = File(signingFilePath)
    if (file.isFile) {
        file.inputStream().use { load(it) }
    }
}

fun signingValue(envKey: String, propKey: String): String? =
    System.getenv(envKey)?.takeIf { it.isNotBlank() }
        ?: signingProps.getProperty(propKey)?.takeIf { it.isNotBlank() }

val releaseStoreFilePath = signingValue("ARIEL_KEYSTORE_PATH", "storeFile")
val releaseStorePassword = signingValue("ARIEL_KEYSTORE_PASSWORD", "storePassword")
val releaseKeyAlias = signingValue("ARIEL_KEY_ALIAS", "keyAlias")
val releaseKeyPassword = signingValue("ARIEL_KEY_PASSWORD", "keyPassword")
val hasReleaseSigning = releaseStoreFilePath != null &&
    File(releaseStoreFilePath).isFile &&
    releaseStorePassword != null &&
    releaseKeyAlias != null &&
    releaseKeyPassword != null

fun loadPropertiesIfExists(file: File): Properties = Properties().apply {
    if (file.isFile) {
        file.inputStream().use { load(it) }
    }
}

val androidLocalProps = loadPropertiesIfExists(rootProject.file("local.properties"))
val rootLocalProps = loadPropertiesIfExists(rootProject.file("../local.properties"))

fun escapeBuildConfigString(value: String): String =
    buildString(value.length + 2) {
        append('"')
        for (ch in value) {
            when (ch) {
                '\\' -> append("\\\\")
                '"' -> append("\\\"")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                else -> append(ch)
            }
        }
        append('"')
    }

val configuredDefaultServerUrl = (
    providers.gradleProperty("arielDefaultServerUrl").orNull
        ?: System.getenv("ARIEL_DEFAULT_SERVER_URL")
        ?: androidLocalProps.getProperty("ariel.defaultServerUrl")?.takeIf { it.isNotBlank() }
        ?: rootLocalProps.getProperty("ariel.defaultServerUrl")?.takeIf { it.isNotBlank() }
        ?: ""
    ).trim().trimEnd('/')
val hasConfiguredDefaultServerUrl = configuredDefaultServerUrl.isNotEmpty()

val hasGoogleServicesJson = file("google-services.json").isFile
if (hasGoogleServicesJson) {
    apply(plugin = "com.google.gms.google-services")
}

val configuredVersionCode = providers.gradleProperty("arielVersionCode").orNull?.toIntOrNull() ?: 26
val configuredVersionName = providers.gradleProperty("arielVersionName").orNull
    ?.takeIf { it.isNotBlank() } ?: "1.15.0"

android {
    namespace = "com.arieldrop.app"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.arieldrop.app"
        minSdk = 26
        targetSdk = 36
        versionCode = configuredVersionCode
        versionName = configuredVersionName
        buildConfigField(
            "String",
            "DEFAULT_SERVER_URL",
            escapeBuildConfigString(configuredDefaultServerUrl),
        )
        buildConfigField(
            "boolean",
            "HAS_DEFAULT_SERVER_URL",
            hasConfiguredDefaultServerUrl.toString(),
        )
        buildConfigField(
            "boolean",
            "HAS_FIREBASE_CONFIG",
            hasGoogleServicesJson.toString(),
        )
    }

    if (hasReleaseSigning) {
        signingConfigs {
            create("release") {
                storeFile = File(releaseStoreFilePath!!)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
        debug {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    sourceSets {
        getByName("main") {
            assets.directories.add("../../assets")
        }
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            all { test ->
                val renderDir = providers.gradleProperty("arielRenderDir").orNull
                    ?: System.getProperty("ariel.render.dir")
                if (!renderDir.isNullOrBlank()) {
                    test.systemProperty("ariel.render.dir", renderDir)
                }
            }
        }
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.foundation)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.okhttp)
    implementation(libs.androidx.media3.exoplayer)
    implementation(libs.androidx.media3.exoplayer.hls)
    implementation(libs.androidx.media3.datasource.okhttp)
    implementation(libs.androidx.work.runtime.ktx)
    implementation(libs.androidx.documentfile)
    implementation(libs.androidx.fragment)
    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.messaging)
    implementation(libs.commonmark)
    implementation(libs.commonmark.ext.gfm.tables)
    implementation(libs.commonmark.ext.gfm.strikethrough)

    debugImplementation(libs.androidx.compose.ui.tooling)
    debugImplementation(libs.androidx.compose.ui.test.manifest)

    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(libs.androidx.test.core)
    testImplementation(libs.androidx.compose.ui.test.junit4)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.okhttp.mockwebserver)
}
