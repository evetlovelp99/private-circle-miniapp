const { ensureAuthed, ensureOwner } = require("../../utils/auth");
const playback = require("../../utils/voice-playback");
let recorderManager;
let recorderOwner;

Page({
  data: {
    currentUser: null,
    text: "",
    images: [],
    submitting: false,
    recording: false,
    audioTempPath: "",
    audioDurationSec: 0,
    voiceState: "idle",
    voiceError: "",
    recordingElapsed: "00",
    videoTempPath: "",
    videoThumbTempPath: "",
    videoDurationSec: 0,
    liveCoverTempPath: "",
    liveMotionTempPath: ""
  },

  async onShow() {
    if (!ensureOwner(this, "仅圈主可以发布动态")) return;
    this._visible = true;
    try {
      const user = await ensureAuthed();
      this.setData({ currentUser: user });
    } catch (error) {
      console.error(error);
    }
  },

  onHide() {
    this._ownerDenied = false;
    this._visible = false;
    this.cancelRecording();
    playback.stop();
  },

  onUnload() {
    this.onHide();
    this._unloaded = true;
  },

  onLoad() {
    if (!ensureOwner(this, "仅圈主可以发布动态")) return;
    this._visible = true;
    const rm = wx.getRecorderManager();
    this._rm = rm;
    recorderOwner = this;
    // RecorderManager is global and has no off* listeners. Bind once and route to the current page.
    if (recorderManager !== rm) {
      recorderManager = rm;
      rm.onStart(() => recorderOwner && recorderOwner.onRecorderStart());
      rm.onStop((res) => recorderOwner && recorderOwner.onRecorderStop(res));
      rm.onError((error) => recorderOwner && recorderOwner.onRecorderError(error));
      rm.onInterruptionBegin(() => {
        if (recorderOwner && !recorderOwner._unloaded) recorderOwner.cancelRecording();
      });
    }
  },

  onRecorderError(error) {
    console.error("[voice:recorder]", { errMsg: error.errMsg, errCode: error.errCode });
    const session = this._recordSession;
    this._recordSession = null;
    this.clearRecordTimer();
    if (this._unloaded) return;
    if (session && session.discard) { this.restoreVoiceState(); return; }
    if (session || this.data.voiceState === "processing") this.failVoice("录音失败，请重新录音或清除语音");
  },

  startRecord() {
    if (!this._rm || !this._visible || this.data.submitting || this.voiceIsBusy()) return;
    this._pressed = true;
    const attempt = (this._recordAttempt || 0) + 1;
    this._recordAttempt = attempt;
    playback.stop();
    this.setData({ audioTempPath: "", audioDurationSec: 0, voiceState: "permission", recordingElapsed: "00" });
    wx.getSetting({
      success: (setting) => {
        if (attempt !== this._recordAttempt || !this._visible) return;
        const permission = setting.authSetting["scope.record"];
        if (permission === true) {
          if (!this._pressed) { this.restoreVoiceState(); return; }
          this._recordSession = {};
          this.setData({ voiceState: "starting" });
          try {
            this._rm.start({ duration: 60000, format: "aac", sampleRate: 44100, numberOfChannels: 1, encodeBitRate: 96000 });
          } catch (error) {
            console.error("[voice:recorder-start]", { errMsg: error.errMsg || error.message, errCode: error.errCode });
            this._recordSession = null;
            this.failVoice("无法开始录音，请重新录音或清除语音");
          }
          return;
        }
        if (!this._pressed) { this.restoreVoiceState(); return; }
        if (permission === false) { this.showRecordSettings(); return; }
        wx.authorize({
          scope: "scope.record",
          success: () => {
            if (attempt !== this._recordAttempt || !this._visible) return;
            this._pressed = false;
            this.restoreVoiceState();
            wx.showToast({ title: "已授权，请重新按住说话", icon: "none" });
          },
          fail: (error) => {
            if (attempt !== this._recordAttempt || !this._visible) return;
            console.error("[voice:permission]", { errMsg: error.errMsg, errCode: error.errCode });
            this.showRecordSettings();
          }
        });
      },
      fail: (error) => {
        if (attempt !== this._recordAttempt || !this._visible) return;
        console.error("[voice:permission]", { errMsg: error.errMsg, errCode: error.errCode });
        this.failVoice("无法检查麦克风权限，请重试或清除语音");
      }
    });
  },

  showRecordSettings() {
    this._pressed = false;
    this.failVoice("请开启麦克风权限，或清除语音后发布", false);
    wx.showModal({
      title: "需要麦克风权限",
      content: "请在设置中开启录音权限，返回后重新按住说话。如果微信的系统麦克风权限已关闭，还需在 iPhone 设置中开启。",
      confirmText: "去设置",
      success: (modal) => { if (modal.confirm) wx.openSetting(); }
    });
  },

  voiceIsBusy() {
    return !!this._recordSession || ["permission", "starting", "recording", "stopping", "processing"].includes(this.data.voiceState);
  },

  restoreVoiceState() {
    this.setData({ voiceState: this._needsVoiceRecovery ? "failed" : "idle", recording: false });
  },

  failVoice(message, toast = true) {
    this._voiceRevision = (this._voiceRevision || 0) + 1;
    if (this._voiceValidation) this._voiceValidation.cancel();
    this._voiceValidation = null;
    this._needsVoiceRecovery = true;
    this._pressed = false;
    this.setData({ audioTempPath: "", audioDurationSec: 0, voiceState: "failed", voiceError: message, recording: false });
    if (toast && this._visible) wx.showToast({ title: message, icon: "none" });
  },

  clearRecordTimer() {
    clearInterval(this._recordTimer);
    this._recordTimer = null;
  },

  onRecorderStart() {
    if (this._unloaded) { this._rm.stop(); return; }
    const session = this._recordSession;
    if (!session) { this._rm.stop(); return; }
    session.started = true;
    if (!this._pressed || !this._visible || session.interrupted || session.discard) {
      this._rm.stop();
      return;
    }
    playback.stop();
    this._recordStartedAt = Date.now();
    this.setData({ recording: true, voiceState: "recording", recordingElapsed: "00" });
    this._recordTimer = setInterval(() => {
      const seconds = Math.min(60, Math.floor((Date.now() - this._recordStartedAt) / 1000));
      this.setData({ recordingElapsed: String(seconds).padStart(2, "0") });
      if (seconds >= 60) this.stopRecord();
    }, 200);
  },

  stopRecord() {
    this._pressed = false;
    const session = this._recordSession;
    if (!session || session.stopping) return;
    session.stopping = true;
    this.clearRecordTimer();
    this.setData({ recording: false, voiceState: "stopping" });
    // A release before onStart is handled there; stop() cannot reliably cancel start().
    if (session.started) this._rm.stop();
  },

  cancelRecording() {
    this._recordAttempt = (this._recordAttempt || 0) + 1;
    this._pressed = false;
    this.clearRecordTimer();
    const busy = this.voiceIsBusy();
    if (this._recordSession) {
      this._recordSession.interrupted = true;
      this.stopRecord();
    }
    this._voiceRevision = (this._voiceRevision || 0) + 1;
    if (this._voiceValidation) this._voiceValidation.cancel();
    if (busy) this.failVoice("录音已中断，请重新录音或清除语音", false);
  },

  async validateAudioFile(path) {
    if (typeof path !== "string" || !path.trim()) throw new Error("语音文件无效，请重新录音或清除语音");
    const fs = wx.getFileSystemManager();
    const stat = await new Promise((resolve, reject) => fs.stat({ path, recursive: false, success: resolve, fail: reject }));
    if (!Number.isFinite(stat.stats.size) || stat.stats.size <= 0) throw new Error("语音文件为空，请重新录音或清除语音");
    const file = await new Promise((resolve, reject) => fs.readFile({ filePath: path, success: resolve, fail: reject }));
    if (!file.data || !file.data.byteLength) throw new Error("语音文件不可读取，请重新录音或清除语音");
  },

  async onRecorderStop(res) {
    const session = this._recordSession;
    if (!session) return;
    this._recordSession = null;
    this._pressed = false;
    this.clearRecordTimer();
    if (this._unloaded) return;
    if (session.discard) { this.restoreVoiceState(); return; }
    if (session.interrupted || !this._visible) return;
    this.setData({ recording: false, voiceState: "processing" });
    if (!Number.isFinite(res.duration) || res.duration < 1000) {
      this.failVoice("说话时间太短");
      return;
    }
    const revision = this._voiceRevision || 0;
    try {
      await this.validateAudioFile(res.tempFilePath);
      if (revision !== (this._voiceRevision || 0) || !this._visible) return;
      // Verify the decoder can load the file; draft duration still comes only from the recorder.
      const request = playback.readDuration(res.tempFilePath, true);
      this._voiceValidation = request;
      await request.promise;
      if (this._voiceValidation === request) this._voiceValidation = null;
      if (revision !== (this._voiceRevision || 0) || !this._visible) return;
      this._needsVoiceRecovery = false;
      this.setData({ audioTempPath: res.tempFilePath, audioDurationSec: Math.max(1, Math.min(60, Math.round(res.duration / 1000))), voiceState: "ready", voiceError: "" });
    } catch (error) {
      if (revision !== (this._voiceRevision || 0) || !this._visible) return;
      console.error("[voice:file]", { errMsg: error.errMsg || error.message, errCode: error.errCode });
      this.failVoice("语音文件无效，请重新录音或清除语音");
    }
  },

  onVoiceError() {
    this.failVoice("语音暂不可播放，请重新录音或清除语音");
  },

  discardAudio() {
    if (this.data.submitting) return;
    this._recordAttempt = (this._recordAttempt || 0) + 1;
    this._voiceRevision = (this._voiceRevision || 0) + 1;
    this._pressed = false;
    this._needsVoiceRecovery = false;
    playback.stop();
    if (this._voiceValidation) this._voiceValidation.cancel();
    if (this._recordSession) {
      this._recordSession.discard = true;
      this.stopRecord();
    }
    this.setData({ audioTempPath: "", audioDurationSec: 0, voiceState: "idle", voiceError: "", recording: false });
  },

  removeImage(e) {
    if (this.data.submitting) return;
    const index = Number(e.currentTarget.dataset.index);
    if (!Number.isInteger(index) || index < 0 || index >= this.data.images.length) return;
    this.setData({ images: this.data.images.filter((path, position) => position !== index) });
  },

  onTextInput(e) {
    this.setData({ text: e.detail.value });
  },

  chooseImages() {
    const remain = 9 - this.data.images.length;
    if (remain <= 0) return;
    wx.chooseMedia({
      count: remain,
      mediaType: ["image"],
      sizeType: ["original"],
      sourceType: ["album", "camera"],
      success: (res) => {
        const files = res.tempFiles.map((f) => f.tempFilePath);
        this.setData({
          images: this.data.images.concat(files).slice(0, 9),
          ...this.clearVideoAndLivePayload()
        });
      }
    });
  },

  clearVideoAndLivePayload() {
    return {
      videoTempPath: "",
      videoThumbTempPath: "",
      videoDurationSec: 0,
      liveCoverTempPath: "",
      liveMotionTempPath: ""
    };
  },

  chooseVideo() {
    wx.chooseMedia({
      count: 1,
      mediaType: ["video"],
      maxDuration: 300,
      sourceType: ["album", "camera"],
      success: (res) => {
        const f = res.tempFiles[0];
        if (!f || !f.tempFilePath) return;
        this.setData({
          videoTempPath: f.tempFilePath,
          videoThumbTempPath: f.thumbTempFilePath || "",
          videoDurationSec: Math.round((f.duration || 0) / 1000) || 0,
          images: [],
          liveCoverTempPath: "",
          liveMotionTempPath: "",
          audioTempPath: ""
        });
      }
    });
  },

  chooseLiveCover() {
    wx.chooseMedia({
      count: 1,
      mediaType: ["image"],
      sizeType: ["original"],
      sourceType: ["album", "camera"],
      success: (res) => {
        const p = res.tempFiles[0]?.tempFilePath;
        if (!p) return;
        this.setData({
          liveCoverTempPath: p,
          images: [],
          videoTempPath: "",
          videoThumbTempPath: "",
          videoDurationSec: 0,
          audioTempPath: ""
        });
      }
    });
  },

  chooseLiveMotion() {
    wx.chooseMedia({
      count: 1,
      mediaType: ["video"],
      maxDuration: 60,
      sourceType: ["album", "camera"],
      success: (res) => {
        const f = res.tempFiles[0];
        if (!f || !f.tempFilePath) return;
        this.setData({
          liveMotionTempPath: f.tempFilePath,
          images: [],
          videoTempPath: "",
          videoThumbTempPath: "",
          videoDurationSec: 0,
          audioTempPath: ""
        });
      }
    });
  },

  discardVideo() {
    this.setData({
      videoTempPath: "",
      videoThumbTempPath: "",
      videoDurationSec: 0
    });
  },

  discardLive() {
    this.setData({
      liveCoverTempPath: "",
      liveMotionTempPath: ""
    });
  },

  async uploadOne(path, cloudBase, ext) {
    const cloudPath = `posts/${cloudBase}_${Date.now()}_${Math.random()
      .toString(36)
      .slice(2)}.${ext}`;
    const { fileID } = await wx.cloud.uploadFile({
      cloudPath,
      filePath: path
    });
    return fileID;
  },

  async uploadImages() {
    const paths = this.data.images || [];
    if (!paths.length) return [];
    const tasks = paths.map((path, index) =>
      this.uploadOne(path, "img", "jpg").then((id) => id)
    );
    return Promise.all(tasks);
  },

  async uploadAudio() {
    const path = this.data.audioTempPath;
    if (!path) return "";
    try {
      await this.validateAudioFile(path);
    } catch (error) {
      console.error("[voice:file]", { errMsg: error.errMsg || error.message, errCode: error.errCode });
      this.failVoice("语音文件无效，请重新录音或清除语音", false);
      throw new Error("语音文件无效，请重新录音或清除语音");
    }
    try {
      const fileID = await this.uploadOne(path, "audio", "aac");
      if (typeof fileID !== "string" || !/^cloud:\/\/[^/\s]+\/[^\s]+$/.test(fileID)) throw new Error("上传未返回有效文件ID");
      return fileID;
    } catch (error) {
      console.error("[voice:upload]", { errMsg: error.errMsg || error.message, errCode: error.errCode });
      throw new Error("语音上传失败，请重试，草稿已保留");
    }
  },

  async uploadVideoBundle() {
    const vPath = this.data.videoTempPath;
    if (!vPath) return { videoFileId: "", videoThumbFileId: "" };
    const thumbPath = this.data.videoThumbTempPath;
    const videoFileId = await this.uploadOne(vPath, "video", "mp4");
    let videoThumbFileId = "";
    if (thumbPath) {
      try {
        videoThumbFileId = await this.uploadOne(thumbPath, "vthumb", "jpg");
      } catch (e) {
        console.error(e);
      }
    }
    return { videoFileId, videoThumbFileId };
  },

  async uploadLivePair() {
    const cover = this.data.liveCoverTempPath;
    const motion = this.data.liveMotionTempPath;
    if (!cover || !motion) {
      return { images: [], liveMotionFileId: "" };
    }
    const [coverId, motionId] = await Promise.all([
      this.uploadOne(cover, "live_cover", "jpg"),
      this.uploadOne(motion, "live_motion", "mp4")
    ]);
    return {
      images: [coverId],
      liveMotionFileId: motionId
    };
  },

  resetDraft() {
    playback.stop();
    this._needsVoiceRecovery = false;
    this.setData({
      text: "",
      images: [],
      audioTempPath: "",
      audioDurationSec: 0,
      voiceState: "idle",
      voiceError: "",
      videoTempPath: "",
      videoThumbTempPath: "",
      videoDurationSec: 0,
      liveCoverTempPath: "",
      liveMotionTempPath: ""
    });
  },

  async submitPost() {
    if (!ensureOwner(this, "仅圈主可以发布动态")) return;
    if (this.data.submitting) return;
    if (this.voiceIsBusy()) {
      wx.showToast({ title: this.data.recording ? "请先结束录音" : "语音处理中，请稍候", icon: "none" });
      return;
    }
    if (this._needsVoiceRecovery || this.data.voiceState === "failed") {
      wx.showToast({ title: "语音失败，请重新录音或清除语音后发布", icon: "none" });
      return;
    }
    const hasText = !!this.data.text.trim();
    const hasGallery = this.data.images.length > 0;
    const hasVoice = !!this.data.audioTempPath;
    const audioDuration = this.data.audioDurationSec;
    if (hasVoice && (this.data.voiceState !== "ready" || !Number.isInteger(audioDuration) || audioDuration < 1 || audioDuration > 60)) {
      this.failVoice("语音文件无效，请重新录音或清除语音");
      return;
    }
    const voicePath = this.data.audioTempPath;
    const hasPlainVideo = !!this.data.videoTempPath;
    const hasLiveCover = !!this.data.liveCoverTempPath;
    const hasLiveMotion = !!this.data.liveMotionTempPath;
    const hasLive = hasLiveCover && hasLiveMotion;

    if (hasLiveCover && !hasLiveMotion) {
      wx.showToast({ title: "请再选实况动态视频", icon: "none" });
      return;
    }
    if (!hasLiveCover && hasLiveMotion) {
      wx.showToast({ title: "请先选实况封面图", icon: "none" });
      return;
    }

    if (!hasText && !hasGallery && !hasVoice && !hasPlainVideo && !hasLive) {
      wx.showToast({ title: "请添加文字 / 图 / 语音 / 视频 / 实况", icon: "none" });
      return;
    }
    if (this.data.recording) {
      wx.showToast({ title: "请先结束录音", icon: "none" });
      return;
    }

    this.setData({ submitting: true });
    wx.showLoading({ title: "上传中", mask: true });
    try {
      let imageFileIds = [];
      let videoFileId = "";
      let videoThumbFileId = "";
      let liveMotionFileId = "";
      let audioFileId = "";

      // Voice must pass validation/upload before the post can be created.
      // Only voice posts send the validated recorder duration.

      if (hasLive) {
        const live = await this.uploadLivePair();
        imageFileIds = live.images;
        liveMotionFileId = live.liveMotionFileId;
        audioFileId = await this.uploadAudio();
      } else {
        const [imgs, vid, audio] = await Promise.all([
          this.uploadImages(),
          this.uploadVideoBundle(),
          this.uploadAudio()
        ]);
        imageFileIds = imgs;
        videoFileId = vid.videoFileId;
        videoThumbFileId = vid.videoThumbFileId;
        audioFileId = audio;
      }

      if (hasVoice && (this.data.audioTempPath !== voicePath || this.data.voiceState !== "ready" ||
          typeof audioFileId !== "string" || !/^cloud:\/\/[^/\s]+\/[^\s]+$/.test(audioFileId))) {
        throw new Error("语音未能上传，请检查语音后重试");
      }
      const { result } = await wx.cloud.callFunction({
        name: "post",
        data: {
          action: "createPost",
          text: this.data.text.trim(),
          images: imageFileIds,
          audioFileId: audioFileId || "",
          ...(hasVoice ? { audioDuration } : {}),
          videoFileId: videoFileId || "",
          videoThumbFileId: videoThumbFileId || "",
          liveMotionFileId: liveMotionFileId || ""
        }
      });
      if (!result?.ok) {
        throw new Error(result?.msg || "失败");
      }
      wx.showToast({ title: "发布成功" });
      this.resetDraft();
      wx.switchTab({ url: "/pages/feed/index" });
    } catch (error) {
      console.error(error);
      wx.showToast({ title: error.message || "发布失败，请稍后重试", icon: "none" });
    } finally {
      this.setData({ submitting: false });
      wx.hideLoading();
    }
  }
});
