/**
 * AudioWorkletProcessor that captures microphone audio and emits
 * 16 kHz mono Int16 PCM frames plus RMS level metrics.
 */
class Pcm16WorkletProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.targetRate = (options.processorOptions && options.processorOptions.targetRate) || 16000;
    this.inputRate = sampleRate;
    this.ratio = this.inputRate / this.targetRate;
    this.phase = 0;
    this.chunkSize = 1600; // 100 ms at 16 kHz
    this.out = new Int16Array(this.chunkSize);
    this.outIdx = 0;
    this.energySum = 0;
    this.energyCount = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const ch = input[0];

    while (this.phase < ch.length) {
      const idx = Math.floor(this.phase);
      const frac = this.phase - idx;
      const s0 = ch[idx];
      const s1 = idx + 1 < ch.length ? ch[idx + 1] : s0;
      const sample = s0 + (s1 - s0) * frac;

      const clamped = Math.max(-1, Math.min(1, sample));
      this.energySum += clamped * clamped;
      this.energyCount += 1;

      this.out[this.outIdx++] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);

      if (this.outIdx >= this.chunkSize) {
        const rms = this.energyCount > 0 ? Math.sqrt(this.energySum / this.energyCount) : 0;
        const copy = this.out.slice(0);
        this.port.postMessage({ pcm: copy.buffer, rms }, [copy.buffer]);
        this.outIdx = 0;
        this.energySum = 0;
        this.energyCount = 0;
      }

      this.phase += this.ratio;
    }

    this.phase -= ch.length;
    return true;
  }
}

registerProcessor('qd-pcm16-processor', Pcm16WorkletProcessor);
