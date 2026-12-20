// No live activation without a matching server-side permission.
export const media = Object.freeze({
  FF_MEDIA_IMAGE_P2P: false,
  FF_MEDIA_FILE_P2P: false,
  FF_MEDIA_AUDIO_CLIP_P2P: false,
  FF_MEDIA_VIDEO_CLIP_P2P: false,
  FF_MEDIA_LIVE_AUDIO_CALL: false,
  FF_MEDIA_LIVE_VIDEO_CALL: false,
  FF_MEDIA_SCREEN_SHARE: false,
});
const size = 16384;
export const digest = async (data) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", data));
export async function* frames(data, id) {
  const prefix = (await digest(new TextEncoder().encode(id))).slice(0, 12);
  for (let offset = 0; offset < data.length; offset += size) {
    const body = data.subarray(offset, offset + size),
      packet = new Uint8Array(body.length + 16);
    packet.set(prefix);
    new DataView(packet.buffer).setUint32(12, offset / size);
    packet.set(body, 16);
    yield packet.buffer;
  }
}
export async function send(channel, data, id, consent) {
  if (!consent || data.length > 16 * 1024 * 1024)
    throw Error("Transfer blocked");
  channel.bufferedAmountLowThreshold = 128 * 1024;
  for await (let packet of frames(data, id)) {
    if (channel.readyState !== "open") throw Error("Disconnected");
    if (channel.bufferedAmount > 512 * 1024)
      await new Promise((resolve, reject) => {
        const controller = new AbortController();
        function finish(ok) {
          clearTimeout(timer);
          controller.abort();
          if (ok) resolve();
          else reject(Error("Interrupted"));
        }
        const timer = setTimeout(() => finish(false), 12000);
        channel.addEventListener("bufferedamountlow", () => finish(true), {
          signal: controller.signal,
        });
        channel.addEventListener("close", () => finish(false), {
          signal: controller.signal,
        });
      });
    channel.send(packet);
  }
}
export async function receive(packets, id, expected, length, consent) {
  if (
    !consent ||
    !Number.isInteger(length) ||
    length < 1 ||
    length > 16777216 ||
    expected.length !== 32
  )
    throw Error("Invalid offer");
  const out = new Uint8Array(length),
    prefix = (await digest(new TextEncoder().encode(id))).slice(0, 12);
  let i = 0;
  for await (let packet of packets) {
    const bytes = new Uint8Array(packet);
    if (
      i * size >= length ||
      bytes.length !== 16 + Math.min(size, length - i * size) ||
      prefix.some((v, j) => bytes[j] !== v) ||
      new DataView(packet).getUint32(12) !== i
    )
      throw Error("Invalid frame");
    out.set(bytes.subarray(16), i++ * size);
  }
  if (
    i !== Math.ceil(length / size) ||
    (await digest(out)).some((v, j) => v !== expected[j])
  )
    throw Error("Integrity failure");
  return out;
}
export async function persistVerified(data) {
  const root = await navigator.storage.getDirectory();
  const file = await root.getFileHandle(crypto.randomUUID(), { create: true }),
    stream = await file.createWritable();
  await stream.write(data);
  await stream.close();
  return file;
}
