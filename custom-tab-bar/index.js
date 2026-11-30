Component({
  options: { styleIsolation: "shared" },
  data: { selected: "", hidden: false, isOwner: false },
  lifetimes: { attached() { this.syncSelection(); } },
  pageLifetimes: { show() { this.syncSelection(); } },
  methods: {
    syncSelection() {
      const pages = getCurrentPages();
      const page = pages[pages.length - 1];
      this.setData({
        selected: page ? "/" + page.route : "",
        isOwner: getApp().globalData.user?.isOwner === true
      });
    },
    switchTab(e) {
      const url = e.currentTarget.dataset.url;
      if (url === "/pages/create/index" && getApp().globalData.user?.isOwner !== true) {
        this.syncSelection();
        wx.showToast({ title: "仅圈主可以发布动态", icon: "none" });
        return;
      }
      wx.switchTab({ url, success: () => this.syncSelection() });
    }
  }
});
