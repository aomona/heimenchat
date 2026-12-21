import { sound, type Person } from "./model";
import { SpeechMeter } from "./meter";
type Reply = {
  sessionDescription?: RTCSessionDescriptionInit;
  tracks?: { mid: string }[];
  skip?: boolean;
};
export class Voice {
  pc = new RTCPeerConnection({
    iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }],
  });
  audio = new AudioContext();
  stream?: MediaStream;
  mic?: { source: MediaStreamAudioSourceNode; meter: SpeechMeter };
  meterState: AudioContextState = "suspended";
  links = new Map<
    string,
    {
      mid: string;
      gain: GainNode;
      pan: StereoPannerNode;
      source: MediaStreamAudioSourceNode;
      element: HTMLAudioElement;
      meter: SpeechMeter;
    }
  >();
  targets: string[] = [];
  ready = false;
  running = false;
  closed = false;
  pending?: (r: Reply | null) => void;
  constructor(
    private send: (m: unknown) => void,
    private fail: () => void,
    private refresh: () => void,
  ) {
    this.pc.onconnectionstatechange = () => {
      if (this.pc.connectionState === "failed" && !this.closed) this.fail();
    };
  }
  call(op: string, params: object = {}) {
    return new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => this.pending?.(null), 15000);
      this.pending = (r) => {
        clearTimeout(timer);
        this.pending = undefined;
        r ? resolve(r) : reject(Error("SFU"));
      };
      this.send({ type: "rtc", op, ...params });
    });
  }
  async start() {
    await this.audio.resume();
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const track = this.stream.getAudioTracks()[0];
    if (this.closed) {
      track.stop();
      return;
    }
    track.onended = this.fail;
    const source = this.audio.createMediaStreamSource(this.stream),
      analyser = this.audio.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    this.mic = { source, meter: new SpeechMeter(analyser) };
    this.pc.addTransceiver(track, { direction: "sendonly" });
    await this.pc.setLocalDescription(await this.pc.createOffer());
    const r = await this.call("publish", {
      sdp: this.pc.localDescription!.sdp,
    });
    await this.pc.setRemoteDescription(r.sessionDescription!);
    if (this.pc.connectionState !== "connected")
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(reject, 12000);
        this.pc.addEventListener("connectionstatechange", () => {
          if (this.pc.connectionState === "connected") {
            clearTimeout(timeout);
            resolve();
          }
        });
      });
    this.ready = true;
    this.sync();
  }
  async sync() {
    if (this.running || !this.ready || this.closed) return;
    this.running = true;
    try {
      while (!this.closed) {
        const old = [...this.links].find(([id]) => !this.targets.includes(id));
        if (old) {
          const [id, l] = old;
          l.source.disconnect();
          l.pan.disconnect();
          l.meter.disconnect();
          l.element.srcObject = null;
          this.links.delete(id);
          await this.call("drop", { mid: l.mid });
          continue;
        }
        const id = this.targets.find((id) => !this.links.has(id));
        if (!id) break;
        const r = await this.call("pull", { id });
        if (r.skip) {
          this.targets = this.targets.filter((t) => t !== id);
          continue;
        }
        if (r.sessionDescription) {
          await this.pc.setRemoteDescription(r.sessionDescription);
          await this.pc.setLocalDescription(await this.pc.createAnswer());
          await this.call("answer", { sdp: this.pc.localDescription!.sdp });
        }
        const mid = r.tracks![0].mid;
        const track = this.pc.getTransceivers().find((t) => t.mid === mid)!
          .receiver.track;
        const stream = new MediaStream([track]);
        const element = new Audio();
        element.muted = true;
        element.srcObject = stream;
        void element.play().catch(() => {});
        const source = this.audio.createMediaStreamSource(stream),
          gain = this.audio.createGain(),
          pan = this.audio.createStereoPanner(),
          analyser = this.audio.createAnalyser();
        analyser.fftSize = 1024;
        gain.gain.value = 0;
        source.connect(gain).connect(pan).connect(this.audio.destination);
        source.connect(analyser);
        this.links.set(id, {
          mid,
          gain,
          pan,
          source,
          element,
          meter: new SpeechMeter(analyser),
        });
        this.refresh();
      }
    } catch {
      if (!this.closed) this.fail();
    } finally {
      this.running = false;
    }
  }
  mix(me: Person, people: Record<string, Person>) {
    for (const [id, l] of this.links) {
      const v = people[id] ? sound(me, people[id]) : { gain: 0, pan: 0 };
      l.gain.gain.setTargetAtTime(v.gain, this.audio.currentTime, 0.03);
      l.pan.pan.setTargetAtTime(v.pan, this.audio.currentTime, 0.03);
    }
  }
  speaking(personId: string, selfId: string): number {
    if (this.closed) return 0;
    const state = this.audio.state;
    if (state !== this.meterState) {
      // A suspended or interrupted context renders no samples; drop cached
      // levels so resuming never replays stale speech.
      this.meterState = state;
      this.mic?.meter.silence();
      for (const l of this.links.values()) l.meter.silence();
    }
    if (state !== "running") return 0;
    const now = performance.now();
    const meter =
      personId === selfId ? this.mic?.meter : this.links.get(personId)?.meter;
    return meter ? meter.read(now) : 0;
  }
  close() {
    this.closed = true;
    this.pending?.(null);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.mic?.source.disconnect();
    this.mic?.meter.disconnect();
    this.mic = undefined;
    this.pc.close();
    for (const l of this.links.values()) {
      l.element.srcObject = null;
      l.meter.disconnect();
    }
    void this.audio.close();
  }
}
