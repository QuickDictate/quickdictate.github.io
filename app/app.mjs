import { loadQuickDictateEngine, SpanCount, SpanMark, pcm16ChunksToWav } from './engine.mjs';

const $ = (id) => document.getElementById(id);

const HISTORY_KEY = 'qd_browser_history_v1';
const SETTINGS_KEY = 'qd_browser_settings_v1';
const MAX_HISTORY = 50;

const EMBED = document.body.classList.contains('is-embed');
const CALM = matchMedia('(prefers-reduced-motion: reduce)').matches;
const IDLE_LABEL = matchMedia('(hover: none)').matches ? 'Tap to talk' : 'Hold Space or Click to Talk';

const TAB_META = {
  application: {
    title: 'Application',
    sub: 'Speech engine, local model status, and optional AI cleanup.',
  },
  dictation: {
    title: 'Dictation',
    sub: 'Language, spacing, punctuation, and voice commands.',
  },
  vocabulary: {
    title: 'Vocabulary',
    sub: 'Fix terms and product names automatically after transcription.',
  },
  history: {
    title: 'History',
    sub: 'Past dictations saved locally in this browser.',
  },
};

const state = {
  engine: null,
  epoch: 0,
  recording: false,
  busy: false,
  activeEngineMode: null, // engine actually running for current session
  // Committed chunks in the current scratchpad
  chunks: [], // { raw, processed, endsMid }
  lastEndsMid: false,
  // Vocabulary rows: array of { from, to }
  vocab: [],
  defaultVocab: [],
  // Persisted history entries: { id, text, engine, ts }
  history: [],
  // AudioWorklet PCM capture
  audioCtx: null,
  mediaStream: null,
  workletNode: null,
  pcmChunks: [],
  pcmBytes: 0,
  // Deepgram WebSocket
  ws: null,
  // Browser SpeechRecognition
  recognition: null,
  livePreviewActive: false,
  livePreviewToken: 0,
  livePreviewFinals: [],
  livePreviewInterim: '',
  // Offline Whisper worker
  whisperWorker: null,
  whisperState: 'idle', // 'idle' | 'loading' | 'ready' | 'error'
  whisperDevice: null,
  whisperProgress: 0,
  whisperSeq: 0,
  whisperPending: new Map(),
  // Spacebar hold tracking
  spaceHeld: false,
  spaceStartedSession: false,
  // Focus return for modal
  lastFocused: null,
  // Embed: which window has the cursor, and what each window holds
  target: null,
  targets: {},
  // Words in the current dictation, shown on the pip
  sessionWords: 0,
  sayToken: 0,
};

/* ---------- Where the words land ---------- */
// The full page has one text box. The embedded demo has four small windows, and the one
// with the cursor gets the words, which is what the app does on a real desktop.
function output() {
  return EMBED && state.target ? state.targets[state.target].area : $('output-text');
}

function setTarget(id) {
  if (!state.targets[id] || state.target === id) return;
  if (state.target) {
    renderOutput();
    Object.assign(state.targets[state.target], { chunks: state.chunks, lastEndsMid: state.lastEndsMid });
  }
  state.target = id;
  state.chunks = state.targets[id].chunks;
  state.lastEndsMid = state.targets[id].lastEndsMid;
  for (const win of document.querySelectorAll('.win')) win.classList.toggle('on', win.dataset.target === id);
  for (const tab of document.querySelectorAll('.desk-tab')) tab.setAttribute('aria-pressed', String(tab.dataset.target === id));
  renderOutput();
}

function setInterim(text) {
  if (!EMBED) {
    $('interim-line').textContent = text;
    return;
  }
  const base = state.chunks.map((c) => c.processed).join('');
  const area = output();
  area.value = base + (base && text && !/\s$/.test(base) ? ' ' : '') + text;
  area.scrollTop = area.scrollHeight;
  area.closest('.win').classList.toggle('hearing', Boolean(text));
}

/* ---------- The pip: a small disc beside the pointer that counts words, as in the app ---------- */
const PIP_COLOR = { listening: '#22c55e', busy: '#4a90f5', sample: '#22c55e' };
const pointer = { x: null, y: null };

function placePip() {
  const pip = $('pip');
  if (pip.hidden) return;
  let x;
  let y;
  if (pointer.x !== null) {
    x = pointer.x + 18;
    y = pointer.y + 18;
  } else {
    const box = output().getBoundingClientRect();
    x = box.right - 40;
    y = box.bottom - 40;
  }
  pip.style.transform = `translate(${Math.min(x, innerWidth - 34)}px, ${Math.min(y, innerHeight - 34)}px)`;
}

function showPip(visualState) {
  const pip = $('pip');
  const color = EMBED && PIP_COLOR[visualState];
  pip.hidden = !color;
  if (!color) return;
  pip.style.background = color;
  pip.textContent = state.sessionWords;
  placePip();
}

function countWords(text) {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

function setPipCount(n) {
  $('pip').textContent = n;
}

function loadSavedSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveSettings() {
  try {
    const vocabObj = {};
    for (const row of state.vocab) {
      const k = row.from.trim();
      const v = row.to.trim();
      if (k) vocabObj[k] = v;
    }
    const payload = {
      sttEngine: $('stt-engine').value,
      language: $('opt-language').value,
      autoPunct: $('opt-auto-punct').checked,
      autoSpace: $('opt-auto-space').checked,
      autoNewline: $('opt-auto-newline').checked,
      voiceCommands: $('opt-voice-commands').checked,
      vocab: vocabObj,
    };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    state.history = Array.isArray(parsed) ? parsed : [];
  } catch {
    state.history = [];
  }
}

function saveHistory() {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(state.history.slice(0, MAX_HISTORY)));
  } catch {
    // Ignore storage errors.
  }
}

function pushHistory(text, engineLabel) {
  const clean = text.trim();
  if (!clean) return;
  state.history.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    text: clean,
    engine: engineLabel,
    ts: Date.now(),
  });
  if (state.history.length > MAX_HISTORY) state.history.length = MAX_HISTORY;
  saveHistory();
  renderHistory();
}

function setStatus(message, kind = 'ready') {
  const el = $('status-line');
  el.textContent = message;
  el.dataset.kind = kind;
}

function setPillVisual(visualState, label) {
  $('pill-wrap').dataset.state = visualState;
  $('talk-pill').dataset.state = visualState;
  $('talk-pill').setAttribute('aria-pressed', visualState === 'listening' ? 'true' : 'false');
  if (label !== undefined) $('pill-label').textContent = label;
  showPip(visualState);
}

function setPillProgress(percent, active) {
  const bar = $('pill-progress');
  bar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  bar.classList.toggle('active', Boolean(active));
}

function updateAudioLevel(rms) {
  const level = Math.max(0, Math.min(1, rms * 5.2));
  $('pill-wrap').style.setProperty('--level', level.toFixed(3));
  const bars = document.querySelectorAll('.wave span');
  const weights = [0.55, 0.9, 1.15, 0.85, 0.5];
  bars.forEach((bar, i) => {
    const h = state.recording ? Math.round(5 + level * 15 * weights[i]) : 5;
    bar.style.height = `${Math.min(20, Math.max(4, h))}px`;
  });
}

function resetWave() {
  $('pill-wrap').style.setProperty('--level', '0');
  for (const bar of document.querySelectorAll('.wave span')) {
    bar.style.height = '5px';
  }
}

// Whisper and the text cleanup run in the page, but the live preview (and the first press,
// while Whisper loads) uses the browser's own speech service, which may send audio away.
function readyText() {
  return browserSpeechAvailable()
    ? 'Ready. Your browser\u2019s speech service may hear you first.'
    : 'Ready. Speech is turned into text in this page.';
}

function idleStatusText() {
  const mode = $('stt-engine').value;
  if (EMBED && mode === 'local-whisper' && state.whisperState !== 'loading') {
    return 'Your microphone is off until you press this';
  }
  if (mode === 'local-whisper') {
    if (state.whisperState === 'ready') {
      const dev = state.whisperDevice === 'webgpu' ? 'WebGPU' : 'WASM';
      return `${readyText()} Whisper is loaded (${dev}).`;
    }
    if (state.whisperState === 'loading') {
      return `Warming up local Whisper (${state.whisperProgress}%)`;
    }
    return readyText();
  }
  if (mode === 'browser-stt') return 'Ready - Browser Instant';
  if (mode === 'deepgram-byok') return 'Ready - Deepgram (BYOK)';
  if (mode === 'openai-byok') return 'Ready - OpenAI Whisper (BYOK)';
  return readyText();
}

function getReplacementsMap() {
  const out = {};
  for (const row of state.vocab) {
    const k = row.from.trim();
    const v = row.to.trim();
    if (k) out[k] = v;
  }
  return out;
}

function getPipelineOptions() {
  return {
    language: $('opt-language').value,
    auto_punct: $('opt-auto-punct').checked,
    auto_space: $('opt-auto-space').checked,
    auto_newline: $('opt-auto-newline').checked,
    voice_commands: $('opt-voice-commands').checked,
    replacements: getReplacementsMap(),
  };
}

function renderOutput() {
  const text = state.chunks.map((c) => c.processed).join('');
  output().value = text;
  output().closest('.win')?.classList.remove('hearing');
  output().scrollTop = output().scrollHeight;
  const hasText = text.trim().length > 0;
  $('output-actions').hidden = !hasText;
}

function renderLivePreview() {
  const base = state.chunks.map((c) => c.processed).join('');
  const parts = [];
  for (const seg of state.livePreviewFinals) {
    const clean = seg.trim();
    if (clean) parts.push(clean);
  }
  const interim = state.livePreviewInterim.trim();
  if (interim) parts.push(interim);
  const preview = parts.join(' ').replace(/\s+/g, ' ').trim();
  if (!preview) {
    renderOutput();
    return;
  }
  const sep = base && !/\s$/.test(base) ? ' ' : '';
  output().value = `${base}${sep}${preview}`;
  output().scrollTop = output().scrollHeight;
  setPipCount(countWords(preview));
  $('output-actions').hidden = false;
}

function clearLivePreview() {
  state.livePreviewToken += 1;
  state.livePreviewActive = false;
  state.livePreviewFinals = [];
  state.livePreviewInterim = '';
}

function commitTranscript(rawText, engineLabel, keepHistory = true) {
  if (!state.engine) return;
  const trimmed = rawText.trim();
  if (!trimmed) return;

  state.engine.spansMark(SpanMark.FinalTranscript);
  state.engine.spansAdd(SpanCount.SttMessages, 1);

  const opts = getPipelineOptions();
  const res = state.engine.processTranscript({
    raw: rawText,
    continuing: state.lastEndsMid,
    ...opts,
  });

  if (res.error) {
    setStatus(`Formatting error: ${res.error}`, 'error');
    return;
  }

  if (res.scratch_that) {
    state.chunks.pop();
    state.lastEndsMid = state.chunks.length > 0 ? state.chunks[state.chunks.length - 1].endsMid : false;
    if (res.processed && res.processed.trim()) {
      state.chunks.push({
        raw: res.remaining_raw,
        processed: res.processed,
        endsMid: res.ends_mid_sentence,
      });
      state.lastEndsMid = res.ends_mid_sentence;
      if (keepHistory) pushHistory(res.processed, engineLabel);
    }
  } else {
    state.chunks.push({
      raw: rawText,
      processed: res.processed,
      endsMid: res.ends_mid_sentence,
    });
    state.lastEndsMid = res.ends_mid_sentence;
    if (keepHistory) pushHistory(res.processed, engineLabel);
  }

  state.sessionWords += countWords(res.processed || '');
  setPipCount(state.sessionWords);
  state.engine.spansMark(SpanMark.Typed);
  state.engine.spansMark(SpanMark.PasteDone);
  renderOutput();
}

/* ---------- Vocabulary visual editor ---------- */
function renderVocab() {
  const list = $('vocab-list');
  list.innerHTML = '';

  if (state.vocab.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No replacement rules yet.';
    list.appendChild(empty);
    return;
  }

  state.vocab.forEach((row, index) => {
    const el = document.createElement('div');
    el.className = 'vocab-row';

    const fromInput = document.createElement('input');
    fromInput.className = 'input';
    fromInput.type = 'text';
    fromInput.value = row.from;
    fromInput.setAttribute('aria-label', 'Misheard phrase');
    fromInput.addEventListener('input', () => {
      state.vocab[index].from = fromInput.value;
      saveSettings();
    });

    const arrow = document.createElement('span');
    arrow.className = 'vocab-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.innerHTML = '&rarr;';

    const toInput = document.createElement('input');
    toInput.className = 'input';
    toInput.type = 'text';
    toInput.value = row.to;
    toInput.setAttribute('aria-label', 'Replacement text');
    toInput.addEventListener('input', () => {
      state.vocab[index].to = toInput.value;
      saveSettings();
    });

    const delBtn = document.createElement('button');
    delBtn.className = 'vocab-del';
    delBtn.type = 'button';
    delBtn.setAttribute('aria-label', `Remove ${row.from || 'rule'}`);
    delBtn.textContent = 'x';
    delBtn.addEventListener('click', () => {
      state.vocab.splice(index, 1);
      saveSettings();
      renderVocab();
    });

    el.append(fromInput, arrow, toInput, delBtn);
    list.appendChild(el);
  });
}

function addVocabRow() {
  const from = $('vocab-from').value.trim();
  const to = $('vocab-to').value.trim();
  if (!from || !to) return;
  const existing = state.vocab.find((r) => r.from.toLowerCase() === from.toLowerCase());
  if (existing) {
    existing.to = to;
  } else {
    state.vocab.push({ from, to });
  }
  $('vocab-from').value = '';
  $('vocab-to').value = '';
  saveSettings();
  renderVocab();
  $('vocab-from').focus();
}

/* ---------- History view ---------- */
function formatRelativeTime(ts) {
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.round(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.round(diffSec / 3600)}h ago`;
  return new Date(ts).toLocaleDateString();
}

function renderHistory() {
  const list = $('history-list');
  list.innerHTML = '';

  if (state.history.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'Your browser dictations will appear here.';
    list.appendChild(empty);
    return;
  }

  for (const item of state.history) {
    const card = document.createElement('div');
    card.className = 'history-item';

    const left = document.createElement('div');
    left.style.minWidth = '0';

    const p = document.createElement('p');
    p.className = 'history-text';
    p.textContent = item.text;

    const meta = document.createElement('div');
    meta.className = 'history-meta';
    meta.textContent = `${item.engine || 'QuickDictate'}  |  ${formatRelativeTime(item.ts)}`;

    left.append(p, meta);

    const copyBtn = document.createElement('button');
    copyBtn.className = 'btn';
    copyBtn.type = 'button';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', async () => {
      await copyText(item.text);
      copyBtn.textContent = 'Copied';
      setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1200);
    });

    card.append(left, copyBtn);
    list.appendChild(card);
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

/* ---------- Settings modal ---------- */
function switchTab(tabId) {
  const meta = TAB_META[tabId] || TAB_META.application;
  $('modal-title').textContent = meta.title;
  $('modal-sub').textContent = meta.sub;

  for (const btn of document.querySelectorAll('.nav-item')) {
    btn.classList.toggle('active', btn.dataset.tab === tabId);
  }
  for (const panel of document.querySelectorAll('.tab-panel')) {
    panel.hidden = panel.id !== `tab-${tabId}`;
  }
}

function openSettings() {
  state.lastFocused = document.activeElement;
  $('settings-backdrop').hidden = false;
  $('settings-close-btn').focus();
}

function closeSettings() {
  $('settings-backdrop').hidden = true;
  if (state.lastFocused && typeof state.lastFocused.focus === 'function') {
    state.lastFocused.focus();
  }
}

function updateEngineSettingsUi() {
  const mode = $('stt-engine').value;
  const needsKey = mode === 'deepgram-byok' || mode === 'openai-byok';
  $('byok-wrap').hidden = !needsKey;
  $('whisper-controls').hidden = mode !== 'local-whisper';

  if (mode === 'deepgram-byok') {
    $('byok-label').textContent = 'Deepgram API key (stays in browser memory)';
    $('byok-key').placeholder = 'dg_...';
  } else if (mode === 'openai-byok') {
    $('byok-label').textContent = 'OpenAI API key (stays in browser memory)';
    $('byok-key').placeholder = 'sk-...';
  }

  if (!state.recording && !state.busy) {
    setStatus(idleStatusText(), 'ready');
  }
}

/* ---------- Offline Whisper Worker ---------- */
function updateWhisperUi() {
  const pill = $('whisper-status-pill');
  const btn = $('whisper-preload-btn');
  const detail = $('whisper-detail');

  if (state.whisperState === 'ready') {
    const devLabel = state.whisperDevice === 'webgpu' ? 'WebGPU' : 'WASM';
    pill.textContent = `Ready (${devLabel})`;
    pill.dataset.kind = 'ready';
    btn.disabled = true;
    btn.textContent = 'Whisper ready';
    detail.textContent = 'Whisper runs in this page, from the browser cache.';
    setPillProgress(100, false);
  } else if (state.whisperState === 'loading') {
    pill.textContent = `Loading ${state.whisperProgress}%`;
    pill.dataset.kind = '';
    btn.disabled = true;
    btn.textContent = `Loading ${state.whisperProgress}%...`;
    detail.textContent = 'Downloading whisper-base.en (cached after first run).';
    setPillProgress(state.whisperProgress, true);
  } else if (state.whisperState === 'error') {
    pill.textContent = 'Load failed';
    pill.dataset.kind = 'error';
    btn.disabled = false;
    btn.textContent = 'Retry download';
  } else {
    pill.textContent = 'Not loaded yet';
    pill.dataset.kind = '';
    btn.disabled = false;
    btn.textContent = 'Download Whisper model';
  }
}

function ensureWhisperWorker() {
  if (state.whisperWorker) return state.whisperWorker;

  const worker = new Worker('./whisper-worker.mjs', { type: 'module' });
  worker.addEventListener('message', (event) => {
    const msg = event.data || {};
    if (msg.type === 'progress') {
      if (typeof msg.progress === 'number') {
        state.whisperProgress = msg.progress;
      }
      state.whisperState = 'loading';
      updateWhisperUi();
      if (state.recording && state.activeEngineMode === 'browser-fallback') {
        setStatus(`Listening (Browser Instant) - Whisper warming ${state.whisperProgress}%`, 'live');
      } else if (!state.recording && $('stt-engine').value === 'local-whisper') {
        setStatus(`Warming up local Whisper (${state.whisperProgress}%)`, 'ready');
      }
      return;
    }

    if (msg.type === 'ready') {
      state.whisperState = 'ready';
      state.whisperDevice = msg.device || 'wasm';
      state.whisperProgress = 100;
      updateWhisperUi();
      if (!state.recording && !state.busy) {
        setStatus(idleStatusText(), 'ready');
      }
      return;
    }

    if (msg.type === 'result') {
      const pending = state.whisperPending.get(msg.id);
      if (pending) {
        state.whisperPending.delete(msg.id);
        pending.resolve(msg);
      }
      return;
    }

    if (msg.type === 'error') {
      if (msg.id && state.whisperPending.has(msg.id)) {
        const pending = state.whisperPending.get(msg.id);
        state.whisperPending.delete(msg.id);
        pending.reject(new Error(msg.message || 'Whisper transcription failed'));
      } else {
        state.whisperState = 'error';
        updateWhisperUi();
        $('whisper-detail').textContent = msg.message || 'Could not load Whisper.';
        setPillProgress(0, false);
        if (!state.recording) {
          setStatus('Whisper could not load. Using Browser Instant is available in Settings.', 'error');
        }
      }
    }
  });

  worker.addEventListener('error', (err) => {
    state.whisperState = 'error';
    updateWhisperUi();
    $('whisper-detail').textContent = err.message || 'Worker failed to start.';
    setPillProgress(0, false);
  });

  state.whisperWorker = worker;
  return worker;
}

function startWhisperWarmup() {
  if (state.whisperState === 'loading' || state.whisperState === 'ready') return;
  state.whisperState = 'loading';
  state.whisperProgress = 2;
  updateWhisperUi();
  const worker = ensureWhisperWorker();
  worker.postMessage({ type: 'load' });
}

function pcm16ChunksToFloat32(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      out[offset++] = chunk[i] / 32768;
    }
  }
  return out;
}

function transcribeWithWhisper(float32Audio) {
  return new Promise((resolve, reject) => {
    const worker = ensureWhisperWorker();
    const id = ++state.whisperSeq;
    state.whisperPending.set(id, { resolve, reject });
    worker.postMessage({ type: 'transcribe', id, audio: float32Audio }, [float32Audio.buffer]);
  });
}

/* ---------- Microphone capture via AudioWorklet (16 kHz mono PCM) ---------- */
async function startMicPcmCapture(onPcmFrame) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });
  let ctx;
  try {
    ctx = new AudioContext({ sampleRate: 16000 });
  } catch {
    ctx = new AudioContext();
  }
  await ctx.audioWorklet.addModule('./pcm-worklet.js');
  const source = ctx.createMediaStreamSource(stream);
  const worklet = new AudioWorkletNode(ctx, 'qd-pcm16-processor', {
    processorOptions: { targetRate: 16000 },
  });

  state.mediaStream = stream;
  state.audioCtx = ctx;
  state.workletNode = worklet;
  state.pcmChunks = [];
  state.pcmBytes = 0;

  worklet.port.onmessage = (event) => {
    const { pcm, rms } = event.data;
    const samples = new Int16Array(pcm);
    state.pcmChunks.push(samples);
    state.pcmBytes += samples.byteLength;
    if (state.engine) state.engine.spansAdd(SpanCount.AudioBytesSent, samples.byteLength);
    updateAudioLevel(rms);
    if (onPcmFrame) onPcmFrame(samples);
  };

  source.connect(worklet);
  const silent = ctx.createGain();
  silent.gain.value = 0;
  worklet.connect(silent);
  silent.connect(ctx.destination);
}

function stopMicPcmCapture() {
  if (state.workletNode) {
    state.workletNode.disconnect();
    state.workletNode = null;
  }
  if (state.mediaStream) {
    for (const track of state.mediaStream.getTracks()) track.stop();
    state.mediaStream = null;
  }
  if (state.audioCtx) {
    state.audioCtx.close().catch(() => {});
    state.audioCtx = null;
  }
  resetWave();
}

/* ---------- Speech engines ---------- */
function browserSpeechAvailable() {
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

async function startBrowserStt(isFallback = false) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    return false;
  }

  const recognition = new SR();
  recognition.continuous = true;
  recognition.interimResults = true;
  const lang = $('opt-language').value;
  recognition.lang = lang && lang !== 'auto' ? lang : 'en-US';

  state.epoch += 1;
  state.engine.spansBegin(state.epoch, isFallback ? 'browser-fallback' : 'browser-speech');
  state.engine.spansMark(SpanMark.Connected);

  recognition.onresult = (event) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const res = event.results[i];
      const text = res[0].transcript;
      if (res.isFinal) {
        setInterim('');
        commitTranscript(text, isFallback ? 'Browser Instant' : 'Browser');
      } else {
        interim += text;
      }
    }
    setInterim(interim.trim());
    setPipCount(state.sessionWords + countWords(interim));
  };

  recognition.onerror = (event) => {
    if (event.error === 'no-speech' || event.error === 'aborted') return;
    setStatus(`Speech recognition error: ${event.error}`, 'error');
  };

  recognition.onend = () => {
    if (state.recording && (state.activeEngineMode === 'browser-stt' || state.activeEngineMode === 'browser-fallback')) {
      try {
        recognition.start();
      } catch {
        // Ignore restart race when stopping.
      }
    }
  };

  state.recognition = recognition;
  recognition.start();

  // Gently animate level ring while Browser SpeechRecognition owns the mic.
  try {
    await startMicPcmCapture(null);
  } catch {
    // Still works without the decorative meter if mic was claimed exclusively.
  }

  return true;
}

function startLivePreviewRecognition() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return false;

  clearLivePreview();
  const token = state.livePreviewToken;
  state.livePreviewActive = true;

  try {
    const recognition = new SR();
    recognition.continuous = true;
    recognition.interimResults = true;
    const lang = $('opt-language').value;
    recognition.lang = lang && lang !== 'auto' ? lang : 'en-US';

    recognition.onresult = (event) => {
      if (token !== state.livePreviewToken || !state.recording) return;
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const text = res[0] ? res[0].transcript : '';
        if (res.isFinal) {
          if (text.trim()) state.livePreviewFinals.push(text.trim());
        } else {
          interim += text;
        }
      }
      state.livePreviewInterim = interim;
      renderLivePreview();
    };

    recognition.onerror = () => {
      // Non-fatal: Whisper PCM capture continues uninterrupted.
    };

    recognition.onend = () => {
      if (token === state.livePreviewToken && state.recording && state.activeEngineMode === 'local-whisper') {
        try {
          recognition.start();
        } catch {
          // Ignore restart race when stopping.
        }
      }
    };

    state.recognition = recognition;
    recognition.start();
    return true;
  } catch {
    clearLivePreview();
    return false;
  }
}

async function startDeepgramByok() {
  const key = $('byok-key').value.trim();
  if (!key) {
    setStatus('Open Settings to enter your Deepgram API key.', 'error');
    openSettings();
    return false;
  }

  state.epoch += 1;
  state.engine.spansBegin(state.epoch, 'deepgram-byok');

  const lang = $('opt-language').value;
  const params = new URLSearchParams({
    model: 'nova-3',
    encoding: 'linear16',
    sample_rate: '16000',
    channels: '1',
    interim_results: 'true',
    smart_format: 'false',
  });
  if (lang && lang !== 'auto') params.set('language', lang);

  const ws = new WebSocket(`wss://api.deepgram.com/v1/listen?${params}`, ['token', key]);
  ws.binaryType = 'arraybuffer';
  state.ws = ws;

  ws.onopen = async () => {
    state.engine.spansMark(SpanMark.Connected);
    setStatus('Listening...', 'live');
    try {
      await startMicPcmCapture((samples) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(samples.buffer);
        }
      });
    } catch (err) {
      setStatus(`Microphone error: ${err.message}`, 'error');
      stopSession();
    }
  };

  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      const alt = msg.channel && msg.channel.alternatives && msg.channel.alternatives[0];
      if (!alt || !alt.transcript) return;
      if (msg.is_final) {
        setInterim('');
        commitTranscript(alt.transcript, 'Deepgram');
      } else {
        setInterim(alt.transcript);
        setPipCount(state.sessionWords + countWords(alt.transcript));
      }
    } catch {
      // Ignore keepalive frames.
    }
  };

  ws.onerror = () => {
    setStatus('Deepgram connection failed. Check your API key in Settings.', 'error');
  };

  ws.onclose = () => {
    if (state.recording && state.activeEngineMode === 'deepgram-byok') {
      stopSession();
    }
  };

  return true;
}

async function startPcmSession(providerTag) {
  state.epoch += 1;
  state.engine.spansBegin(state.epoch, providerTag);
  state.engine.spansMark(SpanMark.Connected);
  try {
    await startMicPcmCapture(null);
    return true;
  } catch (err) {
    setStatus(`Microphone error: ${err.message}`, 'error');
    return false;
  }
}

async function flushLocalWhisper() {
  if (!state.pcmChunks.length) {
    clearLivePreview();
    renderOutput();
    setStatus(idleStatusText(), 'ready');
    return;
  }
  state.busy = true;
  setPillVisual('busy', 'Transcribing...');
  setStatus('Polishing...', 'live');

  try {
    const audio = pcm16ChunksToFloat32(state.pcmChunks);
    const result = await transcribeWithWhisper(audio);
    clearLivePreview();
    if (result.text) {
      commitTranscript(result.text, `Whisper (${result.device || 'local'})`);
      setStatus(`Transcribed by Whisper in this page (${result.elapsedMs} ms)`, 'ready');
    } else {
      renderOutput();
      setStatus(idleStatusText(), 'ready');
    }
  } catch (err) {
    clearLivePreview();
    renderOutput();
    setStatus(`Whisper error: ${err.message}`, 'error');
  } finally {
    state.busy = false;
    setPillVisual('idle', IDLE_LABEL);
  }
}

async function flushOpenAi() {
  const key = $('byok-key').value.trim();
  if (!state.pcmChunks.length || !key) {
    setStatus(idleStatusText(), 'ready');
    return;
  }
  state.busy = true;
  setPillVisual('busy', 'Transcribing...');
  setStatus('Polishing...', 'live');

  const wavBlob = pcm16ChunksToWav(state.pcmChunks, 16000);
  const form = new FormData();
  form.append('file', wavBlob, 'quickdictate.wav');
  form.append('model', 'whisper-1');
  const lang = $('opt-language').value;
  if (lang && lang !== 'auto') form.append('language', lang.split('-')[0]);

  try {
    const resp = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: form,
    });
    if (!resp.ok) {
      const errText = await resp.text();
      setStatus(`OpenAI HTTP ${resp.status}: ${errText.slice(0, 120)}`, 'error');
      return;
    }
    const data = await resp.json();
    commitTranscript(data.text || '', 'OpenAI Whisper');
    setStatus(idleStatusText(), 'ready');
  } catch (err) {
    setStatus(`OpenAI request failed: ${err.message}`, 'error');
  } finally {
    state.busy = false;
    setPillVisual('idle', IDLE_LABEL);
  }
}

/* ---------- Start / Stop session ---------- */
async function startSession() {
  if (state.recording || state.busy) return;
  if (!state.engine) {
    setStatus('Still loading formatting core...', 'ready');
    return;
  }

  cancelSay();
  const chosen = $('stt-engine').value;
  state.sessionWords = 0;
  state.recording = true;
  state.activeEngineMode = chosen;
  setPillVisual('listening', 'Listening...');

  let ok = false;

  if (chosen === 'local-whisper') {
    if (state.whisperState === 'ready') {
      ok = await startPcmSession('local-whisper');
      if (ok) {
        startLivePreviewRecognition();
        setStatus('Listening...', 'live');
      }
    } else {
      // Zero dead wait: start warming Whisper in background immediately.
      startWhisperWarmup();
      if (browserSpeechAvailable()) {
        state.activeEngineMode = 'browser-fallback';
        ok = await startBrowserStt(true);
        if (ok) {
          setStatus(`Listening (Browser Instant) - Whisper warming ${state.whisperProgress}%`, 'live');
        }
      } else {
        // No SpeechRecognition (e.g. Firefox): capture PCM now and transcribe once Whisper finishes.
        ok = await startPcmSession('local-whisper');
        if (ok) {
          setStatus(`Listening - Whisper loading (${state.whisperProgress}%)`, 'live');
        }
      }
    }
  } else if (chosen === 'browser-stt') {
    if (!browserSpeechAvailable()) {
      setStatus('Browser Instant is not supported here. Switch to Local AI in Settings.', 'error');
      ok = false;
    } else {
      ok = await startBrowserStt(false);
      if (ok) setStatus('Listening...', 'live');
    }
  } else if (chosen === 'deepgram-byok') {
    ok = await startDeepgramByok();
  } else if (chosen === 'openai-byok') {
    const key = $('byok-key').value.trim();
    if (!key) {
      setStatus('Open Settings to enter your OpenAI API key.', 'error');
      openSettings();
      ok = false;
    } else {
      ok = await startPcmSession('openai-byok');
      if (ok) setStatus('Listening...', 'live');
    }
  }

  if (!ok) {
    state.recording = false;
    state.activeEngineMode = null;
    setPillVisual('idle', IDLE_LABEL);
  }
}

async function stopSession() {
  if (!state.recording) return;
  const mode = state.activeEngineMode;
  state.recording = false;
  state.activeEngineMode = null;
  setInterim('');

  if (state.engine) {
    state.engine.spansMark(SpanMark.KeyRelease);
    state.engine.spansMark(SpanMark.SttTail);
  }

  if (state.recognition) {
    state.livePreviewToken += 1;
    const rec = state.recognition;
    state.recognition = null;
    try {
      rec.stop();
    } catch {
      // Ignore already stopped.
    }
  }

  if (state.ws) {
    const ws = state.ws;
    state.ws = null;
    try {
      ws.send(JSON.stringify({ type: 'CloseStream' }));
    } catch {
      // Ignore close race.
    }
    ws.close();
  }

  stopMicPcmCapture();

  if (mode === 'local-whisper') {
    await flushLocalWhisper();
    return;
  }
  if (mode === 'openai-byok') {
    await flushOpenAi();
    return;
  }

  setPillVisual('idle', IDLE_LABEL);
  setStatus(idleStatusText(), 'ready');
}

function toggleSession() {
  if (state.recording) {
    stopSession();
  } else {
    startSession();
  }
}

/* ---------- Typed and sample lines: the same text cleanup, no microphone ---------- */
function cancelSay() {
  state.sayToken += 1;
  if ($('talk-pill').dataset.state === 'sample') {
    setInterim('');
    setPillVisual('idle', IDLE_LABEL);
  }
}

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function sayLine(raw, { label = 'Sample', auto = false } = {}) {
  const line = raw.trim();
  if (!line || !state.engine || state.recording || state.busy) return;
  cancelSay();
  const token = state.sayToken;
  if (/^scratch that\W*$/i.test(line) && !state.chunks.length) {
    setStatus('Nothing here to scratch yet. Play a line first.', 'ready');
    return;
  }
  state.sessionWords = 0;
  if (!CALM) {
    setPillVisual('sample', auto ? 'Sample line' : 'Typing your line');
    setStatus('Microphone off. This is text only.', 'ready');
    const words = line.split(/\s+/);
    for (let i = 1; i <= words.length; i += 1) {
      setInterim(words.slice(0, i).join(' '));
      setPipCount(i);
      await wait(120);
      if (token !== state.sayToken) return;
    }
    await wait(320);
    if (token !== state.sayToken) return;
  }
  setInterim('');
  commitTranscript(line, label, !auto);
  flashTarget();
  setPillVisual('idle', IDLE_LABEL);
  setStatus(
    auto && EMBED
      ? 'That was a sample. Now press this and talk.'
      : 'Cleaned up by QuickDictate\u2019s own text code. No microphone used.',
    'ready',
  );
}

function flashTarget() {
  const win = output().closest('.win');
  if (!win || CALM) return;
  win.classList.remove('landed');
  void win.offsetWidth;
  win.classList.add('landed');
}

function initSay() {
  for (const btn of document.querySelectorAll('.say-line')) {
    btn.addEventListener('click', () => sayLine(btn.dataset.say));
  }
  $('say-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const line = $('say-input').value;
    if (!line.trim() || state.recording || state.busy) return;
    $('say-input').value = '';
    sayLine(line, { label: 'Typed' });
  });
}

/* ---------- The embedded demo ---------- */
function initDesk() {
  for (const win of document.querySelectorAll('.win')) {
    const id = win.dataset.target;
    const area = win.querySelector('.win-text');
    state.targets[id] = { area, chunks: [], lastEndsMid: false };
    win.addEventListener('pointerdown', () => setTarget(id));
    win.addEventListener('click', (e) => { if (e.target !== area) area.focus(); });
    area.addEventListener('focus', () => setTarget(id));
  }
  for (const tab of document.querySelectorAll('.desk-tab')) {
    tab.addEventListener('click', () => setTarget(tab.dataset.target));
  }
  setTarget('chat');

  $('output-footer').append($('embed-actions'));
  document.querySelector('.stage').append($('output-footer'));

  window.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    placePip();
  });
  document.documentElement.addEventListener('pointerleave', () => { pointer.x = null; placePip(); });

  // The page around the frame gives it exactly the height it needs.
  const stage = document.querySelector('.stage');
  const tell = () => parent.postMessage({ qdHeight: Math.ceil(stage.getBoundingClientRect().height) }, location.origin);
  new ResizeObserver(tell).observe(stage);
  tell();
}

// One sample line plays by itself the first time the demo is on screen, so a visitor sees
// what it does before touching anything. It is text only and any click or key stops it.
function autoplayOnce() {
  let touched = false;
  const stop = () => {
    if (touched) return;
    touched = true;
    seen.disconnect();
  };
  const seen = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.intersectionRatio >= 0.35)) return;
    seen.disconnect();
    setTimeout(() => {
      if (touched || document.hidden) return;
      sayLine(document.querySelector('.say-line').dataset.say, { auto: true });
    }, CALM ? 0 : 700);
  }, { threshold: [0, 0.35] });
  window.addEventListener('pointerdown', stop, { capture: true });
  window.addEventListener('keydown', stop, { capture: true });
  seen.observe(document.querySelector('.desk'));
}

/* ---------- Optional AI cleanup (WASM safety-checked edit list) ---------- */
async function runPolishPass() {
  if (!state.engine) return;
  const original = output().value;
  if (!state.engine.polishWorth(original)) {
    $('polish-status').textContent = 'Need 24 to 8,000 characters first.';
    return;
  }
  const key = $('polish-key').value.trim();
  const endpoint = $('polish-endpoint').value.trim();
  const model = $('polish-model').value.trim();
  if (!key || !endpoint || !model) {
    $('polish-status').textContent = 'Enter endpoint, model, and API key.';
    return;
  }

  const body = state.engine.polishRequestBody(model, original);
  $('polish-status').textContent = 'Polishing...';
  setStatus('Polishing...', 'live');

  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(body),
    });
    const rawReply = await resp.text();
    if (!resp.ok) {
      $('polish-status').textContent = `HTTP ${resp.status}`;
      setStatus(idleStatusText(), 'ready');
      return;
    }
    try {
      const parsed = JSON.parse(rawReply);
      if (parsed.usage) {
        state.engine.spansAdd(SpanCount.PolishTokensIn, parsed.usage.prompt_tokens || 0);
        state.engine.spansAdd(SpanCount.PolishTokensOut, parsed.usage.completion_tokens || 0);
      }
    } catch {
      // Handled by WASM parse_reply.
    }

    const result = state.engine.polishApplyReply(original, rawReply);
    state.engine.spansMark(SpanMark.PolishDone);
    if (!result.ok) {
      $('polish-status').textContent = `Rejected: ${result.error}`;
      setStatus(idleStatusText(), 'ready');
      return;
    }
    if (!result.changed) {
      $('polish-status').textContent = 'Already clean.';
      setStatus(idleStatusText(), 'ready');
      return;
    }
    state.chunks = [{ raw: original, processed: result.polished, endsMid: false }];
    state.lastEndsMid = false;
    renderOutput();
    pushHistory(result.polished, 'AI cleanup');
    $('polish-status').textContent = `Applied ${result.edit_count} safe edit(s).`;
    setStatus(idleStatusText(), 'ready');
  } catch (err) {
    $('polish-status').textContent = `Failed: ${err.message}`;
    setStatus(idleStatusText(), 'ready');
  }
}

/* ---------- Keyboard hotkey (Hold Space to Talk) ---------- */
function isEditableTarget(target) {
  if (!target) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function bindHotkeys() {
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('settings-backdrop').hidden) {
      e.preventDefault();
      closeSettings();
      return;
    }
    if (e.code !== 'Space') return;
    if (!$('settings-backdrop').hidden) return;
    if (isEditableTarget(e.target)) return;
    if (e.target && e.target.id === 'talk-pill') {
      // Let space press-and-hold own the pill cleanly.
      e.preventDefault();
    } else {
      e.preventDefault();
    }
    if (e.repeat || state.spaceHeld) return;
    state.spaceHeld = true;
    if (!state.recording && !state.busy) {
      state.spaceStartedSession = true;
      startSession();
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code !== 'Space') return;
    if (!state.spaceHeld) return;
    state.spaceHeld = false;
    if (state.spaceStartedSession) {
      state.spaceStartedSession = false;
      if (state.recording) stopSession();
    }
  });

  window.addEventListener('blur', () => {
    if (state.spaceHeld && state.spaceStartedSession) {
      state.spaceHeld = false;
      state.spaceStartedSession = false;
      if (state.recording) stopSession();
    }
  });
}

/* ---------- Init ---------- */
async function init() {
  if (EMBED) initDesk();
  setPillVisual('idle', IDLE_LABEL);
  loadHistory();
  renderHistory();

  const saved = loadSavedSettings();
  if (saved.sttEngine) $('stt-engine').value = saved.sttEngine;
  if (saved.language) $('opt-language').value = saved.language;
  if (typeof saved.autoPunct === 'boolean') $('opt-auto-punct').checked = saved.autoPunct;
  if (typeof saved.autoSpace === 'boolean') $('opt-auto-space').checked = saved.autoSpace;
  if (typeof saved.autoNewline === 'boolean') $('opt-auto-newline').checked = saved.autoNewline;
  if (typeof saved.voiceCommands === 'boolean') $('opt-voice-commands').checked = saved.voiceCommands;

  try {
    const engine = await loadQuickDictateEngine('./quickdictate_web.wasm');
    state.engine = engine;
    const defaults = {
      ...(engine.defaultReplacements() || {}),
      superbase: 'Supabase',
      Superbase: 'Supabase',
    };
    state.defaultVocab = Object.entries(defaults).map(([from, to]) => ({ from, to }));

    if (saved.vocab && typeof saved.vocab === 'object') {
      state.vocab = Object.entries(saved.vocab).map(([from, to]) => ({ from, to: String(to) }));
    } else {
      state.vocab = state.defaultVocab.map((r) => ({ ...r }));
    }
    renderVocab();
    $('wasm-meta').textContent = `Rust core loaded (${(engine.bytes / 1024).toFixed(0)} KB, ${engine.loadMs} ms)`;
    setStatus(idleStatusText(), 'ready');
  } catch (err) {
    $('wasm-meta').textContent = 'Rust core failed to load';
    setStatus(`Could not load QuickDictate core: ${err.message}`, 'error');
  }

  // Main controls
  $('talk-pill').addEventListener('click', toggleSession);
  $('copy-btn').addEventListener('click', async () => {
    await copyText(output().value);
    $('copy-btn').textContent = 'Copied';
    setTimeout(() => { $('copy-btn').textContent = 'Copy'; }, 1200);
  });
  $('undo-btn').addEventListener('click', () => {
    if (state.chunks.length > 0) {
      commitTranscript('scratch that', 'Undo');
    } else {
      output().value = '';
      renderOutput();
    }
  });
  // Hand edits become the text the next words are added to.
  for (const area of document.querySelectorAll('.output-area, .win-text')) {
    area.addEventListener('input', () => {
      const val = area.value;
      state.chunks = val ? [{ raw: val, processed: val, endsMid: false }] : [];
      state.lastEndsMid = false;
      $('output-actions').hidden = val.trim().length === 0;
    });
  }

  // Modal open/close & nav
  $('settings-open-btn').addEventListener('click', openSettings);
  $('embed-settings-btn')?.addEventListener('click', openSettings);
  $('settings-close-btn').addEventListener('click', closeSettings);
  $('settings-done-btn').addEventListener('click', closeSettings);
  $('settings-backdrop').addEventListener('click', (e) => {
    if (e.target === $('settings-backdrop')) closeSettings();
  });
  for (const btn of document.querySelectorAll('.nav-item')) {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  }

  // Settings change persistence
  $('stt-engine').addEventListener('change', () => {
    saveSettings();
    updateEngineSettingsUi();
  });
  for (const id of ['opt-language', 'opt-auto-punct', 'opt-auto-space', 'opt-auto-newline', 'opt-voice-commands']) {
    $(id).addEventListener('change', saveSettings);
  }
  $('whisper-preload-btn').addEventListener('click', startWhisperWarmup);
  $('polish-btn').addEventListener('click', runPolishPass);

  // Vocabulary controls
  $('vocab-add-btn').addEventListener('click', addVocabRow);
  $('vocab-from').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      $('vocab-to').focus();
    }
  });
  $('vocab-to').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addVocabRow();
    }
  });
  $('vocab-reset-btn').addEventListener('click', () => {
    state.vocab = state.defaultVocab.map((r) => ({ ...r }));
    saveSettings();
    renderVocab();
  });

  // History controls
  $('history-clear-btn').addEventListener('click', () => {
    state.history = [];
    saveHistory();
    renderHistory();
  });

  initSay();
  updateEngineSettingsUi();
  updateWhisperUi();
  bindHotkeys();
  if (EMBED && state.engine) autoplayOnce();
}

init();
