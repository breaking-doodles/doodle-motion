/** 步驟的瀏覽紀錄：系統返回鍵和站內返回鍵一致，不重複堆疊紀錄。不碰畫面，換頁時呼叫 onShowPage。 */
// app.js 用 resolvePage 檢查作品或成品還在不在，再由 onShowPage 切換畫面。

/**
 * 管理四個步驟的瀏覽紀錄，讓手機的返回鍵和畫面上的返回鍵走同一條路。
 * depth 是目前離首頁幾步；session 用來認出這次開啟留下的紀錄，舊的紀錄一律當作首頁。
 */
export function createPageHistory({
  historyObj = globalThis.history,
  win = globalThis.window,
  onShowPage,
  resolvePage = (p) => p,
}) {
  const session = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let currentPage = "home";
  let depth = 0;
  // 瀏覽器稍後才送出 popstate。等待時擋住重複點擊，並記住切頁後要聚焦的按鈕。
  let pendingBack = false;
  let pendingFocus = "";

  const safeReplace = (pageName, targetDepth) => {
    try {
      historyObj?.replaceState?.(
        { doodleMotionPage: pageName, depth: targetDepth, session },
        ""
      );
    } catch {
      // 忽略不支援 History API 的環境
    }
  };

  const safePush = (pageName, targetDepth) => {
    try {
      historyObj?.pushState?.(
        { doodleMotionPage: pageName, depth: targetDepth, session },
        ""
      );
      return true;
    } catch {
      return false;
    }
  };

  safeReplace("home", 0);

  const onPopState = (event) => {
    const prevDepth = depth;
    const state = event?.state;
    const fromSession = state?.session === session;
    const requested = fromSession && typeof state.doodleMotionPage === "string"
      ? state.doodleMotionPage
      : "home";
    const nextDepth =
      fromSession && Number.isInteger(state.depth) && state.depth >= 0
        ? state.depth
        : 0;

    pendingBack = false;
    const focusSelector = pendingFocus;
    pendingFocus = "";

    const resolved = resolvePage(requested);

    // 若使用者按瀏覽器「下一頁」進到已失效的頁面（如已清掉的成品或作品），退回原紀錄避免多疊頁。
    if (resolved !== requested && nextDepth > prevDepth && historyObj?.back) {
      pendingBack = true;
      historyObj.back();
      return;
    }

    depth = nextDepth;
    if (resolved !== requested) {
      safeReplace(resolved, depth);
    }

    if (resolved === currentPage && !focusSelector) {
      return;
    }

    currentPage = resolved;
    onShowPage(resolved, { focusSelector });
  };

  win?.addEventListener?.("popstate", onPopState);

  return {
    push(nextPage, options = {}) {
      pendingBack = false;
      pendingFocus = "";
      if (nextPage !== currentPage) {
        if (safePush(nextPage, depth + 1)) {
          depth += 1;
        }
        currentPage = nextPage;
      }
      onShowPage(nextPage, options);
    },
    back(fallbackPage, focusSelector = "") {
      if (depth > 0 && typeof historyObj?.back === "function") {
        if (pendingBack) return;
        pendingBack = true;
        pendingFocus = focusSelector;
        historyObj.back();
        return;
      }
      currentPage = fallbackPage;
      onShowPage(fallbackPage, { focusSelector });
    },
    // 畫圖和選圖經過的步驟數不同。依實際深度一次退回首頁，避免多加一筆首頁紀錄。
    resetToHome(focusSelector = "") {
      if (depth > 0 && typeof historyObj?.go === "function") {
        if (pendingBack) return;
        pendingBack = true;
        pendingFocus = focusSelector;
        historyObj.go(-depth);
        return;
      }
      depth = 0;
      currentPage = "home";
      safeReplace("home", 0);
      onShowPage("home", { focusSelector });
    },
    getDepth() {
      return depth;
    },
    getPage() {
      return currentPage;
    },
    destroy() {
      win?.removeEventListener?.("popstate", onPopState);
    },
  };
}
