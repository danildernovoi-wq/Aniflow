package com.aniflow.player.upscaler

import android.content.Context
import android.opengl.GLES30
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.util.Size
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.BaseGlShaderProgram
import androidx.media3.effect.GlEffect
import androidx.media3.effect.GlShaderProgram
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer

@OptIn(UnstableApi::class)
class Anime4kGlEffect(private val mode: String) : GlEffect {
    override fun toGlShaderProgram(context: Context, useHdr: Boolean): GlShaderProgram {
        return Anime4kShaderProgram(context.applicationContext, useHdr, mode)
    }

    override fun isNoOp(inputWidth: Int, inputHeight: Int): Boolean {
        return mode == "off" || inputWidth <= 0 || inputHeight <= 0
    }
}

@OptIn(UnstableApi::class)
private class Anime4kShaderProgram(
    private val context: Context,
    useHdr: Boolean,
    private val mode: String
) : BaseGlShaderProgram(useHdr, /* inputTexturePoolCapacity= */ 1) {

    private companion object {
        private const val TAG = "Anime4kGlEffect"

        private const val VERT_SHADER = """#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
    v_uv = (a_pos + 1.0) * 0.5;
    gl_Position = vec4(a_pos, 0.0, 1.0);
}
"""

        private const val FRAG_PASSTHROUGH = """#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex0;
out vec4 fragColor;
void main() {
    fragColor = texture(u_tex0, v_uv);
}
"""
    }

    private class CompiledPass(
        val program: Int,
        val posLoc: Int,
        val tex0Loc: Int,
        val pt0Loc: Int,
        val tex1Loc: Int,
        val pt1Loc: Int,
        val size1Loc: Int
    )

    private class FboTarget(
        val fbo: Int,
        val tex: Int,
        val width: Int,
        val height: Int
    )

    private var inW = 0
    private var inH = 0
    private var outW = 0
    private var outH = 0

    private var initialized = false
    private var fallbackPassthrough = false

    private var vbo = 0
    private var vao = 0

    private var passCopy: CompiledPass? = null
    private val restorePasses = mutableListOf<CompiledPass>()
    private val upscalePasses = mutableListOf<CompiledPass>()

    private var targetA: FboTarget? = null
    private var targetB: FboTarget? = null
    private var targetRestored: FboTarget? = null

    private val prevFbo = IntArray(1)
    private val prevViewport = IntArray(4)
    private val prevVao = IntArray(1)
    private val prevProgram = IntArray(1)
    private val prevActiveTex = IntArray(1)

    override fun configure(inputWidth: Int, inputHeight: Int): Size {
        inW = inputWidth.coerceAtLeast(2)
        inH = inputHeight.coerceAtLeast(2)
        if (inH < 900) {
            outH = minOf(1080, inH * 2)
            outW = ((outH.toFloat() * inW.toFloat()) / inH.toFloat()).toInt().coerceAtLeast(2)
        } else {
            outW = inW
            outH = inH
        }
        return Size(outW, outH)
    }

    private fun ensureInitialized() {
        if (initialized) return
        initialized = true

        try {
            val quad = floatArrayOf(-1f, -1f, 1f, -1f, -1f, 1f, 1f, 1f)
            val bb = ByteBuffer.allocateDirect(quad.size * 4).order(ByteOrder.nativeOrder())
            val fb: FloatBuffer = bb.asFloatBuffer()
            fb.put(quad)
            fb.position(0)

            val vaoArr = IntArray(1)
            GLES30.glGenVertexArrays(1, vaoArr, 0)
            vao = vaoArr[0]

            val vboArr = IntArray(1)
            GLES30.glGenBuffers(1, vboArr, 0)
            vbo = vboArr[0]

            GLES30.glBindVertexArray(vao)
            GLES30.glBindBuffer(GLES30.GL_ARRAY_BUFFER, vbo)
            GLES30.glBufferData(GLES30.GL_ARRAY_BUFFER, quad.size * 4, fb, GLES30.GL_STATIC_DRAW)
            GLES30.glBindVertexArray(0)

            passCopy = compilePass(FRAG_PASSTHROUGH, "copy")
            if (passCopy == null) {
                fallbackPassthrough = true
                return
            }

            for (i in 0..3) {
                val src = loadAssetShader("shaders/anime4k/restore_p$i.glsl")
                val p = compilePass(src, "restore_p$i")
                if (p == null) {
                    Log.w(TAG, "Falling back to passthrough: restore_p$i failed")
                    fallbackPassthrough = true
                    return
                }
                restorePasses.add(p)
            }

            for (i in 0..4) {
                val src = loadAssetShader("shaders/anime4k/upscale_p$i.glsl")
                val p = compilePass(src, "upscale_p$i")
                if (p == null) {
                    Log.w(TAG, "Falling back to passthrough: upscale_p$i failed")
                    fallbackPassthrough = true
                    return
                }
                upscalePasses.add(p)
            }
        } catch (t: Throwable) {
            Log.e(TAG, "Anime4K GL init error, using passthrough", t)
            fallbackPassthrough = true
        }
    }

    private fun loadAssetShader(assetPath: String): String {
        context.assets.open(assetPath).use { input ->
            return input.bufferedReader(Charsets.UTF_8).readText()
        }
    }

    private fun compileShader(type: Int, source: String, label: String): Int {
        val shader = GLES30.glCreateShader(type)
        if (shader == 0) return 0
        GLES30.glShaderSource(shader, source)
        GLES30.glCompileShader(shader)
        val status = IntArray(1)
        GLES30.glGetShaderiv(shader, GLES30.GL_COMPILE_STATUS, status, 0)
        if (status[0] == 0) {
            Log.e(TAG, "Shader compile failed ($label): ${GLES30.glGetShaderInfoLog(shader)}")
            GLES30.glDeleteShader(shader)
            return 0
        }
        return shader
    }

    private fun compilePass(fragSource: String, label: String): CompiledPass? {
        val vs = compileShader(GLES30.GL_VERTEX_SHADER, VERT_SHADER, "${label}_vs")
        val fs = compileShader(GLES30.GL_FRAGMENT_SHADER, fragSource, "${label}_fs")
        if (vs == 0 || fs == 0) {
            if (vs != 0) GLES30.glDeleteShader(vs)
            if (fs != 0) GLES30.glDeleteShader(fs)
            return null
        }
        val prog = GLES30.glCreateProgram()
        GLES30.glAttachShader(prog, vs)
        GLES30.glAttachShader(prog, fs)
        GLES30.glBindAttribLocation(prog, 0, "a_pos")
        GLES30.glLinkProgram(prog)
        GLES30.glDeleteShader(vs)
        GLES30.glDeleteShader(fs)

        val status = IntArray(1)
        GLES30.glGetProgramiv(prog, GLES30.GL_LINK_STATUS, status, 0)
        if (status[0] == 0) {
            Log.e(TAG, "Program link failed ($label): ${GLES30.glGetProgramInfoLog(prog)}")
            GLES30.glDeleteProgram(prog)
            return null
        }
        return CompiledPass(
            program = prog,
            posLoc = 0,
            tex0Loc = GLES30.glGetUniformLocation(prog, "u_tex0"),
            pt0Loc = GLES30.glGetUniformLocation(prog, "u_pt0"),
            tex1Loc = GLES30.glGetUniformLocation(prog, "u_tex1"),
            pt1Loc = GLES30.glGetUniformLocation(prog, "u_pt1"),
            size1Loc = GLES30.glGetUniformLocation(prog, "u_size1")
        )
    }

    private fun ensureFbo(existing: FboTarget?, width: Int, height: Int): FboTarget? {
        if (existing != null && existing.width == width && existing.height == height) {
            return existing
        }
        deleteFbo(existing)

        val texArr = IntArray(1)
        GLES30.glGenTextures(1, texArr, 0)
        val tex = texArr[0]
        GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, tex)
        GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_S, GLES30.GL_CLAMP_TO_EDGE)
        GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_T, GLES30.GL_CLAMP_TO_EDGE)
        GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MIN_FILTER, GLES30.GL_LINEAR)
        GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MAG_FILTER, GLES30.GL_LINEAR)
        GLES30.glTexImage2D(
            GLES30.GL_TEXTURE_2D,
            0,
            GLES30.GL_RGBA16F,
            width,
            height,
            0,
            GLES30.GL_RGBA,
            GLES30.GL_HALF_FLOAT,
            null
        )

        val fboArr = IntArray(1)
        GLES30.glGenFramebuffers(1, fboArr, 0)
        val fbo = fboArr[0]
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, fbo)
        GLES30.glFramebufferTexture2D(
            GLES30.GL_FRAMEBUFFER,
            GLES30.GL_COLOR_ATTACHMENT0,
            GLES30.GL_TEXTURE_2D,
            tex,
            0
        )
        val complete = GLES30.glCheckFramebufferStatus(GLES30.GL_FRAMEBUFFER)
        if (complete != GLES30.GL_FRAMEBUFFER_COMPLETE) {
            Log.w(TAG, "RGBA16F FBO incomplete (status=$complete), falling back to passthrough")
            GLES30.glDeleteFramebuffers(1, intArrayOf(fbo), 0)
            GLES30.glDeleteTextures(1, intArrayOf(tex), 0)
            return null
        }
        return FboTarget(fbo, tex, width, height)
    }

    private fun deleteFbo(target: FboTarget?) {
        if (target == null) return
        GLES30.glDeleteFramebuffers(1, intArrayOf(target.fbo), 0)
        GLES30.glDeleteTextures(1, intArrayOf(target.tex), 0)
    }

    private fun runPass(
        pass: CompiledPass,
        tex0: Int,
        tex0W: Int,
        tex0H: Int,
        tex1: Int,
        tex1W: Int,
        tex1H: Int,
        destFbo: Int,
        vpX: Int,
        vpY: Int,
        vpW: Int,
        vpH: Int
    ) {
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, destFbo)
        GLES30.glViewport(vpX, vpY, vpW, vpH)
        GLES30.glUseProgram(pass.program)

        GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
        GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, tex0)
        if (pass.tex0Loc >= 0) GLES30.glUniform1i(pass.tex0Loc, 0)
        if (pass.pt0Loc >= 0) GLES30.glUniform2f(pass.pt0Loc, 1f / tex0W, 1f / tex0H)

        if (tex1 != 0 && pass.tex1Loc >= 0) {
            GLES30.glActiveTexture(GLES30.GL_TEXTURE1)
            GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, tex1)
            GLES30.glUniform1i(pass.tex1Loc, 1)
            if (pass.pt1Loc >= 0) GLES30.glUniform2f(pass.pt1Loc, 1f / tex1W, 1f / tex1H)
            if (pass.size1Loc >= 0) GLES30.glUniform2f(pass.size1Loc, tex1W.toFloat(), tex1H.toFloat())
        }

        GLES30.glBindVertexArray(vao)
        GLES30.glBindBuffer(GLES30.GL_ARRAY_BUFFER, vbo)
        GLES30.glEnableVertexAttribArray(pass.posLoc)
        GLES30.glVertexAttribPointer(pass.posLoc, 2, GLES30.GL_FLOAT, false, 0, 0)
        GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4)
    }

    private fun runRestoreChain(
        sourceTex: Int,
        destFbo: Int,
        vpX: Int,
        vpY: Int,
        vpW: Int,
        vpH: Int,
        a: FboTarget,
        b: FboTarget
    ) {
        runPass(restorePasses[0], sourceTex, inW, inH, 0, 0, 0, a.fbo, 0, 0, inW, inH)
        runPass(restorePasses[1], a.tex, inW, inH, 0, 0, 0, b.fbo, 0, 0, inW, inH)
        runPass(restorePasses[2], b.tex, inW, inH, 0, 0, 0, a.fbo, 0, 0, inW, inH)
        runPass(restorePasses[3], sourceTex, inW, inH, a.tex, inW, inH, destFbo, vpX, vpY, vpW, vpH)
    }

    private fun runUpscaleChain(
        sourceTex: Int,
        destFbo: Int,
        vpX: Int,
        vpY: Int,
        vpW: Int,
        vpH: Int,
        a: FboTarget,
        b: FboTarget
    ) {
        runPass(upscalePasses[0], sourceTex, inW, inH, 0, 0, 0, a.fbo, 0, 0, inW, inH)
        runPass(upscalePasses[1], a.tex, inW, inH, 0, 0, 0, b.fbo, 0, 0, inW, inH)
        runPass(upscalePasses[2], b.tex, inW, inH, 0, 0, 0, a.fbo, 0, 0, inW, inH)
        runPass(upscalePasses[3], a.tex, inW, inH, 0, 0, 0, b.fbo, 0, 0, inW, inH)
        runPass(upscalePasses[4], sourceTex, inW, inH, b.tex, inW, inH, destFbo, vpX, vpY, vpW, vpH)
    }

    override fun drawFrame(inputTexId: Int, presentationTimeUs: Long) {
        GLES30.glGetIntegerv(GLES30.GL_FRAMEBUFFER_BINDING, prevFbo, 0)
        GLES30.glGetIntegerv(GLES30.GL_VIEWPORT, prevViewport, 0)
        GLES30.glGetIntegerv(GLES30.GL_VERTEX_ARRAY_BINDING, prevVao, 0)
        GLES30.glGetIntegerv(GLES30.GL_CURRENT_PROGRAM, prevProgram, 0)
        GLES30.glGetIntegerv(GLES30.GL_ACTIVE_TEXTURE, prevActiveTex, 0)

        val destFbo = prevFbo[0]
        val vpX = prevViewport[0]
        val vpY = prevViewport[1]
        val vpW = if (prevViewport[2] > 0) prevViewport[2] else outW
        val vpH = if (prevViewport[3] > 0) prevViewport[3] else outH

        try {
            ensureInitialized()

            if (fallbackPassthrough || restorePasses.size != 4 || upscalePasses.size != 5) {
                passCopy?.let {
                    runPass(it, inputTexId, inW, inH, 0, 0, 0, destFbo, vpX, vpY, vpW, vpH)
                }
                return
            }

            targetA = ensureFbo(targetA, inW, inH)
            targetB = ensureFbo(targetB, inW, inH)
            val a = targetA
            val b = targetB
            if (a == null || b == null) {
                fallbackPassthrough = true
                passCopy?.let {
                    runPass(it, inputTexId, inW, inH, 0, 0, 0, destFbo, vpX, vpY, vpW, vpH)
                }
                return
            }

            if (inH < 900) {
                if (mode == "max") {
                    targetRestored = ensureFbo(targetRestored, inW, inH)
                    val restored = targetRestored
                    if (restored != null) {
                        runRestoreChain(inputTexId, restored.fbo, 0, 0, inW, inH, a, b)
                        runUpscaleChain(restored.tex, destFbo, vpX, vpY, vpW, vpH, a, b)
                    } else {
                        runUpscaleChain(inputTexId, destFbo, vpX, vpY, vpW, vpH, a, b)
                    }
                } else {
                    runUpscaleChain(inputTexId, destFbo, vpX, vpY, vpW, vpH, a, b)
                }
            } else {
                // Already 1080p: run official Restore_CNN_S at native resolution (1080p Ultra, zero wasted 4K downscale).
                runRestoreChain(inputTexId, destFbo, vpX, vpY, vpW, vpH, a, b)
            }
        } finally {
            GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, destFbo)
            GLES30.glViewport(vpX, vpY, vpW, vpH)
            GLES30.glBindVertexArray(prevVao[0])
            GLES30.glUseProgram(prevProgram[0])
            GLES30.glActiveTexture(prevActiveTex[0])
        }
    }

    override fun release() {
        try {
            deleteFbo(targetA)
            deleteFbo(targetB)
            deleteFbo(targetRestored)
            targetA = null
            targetB = null
            targetRestored = null

            passCopy?.let { GLES30.glDeleteProgram(it.program) }
            passCopy = null
            restorePasses.forEach { GLES30.glDeleteProgram(it.program) }
            restorePasses.clear()
            upscalePasses.forEach { GLES30.glDeleteProgram(it.program) }
            upscalePasses.clear()

            if (vbo != 0) {
                GLES30.glDeleteBuffers(1, intArrayOf(vbo), 0)
                vbo = 0
            }
            if (vao != 0) {
                GLES30.glDeleteVertexArrays(1, intArrayOf(vao), 0)
                vao = 0
            }
        } catch (t: Throwable) {
            Log.w(TAG, "Error releasing Anime4K GL resources", t)
        }
        super.release()
    }
}
