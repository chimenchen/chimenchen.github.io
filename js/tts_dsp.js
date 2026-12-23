/*
 * 語音後處理（校聲）與重採樣，22050 Hz 單聲道。
 * 由 zhongwen_speak.js 在「實時播放」與「離線 WAV 導出」兩條路徑共用，保證聽感一致。
 *
 * 對外介面（globalThis.TtsDsp）：
 *   monoFromInterleaved(samples)            eSpeakNG 交錯雙聲道 → 單聲道
 *   StreamDsp(sampleRate).process(chunk)    後處理鏈（逐塊、帶狀態）：HPF 80 Hz →
 *                                           low shelf +2 dB @220 → peaking -3 dB @2.7k →
 *                                           high shelf -1.5 dB @6k → 輕壓限(2:1) → 早反射 → 軟限幅
 *   Resampler(inRate, outRate).process(chunk) / flush()
 *                                           流式重採樣（Catmull-Rom），把 22050 轉成
 *                                           AudioContext 的採樣率（修正 48k 下速度/音高偏快）
 */
(function (global) {
  'use strict';

  var SRC_RATE = 22050;

  function monoFromInterleaved(samples) {
    var src = samples instanceof Float32Array ? samples : new Float32Array(samples);
    var n = src.length >> 1;
    var out = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      out[i] = src[i * 2];
    }
    return out;
  }

  // ---- RBJ biquad（Direct Form II Transposed） ----
  function Biquad(type, sr, freq, q, gainDb) {
    this.z1 = 0;
    this.z2 = 0;
    var w0 = 2 * Math.PI * freq / sr;
    var cos = Math.cos(w0);
    var sin = Math.sin(w0);
    var alpha = sin / (2 * q);
    var A, b0, b1, b2, a0, a1, a2;
    if (type === 'highpass') {
      b0 = (1 + cos) / 2;
      b1 = -(1 + cos);
      b2 = (1 + cos) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
    } else if (type === 'lowpass') {
      b0 = (1 - cos) / 2;
      b1 = 1 - cos;
      b2 = (1 - cos) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
    } else if (type === 'peaking') {
      A = Math.pow(10, gainDb / 40);
      b0 = 1 + alpha * A;
      b1 = -2 * cos;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cos;
      a2 = 1 - alpha / A;
    } else {
      A = Math.pow(10, gainDb / 40);
      var sq = 2 * Math.sqrt(A) * alpha;
      if (type === 'lowshelf') {
        b0 = A * ((A + 1) - (A - 1) * cos + sq);
        b1 = 2 * A * ((A - 1) - (A + 1) * cos);
        b2 = A * ((A + 1) - (A - 1) * cos - sq);
        a0 = (A + 1) + (A - 1) * cos + sq;
        a1 = -2 * ((A - 1) + (A + 1) * cos);
        a2 = (A + 1) + (A - 1) * cos - sq;
      } else {
        b0 = A * ((A + 1) + (A - 1) * cos + sq);
        b1 = -2 * A * ((A - 1) + (A + 1) * cos);
        b2 = A * ((A + 1) + (A - 1) * cos - sq);
        a0 = (A + 1) - (A - 1) * cos + sq;
        a1 = 2 * ((A - 1) - (A + 1) * cos);
        a2 = (A + 1) - (A - 1) * cos - sq;
      }
    }
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
  }
  Biquad.prototype.process = function (x) {
    var y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  };

  // 後處理參數集中在這裡，方便對照 docs/tts.md 調參
  var DSP_PARAMS = {
    highpassHz: 80,
    lowShelfHz: 220, lowShelfDb: 2.0,
    peakHz: 2700, peakQ: 1.2, peakDb: -3.0,
    highShelfHz: 6000, highShelfDb: -1.5,
    compThreshold: 0.12, compRatio: 2.0,
    compAttackSec: 0.005, compReleaseSec: 0.08,
    makeupGain: 1.5,
    early1Ms: 23, early1Gain: 0.055,
    early2Ms: 41, early2Gain: 0.035,
    // 停頓前優雅收尾：偵測 >=65ms 的靜音，在其前 65ms 做餘弦淡出（保留停頓前的母音/韻尾）
    releaseMinSilenceMs: 65,
    releaseFadeMs: 65,
    releaseSilenceThreshold: 1e-4,
    // 運行時可覆蓋：柔和度（低通）、歌唱長音抖音深度（0..1）
    softness: 0,
    sustainTremolo: 0
  };

  function StreamDsp(sampleRate, overrides) {
    var sr = sampleRate || SRC_RATE;
    var base = DSP_PARAMS;
    var p = {};
    for (var k in base) { p[k] = base[k]; }
    if (overrides) {
      for (var k2 in overrides) {
        if (overrides.hasOwnProperty(k2) && overrides[k2] !== undefined && overrides[k2] !== null) {
          p[k2] = overrides[k2];
        }
      }
    }
    this.sr = sr;
    this.p = p;
    this.hpf = new Biquad('highpass', sr, p.highpassHz, 0.707, 0);
    this.low = new Biquad('lowshelf', sr, p.lowShelfHz, 0.707, p.lowShelfDb);
    this.peak = new Biquad('peaking', sr, p.peakHz, p.peakQ, p.peakDb);
    this.high = new Biquad('highshelf', sr, p.highShelfHz, 0.707, p.highShelfDb);
    this.softness = Math.max(0, Math.min(100, Number(p.softness) || 0));
    this.lowpass = this.softness > 0
      ? new Biquad('lowpass', sr, Math.max(1200, 8000 - 45 * this.softness), 0.707, 0)
      : null;
    this.env = 0;
    this.attackCoef = 1 - Math.exp(-1 / (p.compAttackSec * sr));
    this.releaseCoef = 1 - Math.exp(-1 / (p.compReleaseSec * sr));
    this.d1 = new Float32Array(Math.max(1, Math.round(p.early1Ms * sr / 1000)));
    this.d2 = new Float32Array(Math.max(1, Math.round(p.early2Ms * sr / 1000)));
    this.i1 = 0;
    this.i2 = 0;
    // 歌唱長音抖音（振幅）：持續有聲段超過 0.4s 才淡入，避免一般朗讀受影響
    this.tremDepth = Math.max(0, Math.min(1, Number(p.sustainTremolo) || 0)) * 0.10;
    this.susEnv = 0;
    this.susSamples = 0;
    this.tremRamp = 0;
    this.tremPhase = 0;
  }
  StreamDsp.prototype.process = function (chunk) {
    var out = new Float32Array(chunk.length);
    var p = this.p;
    for (var i = 0; i < chunk.length; i++) {
      var x = chunk[i];
      x = this.hpf.process(x);
      x = this.low.process(x);
      x = this.peak.process(x);
      x = this.high.process(x);
      if (this.lowpass) {
        x = this.lowpass.process(x);
      }
      var ax = x < 0 ? -x : x;
      this.env += (ax - this.env) * (ax > this.env ? this.attackCoef : this.releaseCoef);
      var gain = 1;
      if (this.env > p.compThreshold) {
        gain = Math.pow(this.env / p.compThreshold, 1 / p.compRatio - 1);
      }
      var y = x * gain * p.makeupGain;
      var r1 = this.d1[this.i1];
      var r2 = this.d2[this.i2];
      this.d1[this.i1] = y;
      this.i1 = (this.i1 + 1) % this.d1.length;
      this.d2[this.i2] = y;
      this.i2 = (this.i2 + 1) % this.d2.length;
      y = y + p.early1Gain * r1 + p.early2Gain * r2;
      if (this.tremDepth > 0) {
        this.susEnv += (ax - this.susEnv) * (ax > this.susEnv ? 0.01 : 0.0006);
        if (this.susEnv > 0.012) {
          this.susSamples++;
        } else if (this.susEnv < 0.004) {
          this.susSamples = 0;
        }
        if (this.susSamples > 0.40 * this.sr) {
          this.tremRamp = Math.min(1, this.tremRamp + 1 / (0.25 * this.sr));
        } else {
          this.tremRamp = Math.max(0, this.tremRamp - 1 / (0.08 * this.sr));
        }
        this.tremPhase += 2 * Math.PI * 5.2 / this.sr;
        if (this.tremPhase > 2 * Math.PI * 1024) {
          this.tremPhase -= 2 * Math.PI * 1024;
        }
        y *= 1 + this.tremDepth * this.tremRamp * Math.sin(this.tremPhase);
      }
      out[i] = Math.tanh(y * 1.05) / 1.05;
    }
    return out;
  };
  StreamDsp.prototype.flush = function () {
    return new Float32Array(0);
  };

  // ---- 停頓前淡出（ReleaseFader）：用原始訊號偵測靜音，對後處理後訊號套用淡出 ----
  function concatF32(a, b) {
    if (!a.length) return b;
    if (!b.length) return a;
    var out = new Float32Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
  }
  function ReleaseFader(sampleRate, opts) {
    var sr = sampleRate || SRC_RATE;
    var p = DSP_PARAMS;
    var o = opts || {};
    var fadeMs = (o.fadeMs === undefined || o.fadeMs === null || isNaN(o.fadeMs))
      ? p.releaseFadeMs
      : Math.max(0, Math.min(300, Number(o.fadeMs)));
    this.eps = p.releaseSilenceThreshold;
    this.minSil = Math.max(1, Math.round(p.releaseMinSilenceMs * sr / 1000));
    this.fade = Math.max(0, Math.round(fadeMs * sr / 1000));
    this.look = this.minSil + Math.max(1, this.fade) + Math.round(0.005 * sr);
    this.pRaw = new Float32Array(0);
    this.pProc = new Float32Array(0);
    this.base = 0;
    this.silRun = 0;
    this.silStart = 0;
    this.silMarked = false;
    this.lastFadeEndGlobal = -1;
  }
  ReleaseFader.prototype._applyFade = function (silStartGlobal) {
    var startLocal = silStartGlobal - this.fade - this.base;
    var proc = this.pProc;
    var n = this.fade;
    if (n <= 0) {
      this.lastFadeEndGlobal = silStartGlobal;
      return;
    }
    for (var k = 0; k < n; k++) {
      var idx = startLocal + k;
      if (idx >= 0 && idx < proc.length) {
        var g = 0.5 * (1 + Math.cos(Math.PI * (k + 0.5) / n));
        proc[idx] *= g;
      }
    }
    this.lastFadeEndGlobal = silStartGlobal;
  };
  ReleaseFader.prototype.process = function (raw, processed) {
    var oldLen = this.pRaw.length;
    this.pRaw = concatF32(this.pRaw, raw);
    this.pProc = concatF32(this.pProc, processed);
    for (var i = oldLen; i < this.pRaw.length; i++) {
      var isSil = Math.abs(this.pRaw[i]) <= this.eps;
      if (isSil) {
        if (this.silRun === 0) this.silStart = this.base + i;
        this.silRun++;
        if (!this.silMarked && this.silRun >= this.minSil) {
          this._applyFade(this.silStart);
          this.silMarked = true;
        }
      } else {
        this.silRun = 0;
        this.silMarked = false;
      }
    }
    var emitLen = this.pProc.length - this.look;
    if (emitLen > 0) {
      var out = this.pProc.slice(0, emitLen);
      this.pProc = this.pProc.slice(emitLen);
      this.pRaw = this.pRaw.slice(emitLen);
      this.base += emitLen;
      return out;
    }
    return new Float32Array(0);
  };
  ReleaseFader.prototype.flush = function () {
    var last = -1;
    for (var i = this.pRaw.length - 1; i >= 0; i--) {
      if (Math.abs(this.pRaw[i]) > this.eps) { last = i; break; }
    }
    if (last >= 0) {
      var endGlobal = this.base + last + 1;
      if (endGlobal !== this.lastFadeEndGlobal) {
        var end = last + 1;
        var start = Math.max(0, end - this.fade);
        var span = end - start;
        var proc = this.pProc;
        if (this.fade > 0) {
          for (var j = start; j < end; j++) {
            var t = (j - start) / Math.max(1, span - 1);
            proc[j] *= 0.5 * (1 + Math.cos(Math.PI * t));
          }
        }
      }
    }
    var out = this.pProc;
    this.pProc = new Float32Array(0);
    this.pRaw = new Float32Array(0);
    this.base = 0;
    this.silRun = 0;
    this.silMarked = false;
    return out;
  };

  // ---- 流式重採樣（Catmull-Rom，用於播放；離線 WAV 仍輸出 22050） ----
  function Resampler(inRate, outRate) {
    this.ratio = inRate / outRate;
    this.buf = new Float32Array(0);
    this.base = 0; // buf[0] 對應的輸入樣本絕對下標
    this.pos = 0;  // 下一個輸出樣本對應的輸入絕對位置（浮點）
    this.done = false;
  }
  Resampler.prototype._emit = function (out, endBound) {
    // 需要 s[i-1], s[i], s[i+1], s[i+2]，所以要求 floor(pos)+2 <= endBound
    while (Math.floor(this.pos) + 2 <= endBound) {
      var ip = Math.floor(this.pos);
      var t = this.pos - ip;
      var i = ip - this.base;
      var b = this.buf;
      var s0 = i - 1 >= 0 ? b[i - 1] : b[0];
      var s1 = b[i];
      var s2 = b[i + 1];
      var s3 = b[i + 2];
      var a = -0.5 * s0 + 1.5 * s1 - 1.5 * s2 + 0.5 * s3;
      var bb = s0 - 2.5 * s1 + 2 * s2 - 0.5 * s3;
      var c = -0.5 * s0 + 0.5 * s2;
      out.push(((a * t + bb) * t + c) * t + s1);
      this.pos += this.ratio;
    }
    var drop = Math.floor(this.pos) - 1 - this.base;
    if (drop > 0) {
      if (drop > this.buf.length) {
        drop = this.buf.length;
      }
      this.buf = this.buf.slice(drop);
      this.base += drop;
    }
  };
  Resampler.prototype.process = function (chunk) {
    var merged = new Float32Array(this.buf.length + chunk.length);
    merged.set(this.buf, 0);
    merged.set(chunk, this.buf.length);
    this.buf = merged;
    var out = [];
    this._emit(out, this.base + this.buf.length - 1);
    return Float32Array.from(out);
  };
  Resampler.prototype.flush = function () {
    if (this.done) {
      return new Float32Array(0);
    }
    this.done = true;
    var last = this.buf.length ? this.buf[this.buf.length - 1] : 0;
    var merged = new Float32Array(this.buf.length + 2);
    merged.set(this.buf, 0);
    merged[this.buf.length] = last;
    merged[this.buf.length + 1] = last;
    this.buf = merged;
    var out = [];
    this._emit(out, this.base + this.buf.length - 1);
    return Float32Array.from(out);
  };

  global.TtsDsp = {
    SRC_RATE: SRC_RATE,
    DSP_PARAMS: DSP_PARAMS,
    monoFromInterleaved: monoFromInterleaved,
    StreamDsp: StreamDsp,
    ReleaseFader: ReleaseFader,
    Resampler: Resampler
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
