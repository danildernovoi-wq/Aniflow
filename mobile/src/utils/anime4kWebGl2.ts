import type { UpscaleMode } from '../types/anime';
import {
  ANIME4K_RESTORE_PASSES,
  ANIME4K_UPSCALE_PASSES,
  ANIME4K_VERT_ES300,
  ANIME4K_VERT_FLIP_Y_ES300,
} from './anime4kShaders';

export interface Anime4kWebStatus {
  active: boolean;
  outputHeight: number | null;
  fallbackReason?: string;
}

interface CompiledPass {
  program: any;
  tex0Loc: any;
  pt0Loc: any;
  tex1Loc: any;
  pt1Loc: any;
  size1Loc: any;
}

interface FboTarget {
  fbo: any;
  tex: any;
  width: number;
  height: number;
}

export class Anime4kWebGl2Upscaler {
  private video: any;
  private canvas: any;
  private gl: any = null;
  private mode: UpscaleMode = 'off';
  private onStatus?: (info: Anime4kWebStatus) => void;

  private vao: any = null;
  private vbo: any = null;
  private videoTex: any = null;
  private restorePasses: CompiledPass[] = [];
  private upscalePasses: CompiledPass[] = [];
  private upscalePass0NoFlip: CompiledPass | null = null;
  private targetA: FboTarget | null = null;
  private targetB: FboTarget | null = null;
  private targetRestored: FboTarget | null = null;

  private vfcHandle: number | null = null;
  private rafHandle: number | null = null;
  private lastVideoTime = -1;
  private lastOutputHeight: number | null = null;
  private initialized = false;
  private unavailable = false;
  private corsFailed = false;
  private destroyed = false;

  constructor(video: any, canvas: any, onStatus?: (info: Anime4kWebStatus) => void) {
    this.video = video;
    this.canvas = canvas;
    this.onStatus = onStatus;
  }

  private initGl(): boolean {
    if (this.initialized) return !this.unavailable && Boolean(this.gl);
    this.initialized = true;

    let gl: any = null;
    try {
      gl = this.canvas?.getContext?.('webgl2', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
        powerPreference: 'high-performance',
      });
    } catch {
      gl = null;
    }

    if (!gl || (typeof gl.isContextLost === 'function' && gl.isContextLost())) {
      this.unavailable = true;
      this.onStatus?.({ active: false, outputHeight: null, fallbackReason: 'WebGL2 недоступен' });
      return false;
    }

    const floatExt = gl.getExtension('EXT_color_buffer_float');
    if (!floatExt) {
      this.unavailable = true;
      this.onStatus?.({
        active: false,
        outputHeight: null,
        fallbackReason: 'Нет EXT_color_buffer_float',
      });
      return false;
    }

    this.gl = gl;

    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    this.vao = vao;
    this.vbo = vbo;

    this.videoTex = this.createLinearTex(gl);

    for (let i = 0; i < ANIME4K_RESTORE_PASSES.length; i++) {
      const vert = i === 0 ? ANIME4K_VERT_FLIP_Y_ES300 : ANIME4K_VERT_ES300;
      const p = this.compilePass(vert, ANIME4K_RESTORE_PASSES[i], `restore_p${i}`);
      if (!p) {
        this.unavailable = true;
        this.onStatus?.({ active: false, outputHeight: null, fallbackReason: 'Ошибка шейдера' });
        return false;
      }
      this.restorePasses.push(p);
    }

    for (let i = 0; i < ANIME4K_UPSCALE_PASSES.length; i++) {
      const vert = i === 0 ? ANIME4K_VERT_FLIP_Y_ES300 : ANIME4K_VERT_ES300;
      const p = this.compilePass(vert, ANIME4K_UPSCALE_PASSES[i], `upscale_p${i}`);
      if (!p) {
        this.unavailable = true;
        this.onStatus?.({ active: false, outputHeight: null, fallbackReason: 'Ошибка шейдера' });
        return false;
      }
      this.upscalePasses.push(p);
    }

    this.upscalePass0NoFlip = this.compilePass(
      ANIME4K_VERT_ES300,
      ANIME4K_UPSCALE_PASSES[0],
      'upscale_p0_noflip'
    );
    if (!this.upscalePass0NoFlip) {
      this.unavailable = true;
      this.onStatus?.({ active: false, outputHeight: null, fallbackReason: 'Ошибка шейдера' });
      return false;
    }

    return true;
  }

  private createLinearTex(gl: any): any {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return tex;
  }

  private compileShader(type: number, src: string, label: string): any {
    const gl = this.gl;
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.warn(`[Anime4kWebGL2] Compile failed (${label}):`, gl.getShaderInfoLog?.(sh) || '');
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  private compilePass(vertSrc: string, fragSrc: string, label: string): CompiledPass | null {
    const gl = this.gl;
    const vs = this.compileShader(gl.VERTEX_SHADER, vertSrc, `${label}_vs`);
    const fs = this.compileShader(gl.FRAGMENT_SHADER, fragSrc, `${label}_fs`);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return null;
    }
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.bindAttribLocation(program, 0, 'a_pos');
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.warn(`[Anime4kWebGL2] Link failed (${label}):`, gl.getProgramInfoLog?.(program) || '');
      gl.deleteProgram(program);
      return null;
    }
    return {
      program,
      tex0Loc: gl.getUniformLocation(program, 'u_tex0'),
      pt0Loc: gl.getUniformLocation(program, 'u_pt0'),
      tex1Loc: gl.getUniformLocation(program, 'u_tex1'),
      pt1Loc: gl.getUniformLocation(program, 'u_pt1'),
      size1Loc: gl.getUniformLocation(program, 'u_size1'),
    };
  }

  private ensureTarget(existing: FboTarget | null, width: number, height: number): FboTarget | null {
    const gl = this.gl;
    if (existing && existing.width === width && existing.height === height) return existing;
    if (existing) {
      gl.deleteFramebuffer(existing.fbo);
      gl.deleteTexture(existing.tex);
    }
    const tex = this.createLinearTex(gl);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) {
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(tex);
      return null;
    }
    return { fbo, tex, width, height };
  }

  private runPass(
    pass: CompiledPass,
    tex0: any,
    tex0W: number,
    tex0H: number,
    tex1: any,
    tex1W: number,
    tex1H: number,
    destFbo: any,
    vpW: number,
    vpH: number
  ): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, destFbo);
    gl.viewport(0, 0, vpW, vpH);
    gl.useProgram(pass.program);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex0);
    if (pass.tex0Loc) gl.uniform1i(pass.tex0Loc, 0);
    if (pass.pt0Loc) gl.uniform2f(pass.pt0Loc, 1 / tex0W, 1 / tex0H);

    if (tex1 && pass.tex1Loc) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, tex1);
      gl.uniform1i(pass.tex1Loc, 1);
      if (pass.pt1Loc) gl.uniform2f(pass.pt1Loc, 1 / tex1W, 1 / tex1H);
      if (pass.size1Loc) gl.uniform2f(pass.size1Loc, tex1W, tex1H);
    }

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  public resetForNewSource(): void {
    this.corsFailed = false;
    this.lastVideoTime = -1;
    this.lastOutputHeight = null;
  }

  public setMode(mode: UpscaleMode): void {
    if (this.destroyed) return;
    if (this.mode !== mode) this.lastOutputHeight = null;
    this.mode = mode;
    if (mode === 'off') {
      this.stopLoop();
      this.onStatus?.({ active: false, outputHeight: null });
      return;
    }
    if (this.corsFailed) return;
    if (!this.initGl()) return;
    this.startLoop();
    this.renderOnce();
  }

  public renderOnce(): void {
    if (this.destroyed || this.corsFailed || this.mode === 'off') return;
    if (!this.video || Number(this.video.readyState || 0) < 2) return;
    const srcW = Number(this.video.videoWidth || 0);
    const srcH = Number(this.video.videoHeight || 0);
    if (srcW < 2 || srcH < 2) return;
    if (!this.initGl() || !this.gl) return;

    const gl = this.gl;
    const outH = srcH < 900 ? Math.min(1080, srcH * 2) : srcH;
    const outW = srcH < 900 ? Math.max(2, Math.round((outH * srcW) / srcH)) : srcW;

    if (this.canvas.width !== outW || this.canvas.height !== outH) {
      this.canvas.width = outW;
      this.canvas.height = outH;
    }

    try {
      gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.video);
    } catch (err: any) {
      const name = String(err?.name || '');
      const msg = String(err?.message || '');
      if (name === 'SecurityError' || /tainted|cross-origin|cors/i.test(msg)) {
        this.corsFailed = true;
        this.stopLoop();
        this.onStatus?.({ active: false, outputHeight: null, fallbackReason: 'CORS' });
      }
      return;
    }

    this.targetA = this.ensureTarget(this.targetA, srcW, srcH);
    this.targetB = this.ensureTarget(this.targetB, srcW, srcH);
    if (!this.targetA || !this.targetB) {
      this.unavailable = true;
      this.stopLoop();
      this.onStatus?.({ active: false, outputHeight: null, fallbackReason: 'FBO RGBA16F' });
      return;
    }

    const a = this.targetA;
    const b = this.targetB;

    const runRestore = (destFbo: any, vpW: number, vpH: number) => {
      this.runPass(this.restorePasses[0], this.videoTex, srcW, srcH, null, 0, 0, a.fbo, srcW, srcH);
      this.runPass(this.restorePasses[1], a.tex, srcW, srcH, null, 0, 0, b.fbo, srcW, srcH);
      this.runPass(this.restorePasses[2], b.tex, srcW, srcH, null, 0, 0, a.fbo, srcW, srcH);
      this.runPass(this.restorePasses[3], this.videoTex, srcW, srcH, a.tex, srcW, srcH, destFbo, vpW, vpH);
    };

    const runUpscale = (
      sourceTex: any,
      fromFbo: boolean,
      destFbo: any,
      vpW: number,
      vpH: number
    ) => {
      const p0 = fromFbo && this.upscalePass0NoFlip ? this.upscalePass0NoFlip : this.upscalePasses[0];
      this.runPass(p0, sourceTex, srcW, srcH, null, 0, 0, a.fbo, srcW, srcH);
      this.runPass(this.upscalePasses[1], a.tex, srcW, srcH, null, 0, 0, b.fbo, srcW, srcH);
      this.runPass(this.upscalePasses[2], b.tex, srcW, srcH, null, 0, 0, a.fbo, srcW, srcH);
      this.runPass(this.upscalePasses[3], a.tex, srcW, srcH, null, 0, 0, b.fbo, srcW, srcH);
      this.runPass(this.upscalePasses[4], sourceTex, srcW, srcH, b.tex, srcW, srcH, destFbo, vpW, vpH);
    };

    if (srcH < 900) {
      if (this.mode === 'max') {
        this.targetRestored = this.ensureTarget(this.targetRestored, srcW, srcH);
        if (this.targetRestored) {
          runRestore(this.targetRestored.fbo, srcW, srcH);
          runUpscale(this.targetRestored.tex, true, null, outW, outH);
        } else {
          runUpscale(this.videoTex, false, null, outW, outH);
        }
      } else {
        runUpscale(this.videoTex, false, null, outW, outH);
      }
    } else {
      runRestore(null, outW, outH);
    }

    this.lastVideoTime = Number(this.video.currentTime || 0);
    if (this.lastOutputHeight !== outH) {
      this.lastOutputHeight = outH;
      this.onStatus?.({ active: true, outputHeight: outH });
    }
  }

  private startLoop(): void {
    this.stopLoop();
    const v = this.video;
    if (!v || this.destroyed || this.mode === 'off') return;

    if (typeof v.requestVideoFrameCallback === 'function') {
      const onFrame = () => {
        if (this.destroyed || this.mode === 'off' || this.corsFailed) return;
        this.renderOnce();
        this.vfcHandle = v.requestVideoFrameCallback(onFrame);
      };
      this.vfcHandle = v.requestVideoFrameCallback(onFrame);
      return;
    }

    if (typeof requestAnimationFrame === 'function') {
      const tick = () => {
        if (this.destroyed || this.mode === 'off' || this.corsFailed) return;
        const t = Number(v.currentTime || 0);
        if (t !== this.lastVideoTime) this.renderOnce();
        this.rafHandle = requestAnimationFrame(tick);
      };
      this.rafHandle = requestAnimationFrame(tick);
    }
  }

  private stopLoop(): void {
    const v = this.video;
    if (this.vfcHandle !== null && v && typeof v.cancelVideoFrameCallback === 'function') {
      try { v.cancelVideoFrameCallback(this.vfcHandle); } catch {}
    }
    this.vfcHandle = null;
    if (this.rafHandle !== null && typeof cancelAnimationFrame === 'function') {
      try { cancelAnimationFrame(this.rafHandle); } catch {}
    }
    this.rafHandle = null;
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stopLoop();
    const gl = this.gl;
    if (gl) {
      try {
        [this.targetA, this.targetB, this.targetRestored].forEach((t) => {
          if (t) {
            gl.deleteFramebuffer(t.fbo);
            gl.deleteTexture(t.tex);
          }
        });
        if (this.videoTex) gl.deleteTexture(this.videoTex);
        if (this.vbo) gl.deleteBuffer(this.vbo);
        if (this.vao) gl.deleteVertexArray(this.vao);
        this.restorePasses.forEach((p) => gl.deleteProgram(p.program));
        this.upscalePasses.forEach((p) => gl.deleteProgram(p.program));
        if (this.upscalePass0NoFlip) gl.deleteProgram(this.upscalePass0NoFlip.program);
      } catch {}
    }
    this.restorePasses = [];
    this.upscalePasses = [];
    this.upscalePass0NoFlip = null;
    this.targetA = null;
    this.targetB = null;
    this.targetRestored = null;
    this.gl = null;
  }
}
