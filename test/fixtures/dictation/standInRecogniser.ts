// A recogniser process that knows no speech: it answers the server's requests (electron/app/dictationRecogniserProtocol.ts)
// with what a suite can check, so the process's lifetime is tested over a real process and no model.
//
//   load      answers `loaded` after 7 ms of pretended loading; the model `small` fails to load
//   detect    answers one probability, a half, per 512 samples, and the state it was given
//   transcribe  answers the number of samples it was sent and the language; `de` ends the process without an answer
//               (a crash), `fr` never answers (a stuck decode), `ja` answers what is not an answer
process.on('message', (message: { readonly kind: string; readonly requestId: number; readonly model?: string; readonly language?: string; readonly audio?: Float32Array; readonly state?: Float32Array }) => {
  const { requestId } = message;
  if (message.kind === 'load') {
    process.send?.({
      requestId,
      reply: message.model === 'small' ? { kind: 'loadFailed', failure: 'modelMissing', detail: 'no such model here' } : { kind: 'loaded', loadMs: 7 },
    });
    return;
  }
  if (message.kind === 'detect') {
    process.send?.({
      requestId,
      reply: { kind: 'detected', values: Array.from({ length: (message.audio?.length ?? 0) / 512 }, () => 0.5), state: Array.from(message.state ?? []) },
    });
    return;
  }
  if (message.language === 'de') {
    process.exit(3);
  }
  if (message.language === 'fr') {
    return;
  }
  if (message.language === 'ja') {
    process.send?.({ requestId, reply: { kind: 'sang' } });
    return;
  }
  const audio = message.audio;
  const first = audio === undefined ? 0 : (audio[0] ?? 0);
  process.send?.({
    requestId,
    reply: { kind: 'transcribed', text: `${String(audio?.length ?? 0)} samples from ${String(first)}`, language: message.language === 'auto' ? 'en' : message.language, decodeMs: 3 },
  });
});
