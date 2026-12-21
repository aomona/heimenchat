/**
 * Browser MoQ transport: publish a MediaStream's video as independent JPEG
 * frames and watch them on a canvas, over WebTransport to the IETF relay.
 *
 * @moq/net 0.22 offers moq-transport-18 (plus 20/22/23), not drafts 16 or 14,
 * so the endpoint is draft-18.cloudflare.mediaoverquic.com with the auth token
 * as its URL path segment, which the library dials untouched. The token is
 * never logged; the library's own logs strip URL paths and queries.
 *
 * Each frame is its own group, so any frame decodes on its own: late joiners
 * are served the newest group from the relay cache (maxAge) and can ask for a
 * fresh one (refresh demand), which the publisher answers at once.
 */
import {
  Clock,
  Connection,
  Errors,
  Origin,
  Path,
  SessionCode,
  Signals,
  Time,
  Track,
} from "@moq/net";

const RELAY = "https://draft-18.cloudflare.mediaoverquic.com/";
const VERSIONS = ["moq-transport-18"];
const TRACK = "video";

// A freshly minted relay token can be rejected until Cloudflare's auth
// decision provider propagates it; retry the dial a few times with backoff.
const CONNECT_ATTEMPTS = 4;
const CONNECT_RETRY_BASE_MS = 500;
// Give up on a watch that never draws a first frame.
const FIRST_FRAME_TIMEOUT_MS = 10_000;

const MAX_DIMENSION = 960;
const FRAME_MS = 1000 / 30; // at most 30 frames per second
const KEY_MS = 2000; // a periodic key frame even when the picture is unchanged
const CAP_BYTES = 700_000; // send bandwidth cap per second, about 5.6 Mbit/s
const MAX_FRAME_BYTES = 120_000;
const MIN_QUALITY = 0.2;
const MAX_QUALITY = 0.7;
const PROXY_WIDTH = 64; // change detection reads a downscaled copy

const STOPPED = Symbol("stopped");

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) throw signal.reason;
}

/** Await `promise`, rethrowing the signal's reason when it aborted instead. */
async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  try {
    return await promise;
  } catch (err) {
    throw signal.aborted ? signal.reason : err;
  }
}

function waitAbort(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

/** Sleep `ms`, resolving false when `signal` aborts first. */
function delay(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    const timer = setTimeout(tick, ms);
    signal.addEventListener("abort", aborted, { once: true });
    function tick() {
      signal.removeEventListener("abort", aborted);
      resolve(true);
    }
    function aborted() {
      clearTimeout(timer);
      signal.removeEventListener("abort", aborted);
      resolve(false);
    }
  });
}

/** Race `promise` against `signal`, resolving STOPPED when it aborts first. */
function raceStop<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T | typeof STOPPED> {
  if (signal.aborted) return Promise.resolve(STOPPED);
  return new Promise<T | typeof STOPPED>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      resolve(STOPPED);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    // Settling either way drops the abort listener, so racing every frame
    // does not accumulate handlers on the signal.
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

async function authToken(publish: boolean, signal: AbortSignal): Promise<string> {
  const res = await fetch("/api/auth/moq", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ publish }),
    signal,
  });
  if (!res.ok) throw new Error(`moq auth failed: HTTP ${res.status}`);
  const body = (await res.json()) as { token?: unknown };
  if (typeof body.token !== "string" || !body.token)
    throw new Error("moq auth returned no token");
  return body.token;
}

function relayUrl(credential: string): URL {
  return new URL(RELAY + encodeURIComponent(credential));
}

/**
 * Whether a connect failure is worth another dial. A freshly minted token can
 * draw Unauthorized until the relay's auth decision provider propagates it,
 * and a dial can hit a transient network or handshake failure. Credential and
 * protocol rejections that a retry cannot fix are final.
 */
function retryableConnect(err: unknown): boolean {
  if (err instanceof Errors.ConnectTimeout) return true;
  if (err instanceof Errors.Session) {
    return (
      err.code === SessionCode.Unauthorized ||
      err.code === SessionCode.Expired ||
      err.code === SessionCode.Internal ||
      err.code === SessionCode.Timeout
    );
  }
  // WebTransport dial failures (DNS, TLS, refused) surface as TypeError or
  // WebTransportError; both can clear on a redial.
  if (err instanceof TypeError) return true;
  if (
    typeof WebTransportError !== "undefined" &&
    err instanceof WebTransportError
  ) {
    return true;
  }
  return false;
}

/**
 * Connect to the relay, retrying temporary failures with linear backoff.
 * Rides out the propagation delay on a freshly minted token and transient
 * dial failures. Throws the last error when attempts run out or the failure
 * is not retryable. The credential never appears in any log or error.
 */
async function connectRelay(
  props: Connection.ConnectProps,
  signal: AbortSignal,
): Promise<Connection.Session> {
  let lastError: unknown;
  for (let attempt = 0; attempt < CONNECT_ATTEMPTS; attempt++) {
    if (attempt > 0) {
      const backoff = CONNECT_RETRY_BASE_MS * attempt;
      if (!(await delay(backoff, signal))) throw signal.reason;
    }
    throwIfAborted(signal);
    try {
      return await abortable(Connection.connect({ ...props, signal }), signal);
    } catch (err) {
      if (signal.aborted) throw signal.reason;
      lastError = err;
      if (!retryableConnect(err)) throw err;
    }
  }
  throw lastError;
}

function encode(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error("JPEG encode failed")),
      "image/jpeg",
      quality,
    );
  });
}

/** The share of proxy pixels that changed enough to matter, 0 to 1. */
function diffRatio(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let different = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (
      Math.abs(a[i] - b[i]) +
        Math.abs(a[i + 1] - b[i + 1]) +
        Math.abs(a[i + 2] - b[i + 2]) >
      24
    )
      different++;
  }
  return different / (a.length / 4);
}

/** Draw a frame contained in the canvas, preserving its aspect ratio. */
function draw(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  bitmap: ImageBitmap,
): boolean {
  if (!bitmap.width || !bitmap.height) return false;
  const scale = Math.min(1, 1920 / bitmap.width, 1080 / bitmap.height);
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  canvas.style.objectFit = "contain";
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  return true;
}

function metadata(video: HTMLVideoElement, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      cleanup();
      resolve();
    };
    const abort = () => {
      cleanup();
      reject(signal.reason);
    };
    const cleanup = () => {
      video.removeEventListener("loadedmetadata", done);
      signal.removeEventListener("abort", abort);
    };
    video.addEventListener("loadedmetadata", done);
    signal.addEventListener("abort", abort, { once: true });
  });
}

/** A video element playing `stream` plus the canvases frames are read from. */
async function capture(stream: MediaStream, signal: AbortSignal) {
  const source = stream.getVideoTracks()[0];
  if (!source) throw new Error("publish: the stream has no video track");
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  const dispose = () => {
    video.srcObject = null;
  };
  try {
    await abortable(video.play(), signal);
    if (!video.videoWidth) await metadata(video, signal);
    throwIfAborted(signal);
    if (!video.videoWidth || !video.videoHeight)
      throw new Error("publish: the video track has no dimensions");
    const scale = Math.min(
      1,
      MAX_DIMENSION / Math.max(video.videoWidth, video.videoHeight),
    );
    const width = Math.max(2, Math.round(video.videoWidth * scale));
    const height = Math.max(2, Math.round(video.videoHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("publish: no 2d canvas context");
    const proxyWidth = PROXY_WIDTH;
    const proxyHeight = Math.max(2, Math.round((PROXY_WIDTH * height) / width));
    const proxyCanvas = document.createElement("canvas");
    proxyCanvas.width = proxyWidth;
    proxyCanvas.height = proxyHeight;
    const proxy = proxyCanvas.getContext("2d", { willReadFrequently: true });
    if (!proxy) throw new Error("publish: no 2d canvas context");
    return {
      source,
      video,
      canvas,
      ctx,
      proxy,
      proxyWidth,
      proxyHeight,
      width,
      height,
      dispose,
    };
  } catch (err) {
    dispose();
    throw err;
  }
}
type Capture = Awaited<ReturnType<typeof capture>>;

/**
 * Watch a session for the caller's abort and for unexpected closes. The
 * returned signal aborts on either, so loops can wait on it alone; offline is
 * dispatched once, only for a close the caller did not cause.
 */
function supervise(session: Connection.Session, signal: AbortSignal) {
  const loop = new AbortController();
  let stopping = false;
  let notified = false;
  const notifyOffline = () => {
    if (notified || stopping || signal.aborted) return;
    notified = true;
    signal.dispatchEvent(new Event("offline"));
  };
  signal.addEventListener("abort", () => loop.abort(), { once: true });
  void session.closed.then(() => {
    notifyOffline();
    loop.abort();
  });
  return {
    signal: loop.signal,
    abort: () => loop.abort(),
    notifyOffline,
    stop: () => {
      stopping = true;
    },
  };
}

/**
 * Resolve once the first frame happened, or throw when the driver ended or
 * the caller aborted first. The driver keeps running after a resolution.
 */
async function awaitFirst(
  firstFrame: Promise<void>,
  driver: Promise<void>,
  signal: AbortSignal,
  what: string,
): Promise<void> {
  const outcome = await Promise.race([
    firstFrame.then(() => "frame" as const),
    driver.then(() => "ended" as const),
    waitAbort(signal).then(() => "abort" as const),
  ]);
  if (outcome === "frame") return;
  await driver.catch(() => {});
  if (signal.aborted) throw signal.reason;
  throw new Error(`${what}: the session ended before the first frame`);
}

async function drivePublish(
  session: Connection.Session,
  route: Origin.Route,
  producer: Track.Producer,
  origin: Origin.Producer,
  cap: Capture,
  signal: AbortSignal,
): Promise<void> {
  const loop = supervise(session, signal);
  const onEnded = () => {
    loop.notifyOffline();
    loop.abort();
  };
  cap.source.addEventListener("ended", onEnded, { once: true });

  let markFirst!: () => void;
  const firstFrame = new Promise<void>((resolve) => {
    markFirst = resolve;
  });

  const driver = (async () => {
    try {
      await sendFrames();
    } catch {
      loop.notifyOffline();
    } finally {
      loop.stop();
      cap.source.removeEventListener("ended", onEnded);
      route.close();
      origin.close();
      cap.dispose();
      try {
        await session.close();
      } catch {
        session.abort();
      }
    }
  })();

  await awaitFirst(firstFrame, driver, signal, "publish");

  async function sendFrames() {
    const demand = producer.demand();
    const targetBytes = (CAP_BYTES * FRAME_MS) / 1000;
    let quality = 0.5;
    let lastSent = Number.NEGATIVE_INFINITY;
    let lastTimestamp = -1;
    let previousSent: Uint8ClampedArray | null = null;
    let sendAfter = 0;

    while (!loop.signal.aborted) {
      const started = performance.now();
      const wanted = demand.wanted.peek();
      // peek() does not consume refresh; @moq/net clears it when the next group is written.
      const refresh = demand.refresh.peek();
      const first = lastTimestamp < 0;
      const keyDue = !first && started - lastSent >= KEY_MS;

      // Skip capture and encoding while idle, except for the first/key frame.
      if (!wanted && !refresh && !first && !keyDue) {
        const untilKey = Math.max(1, lastSent + KEY_MS - started);
        if (!(await delay(Math.min(FRAME_MS, untilKey), loop.signal))) return;
        continue;
      }

      cap.ctx.drawImage(cap.video, 0, 0, cap.width, cap.height);
      cap.proxy.drawImage(cap.canvas, 0, 0, cap.proxyWidth, cap.proxyHeight);
      const pixels = cap.proxy.getImageData(
        0,
        0,
        cap.proxyWidth,
        cap.proxyHeight,
      ).data;
      // Retain the last sent proxy so small text and cursor changes accumulate.
      const changed =
        previousSent === null || diffRatio(previousSent, pixels) > 0;
      const key = first || refresh || keyDue;

      // Unchanged pictures send only a refresh or periodic heartbeat.
      if (key || (wanted && changed)) {
        // Wait before encoding so the next capture is the latest picture. A
        // pending refresh survives this wait and is cleared by writeFrame.
        if (started < sendAfter) {
          if (!(await delay(sendAfter - started, loop.signal))) return;
          continue;
        }
        let blob = await encode(cap.canvas, quality);
        for (
          let tries = 0;
          blob.size > MAX_FRAME_BYTES && quality > MIN_QUALITY && tries < 3;
          tries++
        ) {
          quality = Math.max(MIN_QUALITY, quality - 0.1);
          blob = await encode(cap.canvas, quality);
        }
        const payload = new Uint8Array(await blob.arrayBuffer());
        if (loop.signal.aborted) return;

        // Adapt gradually toward one 30 fps frame's budget; larger frames are
        // paced by their actual byte spend rather than dropped at a hard cap.
        if (blob.size > targetBytes)
          quality = Math.max(MIN_QUALITY, quality - 0.05);
        else if (blob.size < targetBytes / 2)
          quality = Math.min(MAX_QUALITY, quality + 0.02);

        const stamp = Math.max(
          Math.floor(performance.now()),
          lastTimestamp + 1,
        );
        lastTimestamp = stamp;
        producer.writeFrame({
          payload,
          timestamp: Time.Timestamp.fromMillis(stamp),
        });
        previousSent = pixels;
        lastSent = performance.now();
        markFirst();

        const interval = Math.max(
          FRAME_MS,
          (payload.byteLength * 1000) / CAP_BYTES,
        );
        // Space actual sends by byte spend so delayed frames never catch up in a burst.
        sendAfter = lastSent + interval;
      }

      const elapsed = performance.now() - started;
      if (!(await delay(Math.max(1, FRAME_MS - elapsed), loop.signal))) return;
    }
  }
}

/** The slice of an origin watch handle that driveWatch reads. */
type WatchHandle = Pick<Origin.Following, "active" | "closed" | "close">;

/**
 * Watch `path` on `origin` through a follower and a plain request at once.
 *
 * The follower is the primary handle: it waits through gaps in announcements,
 * so a publisher whose announcement reaches the relay after the watcher
 * subscribed is still picked up, and it moves to a new publisher identity on
 * its own. A plain request alone fails `Unroutable` the moment discovery
 * syncs without a route, which would kill the watch on a slow relay. The
 * request rides along because it alone qualifies the path for a session's
 * blind answer: when the relay refuses namespace discovery outright, the
 * session downgrades and answers plain requests with a direct subscription,
 * which a follower never takes. Either handle may resolve first; the watch
 * ends once both have ended.
 */
function watchPath(origin: Origin.Producer, path: Path.Valid): WatchHandle {
  const following = origin.follow(path);
  const requesting = origin.request(path);
  const active = new Signals.Derived(
    [following.active, requesting.active],
    (followed, requested) => followed ?? requested,
  );
  const closed = new Signals.Once<Error | null>();
  let ending = 2;
  const settled = (err: Error | null) => {
    if (--ending === 0) closed.set(err);
  };
  void following.closed.then(settled);
  void requesting.closed.then(settled);
  return {
    active,
    closed,
    close: () => {
      following.close();
      requesting.close();
    },
  };
}

async function driveWatch(
  session: Connection.Session,
  following: WatchHandle,
  origin: Origin.Producer,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  signal: AbortSignal,
): Promise<void> {
  const loop = supervise(session, signal);

  let markFirst!: () => void;
  const firstFrame = new Promise<void>((resolve) => {
    markFirst = resolve;
  });

  // One unread payload plus one in-flight decode bounds memory and latency.
  let queuedFrame: { payload: Uint8Array; version: number } | null = null;
  let renderVersion = 0;
  let wakeRender: (() => void) | null = null;

  const driver = (async () => {
    const reading = readFrames();
    const rendering = renderFrames();
    try {
      await Promise.race([reading, rendering]);
    } catch {
      loop.notifyOffline();
    } finally {
      loop.stop();
      loop.abort();
      await Promise.allSettled([reading, rendering]);
      following.close();
      origin.close();
      try {
        await session.close();
      } catch {
        session.abort();
      }
    }
  })();

  await awaitFirst(firstFrame, driver, signal, "watch");

  function enqueueFrame(payload: Uint8Array) {
    // Replace the unread payload so a slow decoder always moves to the latest.
    queuedFrame = { payload, version: ++renderVersion };
    const wake = wakeRender;
    wakeRender = null;
    wake?.();
  }

  function discardQueuedFrame() {
    queuedFrame = null;
    renderVersion++;
  }

  async function renderFrames() {
    while (!loop.signal.aborted) {
      if (!queuedFrame) {
        const notified = new Promise<void>((resolve) => {
          wakeRender = resolve;
        });
        const outcome = await raceStop(notified, loop.signal);
        wakeRender = null;
        if (outcome === STOPPED) return;
        continue;
      }

      const item = queuedFrame;
      queuedFrame = null;
      try {
        const decoding = createImageBitmap(
          // Copy into an ArrayBuffer-backed view: a read frame's payload may
          // share a SharedArrayBuffer, which BlobPart refuses.
          new Blob([new Uint8Array(item.payload)], { type: "image/jpeg" }),
        );
        const bitmap = await raceStop(decoding, loop.signal);
        if (bitmap === STOPPED) {
          void decoding.then((late) => late.close()).catch(() => {});
          return;
        }
        try {
          // Do not let an older decode overwrite a frame queued while it ran.
          if (item.version !== renderVersion || loop.signal.aborted) continue;
          if (draw(ctx, canvas, bitmap)) markFirst();
        } finally {
          bitmap.close();
        }
      } catch {
        // A frame that fails to decode; keep with the latest queued frame.
      }
    }
  }

  async function readFrames() {
    while (!loop.signal.aborted) {
      // Follow waits through gaps, so a publisher that starts late or
      // restarts is picked up when its broadcast is announced.
      let active = following.active.peek();
      while (!active && !loop.signal.aborted) {
        if (following.closed.peek() !== undefined) return;
        await Promise.race([
          following.active.changed().then(() => {}),
          following.closed.then(() => {}),
          waitAbort(loop.signal),
        ]);
        active = following.active.peek();
      }
      if (!active) return;
      let subscriber: Track.Subscriber | undefined;
      try {
        subscriber = active.track(TRACK).subscribe();
        while (!loop.signal.aborted && following.active.peek() === active) {
          const group = await raceStop(subscriber.recvGroup(), loop.signal);
          if (group === STOPPED) return;
          if (!group) break;
          try {
            for (;;) {
              const frame = await raceStop(group.readFrame(), loop.signal);
              if (frame === STOPPED) return;
              if (!frame) break;
              enqueueFrame(frame.payload);
            }
          } finally {
            group.close();
          }
        }
      } catch {
        // The track failed; wait briefly, then follow the next broadcast.
        await delay(250, loop.signal);
      } finally {
        subscriber?.close();
        discardQueuedFrame();
      }
    }
  }
}

/**
 * Publish `stream`'s video track at `path` as independent JPEG frames,
 * at most 960px on the long edge and 6 fps, under a bandwidth cap.
 *
 * Resolves once connected and the first frame is published, then keeps
 * publishing until `signal` aborts. An unexpected disconnection dispatches
 * an "offline" event on `signal`. The stream's tracks stay the caller's.
 */
export async function publish(
  stream: MediaStream,
  path: string,
  signal: AbortSignal,
): Promise<void> {
  throwIfAborted(signal);
  const broadcast = Path.from(path);
  const cap = await capture(stream, signal);
  let credential: string;
  try {
    credential = await abortable(authToken(true, signal), signal);
  } catch (err) {
    cap.dispose();
    throw err;
  }
  throwIfAborted(signal);

  const origin = new Origin.Producer();
  let started = false;
  try {
    const route = origin.route(broadcast);
    const producer = route.broadcast.createTrack(TRACK, {
      timescale: Time.Timescale.MILLI,
      // Keep superseded groups fresh so a late joiner reads the last key
      // from the relay cache, and answer join refresh requests.
      maxAge: Clock.Duration.millis(10_000),
      refresh: { ratio: null, interval: Clock.Duration.millis(500) },
    });
    if (!producer) throw new Error("publish: the track name is in use");
    const session = await connectRelay(
      {
        url: relayUrl(credential),
        versions: VERSIONS,
        websocket: { enabled: false },
        publish: origin.consume(),
      },
      signal,
    );
    started = true;
    await drivePublish(session, route, producer, origin, cap, signal);
  } catch (err) {
    if (!started) {
      origin.close();
      cap.dispose();
    }
    throw err;
  }
}

/**
 * Watch the broadcast at `path` and draw its JPEG frames on `canvas`,
 * contained and aspect-preserved.
 *
 * Resolves after the first frame is drawn, then keeps reading until `signal`
 * aborts. An unexpected disconnection dispatches an "offline" event on
 * `signal`. Fails when no first frame arrives within 10 seconds.
 */
export async function watch(
  canvas: HTMLCanvasElement,
  path: string,
  signal: AbortSignal,
): Promise<void> {
  throwIfAborted(signal);
  const broadcast = Path.from(path);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("watch: the canvas has no 2d context");
  const credential = await abortable(authToken(false, signal), signal);
  throwIfAborted(signal);

  const origin = new Origin.Producer();
  // Watch the known path directly rather than enumerating announcements: the
  // handle waits through gaps and takes the session's blind answer when
  // discovery itself fails, so a slow or refusal-prone relay cannot strand
  // the watch before the first frame.
  const watching = watchPath(origin, broadcast);
  let started = false;
  try {
    const session = await connectRelay(
      {
        url: relayUrl(credential),
        versions: VERSIONS,
        websocket: { enabled: false },
        consume: origin,
      },
      signal,
    );
    started = true;

    // Race the first frame against a deadline so a subscription that never
    // delivers fails instead of hanging. driveWatch resolves once the first
    // frame is drawn; its driver keeps reading until the signal aborts.
    const outcome = await Promise.race([
      driveWatch(session, watching, origin, canvas, ctx, signal).then(
        () => "frame" as const,
      ),
      delay(FIRST_FRAME_TIMEOUT_MS, signal).then((elapsed) =>
        elapsed ? ("timeout" as const) : ("abort" as const),
      ),
    ]);

    if (outcome === "timeout") {
      // Stop the stalled driver: closing the session and origin aborts its
      // read loop. driveWatch's own finally also closes these; close is
      // idempotent.
      watching.close();
      origin.close();
      try {
        await session.close();
      } catch {
        session.abort();
      }
      throw new Error(
        `watch: no first frame within ${FIRST_FRAME_TIMEOUT_MS}ms`,
      );
    }
    if (outcome === "abort") throw signal.reason;
  } catch (err) {
    if (!started) {
      watching.close();
      origin.close();
    }
    throw err;
  }
}
