package com.aniflow.player.upscaler

import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.Effect
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import expo.modules.video.VideoView
import expo.modules.video.listeners.VideoManagerListener
import expo.modules.video.managers.VideoManager
import java.util.WeakHashMap

@OptIn(UnstableApi::class)
class Anime4kModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext), VideoManagerListener {

    companion object {
        private const val TAG = "Anime4kModule"

        @Volatile
        var liveMode: String = "eco"
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val trackedViews = WeakHashMap<VideoView, Boolean>()
    private val lastAppliedByPlayer = WeakHashMap<Player, String>()

    override fun getName(): String = "Anime4kUpscaler"

    override fun initialize() {
        super.initialize()
        mainHandler.post {
            try {
                VideoManager.registerListener(this)
            } catch (t: Throwable) {
                Log.w(TAG, "Failed to register VideoManagerListener", t)
            }
        }
    }

    override fun invalidate() {
        mainHandler.post {
            try {
                VideoManager.unregisterListener(this)
            } catch (_: Throwable) {}
            trackedViews.clear()
            lastAppliedByPlayer.clear()
        }
        super.invalidate()
    }

    override fun onVideoViewRegistered(videoView: VideoView, allVideoViews: Collection<VideoView>) {
        mainHandler.post {
            trackedViews[videoView] = true
            allVideoViews.forEach { trackedViews[it] = true }
            applyModeToViewIfIdle(videoView)
            // videoPlayer attaches asynchronously right after VideoView registration
            mainHandler.postDelayed({ applyModeToViewIfIdle(videoView) }, 120L)
            mainHandler.postDelayed({ applyModeToViewIfIdle(videoView) }, 350L)
        }
    }

    override fun onVideoViewUnregistered(videoView: VideoView, allVideoViews: Collection<VideoView>) {
        mainHandler.post {
            trackedViews.remove(videoView)
        }
    }

    private fun normalizeMode(raw: String?): String {
        return when (raw?.trim()?.lowercase()) {
            "off" -> "off"
            "max" -> "max"
            else -> "eco"
        }
    }

    /**
     * Media3 requires ExoPlayer.setVideoEffects() to be called BEFORE prepare() (STATE_IDLE).
     * Calling it mid-playback is unsupported and can freeze or ignore mode switches.
     * For already-prepared players, liveMode updates the shader per frame immediately,
     * and JS remounts VideoSurface cleanly when the user switches modes.
     */
    private fun applyModeToViewIfIdle(view: VideoView) {
        try {
            val exo: ExoPlayer = view.videoPlayer?.player ?: return
            val mode = liveMode
            if (exo.playbackState != Player.STATE_IDLE) {
                return
            }
            if (lastAppliedByPlayer[exo] == mode) {
                return
            }
            val effects: List<Effect> = if (mode == "off") {
                emptyList()
            } else {
                listOf(Anime4kGlEffect(mode))
            }
            exo.setVideoEffects(effects)
            lastAppliedByPlayer[exo] = mode
        } catch (t: Throwable) {
            Log.w(TAG, "Failed to apply Anime4K mode '$liveMode'", t)
        }
    }

    @ReactMethod
    fun setMode(mode: String, promise: Promise) {
        liveMode = normalizeMode(mode)
        mainHandler.post {
            trackedViews.keys.toList().forEach { view ->
                applyModeToViewIfIdle(view)
            }
            promise.resolve(true)
        }
    }

    @ReactMethod
    fun applyNow(promise: Promise) {
        mainHandler.post {
            trackedViews.keys.toList().forEach { view ->
                applyModeToViewIfIdle(view)
            }
            promise.resolve(true)
        }
    }
}
