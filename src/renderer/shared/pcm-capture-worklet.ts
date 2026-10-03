/**
 * AudioWorklet processor that turns microphone frames into the mono 16-bit PCM
 * chunks the main process hands to Whisper. This replaces the deprecated
 * `ScriptProcessorNode` capture path.
 *
 * The worklet global scope has neither the DOM lib nor modules, so the base
 * class and `registerProcessor` are read off `globalThis`, and the processor
 * registers itself as soon as `audioWorklet.addModule()` evaluates this file.
 */
const workletScope = globalThis as unknown as {
  AudioWorkletProcessor: new () => { readonly port: MessagePort };
  registerProcessor: (name: string, processor: unknown) => void;
};

class PcmCaptureProcessor extends workletScope.AudioWorkletProcessor {
  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0];

    if (channel?.length) {
      const pcm16 = new Int16Array(channel.length);

      for (let i = 0; i < channel.length; i++) {
        const sample = Math.max(-1, Math.min(1, channel[i]));
        pcm16[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      }

      this.port.postMessage(pcm16.buffer, [pcm16.buffer]);
    }

    return true;
  }
}

workletScope.registerProcessor("pcm-capture", PcmCaptureProcessor);
