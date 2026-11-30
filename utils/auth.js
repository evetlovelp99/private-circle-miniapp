function ensureAuthed() {
  const app = getApp();
  return new Promise((resolve, reject) => {
    if (app.globalData.user) {
      resolve(app.globalData.user);
      return;
    }
    wx.redirectTo({
      url: "/pages/invite/index"
    });
    reject(new Error("not authed"));
  });
}

function toPostPage(postId) {
  wx.navigateTo({
    url: `/pages/post/index?id=${postId}`
  });
}

function syncTabBar() {
  const pages = getCurrentPages();
  const page = pages[pages.length - 1];
  const tabBar = page && page.getTabBar && page.getTabBar();
  if (tabBar && tabBar.syncSelection) tabBar.syncSelection();
}

function ensureOwner(page, message, back = false) {
  // This cached role must originate in auth's cloud response. Missing roles fail closed.
  if (getApp().globalData.user?.isOwner === true) {
    page._ownerDenied = false;
    return true;
  }
  // onLoad and onShow can run consecutively; avoid duplicate toasts/navigation.
  if (!page._ownerDenied) {
    page._ownerDenied = true;
    wx.showToast({ title: message, icon: "none" });
    const goFeed = () => wx.switchTab({ url: "/pages/feed/index" });
    if (back && getCurrentPages().length > 1) wx.navigateBack({ fail: goFeed });
    else goFeed();
  }
  return false;
}

module.exports = {
  ensureAuthed,
  toPostPage,
  syncTabBar,
  ensureOwner
};
