/*
 * Copyright (C) 2014-2017 Eitan Isaacson
 *
 * This program is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation; either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program; if not, see: <http://www.gnu.org/licenses/>.
 */

/* An audio node that can have audio chunks pushed to it */

function PushAudioNode(context, start_callback, end_callback, buffer_size) {
  this.context = context;
  this.start_callback = start_callback;
  this.end_callback = end_callback;
  this.buffer_size = buffer_size || 4096;
  this.samples_queue = [];
  this.scriptNode = context.createScriptProcessor(this.buffer_size, 1, 1);
  this.connected = false;
  this.sinks = [];
  this.startTime = 0;
  this.closed = false;
  this.track_callbacks = new Map();
}

PushAudioNode.prototype.push = function (chunk) {
  if (this.closed) {
    throw 'Cannot push more chunks after node was closed';
  }
  this.samples_queue.push(chunk);
  if (!this.connected) {
    if (!this.sinks.length) {
      throw 'No destination set for PushAudioNode';
    }
    this._do_connect();
  }
}

PushAudioNode.prototype.close = function () {
  this.closed = true;
}

PushAudioNode.prototype.connect = function (dest) {
  this.sinks.push(dest);
  if (this.samples_queue.length) {
    this._do_connect();
  }
}

PushAudioNode.prototype._do_connect = function () {
  if (this.connected) return;
  this.connected = true;
  for (var dest of this.sinks) {
    this.scriptNode.connect(dest);
  }
  this.scriptNode.onaudioprocess = this.handleEvent.bind(this);
}

PushAudioNode.prototype.disconnect = function () {
  this.scriptNode.onaudioprocess = null;
  this.scriptNode.disconnect();
  this.connected = false;
}

PushAudioNode.prototype.addTrackCallback = function (aTimestamp, aCallback) {
  var callbacks = this.track_callbacks.get(aTimestamp) || [];
  callbacks.push(aCallback);
  this.track_callbacks.set(aTimestamp, callbacks);
}

PushAudioNode.prototype.handleEvent = function (evt) {
  if (!this.startTime) {
    this.startTime = evt.playbackTime;
    if (this.start_callback) {
      this.start_callback();
    }
  }

  var currentTime = evt.playbackTime - this.startTime;
  var playbackDuration = this.scriptNode.bufferSize / this.context.sampleRate;
  for (var entry of this.track_callbacks) {
    var timestamp = entry[0];
    var callbacks = entry[1];
    if (timestamp < currentTime) {
      this.track_callbacks.delete(timestamp);
    } else if (timestamp < currentTime + playbackDuration) {
      for (var cb of callbacks) {
        cb();
      }
      this.track_callbacks.delete(timestamp);
    }
  }

  var offset = 0;
  while (this.samples_queue.length && offset < evt.target.bufferSize) {
    var chunk = this.samples_queue[0];
    var to_copy = chunk.subarray(0, evt.target.bufferSize - offset);
    if (evt.outputBuffer.copyToChannel) {
      evt.outputBuffer.copyToChannel(to_copy, 0, offset);
    } else {
      evt.outputBuffer.getChannelData(0).set(to_copy, offset);
    }
    offset += to_copy.length;
    chunk = chunk.subarray(to_copy.length);
    if (chunk.length)
      this.samples_queue[0] = chunk;
    else
      this.samples_queue.shift();
  }

  if (!this.samples_queue.length && this.closed) {
    if (this.end_callback) {
      this.end_callback(evt.playbackTime - this.startTime);
    }
    this.disconnect();
  }
}



/* Code specific to the demo */

// var ctx = new (window.AudioContext || window.webkitAudioContext)();
var tts;
var pusher;
var pusher_buffer_size = 4096;
var chunkID = 0;

(function (window) {
  'use strict';

  class ZhongwenSpeech {
    constructor() {
      // 延遲創建 AudioContext，等待用戶交互
      this.ctx = null;  // new (window.AudioContext || window.webkitAudioContext)();
      this.tts = null;
      this.pusher = null;
      this.pusher_buffer_size = 4096;
      this.chunkID = 0;
      this.recordedChunks = [];
      this.latestAudioUrl = null;
      this.latestAudioBlob = null;
      this.latestAudioFilename = null;
      this.downloadingAnchor = null;
      this.filenamePrefix = 'espeak';
      this.replayAudio = null;
      // 語音引擎按需加載（espeakng.worker.data 約 6.8MB），首次播放（或預熱）時才初始化
      this.ttsReady = false;
      this.ttsLoading = false;
      this.pendingText = null;
    }

    dispatchEngineStatus(message) {
      window.dispatchEvent(new CustomEvent('espeak-engine-status', {
        detail: message || null,
      }));
    }

    dispatchAudioReset() {
      window.dispatchEvent(new CustomEvent('espeak-audio-reset'));
    }

    beginSynthesisSession() {
      this.releaseLatestAudioUrl();
      this.latestAudioBlob = null;
      this.latestAudioFilename = null;
      this.recordedChunks = [];
      this.dispatchAudioReset();
    }

    releaseLatestAudioUrl() {
      if (this.latestAudioUrl) {
        URL.revokeObjectURL(this.latestAudioUrl);
        this.latestAudioUrl = null;
      }
    }

    setFilenamePrefix(prefix) {
      if (typeof prefix !== 'string') {
        this.filenamePrefix = 'espeak';
        return;
      }
      const trimmed = prefix.trim();
      if (!trimmed) {
        this.filenamePrefix = 'espeak';
        return;
      }
      const sanitized = trimmed
        .replace(/[\\\/:*?"<>|]/g, '_')
        .replace(/\s+/g, '_')
        .slice(0, 60);
      this.filenamePrefix = sanitized || 'espeak';
    }

    buildAudioFilename() {
      const now = new Date();
      const pad = (num) => num.toString().padStart(2, '0');
      const prefix = this.filenamePrefix || 'espeak';
      return `${prefix}-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.wav`;
    }

    mergeRecordedChunks() {
      if (!this.recordedChunks.length) {
        return null;
      }
      const totalLength = this.recordedChunks.reduce((sum, chunk) => sum + chunk.length, 0);
      const mergedBuffer = new Float32Array(totalLength);
      let offset = 0;
      for (const chunk of this.recordedChunks) {
        mergedBuffer.set(chunk, offset);
        offset += chunk.length;
      }
      return mergedBuffer;
    }

    // 離線合成（不播放、不影響當前播放）：返回該段文本的 WAV 位元組
    // 用於「視頻導出」把每一頁合成成 audio/xxxx.wav（espeak 的採樣率固定 22050）
    synthesizeWavOffline(text) {
      return new Promise((resolve) => {
        const run = () => {
          const rateEl = document.getElementById('rate');
          const pitchEl = document.getElementById('pitch');
          const voiceEl = document.getElementById('voice');
          try {
            this.tts.set_rate(Number(rateEl ? rateEl.value : 120));
            this.tts.set_pitch(Number(pitchEl ? pitchEl.value : 40));
            this.tts.set_voice(voiceEl ? voiceEl.value : 'ipa+m7');
          } catch (err) {
            console.warn('synthesizeWavOffline: set_* failed', err);
          }
          const chunks = [];
          let finished = false;
          // 與實時播放共用同一套後處理（校聲）鏈，見 tts_dsp.js
          const dspSettings = this.speechDspSettings();
          const dsp = (typeof TtsDsp !== 'undefined' && this.ttsPostprocessEnabled())
            ? new TtsDsp.StreamDsp(22050, dspSettings.overrides)
            : null;
          const fader = (typeof TtsDsp !== 'undefined' && TtsDsp.ReleaseFader)
            ? new TtsDsp.ReleaseFader(22050, { fadeMs: dspSettings.fadeMs })
            : null;
          try {
            this.tts.synthesize(text, (samples) => {
              if (finished) {
                return;
              }
              if (!samples) {
                finished = true;
                if (fader) {
                  const tail = this.scaleSamples(fader.flush(), dspSettings.volume);
                  if (tail && tail.length) chunks.push(tail);
                }
                if (!chunks.length) {
                  resolve(null);
                  return;
                }
                const total = chunks.reduce((sum, c) => sum + c.length, 0);
                const merged = new Float32Array(total);
                let offset = 0;
                for (const c of chunks) {
                  merged.set(c, offset);
                  offset += c.length;
                }
                const wavBuffer = this.encodeWav(merged, 22050);
                // encodeWav 返回 ArrayBuffer，這裡統一成 Uint8Array 交給 wasm 端
                resolve(wavBuffer instanceof Uint8Array ? wavBuffer : new Uint8Array(wavBuffer));
              } else {
                // 注意：eSpeakNG 的 synthesize 回傳的是「雙聲道交錯」的 Float32Array
                // （每個採樣重複寫兩次：data[i*2] 與 data[i*2+1]）。
                // 直接當單聲道編碼會變成「慢一倍、低一個八度」，所以這裡取左聲道。
                let mono;
                if (typeof TtsDsp !== 'undefined') {
                  mono = TtsDsp.monoFromInterleaved(samples);
                } else {
                  const src = samples instanceof Float32Array ? samples : new Float32Array(samples);
                  mono = new Float32Array(src.length >> 1);
                  for (let i = 0; i < mono.length; i++) {
                    mono[i] = src[i * 2];
                  }
                }
                const rawMono = mono;
                if (dsp) {
                  mono = dsp.process(mono);
                }
                if (fader) {
                  mono = fader.process(rawMono, mono);
                }
                mono = this.scaleSamples(mono, dspSettings.volume);
                if (mono && mono.length) chunks.push(mono);
              }
            });
          } catch (err) {
            console.error('synthesizeWavOffline failed', err);
            resolve(null);
          }
        };

        if (this.tts && this.ttsReady) {
          run();
          return;
        }
        if (!this.tts) {
          this.espeakInit();
        }
        let waited = 0;
        const timer = setInterval(() => {
          waited += 200;
          if (this.tts && this.ttsReady) {
            clearInterval(timer);
            run();
          } else if (waited > 30000) {
            clearInterval(timer);
            console.warn('synthesizeWavOffline: engine not ready');
            resolve(null);
          }
        }, 200);
      });
    }

    encodeWav(samples, sampleRate) {
      const buffer = new ArrayBuffer(44 + samples.length * 2);
      const view = new DataView(buffer);

      const writeString = (offset, string) => {
        for (let i = 0; i < string.length; i++) {
          view.setUint8(offset + i, string.charCodeAt(i));
        }
      };

      const numChannels = 1;
      const bytesPerSample = 2;
      const blockAlign = numChannels * bytesPerSample;

      writeString(0, 'RIFF');
      view.setUint32(4, 36 + samples.length * bytesPerSample, true);
      writeString(8, 'WAVE');
      writeString(12, 'fmt ');
      view.setUint32(16, 16, true); // Subchunk1Size
      view.setUint16(20, 1, true); // PCM format
      view.setUint16(22, numChannels, true);
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * blockAlign, true);
      view.setUint16(32, blockAlign, true);
      view.setUint16(34, 8 * bytesPerSample, true);
      writeString(36, 'data');
      view.setUint32(40, samples.length * bytesPerSample, true);

      let offset = 44;
      for (let i = 0; i < samples.length; i++, offset += 2) {
        const s = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
      }

      return buffer;
    }

    finalizeRecording() {
      const merged = this.mergeRecordedChunks();
      this.recordedChunks = [];
      if (!merged) {
        window.dispatchEvent(new CustomEvent('espeak-audio-ready', {
          detail: {
            url: null,
            filename: null,
          }
        }));
        return;
      }
      // recordedChunks 是 espeak 的 22050 Hz 單聲道（已取左聲道、已過後處理），
      // 不能用 AudioContext 的採樣率寫 header，否則時長/音高會偏。
      const sampleRate = 22050;
      const wavBuffer = this.encodeWav(merged, sampleRate);
      this.latestAudioBlob = new Blob([wavBuffer], { type: 'audio/wav' });
      this.releaseLatestAudioUrl();
      this.latestAudioUrl = URL.createObjectURL(this.latestAudioBlob);
      this.latestAudioFilename = this.buildAudioFilename();

      window.dispatchEvent(new CustomEvent('espeak-audio-ready', {
        detail: {
          url: this.latestAudioUrl,
          filename: this.latestAudioFilename,
        }
      }));
    }

    espeakReplayLastAudio() {
      if (!this.latestAudioUrl) {
        return false;
      }
      if (this.replayAudio) {
        this.replayAudio.pause();
        this.replayAudio.currentTime = 0;
        this.replayAudio = null;
        return true;
      }
      const audio = new Audio(this.latestAudioUrl);
      audio.onended = () => {
        if (this.replayAudio === audio) {
          this.replayAudio = null;
        }
      };
      audio.play();
      this.replayAudio = audio;
      return true;
    }

    espeakDownloadLastAudio() {
      if (!this.latestAudioUrl) {
        return false;
      }
      const link = this.downloadingAnchor || document.createElement('a');
      link.style.display = 'none';
      link.href = this.latestAudioUrl;
      link.download = this.latestAudioFilename || 'espeak.wav';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      this.downloadingAnchor = link;
      return true;
    }

    appendRecordedSamples(samples) {
      if (!samples) {
        return null;
      }
      let chunk = samples;
      if (!(samples instanceof Float32Array)) {
        chunk = new Float32Array(samples);
      }
      this.recordedChunks.push(chunk);
      return chunk;
    }

    // 是否啟用後處理（校聲）；找不到勾選框時預設開啟
    ttsPostprocessEnabled() {
      const el = document.getElementById('tts_postprocess');
      return !el || !!el.checked;
    }

    // 讀取運行時校聲/音量控制項；找不到時使用預設值
    speechDspSettings() {
      const read = (id, def) => {
        const el = document.getElementById(id);
        if (!el) return def;
        const n = Number(el.value);
        return isNaN(n) ? def : n;
      };
      const volume = Math.max(0, Math.min(300, read('volume', 100))) / 100;
      const brightness = (Math.max(0, Math.min(200, read('tts_brightness', 100))) - 100) / 100;
      const softness = Math.max(0, Math.min(100, read('tts_softness', 0)));
      const fadeMs = Math.max(0, Math.min(300, read('tts_fade_ms', 65)));
      const base = (typeof TtsDsp !== 'undefined' && TtsDsp.DSP_PARAMS) ? TtsDsp.DSP_PARAMS : null;
      const overrides = base ? {
        lowShelfDb: base.lowShelfDb - brightness * 1.0,
        peakDb: base.peakDb + brightness * 1.0,
        highShelfDb: base.highShelfDb + brightness * 3.0,
        softness: softness
      } : null;
      return { volume, fadeMs, overrides };
    }

    scaleSamples(samples, gain) {
      if (!samples || !samples.length || gain === 1) {
        return samples;
      }
      const g = Math.max(0, Math.min(3, gain));
      for (let i = 0; i < samples.length; i++) {
        samples[i] *= g;
      }
      return samples;
    }

    // 建立本次合成的處理會話：後處理鏈（22050 mono）+ 播放重採樣（22050 → ctx.sampleRate）
    createDspSession() {
      if (typeof TtsDsp === 'undefined') {
        return { legacy: true, dsp: null, fader: null, resampler: null, gain: 1 };
      }
      const settings = this.speechDspSettings();
      const dsp = this.ttsPostprocessEnabled()
        ? new TtsDsp.StreamDsp(22050, settings.overrides)
        : null;
      const fader = TtsDsp.ReleaseFader
        ? new TtsDsp.ReleaseFader(22050, { fadeMs: settings.fadeMs })
        : null;
      const outRate = this.ctx ? this.ctx.sampleRate : 44100;
      const resampler = new TtsDsp.Resampler(22050, outRate);
      return { legacy: false, dsp, fader, resampler, gain: settings.volume };
    }

    toProcessedMono(samples, session) {
      if (session && session.legacy) {
        const out = samples instanceof Float32Array ? samples : new Float32Array(samples);
        return this.scaleSamples(out, session.gain || 1);
      }
      const raw = TtsDsp.monoFromInterleaved(samples);
      let mono = raw;
      if (session && session.dsp) {
        mono = session.dsp.process(mono);
      }
      if (session && session.fader) {
        mono = session.fader.process(raw, mono);
      }
      if (session) {
        mono = this.scaleSamples(mono, session.gain || 1);
      }
      return mono;
    }

    espeakInit() {
      this.ttsLoading = true;
      this.ttsReady = false;
      this.dispatchEngineStatus('正在載入語音引擎（首次約需數秒）…');
      console.info('正在載入語音引擎…');
      let workerVer = '';
      try {
        const sc = document.querySelector('script[src*="zhongwen_speak.js"]');
        const m = sc && sc.src.match(/[?&]v=([^&]+)/);
        if (m) workerVer = encodeURIComponent(m[1]);
      } catch (e) {}
      const workerUrl = '/js/espeakng.worker.js' + (workerVer ? '?v=' + workerVer : '');
      this.tts = new eSpeakNG(
        workerUrl,
        () => {
          this.ttsLoading = false;
          this.ttsReady = true;
          this.dispatchEngineStatus(null);
          console.info('語音引擎就緒');
          // 若在引擎就緒前已有播放請求，這裡補播
          const pending = this.pendingText;
          this.pendingText = null;
          if (pending) {
            this.espeakSpeakText(pending);
          }
        }
      );
    }

    espeakWarmup() {
      if (!this.tts && !this.ttsLoading) {
        this.espeakInit();
      }
    }

    espeakStopPlay() {
      this.pendingText = null;
      if (this.pusher) {
        this.pusher.disconnect();
        this.pusher = null;
      }
      if (this.replayAudio) {
        this.replayAudio.pause();
        this.replayAudio.currentTime = 0;
        this.replayAudio = null;
      }
    }

    initAudioContext() {
      if (!this.ctx) {
        this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      }
      // 如果 context 被暫停，嘗試恢復
      if (this.ctx.state === 'suspended') {
        this.ctx.resume();
      }
      return this.ctx;
    }

    espeakSpeakText(user_text) {
      this.initAudioContext();

      if (this.ctx.state === 'suspended') {
        this.ctx.resume();
      }
      this.espeakStopPlay();

      // 引擎尚未初始化或尚未就緒時，先記下請求，等引擎就緒後再播
      if (!this.tts || !this.ttsReady) {
        this.pendingText = user_text;
        if (!this.tts) {
          this.espeakInit();
        }
        return;
      }

       this.beginSynthesisSession();

      this.tts.set_rate(Number(document.getElementById('rate').value));
      this.tts.set_pitch(Number(document.getElementById('pitch').value));
      this.tts.set_voice(document.getElementById('voice').value);

      // var now = Date.now();
      this.chunkID = 0;
      const dspSession = this.createDspSession();

      this.pusher = new PushAudioNode(
        this.ctx,
        () => {
          //console.log('PushAudioNode started!', this.ctx.currentTime, this.pusher.startTime);
        },
        () => {
          //console.log('PushAudioNode ended!', this.ctx.currentTime - this.pusher.startTime);
        },
        this.pusher_buffer_size
      );
      this.pusher.connect(this.ctx.destination);

      // actual synthesis
      this.tts.synthesize(
        user_text,
        (samples, events) => {
          if (!samples) {
            if (dspSession.fader) {
              const ftail = this.scaleSamples(dspSession.fader.flush(), dspSession.gain || 1);
              if (ftail && ftail.length) {
                this.appendRecordedSamples(ftail);
                const playTail = dspSession.resampler
                  ? dspSession.resampler.process(ftail)
                  : ftail;
                if (playTail && playTail.length && this.pusher) {
                  this.pusher.push(playTail);
                }
              }
            }
            if (dspSession.resampler) {
              const tail = dspSession.resampler.flush();
              if (tail && tail.length && this.pusher) {
                this.pusher.push(tail);
              }
            }
            if (this.pusher) {
              this.pusher.close();
            }
            this.finalizeRecording();
            return;
          }
          const mono = this.toProcessedMono(samples, dspSession);
          if (!mono || !mono.length) {
            return;
          }
          // 錄製的是 22050 單聲道（已後處理）；播放則重採樣到 AudioContext 採樣率
          const chunk = this.appendRecordedSamples(mono);
          if (this.pusher && chunk) {
            const playChunk = dspSession.resampler ? dspSession.resampler.process(chunk) : chunk;
            if (playChunk.length) {
              this.pusher.push(playChunk);
              ++this.chunkID;
            }
          }
        }
      );
    }

    espeakSpeakTextInTextarea() {
      var user_text = document.getElementById('espeakText').value;
      this.espeakSpeakText(user_text);
    }
  }

  // 創建 ZhongwenSpeech 實例
  const zhongwenSpeech = new ZhongwenSpeech();

  // 公開 API
  window.zhongwen = {
    espeakInit: zhongwenSpeech.espeakInit.bind(zhongwenSpeech),
    espeakWarmup: zhongwenSpeech.espeakWarmup.bind(zhongwenSpeech),
    espeakStopPlay: zhongwenSpeech.espeakStopPlay.bind(zhongwenSpeech),
    espeakSpeakText: zhongwenSpeech.espeakSpeakText.bind(zhongwenSpeech),
    espeakSpeakTextInTextarea: zhongwenSpeech.espeakSpeakTextInTextarea.bind(zhongwenSpeech),
    espeakReplayLastAudio: zhongwenSpeech.espeakReplayLastAudio.bind(zhongwenSpeech),
    espeakDownloadLastAudio: zhongwenSpeech.espeakDownloadLastAudio.bind(zhongwenSpeech),
    espeakSetFilenamePrefix: zhongwenSpeech.setFilenamePrefix.bind(zhongwenSpeech),
    synthesizeWavOffline: zhongwenSpeech.synthesizeWavOffline.bind(zhongwenSpeech)
  };

  // 為了向後兼容，保留全局函數
  window.espeakInit = window.zhongwen.espeakInit;
  window.espeakWarmup = window.zhongwen.espeakWarmup;
  window.espeakSpeakText = window.zhongwen.espeakSpeakText;
  window.espeakSpeakTextInTextarea = window.zhongwen.espeakSpeakTextInTextarea;
  window.espeakStopPlay = window.zhongwen.espeakStopPlay;
  window.espeakReplayLastAudio = window.zhongwen.espeakReplayLastAudio;
  window.espeakDownloadLastAudio = window.zhongwen.espeakDownloadLastAudio;
  window.espeakSetFilenamePrefix = window.zhongwen.espeakSetFilenamePrefix;

})(window);
