/**
 * Thin wrapper around QuickDictate's real Rust core compiled to WebAssembly
 * (kit/web -> quickdictate_web.wasm).
 *
 * Uses plain linear-memory exports (qd_alloc / qd_dealloc / qd_out_ptr /
 * qd_out_len) with zero binding generator, matching VectorMagik's kit/web ABI.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export async function loadQuickDictateEngine(wasmUrl = './quickdictate_web.wasm') {
  const t0 = performance.now();
  const imports = {
    env: {
      qd_now_ms: () => performance.now(),
    },
  };

  let bytes;
  let instance;

  if (typeof WebAssembly.instantiateStreaming === 'function' && typeof window !== 'undefined') {
    const resp = await fetch(wasmUrl);
    if (!resp.ok) throw new Error(`Failed to fetch ${wasmUrl}: HTTP ${resp.status}`);
    const clone = resp.clone();
    bytes = (await clone.arrayBuffer()).byteLength;
    const result = await WebAssembly.instantiateStreaming(resp, imports);
    instance = result.instance;
  } else {
    const resp = await fetch(wasmUrl);
    if (!resp.ok) throw new Error(`Failed to fetch ${wasmUrl}: HTTP ${resp.status}`);
    const buf = await resp.arrayBuffer();
    bytes = buf.byteLength;
    const result = await WebAssembly.instantiate(buf, imports);
    instance = result.instance;
  }

  const ex = instance.exports;
  const loadMs = Math.round(performance.now() - t0);

  function readOut() {
    const ptr = ex.qd_out_ptr();
    const len = ex.qd_out_len();
    if (len === 0) return '';
    return decoder.decode(new Uint8Array(ex.memory.buffer, ptr, len));
  }

  function withInput(str, fn) {
    const encoded = encoder.encode(str);
    const len = encoded.length;
    const ptr = ex.qd_alloc(len);
    if (len > 0) {
      new Uint8Array(ex.memory.buffer, ptr, len).set(encoded);
    }
    try {
      return fn(ptr, len);
    } finally {
      ex.qd_dealloc(ptr, len);
    }
  }

  function callJsonOut(fnName, inputStr) {
    if (inputStr === undefined) {
      ex[fnName]();
      return JSON.parse(readOut());
    }
    return withInput(inputStr, (ptr, len) => {
      ex[fnName](ptr, len);
      return JSON.parse(readOut());
    });
  }

  return {
    bytes,
    loadMs,

    defaultReplacements() {
      return callJsonOut('qd_default_replacements_json');
    },

    processTranscript(options) {
      return callJsonOut('qd_process_transcript', JSON.stringify(options));
    },

    polishWorth(text) {
      return withInput(text, (ptr, len) => ex.qd_polish_worth(ptr, len) === 1);
    },

    polishSystemPrompt() {
      ex.qd_polish_system_prompt();
      return readOut();
    },

    polishRequestBody(model, text) {
      return callJsonOut('qd_polish_request_body', JSON.stringify({ model, text }));
    },

    polishApplyReply(original, rawReply) {
      return callJsonOut(
        'qd_polish_apply_reply',
        JSON.stringify({ original, raw_reply: rawReply }),
      );
    },

    spansBegin(epoch, provider) {
      withInput(provider, (ptr, len) => {
        ex.qd_spans_begin(BigInt(epoch), ptr, len);
      });
    },

    spansMark(markId) {
      ex.qd_spans_mark(markId);
    },

    spansAdd(countId, n) {
      ex.qd_spans_add(countId, BigInt(n));
    },

    spansRecord() {
      return callJsonOut('qd_spans_record_json');
    },
  };
}

export const SpanMark = {
  Connected: 0,
  KeyRelease: 1,
  SttTail: 2,
  FinalTranscript: 3,
  PolishDone: 4,
  Typed: 5,
  PasteDone: 6,
};

export const SpanCount = {
  SttMessages: 0,
  PolishTokensIn: 1,
  PolishTokensOut: 2,
  AudioBytesSent: 3,
  AudioSamplesDropped: 4,
};

/** Wrap raw 16 kHz mono Int16 PCM chunks into a valid RIFF/WAV Blob. */
export function pcm16ChunksToWav(chunks, sampleRate = 16000) {
  let totalSamples = 0;
  for (const c of chunks) totalSamples += c.length;
  const dataBytes = totalSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeAscii = (offset, text) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      view.setInt16(offset, chunk[i], true);
      offset += 2;
    }
  }
  return new Blob([buffer], { type: 'audio/wav' });
}
