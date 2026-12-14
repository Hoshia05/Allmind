// The OBS websocket is (re)connected: tell the report, then run the stream-start side effects when the
// stream found now is a new one. A stream that began while the socket was down never got StreamStateChanged STARTED.
// `wasStreaming` = what Allmind believed before; `firstConnect` = Allmind just started (a stream already running then is not new).
export async function onObsReconnect({ st, reports, bgm, wasStreaming, firstConnect }) {
  const rep = (await reports?.obsReconnected(st)) || {};
  const newStream = !!st?.outputActive && !firstConnect && (!!rep.newStream || !wasStreaming);
  if (newStream) await bgm?.streamStarted?.();
  return { newStream };
}
