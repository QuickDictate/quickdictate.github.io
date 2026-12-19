import { loadQuickDictateEngine, SpanCount, SpanMark, pcm16ChunksToWav } from './engine.mjs';

const $ = (id) => document.getElementById(id);

const state = {
  engine: null,
  epoch: 0,
  recording: false,
  mode: 'browser-stt',
  history: [], // array of committed { raw, processed, endsMid }
  lastEndsMid: false,
  // AudioWorklet capture state
  audioCtx: null,
  mediaStream: null,
  workletNode: null,
  pcmChunks: [],
  pcmBytes: 0,
  // WebSocket (Deepgram BYOK)
  ws: null,
  // Browser SpeechRecognition
  recognition: null,
};

function setStatus(msg, kind = 'idle') {
  const el = $('status-line');
  el.textContent = msg;
  el.dataset.kind = kind;
}

function getPipelineOptions() {
  let replacements = {};
  try {
    const parsed = JSON.parse($('replacements-json').value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      replacements = parsed;
    }
  } catch {
    // Keep empty object while user is mid-edit; validator note shows status.
  }

  return {
    language: $('opt-language').value,
    auto_punct: $('opt-auto-punct').checked,
    auto_space: $('opt-auto-space').checked,
    auto_newline: $('opt-auto-newline').checked,
    voice_commands: $('opt-voice-commands').checked,
    replacements,
  };
}

function renderScratchpad() {
  const out = state.history.map((item) => item.processed).join('');
  $('scratchpad').value = out;
  $('undo-btn').disabled = state.history.length === 0;
  $('copy-btn').disabled = out.length === 0;
  $('clear-btn').disabled = state.history.length === 0;
  $('word-count').textContent = countWords(out) + ' words';
  updatePolishEligibility();
}

function countWords(text) {
  const t = text.trim();
  return t ? t.split(/\s+/).length : 0;
}

function renderSpan() {
  if (!state.engine) return;
  const rec = state.engine.spansRecord();
  $('spans-json').textContent = JSON.stringify(rec, null, 2);
}

function updatePolishEligibility() {
  if (!state.engine) return;
  const text = $('scratchpad').value;
  const worth = state.engine.polishWorth(text);
  $('polish-eligibility').textContent = worth
    ? 'Ready for polish pass (24 to 8,000 chars).'
    : 'Needs 24 to 8,000 characters for polish pass.';
}

function commitTranscript(rawText, providerLabel = null) {
  if (!state.engine) return;
  const trimmed = rawText.trim();
  if (!trimmed) return;

  if (providerLabel) {
    state.epoch += 1;
    state.engine.spansBegin(state.epoch, providerLabel);
    state.engine.spansMark(SpanMark.Connected);
    state.engine.spansMark(SpanMark.KeyRelease);
    state.engine.spansMark(SpanMark.SttTail);
  }
  state.engine.spansMark(SpanMark.FinalTranscript);
  state.engine.spansAdd(SpanCount.SttMessages, 1);

  const opts = getPipelineOptions();
  const res = state.engine.processTranscript({
    raw: rawText,
    continuing: state.lastEndsMid,
    ...opts,
  });

  if (res.error) {
    setStatus(`WASM error: ${res.error}`, 'error');
    return;
  }

  let logLine = '';
  if (res.scratch_that) {
    const undone = state.history.pop();
    state.lastEndsMid = state.history.length > 0 ? state.history[state.history.length - 1].endsMid : false;
    logLine = undone
      ? `Scratch that: removed previous chunk (${undone.processed.trim().slice(0, 48)})`
      : 'Scratch that: nothing to undo';
    if (res.processed.trim()) {
      state.history.push({ raw: res.remaining_raw, processed: res.processed, endsMid: res.ends_mid_sentence });
      state.lastEndsMid = res.ends_mid_sentence;
      logLine += ' and kept remaining text';
    }
  } else {
    state.history.push({ raw: rawText, processed: res.processed, endsMid: res.ends_mid_sentence });
    state.lastEndsMid = res.ends_mid_sentence;
    logLine = `Processed: ${res.processed}`;
  }

  $('last-result').textContent = logLine;
  state.engine.spansMark(SpanMark.Typed);
  state.engine.spansMark(SpanMark.PasteDone);
  renderScratchpad();
  renderSpan();
}

function updateLivePreview() {
  if (!state.engine) return;
  const raw = $('raw-input').value;
  if (!raw.trim()) {
    $('preview-output').textContent = 'Formatted output appears here in real time.';
    $('preview-meta').textContent = '';
    return;
  }
  const opts = getPipelineOptions();
  const res = state.engine.processTranscript({
    raw,
    continuing: state.lastEndsMid,
    ...opts,
  });
  if (res.error) {
    $('preview-output').textContent = `Error: ${res.error}`;
    return;
  }
  $('preview-output').textContent = res.processed || '(empty after scratch that)';
  const flags = [];
  if (res.scratch_that) flags.push('scratch_that=true');
  if (res.ends_mid_sentence) flags.push('ends_mid_sentence=true');
  if (state.lastEndsMid) flags.push('continuing=true');
  $('preview-meta').textContent = flags.length ? flags.join('  |  ') : 'ready';
}

function validateReplacements() {
  const el = $('replacements-status');
  try {
    const parsed = JSON.parse($('replacements-json').value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      el.textContent = 'Must be a JSON object of "from": "to" strings.';
      el.dataset.kind = 'error';
      return false;
    }
    el.textContent = `${Object.keys(parsed).length} active rules`;
    el.dataset.kind = 'ok';
    return true;
  } catch (e) {
    el.textContent = `Invalid JSON: ${e.message}`;
    el.dataset.kind = 'error';
    return false;
  }
}

async function startMicPcmCapture(onPcmFrame) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });
  const ctx = new AudioContext();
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

    const pct = Math.min(100, Math.round(rms * 420));
    $('level-bar').style.width = `${pct}%`;
    $('pcm-stats').textContent = `16 kHz mono PCM: ${(state.pcmBytes / 1024).toFixed(1)} KB captured`;

    if (onPcmFrame) onPcmFrame(samples);
  };

  source.connect(worklet);
  // Keep processor alive without echoing mic to speakers.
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
  $('level-bar').style.width = '0%';
}

async function startBrowserStt() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    setStatus('This browser does not expose Web Speech API. Switch to Deepgram BYOK, OpenAI BYOK, or paste raw text.', 'error');
    return false;
  }
  const recognition = new SR();
  recognition.continuous = true;
  recognition.interimResults = true;
  const lang = $('opt-language').value;
  recognition.lang = lang && lang !== 'auto' ? lang : 'en-US';

  state.epoch += 1;
  state.engine.spansBegin(state.epoch, 'browser-speech');
  state.engine.spansMark(SpanMark.Connected);

  recognition.onresult = (event) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const res = event.results[i];
      const text = res[0].transcript;
      if (res.isFinal) {
        commitTranscript(text);
        $('interim-line').textContent = '';
      } else {
        interim += text;
      }
    }
    if (interim) $('interim-line').textContent = `Listening: ${interim}`;
  };

  recognition.onerror = (event) => {
    setStatus(`Browser STT error: ${event.error}`, 'error');
  };

  recognition.onend = () => {
    if (state.recording && state.mode === 'browser-stt') {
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
}

async function startDeepgramByok() {
  const key = $('byok-key').value.trim();
  if (!key) {
    setStatus('Enter your Deepgram API key first. It stays in your browser.', 'error');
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
    setStatus('Connected to Deepgram directly from your browser. Speak now.', 'live');
    try {
      await startMicPcmCapture((samples) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(samples.buffer);
        }
      });
    } catch (err) {
      setStatus(`Microphone error: ${err.message}`, 'error');
      stopRecording();
    }
  };

  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      const alt = msg.channel && msg.channel.alternatives && msg.channel.alternatives[0];
      if (!alt || !alt.transcript) return;
      if (msg.is_final) {
        commitTranscript(alt.transcript);
        $('interim-line').textContent = '';
      } else {
        $('interim-line').textContent = `Listening: ${alt.transcript}`;
      }
    } catch {
      // Ignore non-JSON keepalive frames.
    }
  };

  ws.onerror = () => {
    setStatus('Deepgram WebSocket failed. Check your API key and network.', 'error');
  };

  ws.onclose = () => {
    if (state.recording && state.mode === 'deepgram-byok') {
      stopRecording();
    }
  };

  return true;
}

async function startOpenAiPcmCapture() {
  const key = $('byok-key').value.trim();
  if (!key) {
    setStatus('Enter your OpenAI API key first. It stays in your browser.', 'error');
    return false;
  }
  state.epoch += 1;
  state.engine.spansBegin(state.epoch, 'openai-byok');
  state.engine.spansMark(SpanMark.Connected);
  try {
    await startMicPcmCapture(null);
    return true;
  } catch (err) {
    setStatus(`Microphone error: ${err.message}`, 'error');
    return false;
  }
}

async function flushOpenAiRecording() {
  const key = $('byok-key').value.trim();
  if (!state.pcmChunks.length || !key) return;
  const wavBlob = pcm16ChunksToWav(state.pcmChunks, 16000);
  setStatus(`Sending ${(wavBlob.size / 1024).toFixed(1)} KB WAV to OpenAI Whisper...`, 'busy');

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
      setStatus(`OpenAI HTTP ${resp.status}: ${errText.slice(0, 140)}`, 'error');
      return;
    }
    const data = await resp.json();
    commitTranscript(data.text || '');
    setStatus('Transcribed via OpenAI and processed through QuickDictate WASM.', 'idle');
  } catch (err) {
    setStatus(`OpenAI request failed: ${err.message}`, 'error');
  }
}

async function toggleRecording() {
  if (state.recording) {
    await stopRecording();
    return;
  }

  state.mode = $('stt-mode').value;
  state.recording = true;
  $('mic-btn').textContent = 'Stop listening';
  $('mic-btn').classList.add('recording');

  let ok = false;
  if (state.mode === 'browser-stt') {
    ok = await startBrowserStt();
    if (ok) setStatus('Listening via browser SpeechRecognition into QuickDictate WASM.', 'live');
  } else if (state.mode === 'deepgram-byok') {
    ok = await startDeepgramByok();
  } else if (state.mode === 'openai-byok') {
    ok = await startOpenAiPcmCapture();
    if (ok) setStatus('Recording 16 kHz PCM via AudioWorklet. Click Stop to transcribe with OpenAI.', 'live');
  } else if (state.mode === 'pcm-only') {
    try {
      await startMicPcmCapture(null);
      ok = true;
      setStatus('Capturing live 16 kHz mono PCM via AudioWorklet (local mic check, no upload).', 'live');
    } catch (err) {
      setStatus(`Microphone error: ${err.message}`, 'error');
      ok = false;
    }
  }

  if (!ok) {
    state.recording = false;
    $('mic-btn').textContent = 'Start dictation';
    $('mic-btn').classList.remove('recording');
  }
}

async function stopRecording() {
  state.recording = false;
  $('mic-btn').textContent = 'Start dictation';
  $('mic-btn').classList.remove('recording');
  $('interim-line').textContent = '';

  if (state.engine) {
    state.engine.spansMark(SpanMark.KeyRelease);
    state.engine.spansMark(SpanMark.SttTail);
  }

  if (state.recognition) {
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

  const wasOpenAi = state.mode === 'openai-byok';
  stopMicPcmCapture();

  if (wasOpenAi) {
    await flushOpenAiRecording();
  } else if (state.mode === 'pcm-only') {
    setStatus(`Stopped. Captured ${(state.pcmBytes / 1024).toFixed(1)} KB of 16 kHz mono PCM.`, 'idle');
  } else {
    setStatus('Ready.', 'idle');
  }
  renderSpan();
}

async function runPolishPass() {
  if (!state.engine) return;
  const original = $('scratchpad').value;
  if (!state.engine.polishWorth(original)) {
    setStatus('Polish pass needs 24 to 8,000 characters in the scratchpad.', 'error');
    return;
  }
  const key = $('polish-key').value.trim();
  const endpoint = $('polish-endpoint').value.trim();
  const model = $('polish-model').value.trim();
  if (!key || !endpoint || !model) {
    setStatus('Enter your polish API endpoint, model, and key (stays in browser).', 'error');
    return;
  }

  const body = state.engine.polishRequestBody(model, original);
  $('polish-status').textContent = 'Calling endpoint with QuickDictate edit-list prompt...';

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
      $('polish-status').textContent = `HTTP ${resp.status}: ${rawReply.slice(0, 140)}`;
      return;
    }
    try {
      const parsed = JSON.parse(rawReply);
      if (parsed.usage) {
        state.engine.spansAdd(SpanCount.PolishTokensIn, parsed.usage.prompt_tokens || 0);
        state.engine.spansAdd(SpanCount.PolishTokensOut, parsed.usage.completion_tokens || 0);
      }
    } catch {
      // Handled by WASM parse_reply below.
    }

    const result = state.engine.polishApplyReply(original, rawReply);
    state.engine.spansMark(SpanMark.PolishDone);
    renderSpan();

    if (!result.ok) {
      $('polish-status').textContent = `Rejected reply: ${result.error}`;
      return;
    }
    if (!result.changed) {
      $('polish-status').textContent = `No safe edits applied (${result.edit_count} returned). Original kept.`;
      return;
    }
    state.history = [{ raw: original, processed: result.polished, endsMid: false }];
    state.lastEndsMid = false;
    renderScratchpad();
    $('polish-status').textContent = `Applied ${result.edit_count} safety-checked edit(s) via QuickDictate WASM.`;
  } catch (err) {
    $('polish-status').textContent = `Polish request failed: ${err.message}`;
  }
}

function updateModeHint() {
  const mode = $('stt-mode').value;
  const needsKey = mode === 'deepgram-byok' || mode === 'openai-byok';
  $('byok-row').hidden = !needsKey;
  if (mode === 'deepgram-byok') {
    $('byok-label').textContent = 'Deepgram API key (browser WebSocket only)';
    $('byok-key').placeholder = 'dg_...';
  } else if (mode === 'openai-byok') {
    $('byok-label').textContent = 'OpenAI API key (browser HTTPS only)';
    $('byok-key').placeholder = 'sk-...';
  }
}

async function init() {
  try {
    const engine = await loadQuickDictateEngine('./quickdictate_web.wasm');
    state.engine = engine;
    $('wasm-badge').textContent = `Rust WASM core loaded (${(engine.bytes / 1024).toFixed(0)} KB, ${engine.loadMs} ms)`;
    $('wasm-badge').dataset.ready = 'true';

    const defaults = engine.defaultReplacements();
    $('replacements-json').value = JSON.stringify(defaults, null, 2);
    validateReplacements();
    updatePolishEligibility();
    renderSpan();
    setStatus('Ready. Speak with your mic or run raw STT text through the real Rust engine.', 'idle');
  } catch (err) {
    $('wasm-badge').textContent = 'WASM failed to load';
    setStatus(`Could not load QuickDictate WASM core: ${err.message}`, 'error');
  }

  $('stt-mode').addEventListener('change', updateModeHint);
  $('mic-btn').addEventListener('click', toggleRecording);
  $('raw-input').addEventListener('input', updateLivePreview);
  $('commit-btn').addEventListener('click', () => {
    const text = $('raw-input').value;
    if (!text.trim()) return;
    commitTranscript(text, 'manual-input');
    $('raw-input').value = '';
    updateLivePreview();
  });

  for (const id of ['opt-language', 'opt-auto-punct', 'opt-auto-space', 'opt-auto-newline', 'opt-voice-commands']) {
    $(id).addEventListener('change', updateLivePreview);
  }
  $('replacements-json').addEventListener('input', () => {
    if (validateReplacements()) updateLivePreview();
  });

  $('undo-btn').addEventListener('click', () => {
    commitTranscript('scratch that', 'voice-command');
  });
  $('clear-btn').addEventListener('click', () => {
    state.history = [];
    state.lastEndsMid = false;
    renderScratchpad();
    $('last-result').textContent = 'Cleared scratchpad.';
  });
  $('copy-btn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('scratchpad').value);
      $('copy-btn').textContent = 'Copied';
      setTimeout(() => { $('copy-btn').textContent = 'Copy text'; }, 1400);
    } catch {
      $('scratchpad').select();
      document.execCommand('copy');
    }
  });
  $('polish-btn').addEventListener('click', runPolishPass);

  for (const btn of document.querySelectorAll('[data-sample]')) {
    btn.addEventListener('click', () => {
      $('raw-input').value = btn.dataset.sample;
      updateLivePreview();
    });
  }

  updateModeHint();
}

init();
