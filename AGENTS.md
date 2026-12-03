# AGENTS.md — private-circle-miniapp

## Language
- Always reply to the user in **Chinese** (plans, explanations, change lists, checklists).
- Keep code, file paths, identifiers, and commit messages as-is (English is fine for code and commits).

## Project
- WeChat Mini Program + WeChat Cloud Development (云开发).
- Purpose: a private, invite-only circle. Members join with an invite code and can see the owner's posts.
- Only the configured owner (`OWNER_OPENID`) can publish posts. Invited members can view, like, comment, and rename themselves.
- Previewed in WeChat DevTools. Real-device checks are done through 预览 (scan on phone).

## Structure (known)
- Pages: `pages/feed`, `pages/create`, `pages/me`, `pages/invite`, `pages/post`, `pages/admin`, `pages/members`
- Components: `components/blob-avatar` (hash-based color + two white eyes), `custom-tab-bar` (owner: 首页 / center orange + / 我的; member: evenly spaced 首页 / 我的)
- Cloud functions: `cloudfunctions/auth`, `cloudfunctions/post`, `cloudfunctions/admin`
- Tests: `tests/security.cjs` (run with `node tests/security.cjs`)

## Data facts (do not break these)
- Member profiles live in the `users` collection. The nickname field is `nickname`.
- Default nickname is generated in `cloudfunctions/auth/index.js` → `ensureUser(openid)` as `用户${openid.slice(-4)}`.
- Posts store `authorId` (openid); comments store `userId` (openid). Nicknames are NOT denormalized.
  `listPosts` / `getPostDetail` resolve names at read time via `getUsersMap`.
- `posts.audioDuration` is integer seconds from 1–60, stored only on posts with audio; old posts may lack it.
- `blob-avatar` hashes the `identity` prop. Pages pass openid first, nickname only as fallback. Keep it that way.
- The only user cache is `app.globalData.user`. There is no wx storage cache for the user.
- `user.isOwner` is a boolean computed by auth from the caller's cloud-context OPENID and a configured `OWNER_OPENID`.
  `ensureUser`, `getSession`, `bootstrapOwner`, `verifyInvite`, and `updateNickname` return the computed role, overriding any stored value.
  It is response/memory only: never write `isOwner` to `users`, and never accept a frontend-passed role. Keep the existing `getSession.isAdmin` interface.
- Publishing uses `post.isOwner(OPENID)`, not `isMember`. Reject non-owners or an unconfigured owner before validation/writes with
  `{ ok: false, msg: "仅圈主可以发布动态" }`. Do not delete or migrate historical member posts.
- Membership rule source of truth is `isMember` in `cloudfunctions/post/index.js`: the owner (`OWNER_OPENID`) passes directly; an ordinary member needs both a `users.openid` profile and an owner→member record in `relations`; if `OWNER_OPENID` is not configured, reject everyone.
  Membership does NOT check `canViewUntil`; that field only limits post visibility.
- The membership checks in `cloudfunctions/auth` (`updateNickname`, `getStats`) are copies of `isMember`. Changing any one of them requires changing all of them.
- Cloud functions must take the caller's openid from `cloud.getWXContext().OPENID`, never from frontend input.
- `stats.updated` / `stats.removed` in the code are database write results, unrelated to the stats feature.
- The test double in `tests/security.cjs` supports `gte` queries and a controllable clock.

## Owner/member UI
- Fail closed: pending sessions and missing/undefined roles show the member UI. Only `user.isOwner === true` enables owner UI.
- Owner navigation is 首页 / orange + / 我的. Member navigation is evenly spaced 首页 / 我的, with no publish button.
  Role/selection synchronization must not change the tabBar `hidden` flag; nickname sheet close paths and `onHide` restore both layouts.
- `pages/create` checks the cached cloud role in `onLoad`, `onShow`, and before `submitPost` uploads any media.
  Non-owners get "仅圈主可以发布动态" and switch to feed; the cloud publish check remains authoritative.
- `pages/me` shows the "打理我的圈子" card only for `user.isOwner === true`; its entry method also checks the role.
  `pages/admin` and `pages/members` check in `onLoad` and `onShow`, toast "仅圈主可以管理圈子", then navigate back or switch to feed.
  Members data loads only after the owner check passes. All admin cloud actions already share a cloud-context owner check.
- Member empty-feed text is "暂无新动态，等圈主分享一点日常吧。"; the owner keeps the publish prompt.

## One-way visibility finding (diagnosed; unchanged)
- Invite redemption creates only `ownerUserId: owner → viewerUserId: member`; it does not create a reverse reading relation.
- Feed and `getStats.todayPostCount` include the caller's own posts plus related authors' posts, respecting `canViewUntil`.
  The owner has no automatic member-post visibility override: historical member posts remain absent from the owner's feed/count.
- `canViewPost` uses the same author/self or directional-relation rule. The owner therefore cannot view, like, or comment on a member post without a reverse relation.
  Members' comments/likes on visible owner posts remain visible to the owner because reads aggregate by postId, not by the interaction author's relation.
- `isMember` grants circle membership, not broader post visibility. `canViewUntil` limits an existing relation's post dates; it does not create reverse access.
  `getStats.memberCount` is unaffected. Do not change these visibility rules as part of owner-only publishing work.

## Stats cards (auth.getStats)
- Returns `{ ok: true, memberCount, todayPostCount }` or `{ ok: false, msg }`.
- `memberCount` includes the owner, dedupes by openid, and paginates past one query batch.
- "Today" follows the caller's phone local time: the client computes local midnight today and tomorrow with `new Date(y, m, d)` and sends `dayStart` / `dayEnd` (ms).
  The server checks both are finite, the span is 23–25 hours, and server time is within `[dayStart − 1h, dayEnd + 1h]`; then counts posts with `dayStart <= createdAt < dayEnd` that the caller can see (respecting `canViewUntil`).
  Never use a fixed server time zone.
- Feed refreshes stats on `onShow`, pull-down refresh, and after a successful delete.
  Loading shows "–", failure shows "--", never 0.

## Design system (already in app.wxss — reuse its variables)
- Style: hand-drawn illustration feel. Flat, thick black outlines. **No shadows, no gradients.**
- Colors:
  - Page background `#FAECE7`, card `#FFFDF7`, outline/text `#2C2C2A`, secondary text `#5F5E5A`
  - Primary mist blue `#378ADD` / dark `#185FA5` / light `#B5D4F4`
  - Orange `#D85A30` (publish, + button), yellow `#FAC775`, pink `#F09595` (liked)
  - Green `#97C459` is accent only. **Never use green as a primary color.**
- Radius: cards 36rpx, buttons/tags/pills 999rpx, images 24rpx.
- The custom tabBar renders on a layer above the page; page z-index cannot cover it.
  Bottom sheets/modals must hide it via `this.getTabBar().setData({ hidden: true })` and restore it on every close path and `onHide`.

## Decided — do not build
- Per-post visibility selector. All members see all posts.
- 实况 (Live Photo) was removed from publishing: mini programs cannot read real iOS Live Photos, and the cover + short video workaround was rejected.
- Old live posts remain display-only: preserve feed/detail display using `images[0]` as the poster, `liveMotion` as the motion, and the `livePosterUrl` / `liveMotionUrl` mappings. Do not delete or migrate historical data.
- Cloud `post` still accepts the existing live fields; the frontend must no longer send any live fields (including empty strings) when creating posts. This publishing removal requires no cloud function or database change, and no deployment.

## Workflow rules
1. For any task: **read the relevant code first and list a plan. Do not modify files until the user confirms.**
2. Do **not** change cloud functions, database fields, or interfaces unless the task explicitly asks.
   If a data-structure change seems needed, stop and ask first.
   When adding a cloud action: add a new action only, never modify existing actions, keep the existing return format.
3. UI changes: the user approves a design preview before code. Follow the design system above.
4. After changes, always provide:
   - A per-file change list: file path + exact location (inserted after which block / replaced which block).
   - A WeChat DevTools checklist. Include a real-device (预览) check when the feature behaves differently on device
     (e.g. `type="nickname"`, `open-type` buttons, safe areas).
5. If a cloud function changed, remind the user to right-click it → 「上传并部署：云端安装依赖」.
6. Run `node tests/security.cjs` and add tests when behavior is testable.
7. **Do not git commit.** The user commits after checking.
