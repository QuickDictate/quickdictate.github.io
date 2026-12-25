/**
 * Offline Whisper worker for QuickDictate in the browser.
 *
 * Loads @huggingface/transformers from a pinned jsDelivr ESM build, runs
 * onnx-community/whisper-base.en (or the multilingual whisper-base) with WebGPU when
 * available (falling back to quantized WASM), and caches model weights via the browser
 * Cache API.
 */

import { env, pipeline } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1';

// The page names the model when it loads; each worker serves only one.
let modelId = 'onnx-community/whisper-base.en';
const SILENCE_RMS_THRESHOLD = 0.005;

// Always fetch from Hugging Face Hub and cache locally in browser Cache API.
env.allowLocalModels = false;
env.useBrowserCache = true;

let transcriber = null;
let activeDevice = null;
let loadPromise = null;
const fileProgress = new Map();

function aggregateProgress() {
  let loaded = 0;
  let total = 0;
  for (const entry of fileProgress.values()) {
    if (entry.total > 0) {
      loaded += Math.min(entry.loaded, entry.total);
      total += entry.total;
    }
  }
  if (total <= 0) return null;
  return {
    loaded,
    total,
    percent: Math.max(0, Math.min(100, Math.round((loaded / total) * 100))),
  };
}

function makeProgressCallback() {
  return (info) => {
    if (!info || !info.status) return;
    if (info.status === 'progress' && info.file) {
      fileProgress.set(info.file, {
        loaded: Number(info.loaded) || 0,
        total: Number(info.total) || 0,
      });
      const agg = aggregateProgress();
      self.postMessage({
        type: 'progress',
        status: 'downloading',
        file: info.file,
        progress: agg ? agg.percent : Math.round(Number(info.progress) || 0),
        loaded: agg ? agg.loaded : info.loaded || 0,
        total: agg ? agg.total : info.total || 0,
      });
    } else if (info.status === 'initiate' && info.file) {
      self.postMessage({
        type: 'progress',
        status: 'initiate',
        file: info.file,
      });
    } else if (info.status === 'done' && info.file) {
      const prev = fileProgress.get(info.file);
      if (prev && prev.total > 0) {
        fileProgress.set(info.file, { loaded: prev.total, total: prev.total });
      }
      const agg = aggregateProgress();
      self.postMessage({
        type: 'progress',
        status: 'done',
        file: info.file,
        progress: agg ? agg.percent : 100,
      });
    }
  };
}

async function detectWebGpu() {
  try {
    if (!self.navigator || !self.navigator.gpu) return false;
    const adapter = await self.navigator.gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

async function createPipeline(device) {
  const dtype =
    device === 'webgpu'
      ? { encoder_model: 'fp32', decoder_model_merged: 'fp32' }
      : { encoder_model: 'q8', decoder_model_merged: 'q8' };

  return pipeline('automatic-speech-recognition', modelId, {
    device,
    dtype,
    progress_callback: makeProgressCallback(),
  });
}

function computeRms(samples) {
  if (!samples || !samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    sum += v * v;
  }
  return Math.sqrt(sum / samples.length);
}

function normalizeToken(word) {
  return word.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

/**
 * Guard against Whisper decoder repetition loops by collapsing consecutive
 * runs of 3+ identical n-gram phrases (1 to 8 words).
 */
function collapseRepeatedPhrases(raw) {
  const text = (raw || '').trim();
  if (!text) return '';
  const tokens = text.split(/\s+/);
  const norm = tokens.map(normalizeToken);

  const out = [];
  const outNorm = [];

  for (let i = 0; i < tokens.length; i++) {
    out.push(tokens[i]);
    outNorm.push(norm[i]);

    for (let n = Math.min(8, Math.floor(outNorm.length / 3)); n >= 1; n--) {
      const len = outNorm.length;
      let match = true;
      for (let k = 0; k < n; k++) {
        const a = outNorm[len - n + k];
        const b = outNorm[len - 2 * n + k];
        const c = outNorm[len - 3 * n + k];
        if (!a || a !== b || b !== c) {
          match = false;
          break;
        }
      }
      if (match) {
        // Trim back to a single occurrence of the repeated phrase.
        out.length = len - 2 * n;
        outNorm.length = len - 2 * n;
        break;
      }
    }
  }

  return out.join(' ').trim();
}

async function ensureLoaded() {
  if (transcriber) return { device: activeDevice };
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    fileProgress.clear();
    self.postMessage({ type: 'status', status: 'loading', model: modelId });

    const hasWebGpu = await detectWebGpu();
    if (hasWebGpu) {
      try {
        self.postMessage({ type: 'status', status: 'loading', device: 'webgpu', model: modelId });
        transcriber = await createPipeline('webgpu');
        activeDevice = 'webgpu';
        self.postMessage({ type: 'ready', device: activeDevice, model: modelId });
        return { device: activeDevice };
      } catch (err) {
        // Fall back to quantized WASM if WebGPU shader compilation or adapter fails.
        self.postMessage({
          type: 'status',
          status: 'fallback',
          reason: err && err.message ? err.message : 'WebGPU unavailable',
          device: 'wasm',
        });
      }
    }

    transcriber = await createPipeline('wasm');
    activeDevice = 'wasm';
    self.postMessage({ type: 'ready', device: activeDevice, model: modelId });
    return { device: activeDevice };
  })();

  try {
    return await loadPromise;
  } catch (err) {
    loadPromise = null;
    throw err;
  }
}

self.addEventListener('message', async (event) => {
  const msg = event.data || {};
  if (msg.model) modelId = msg.model;

  if (msg.type === 'load') {
    try {
      await ensureLoaded();
    } catch (err) {
      self.postMessage({
        type: 'error',
        phase: 'load',
        message: err && err.message ? err.message : String(err),
      });
    }
    return;
  }

  if (msg.type === 'transcribe') {
    const id = msg.id;
    try {
      await ensureLoaded();
      const audio = msg.audio instanceof Float32Array ? msg.audio : new Float32Array(msg.audio);
      if (!audio.length || computeRms(audio) < SILENCE_RMS_THRESHOLD) {
        self.postMessage({ type: 'result', id, text: '', elapsedMs: 0, device: activeDevice });
        return;
      }

      const t0 = performance.now();
      const out = await transcriber(audio, {
        chunk_length_s: 30,
        stride_length_s: 5,
        return_timestamps: false,
        no_repeat_ngram_size: 3,
        repetition_penalty: 1.1,
        temperature: 0,
        ...(msg.language ? { language: msg.language, task: 'transcribe' } : {}),
      });
      const elapsedMs = Math.round(performance.now() - t0);
      const rawText = out && typeof out.text === 'string' ? out.text.trim() : '';
      const text = collapseRepeatedPhrases(rawText);
      self.postMessage({ type: 'result', id, text, elapsedMs, device: activeDevice });
    } catch (err) {
      self.postMessage({
        type: 'error',
        id,
        phase: 'transcribe',
        message: err && err.message ? err.message : String(err),
      });
    }
  }
});
