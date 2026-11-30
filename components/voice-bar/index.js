const playback = require("../../utils/voice-playback");
let nextKey = 0;

function isStoredDuration(value) {
  return Number.isInteger(value) && value >= 1 && value <= 60;
}

Component({
  properties: {
    src: { type: String, value: "" },
    duration: { type: Number, value: 0 },
    removable: { type: Boolean, value: false },
    disabled: { type: Boolean, value: false }
  },
  data: { status: "ready", playing: false, buffering: false, label: "" },
  observers: {
    "src, duration": function () { if (this._attached) this.loadVoice(); }
  },
  lifetimes: {
    attached() {
      this._attached = true;
      this._key = `voice-${++nextKey}`;
      this._unsubscribe = playback.subscribe((state) => {
        this._active = state.key === this._key;
        this.setData({ playing: this._active && state.status === "playing", buffering: this._active && state.status === "loading" });
        if (this._active && state.status === "error") this.voiceError();
      });
      this._unsubscribeDuration = playback.subscribeDuration((src, duration) => {
        if (src === this.data.src && this.data.status !== "error") {
          this.showDuration(duration);
        }
      });
      this.loadVoice();
    },
    detached() {
      this._attached = false;
      if (this._active) playback.stop();
      if (this._unsubscribe) this._unsubscribe();
      if (this._unsubscribeDuration) this._unsubscribeDuration();
    }
  },
  pageLifetimes: {
    hide() {
      this._pageHidden = true;
      playback.stop();
    },
    show() {
      this._pageHidden = false;
      if (this._attached && this.data.status !== "error") this.loadVoice();
    }
  },
  methods: {
    loadVoice() {
      if (this._active) playback.stop();
      this.setData({ status: "ready", label: "", playing: false, buffering: false });
      if (this._pageHidden) return;
      if (!this.data.src.trim()) { this.voiceError(); return; }
      const duration = isStoredDuration(this.data.duration) ? this.data.duration : playback.getDuration(this.data.src);
      if (Number.isFinite(duration) && duration > 0) this.showDuration(duration);
    },
    showDuration(duration) {
      const seconds = isStoredDuration(this.data.duration) ? this.data.duration : Math.max(1, Math.ceil(duration));
      this.setData({ status: "ready", label: `${seconds}″` });
    },
    voiceError() {
      this.setData({ status: "error", label: "语音暂不可播放", playing: false });
      this.triggerEvent("error");
    },
    async toggleVoice() {
      if (this.data.disabled || !this.data.src.trim()) return;
      if (this.data.status === "error") {
        this.setData({ status: "ready", label: "" });
        const duration = isStoredDuration(this.data.duration) ? this.data.duration : playback.getDuration(this.data.src);
        if (Number.isFinite(duration) && duration > 0) this.showDuration(duration);
      }
      try { await playback.toggle(this._key, this.data.src); } catch (error) {
        console.error("[voice:playback-start]", error);
        if (this._attached && this._active) {
          playback.stop();
          wx.showToast({ title: "播放未能启动，请重试", icon: "none" });
        }
      }
    },
    removeVoice() {
      if (this.data.disabled) return;
      playback.stop();
      this.triggerEvent("remove");
    }
  }
});
