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
    }

    @Volatile
    private var currentMode: String = "eco"

    private val mainHandler = Handler(Looper.getMainLooper())
    private val trackedViews = WeakHashMap<VideoView, Boolean>()
    private val lastAppliedByPlayerHash = WeakHashMap<Player, String>()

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
            lastAppliedByPlayerHash.clear()
        }
        super.invalidate()
    }

    override fun onVideoViewRegistered(videoView: VideoView, allVideoViews: Collection<VideoView>) {
        mainHandler.post {
            trackedViews[videoView] = true
            allVideoViews.forEach { trackedViews[it] = true }
            applyModeToView(videoView, forceRefresh = false)
            // videoPlayer attaches asynchronously right after VideoView registration
            mainHandler.postDelayed({ applyModeToView(videoView, forceRefresh = false) }, 250L)
            mainHandler.postDelayed({ applyModeToView(videoView, forceRefresh = false) }, 750L)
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

    private fun applyModeToView(view: VideoView, forceRefresh: Boolean) {
        try {
            val exo: ExoPlayer = view.videoPlayer?.player ?: return
            val mode = currentMode
            val prev = lastAppliedByPlayerHash[exo]
            if (!forceRefresh && prev == mode) {
                return
            }
            val effects: List<Effect> = if (mode == "off") {
                emptyList()
            } else {
                listOf(Anime4kGlEffect(mode))
            }
            exo.setVideoEffects(effects)
            lastAppliedByPlayerHash[exo] = mode

            if (forceRefresh && exo.playbackState != Player.STATE_IDLE && exo.playbackState != Player.STATE_ENDED) {
                val pos = exo.currentPosition
                if (pos >= 0L) {
                    exo.seekTo(pos)
                }
            }
        } catch (t: Throwable) {
            Log.w(TAG, "Failed to apply Anime4K mode '$currentMode'", t)
        }
    }

    @ReactMethod
    fun setMode(mode: String, promise: Promise) {
        val next = normalizeMode(mode)
        currentMode = next
        mainHandler.post {
            trackedViews.keys.toList().forEach { view ->
                applyModeToView(view, forceRefresh = true)
            }
            promise.resolve(true)
        }
    }

    @ReactMethod
    fun applyNow(promise: Promise) {
        mainHandler.post {
            trackedViews.keys.toList().forEach { view ->
                applyModeToView(view, forceRefresh = false)
            }
            promise.resolve(true)
        }
    }
}
