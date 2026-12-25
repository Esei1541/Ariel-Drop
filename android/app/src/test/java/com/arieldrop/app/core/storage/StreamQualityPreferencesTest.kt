package com.arieldrop.app.core.storage

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.arieldrop.app.core.video.StreamQualityPreference
import com.arieldrop.app.core.video.VideoNetworkType
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class StreamQualityPreferencesTest {
    private val context: Application = ApplicationProvider.getApplicationContext()
    private val prefs = context.getSharedPreferences("arieldrop_device_prefs", Context.MODE_PRIVATE)

    @Before
    fun setUp() {
        prefs.edit().clear().commit()
    }

    @Test
    fun startsWithTheDefaultOfEachNetwork() {
        val store = SharedPrefsDevicePreferencesStore(context)
        assertEquals(StreamQualityPreference.ORIGINAL, store.getStreamQuality(VideoNetworkType.WIFI))
        assertEquals(StreamQualityPreference.P720, store.getStreamQuality(VideoNetworkType.CELLULAR))
    }

    @Test
    fun keepsBothNetworksApartAcrossInstances() {
        SharedPrefsDevicePreferencesStore(context).apply {
            setStreamQuality(VideoNetworkType.WIFI, StreamQualityPreference.P1080)
            setStreamQuality(VideoNetworkType.CELLULAR, StreamQualityPreference.P360)
        }
        val reopened = SharedPrefsDevicePreferencesStore(context)
        assertEquals(StreamQualityPreference.P1080, reopened.getStreamQuality(VideoNetworkType.WIFI))
        assertEquals(StreamQualityPreference.P360, reopened.getStreamQuality(VideoNetworkType.CELLULAR))
    }

    @Test
    fun unknownStoredValueFallsBackToTheDefault() {
        prefs.edit().putString("stream_quality_cellular", "8k").commit()
        assertEquals(
            StreamQualityPreference.P720,
            SharedPrefsDevicePreferencesStore(context).getStreamQuality(VideoNetworkType.CELLULAR),
        )
    }
}
