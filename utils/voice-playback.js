// Playback is shared across pages. Metadata readers are serial and short-lived.
let player;
let audioOptionsReady;
let playRevision = 0;
let state = { key: "", status: "idle" };
const listeners = new Set();
const durationCache = new Map();
const durationListeners = new Set();
const queue = [];
let activeRead;

function emit(next) {
  state = next;
  listeners.forEach((listener) => listener(state));
}

function rememberDuration(src, duration) {
  if (!src || !Number.isFinite(duration) || duration <= 0 || durationCache.get(src) === duration) return;
  if (durationCache.size >= 100 && !durationCache.has(src)) durationCache.delete(durationCache.keys().next().value);
  durationCache.set(src, duration);
  durationListeners.forEach((listener) => listener(src, duration));
}

function getDuration(src) {
  return durationCache.get(src);
}

function subscribeDuration(listener) {
  durationListeners.add(listener);
  return () => durationListeners.delete(listener);
}

function learnPlaybackDuration() {
  if (state.key && state.src === player.src && state.status !== "error") rememberDuration(player.src, player.duration);
}

function getPlayer() {
  if (player) return player;
  player = wx.createInnerAudioContext();
  audioOptionsReady = new Promise((resolve, reject) => wx.setInnerAudioOption({
    obeyMuteSwitch: false,
    success: resolve,
    fail: (error) => {
      console.error("[voice:audio-option]", { errMsg: error.errMsg, errCode: error.errCode });
      reject(error);
    }
  }));
  player.onPlay(() => {
    if (state.key) emit({ ...state, status: "playing" });
  });
  player.onCanplay(learnPlaybackDuration);
  player.onTimeUpdate(learnPlaybackDuration);
  player.onPause(() => { if (state.key) emit({ ...state, status: "paused" }); });
  player.onEnded(() => emit({ key: "", status: "idle" }));
  player.onError((error) => {
    console.error("[voice:playback]", { errMsg: error.errMsg, errCode: error.errCode });
    durationCache.delete(player.src);
    if (state.key) emit({ ...state, status: "error" });
  });
  return player;
}

function stop() {
  playRevision++;
  emit({ key: "", status: "idle" });
  if (player) player.stop();
}

async function toggle(key, src) {
  const context = getPlayer();
  if (state.key === key && state.status === "playing") {
    context.pause();
    return;
  }
  const resume = state.key === key && state.status === "paused";
  if (!resume) stop();
  const revision = ++playRevision;
  emit({ key, src, status: "loading" });
  await audioOptionsReady;
  if (revision !== playRevision || state.key !== key) return;
  if (!resume) context.src = src;
  context.play();
}

function subscribe(listener) {
  listeners.add(listener);
  listener(state);
  return () => listeners.delete(listener);
}

function pump() {
  if (activeRead || !queue.length) return;
  const job = queue.shift();
  activeRead = job;
  let context;
  let poll;
  let timeout;
  let finished = false;
  let observedDuration = null;
  let sawCanplay = false;
  const finish = (error, duration) => {
    if (finished) return;
    finished = true;
    clearInterval(poll);
    clearTimeout(timeout);
    if (context) context.destroy();
    activeRead = null;
    if (error) job.reject(error);
    else {
      rememberDuration(job.src, duration);
      job.resolve(duration);
    }
    pump();
  };
  job.cancelActive = () => finish(new Error("音频读取已取消"));
  try {
    context = wx.createInnerAudioContext();
    context.autoplay = false;
    const read = () => {
      if (finished) return;
      const duration = context.duration;
      observedDuration = Number.isFinite(duration) ? duration : String(duration);
      if (Number.isFinite(duration) && duration > 0) finish(null, duration);
    };
    context.onCanplay(() => { sawCanplay = true; read(); });
    context.onTimeUpdate(read);
    context.onError((error) => {
      console.error("[voice:metadata]", { errMsg: error.errMsg, errCode: error.errCode, duration: observedDuration, sawCanplay });
      finish(new Error("语音时长暂不可用"));
    });
    poll = setInterval(read, 100);
    timeout = setTimeout(() => {
      console.error("[voice:metadata]", { errMsg: "duration timeout", errCode: "DURATION_TIMEOUT", duration: observedDuration, sawCanplay });
      finish(new Error("语音时长暂不可用"));
    }, 10000);
    context.src = job.src;
  } catch (error) {
    finish(error);
  }
}

function readDuration(src, fresh = false) {
  if (fresh) durationCache.delete(src);
  if (durationCache.has(src)) return { promise: Promise.resolve(durationCache.get(src)), cancel() {} };
  let job;
  const promise = new Promise((resolve, reject) => {
    job = { src, resolve, reject };
    queue.push(job);
    pump();
  });
  return {
    promise,
    cancel() {
      if (activeRead === job) job.cancelActive();
      else {
        const index = queue.indexOf(job);
        if (index !== -1) {
          queue.splice(index, 1);
          job.reject(new Error("音频读取已取消"));
        }
      }
    }
  };
}

module.exports = { toggle, stop, subscribe, readDuration, getDuration, subscribeDuration };
