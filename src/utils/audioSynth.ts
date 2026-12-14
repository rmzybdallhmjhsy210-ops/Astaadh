// Synthesizes valid PCM WAV audio Data URLs offline so seeded and simulated
// voice notes actually play in HTML5 <audio> elements with zero external dependencies.

function writeString(view: DataView, offset: number, str: string) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

export function createVoiceNoteWavDataUrl(durationSec = 4, seedFreq = 260): string {
  const sampleRate = 16000;
  const numSamples = Math.floor(sampleRate * durationSec);
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(view, 36, 'data');
  view.setUint32(40, numSamples * 2, true);

  // Create natural speech-like amplitude syllables
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const syllableEnvelope = Math.max(0, Math.sin(t * Math.PI * 2.4)) * 0.65 + 0.15;
    const fadeIn = Math.min(1, t / 0.08);
    const fadeOut = Math.min(1, (durationSec - t) / 0.12);
    const pitchMod = seedFreq + Math.sin(t * 5.5) * 32;
    const wave =
      0.55 * Math.sin(2 * Math.PI * pitchMod * t) +
      0.25 * Math.sin(2 * Math.PI * (pitchMod * 1.5) * t);

    const sample = Math.max(-1, Math.min(1, wave * syllableEnvelope * fadeIn * fadeOut * 0.45));
    view.setInt16(44 + i * 2, sample * 32767, true);
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `data:audio/wav;base64,${btoa(binary)}`;
}
