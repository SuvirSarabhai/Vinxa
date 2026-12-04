class VinxaTabPCM extends AudioWorkletProcessor {
  constructor() { super(); this.frame = new Int16Array(1600); this.index = 0; this.weight = 0; this.sum = 0; this.ratio = sampleRate / 16000 }
  process(inputs) {
    const channels = inputs[0]
    if (!channels?.length) return true
    for (let i = 0; i < channels[0].length; i++) {
      let value = 0
      for (const channel of channels) value += channel[i] / channels.length
      let remaining = 1
      while (remaining > 1e-9) {
        const amount = Math.min(remaining, this.ratio - this.weight)
        this.sum += value * amount; this.weight += amount; remaining -= amount
        if (this.weight >= this.ratio - 1e-9) {
          this.frame[this.index++] = Math.round(Math.max(-1, Math.min(1, this.sum / this.ratio)) * 32767)
          this.weight = 0; this.sum = 0
          if (this.index === 1600) { this.port.postMessage(this.frame.buffer, [this.frame.buffer]); this.frame = new Int16Array(1600); this.index = 0 }
        }
      }
    }
    return true
  }
}
registerProcessor('vinxa-tab-pcm', VinxaTabPCM)
