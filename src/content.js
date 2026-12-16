(function () {
  if (window.top !== window || !globalThis.GistPeaks) return;

  const PAGE_SOURCE = "gist-of-yt";
  const CONTENT_SOURCE = "gist-of-yt-content";
  const PLAYER_ID = "gist-of-yt-player";
  const SVG_NS = "http://www.w3.org/2000/svg";

  const state = {
    shownFor: null,
    videoId: null,
    title: "",
    aspect: 16 / 9,
    segments: [],
    index: 0,
    autoplay: false,
    startUnmuted: false,
    showTimestamps: false,
    followMain: false,
    playing: false,
    wantPlay: false,
    muted: true,
    userPaused: false,
    finished: false,
    storyEnded: false,
    currentTime: 0,
    rendered: false,
    loading: false,
    unsupported: false,
  };

  let storageReady = false;
  let braveReady = false;
  let isBrave = false;
  let queued = null;
  let iframe = null;
  let ui = null;
  let ready = false;
  let pendingAction = null;
  let listenTimer = null;
  let timeTimer = null;
  let flashTimer = null;
  let navRetry = null;
  let heatmapFetchFor = null;
  let advancing = false;
  let building = false;
  let lastPlayerState = null;
  let ignoreEndUntil = 0;
  let awaitingTime = false;
  let placeScheduled = false;
  let watchedApp = null;

  function browserIsBrave() {
    try {
      const brands = navigator.userAgentData && navigator.userAgentData.brands;
      if (brands) {
        for (let i = 0; i < brands.length; i += 1) {
          if (brands[i] && brands[i].brand === "Brave") return true;
        }
      }
    } catch (err) {}
    return typeof navigator.brave !== "undefined";
  }

  function markBrave() {
    if (isBrave) return;
    isBrave = true;
    if (state.rendered && !state.unsupported && isWatchPage()) renderUnsupported();
  }

  function isWatchPage() {
    return location.pathname === "/watch";
  }

  function watchVideoId() {
    try {
      return new URL(location.href).searchParams.get("v");
    } catch (err) {
      return null;
    }
  }

  function usableAspect(value) {
    const ratio = Number(value);
    if (ratio >= 0.3 && ratio <= 2.8) return ratio;
    return 16 / 9;
  }

  function colorLuminance(color) {
    const match = String(color || "").match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/);
    if (!match) return null;
    const alpha = match[4] == null ? 1 : Number(match[4]);
    if (!Number.isFinite(alpha) || alpha < 0.5) return null;
    return (0.2126 * Number(match[1]) + 0.7152 * Number(match[2]) + 0.0722 * Number(match[3])) / 255;
  }

  function pageIsDark() {
    const root = document.documentElement;
    const app = document.querySelector("ytd-app");
    const backgrounds = [app, document.body, root];
    for (let i = 0; i < backgrounds.length; i += 1) {
      if (!backgrounds[i]) continue;
      const luminance = colorLuminance(getComputedStyle(backgrounds[i]).backgroundColor);
      if (luminance == null) continue;
      return luminance < 0.4;
    }
    if (
      root.hasAttribute("dark") ||
      root.hasAttribute("darker-dark-theme") ||
      (app && (app.hasAttribute("dark") || app.hasAttribute("darker-dark-theme") || app.hasAttribute("is-dark-theme")))
    ) {
      return true;
    }
    return getComputedStyle(root).colorScheme === "dark";
  }

  function probedColor(selector, dark) {
    const node = document.querySelector(selector);
    if (!node) return "";
    const color = getComputedStyle(node).color;
    const luminance = colorLuminance(color);
    if (luminance == null) return "";
    if (dark && luminance < 0.45) return "";
    if (!dark && luminance > 0.75) return "";
    return color;
  }

  function applyTheme(host) {
    if (!host) return;
    const dark = pageIsDark();
    const text =
      probedColor(
        "ytd-watch-metadata h1 yt-formatted-string, ytd-watch-metadata #title, #above-the-fold #title",
        dark
      ) || (dark ? "#f1f1f1" : "#0f0f0f");
    const secondary =
      probedColor(
        "#owner-sub-count, ytd-video-owner-renderer #owner-sub-count, #info-strings yt-formatted-string",
        dark
      ) || (dark ? "#aaaaaa" : "#606060");
    host.style.setProperty("--gist-text", text);
    host.style.setProperty("--gist-text-secondary", secondary);
    host.style.setProperty(
      "--gist-message-bg",
      dark ? "rgba(32, 32, 32, 0.55)" : "rgba(255, 255, 255, 0.55)"
    );
    host.setAttribute("data-theme", dark ? "dark" : "light");
  }

  function applyThemeToHost() {
    applyTheme(document.getElementById("gist-of-yt-root"));
  }

  const motionOff = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    node.style.boxSizing = "border-box";
    const props = attrs || {};
    Object.keys(props).forEach(function (key) {
      const value = props[key];
      if (value == null || value === false) return;
      if (key === "text") node.textContent = value;
      else if (key === "style") Object.assign(node.style, value);
      else node.setAttribute(key, String(value));
    });
    (children || []).forEach(function (child) {
      if (child) node.append(child);
    });
    return node;
  }

  function icon(pathD, size, shift) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.style.display = "block";
    svg.style.width = size + "px";
    svg.style.height = size + "px";
    if (shift) svg.style.marginLeft = shift;
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("fill", "currentColor");
    path.setAttribute("d", pathD);
    svg.append(path);
    return svg;
  }

  function iconPlay() {
    return icon("M8 5v14l11-7z", 28, "2px");
  }

  function iconPause() {
    return icon("M6 5h4v14H6zm8 0h4v14h-4z", 28);
  }

  function iconMuted() {
    return icon(
      "M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4 9.91 6.09 12 8.18V4z",
      20
    );
  }

  function iconSound() {
    return icon(
      "M3 10v4h4l5 5V5L7 10H3zm13.5 2c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z",
      20
    );
  }

  function iconChevron(direction) {
    const path =
      direction === "left"
        ? "M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z"
        : "M8.59 16.59 10 18l6-6-6-6-1.41 1.41L13.17 12z";
    return icon(path, 22);
  }

  function ringOnFocus(node) {
    node.addEventListener("focus", function () {
      if (!node.matches(":focus-visible")) return;
      node.style.outline = "2px solid #fff";
      node.style.outlineOffset = "-6px";
    });
    node.addEventListener("blur", function () {
      node.style.outline = "none";
    });
  }

  const look = {
    title: {
      margin: "0",
      color: "var(--gist-text, #0f0f0f)",
      fontSize: "16px",
      lineHeight: "22px",
      fontWeight: "500",
    },
    status: {
      margin: "2px 0 0",
      color: "var(--gist-text, #0f0f0f)",
      fontSize: "14px",
      lineHeight: "20px",
      fontWeight: "500",
    },
    note: {
      margin: "2px 0 0",
      fontSize: "12px",
      lineHeight: "18px",
      fontWeight: "400",
      color: "var(--gist-text-secondary, #606060)",
    },
    head: {
      margin: "0 0 8px",
      display: "flex",
      alignItems: "baseline",
      justifyContent: "space-between",
      gap: "12px",
    },
    highlight: {
      margin: "0 0 0 auto",
      fontSize: "12px",
      lineHeight: "18px",
      fontWeight: "400",
      color: "var(--gist-text-secondary, #606060)",
      textAlign: "right",
      whiteSpace: "nowrap",
    },
    message: {
      padding: "12px 14px",
      border: "none",
      borderRadius: "12px",
      backgroundColor: "var(--gist-message-bg, rgba(255, 255, 255, 0.55))",
      webkitBackdropFilter: "blur(18px)",
      backdropFilter: "blur(18px)",
      boxShadow: "none",
    },
    shell: {
      width: "100%",
      display: "flex",
      justifyContent: "center",
      alignItems: "center",
      background: "#000",
      borderRadius: "12px",
    },
    frame: {
      position: "relative",
      flex: "0 0 auto",
      overflow: "hidden",
      borderRadius: "12px",
      background: "#000",
      userSelect: "none",
    },
    iframe: {
      position: "absolute",
      left: "0",
      width: "100%",
      top: "50%",
      height: "calc(100% + 160px)",
      transform: "translateY(-50%)",
      border: "0",
      pointerEvents: "none",
      background: "#000",
    },
    bars: {
      position: "absolute",
      top: "0",
      left: "0",
      right: "0",
      zIndex: "4",
      display: "flex",
      gap: "3px",
      padding: "5px 6px 0",
      pointerEvents: "none",
    },
    bar: {
      flex: "1 1 0",
      height: "3px",
      borderRadius: "999px",
      background: "rgba(255, 255, 255, 0.35)",
      boxShadow: "0 0 0 0.5px rgba(0, 0, 0, 0.35)",
      overflow: "hidden",
    },
    fill: {
      display: "block",
      height: "100%",
      width: "100%",
      background: "#fff",
      transform: "scaleX(0)",
      transformOrigin: "left center",
    },
    symbol: {
      position: "absolute",
      top: "50%",
      left: "50%",
      zIndex: "4",
      width: "48px",
      height: "48px",
      margin: "-24px 0 0 -24px",
      display: "grid",
      placeItems: "center",
      borderRadius: "50%",
      background: "rgba(255, 255, 255, 0.16)",
      color: "#fff",
      pointerEvents: "none",
      transition: motionOff ? "none" : "opacity 120ms ease",
    },
    chevron: {
      position: "absolute",
      top: "50%",
      zIndex: "4",
      width: "36px",
      height: "36px",
      marginTop: "-18px",
      display: "grid",
      placeItems: "center",
      borderRadius: "50%",
      background: "rgba(255, 255, 255, 0.14)",
      color: "#fff",
      opacity: "0",
      pointerEvents: "none",
      transition: motionOff ? "none" : "opacity 160ms ease",
    },
    zones: {
      position: "absolute",
      inset: "0",
      zIndex: "3",
      display: "flex",
    },
    zone: {
      appearance: "none",
      border: "0",
      margin: "0",
      padding: "0",
      background: "transparent",
      cursor: "pointer",
      height: "100%",
      outline: "none",
    },
    meta: {
      position: "absolute",
      left: "6px",
      right: "6px",
      bottom: "6px",
      zIndex: "7",
      display: "flex",
      alignItems: "flex-end",
      justifyContent: "space-between",
      pointerEvents: "none",
    },
    time: {
      borderRadius: "4px",
      padding: "3px 4px",
      background: "rgba(0, 0, 0, 0.75)",
      color: "#fff",
      fontSize: "12px",
      fontWeight: "500",
      lineHeight: "16px",
      letterSpacing: "0.2px",
      fontVariantNumeric: "tabular-nums",
    },
    mute: {
      pointerEvents: "auto",
      width: "32px",
      height: "32px",
      display: "grid",
      placeItems: "center",
      border: "0",
      borderRadius: "50%",
      padding: "0",
      background: "rgba(0, 0, 0, 0.55)",
      color: "#fff",
      cursor: "pointer",
      outline: "none",
    },
    error: {
      position: "absolute",
      inset: "0",
      zIndex: "6",
      placeItems: "center",
      padding: "16px",
      textAlign: "center",
      background: "rgba(0, 0, 0, 0.72)",
      color: "#fff",
      fontSize: "13px",
      lineHeight: "18px",
    },
    veil: {
      position: "absolute",
      inset: "0",
      zIndex: "5",
      display: "grid",
      placeItems: "center",
      padding: "16px",
      textAlign: "center",
      background: "#000",
      color: "#fff",
      fontSize: "13px",
      lineHeight: "18px",
      fontWeight: "500",
    },
  };

  function insertionPoint() {
    const related =
      document.querySelector("#related") ||
      document.querySelector("ytd-watch-next-secondary-results-renderer");
    if (related && related.parentElement) {
      return { parent: related.parentElement, before: related };
    }
    const column = document.querySelector("#secondary-inner") || document.querySelector("#secondary");
    if (column) return { parent: column, before: column.firstChild };
    return null;
  }

  function insertHost(host, point) {
    if (!point || point.before === host) return;
    if (host.parentElement === point.parent && host.nextSibling === point.before) return;
    point.parent.insertBefore(host, point.before);
  }

  function ensureHost() {
    const point = insertionPoint();
    if (!point) return null;
    let host = document.getElementById("gist-of-yt-root");
    if (!host) {
      host = document.createElement("div");
      host.id = "gist-of-yt-root";
      host.attachShadow({ mode: "open" });
      host.style.display = "block";
      host.style.width = "100%";
      host.style.minWidth = "0";
      host.style.margin = "0 0 16px";
      host.style.boxSizing = "border-box";
      host.style.fontFamily = '"Roboto", "Arial", sans-serif';
      host.style.color = "var(--gist-text, #0f0f0f)";
      host.style.webkitFontSmoothing = "antialiased";
    }
    insertHost(host, point);
    applyTheme(host);
    return host;
  }

  function clearPlayerTimers() {
    if (listenTimer) clearInterval(listenTimer);
    if (timeTimer) clearInterval(timeTimer);
    if (flashTimer) clearTimeout(flashTimer);
    listenTimer = null;
    timeTimer = null;
    flashTimer = null;
  }

  function removeHost() {
    clearPlayerTimers();
    const host = document.getElementById("gist-of-yt-root");
    if (host) host.remove();
    iframe = null;
    ui = null;
    ready = false;
    pendingAction = null;
    state.rendered = false;
    state.loading = false;
    state.shownFor = null;
    state.segments = [];
    state.playing = false;
    state.unsupported = false;
    state.storyEnded = false;
  }

  function command(func, args) {
    if (!iframe || !iframe.contentWindow) return;
    if (func === "getCurrentTime") awaitingTime = true;
    iframe.contentWindow.postMessage(
      JSON.stringify({
        event: "command",
        func: func,
        args: args || [],
        id: PLAYER_ID,
        channel: "widget",
      }),
      "*"
    );
  }

  function hideEmbedChrome() {
    if (!iframe) return;
    let doc;
    try {
      doc = iframe.contentDocument;
    } catch (err) {
      return;
    }
    if (!doc || !doc.querySelectorAll) return;
    const nodes = doc.querySelectorAll(
      ".ytp-large-play-button,.ytp-play-button,.ytp-pause-overlay,.ytp-pause-overlay-container," +
        ".ytp-pause-overlay-backdrop,.ytp-cued-thumbnail-overlay,.ytp-bezel,.ytp-bezel-text," +
        "button[aria-label='Pause'],button[aria-label='Play'],[title='Pause'],[title='Play']"
    );
    for (let i = 0; i < nodes.length; i += 1) {
      nodes[i].style.setProperty("display", "none", "important");
      nodes[i].style.setProperty("visibility", "hidden", "important");
      nodes[i].style.setProperty("opacity", "0", "important");
      nodes[i].style.setProperty("pointer-events", "none", "important");
    }
  }

  function handshake() {
    if (!iframe || !iframe.contentWindow) return;
    iframe.contentWindow.postMessage(
      JSON.stringify({ event: "listening", id: PLAYER_ID, channel: "widget" }),
      "*"
    );
    command("addEventListener", ["onReady"]);
    command("addEventListener", ["onStateChange"]);
    command("addEventListener", ["onError"]);
  }

  function specFor(index) {
    const segment = state.segments[index];
    return {
      videoId: state.videoId,
      startSeconds: segment.start,
      endSeconds: segment.end,
    };
  }

  function updateProgress(time) {
    const segment = state.segments[state.index];
    if (!segment || !ui) return;
    ui.fills.forEach(function (fill, index) {
      let fraction = 0;
      if (index < state.index) fraction = 1;
      else if (index === state.index) {
        const span = segment.end - segment.start;
        const clamped = Math.min(segment.end, Math.max(segment.start, time));
        fraction = span > 0 ? (clamped - segment.start) / span : 0;
      }
      fill.style.transform = "scaleX(" + fraction + ")";
    });
    const shown = Math.min(segment.end, Math.max(segment.start, time));
    ui.time.textContent = GistPeaks.formatTime(shown) + "\u2013" + GistPeaks.formatTime(segment.end);
    ui.time.style.setProperty("display", state.showTimestamps ? "inline-block" : "none", "important");
  }

  function syncSymbol() {
    if (!ui || !ui.symbol) return;
    ui.pauseIcon.style.display = "none";
    ui.playIcon.style.display = "block";
    ui.symbol.style.display = state.playing ? "none" : "grid";
  }

  function holdPauseIcon() {
    if (!ui) return;
    ui.pauseReady = false;
    syncSymbol();
  }

  function syncChevrons() {
    if (!ui || !ui.chevronLeft) return;
    const canBack = state.index > 0;
    const canForward = state.index < state.segments.length - 1;
    ui.chevronLeft.style.display = canBack ? "grid" : "none";
    ui.chevronRight.style.display = canForward ? "grid" : "none";
    ui.chevronLeft.style.opacity = canBack && (ui.hoverLeft || ui.flashSide === "left") ? "1" : "0";
    ui.chevronRight.style.opacity = canForward && (ui.hoverRight || ui.flashSide === "right") ? "1" : "0";
  }

  function updateChrome() {
    if (!ui) return;
    syncSymbol();
    syncChevrons();
    ui.mid.setAttribute("aria-label", state.playing ? "Pause" : "Play");
    if (state.segments.length) {
      ui.sub.textContent = "Highlight " + (state.index + 1) + " of " + state.segments.length;
    }
    if (ui.muteMode !== state.muted) {
      ui.muteMode = state.muted;
      ui.mute.replaceChildren(state.muted ? iconMuted() : iconSound());
      ui.mute.setAttribute("aria-label", state.muted ? "Unmute" : "Mute");
      ui.mute.setAttribute("aria-pressed", state.muted ? "true" : "false");
    }
    updateProgress(state.currentTime || (state.segments[state.index] && state.segments[state.index].start) || 0);
  }

  function flash(side) {
    if (!ui) return;
    ui.flashSide = side;
    syncChevrons();
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(function () {
      if (!ui) return;
      ui.flashSide = null;
      syncChevrons();
    }, 220);
  }

  function markSegmentStart() {
    ignoreEndUntil = performance.now() + 800;
    lastPlayerState = null;
  }

  function showSegment(index, shouldPlay) {
    const segment = state.segments[index];
    if (!segment) return;
    state.index = index;
    state.finished = false;
    state.storyEnded = false;
    state.wantPlay = Boolean(shouldPlay);
    state.playing = Boolean(shouldPlay);
    state.currentTime = segment.start;
    seekMain(segment.start);
    markSegmentStart();
    holdPauseIcon();
    updateChrome();
    if (!ready) {
      pendingAction = function () {
        showSegment(index, shouldPlay);
      };
      return;
    }
    command(shouldPlay ? "loadVideoById" : "cueVideoById", [specFor(index)]);
    pushVolume();
    hideEmbedChrome();
  }

  function togglePlay() {
    if (!state.segments.length) return;
    if (!ready) {
      pendingAction = togglePlay;
      return;
    }
    if (state.playing) {
      state.userPaused = true;
      state.wantPlay = false;
      state.playing = false;
      command("pauseVideo");
      updateChrome();
      return;
    }
    state.userPaused = false;
    state.wantPlay = true;
    if (state.storyEnded) {
      showSegment(0, true);
      return;
    }
    if (state.finished) {
      showSegment(state.index, true);
      return;
    }
    state.playing = true;
    holdPauseIcon();
    command("playVideo");
    pushVolume();
    updateChrome();
  }

  function goBack() {
    if (state.index <= 0) return;
    flash("left");
    showSegment(state.index - 1, state.playing);
  }

  function goForward() {
    if (state.index >= state.segments.length - 1) return;
    flash("right");
    showSegment(state.index + 1, state.playing);
  }

  function nearSegmentEnd() {
    const segment = state.segments[state.index];
    return Boolean(segment) && state.currentTime >= segment.end - 0.75;
  }

  function advance() {
    if (advancing || state.finished) return;
    if (state.index >= state.segments.length - 1) {
      advancing = true;
      state.wantPlay = false;
      state.playing = false;
      state.finished = true;
      state.index = 0;
      state.storyEnded = true;
      state.currentTime = state.segments[0].start;
      seekMain(state.segments[0].start);
      command("pauseVideo");
      command("cueVideoById", [specFor(0)]);
      updateChrome();
      setTimeout(function () {
        advancing = false;
      }, 500);
      return;
    }
    advancing = true;
    showSegment(state.index + 1, true);
    setTimeout(function () {
      advancing = false;
    }, 500);
  }

  function seekMain(seconds) {
    if (!state.followMain) return;
    const time = Number(seconds);
    if (!Number.isFinite(time)) return;
    window.postMessage({ source: CONTENT_SOURCE, type: "seek-main", seconds: Math.max(0, time) }, "*");
  }

  function pushVolume() {
    command(state.muted ? "mute" : "unMute");
  }

  function toggleMute(event) {
    event.preventDefault();
    event.stopPropagation();
    state.muted = !state.muted;
    pushVolume();
    if (!state.muted) {
      window.postMessage({ source: CONTENT_SOURCE, type: "pause-main" }, "*");
    }
    updateChrome();
  }

  function hideLoadingVeil() {
    if (!ui || !ui.veil) return;
    ui.veil.style.display = "none";
  }

  function onPlayerReady() {
    ready = true;
    hideLoadingVeil();
    pushVolume();
    if (pendingAction) {
      const action = pendingAction;
      pendingAction = null;
      action();
      return;
    }
    if (state.autoplay) {
      state.userPaused = false;
      state.wantPlay = true;
      command("playVideo");
    } else {
      state.userPaused = true;
      state.wantPlay = false;
      state.playing = false;
      command("cueVideoById", [specFor(0)]);
    }
    updateChrome();
  }

  function onPlayerState(playerState) {
    if (playerState === lastPlayerState && playerState !== 0) return;
    if (playerState !== 0) lastPlayerState = playerState;

    if (playerState === 1) {
      if (!state.wantPlay || state.userPaused) {
        state.playing = false;
        command("pauseVideo");
        updateChrome();
        return;
      }
      if (state.storyEnded) {
        state.playing = false;
        command("pauseVideo");
        command("cueVideoById", [specFor(0)]);
        updateChrome();
        return;
      }
      state.playing = true;
      state.finished = false;
      pushVolume();
      if (!state.muted) {
        window.postMessage({ source: CONTENT_SOURCE, type: "pause-main" }, "*");
      }
      updateChrome();
      return;
    }
    if (playerState === 2) {
      if (state.wantPlay) return;
      state.playing = false;
      updateChrome();
      return;
    }
    if (playerState !== 0) return;
    const trustedEnd = nearSegmentEnd() || performance.now() >= ignoreEndUntil;
    if (!trustedEnd) return;
    lastPlayerState = 0;
    if (state.autoplay && !state.userPaused && state.wantPlay) advance();
    else {
      state.wantPlay = false;
      state.playing = false;
      state.finished = true;
      if (state.index >= state.segments.length - 1) {
        state.index = 0;
        state.storyEnded = true;
        state.currentTime = state.segments[0].start;
        seekMain(state.segments[0].start);
        command("cueVideoById", [specFor(0)]);
      }
      updateChrome();
    }
  }

  function onTime(value) {
    const time = Number(value);
    if (!Number.isFinite(time)) return;
    const segment = state.segments[state.index];
    if (!segment) return;
    const within = time >= segment.start - 0.75 && time <= segment.end + 0.75;
    if (!within) return;
    state.currentTime = time;
    updateProgress(time);
    if (state.autoplay && !state.userPaused && state.playing && time >= segment.end - 0.2) advance();
  }

  function renderUnsupported() {
    state.loading = false;
    if (!insertionPoint()) return;
    if (state.unsupported && document.getElementById("gist-of-yt-root")) return;
    state.unsupported = true;
    clearPlayerTimers();
    iframe = null;
    ui = null;
    ready = false;
    pendingAction = null;
    paintShell([
      el("div", { style: look.message }, [
        el("h2", { style: look.title, text: "Gist" }),
        el("p", { style: look.status, text: "Extension not supported" }),
      ]),
    ]);
  }

  function showEmbedError() {
    hideLoadingVeil();
    if (isBrave) {
      renderUnsupported();
      return;
    }
    if (!ui) return;
    ui.error.hidden = false;
    ui.error.style.display = "grid";
  }

  function beginLoading() {
    if (!isWatchPage()) return;
    const id = watchVideoId();
    if (!id) return;
    if (isBrave) {
      state.shownFor = id;
      renderUnsupported();
      return;
    }
    if (
      state.shownFor === id &&
      state.rendered &&
      !state.loading
    ) {
      if (!document.getElementById("gist-of-yt-root")) placeHost();
      return;
    }
    const sameLoad = state.loading && state.shownFor === id;
    state.loading = true;
    state.shownFor = id;
    state.unsupported = false;
    if (!sameLoad) {
      state.segments = [];
      clearPlayerTimers();
      iframe = null;
      ui = null;
      ready = false;
    }
    if (!insertionPoint()) return;
    if (sameLoad && document.getElementById("gist-of-yt-root")) return;
    paintShell([
      el("div", { style: look.message }, [
        el("h2", { style: look.title, text: "Gist" }),
        el("p", { style: look.status, text: "Loading highlights" }),
        el("p", { style: look.note, text: "Finding the moments people rewatch more than the rest." }),
      ]),
    ]);
  }

  function paintShell(body) {
    if (building) return;
    const point = insertionPoint();
    if (!point) return;
    building = true;
    try {
      const host = ensureHost();
      if (!host) return;
      const shadow = host.shadowRoot;
      shadow.replaceChildren();
      body.forEach(function (node) {
        shadow.append(node);
      });
      state.rendered = true;
    } finally {
      building = false;
    }
  }

  function emptyCopy() {
    if (state.emptyReason === "flat") {
      return {
        status: "No standout moment",
        detail: "Replays are spread through the whole video.",
      };
    }
    return {
      status: "No replay highlights yet",
      detail: "They show up after enough people rewatch the same parts.",
    };
  }

  function renderEmpty() {
    state.loading = false;
    if (!insertionPoint()) return;
    clearPlayerTimers();
    iframe = null;
    ui = null;
    ready = false;
    const copy = emptyCopy();
    paintShell([
      el("div", { style: look.message }, [
        el("h2", { style: look.title, text: "Gist" }),
        el("p", { style: look.status, text: copy.status }),
        el("p", { style: look.note, text: copy.detail }),
      ]),
    ]);
  }

  function renderPlayer() {
    state.loading = false;
    if (!insertionPoint()) return;
    clearPlayerTimers();
    ready = false;
    pendingAction = null;
    advancing = false;
    state.index = 0;
    state.playing = false;
    state.wantPlay = state.autoplay;
    state.finished = false;
    state.userPaused = !state.autoplay;
    markSegmentStart();
    state.currentTime = state.segments[0].start;
    state.muted = !state.startUnmuted;

    const first = state.segments[0];
    const params = new URLSearchParams({
      enablejsapi: "1",
      controls: "0",
      disablekb: "1",
      fs: "0",
      rel: "0",
      modestbranding: "1",
      playsinline: "1",
      iv_load_policy: "3",
      autoplay: state.autoplay ? "1" : "0",
      mute: state.muted ? "1" : "0",
      start: String(Math.floor(first.start)),
      end: String(Math.ceil(first.end)),
      origin: location.origin,
    });

    iframe = document.createElement("iframe");
    iframe.id = PLAYER_ID;
    iframe.name = PLAYER_ID;
    iframe.title = "Most replayed moment";
    iframe.setAttribute("aria-hidden", "true");
    iframe.tabIndex = -1;
    iframe.allow = "autoplay; encrypted-media; picture-in-picture";
    Object.assign(iframe.style, look.iframe);
    const embedUrl = "https://www.youtube.com/embed/" + encodeURIComponent(state.videoId) + "?" + params.toString();
    // YouTube rejects an embed whose referrer is youtube.com (error 152-4).
    // example.com navigates to the embed, so the player sees that site instead.
    iframe.src = "https://example.com/#gist-embed=" + encodeURIComponent(embedUrl);
    console.info("[Gist of YT] player", {
      videoId: state.videoId,
      start: Math.floor(first.start),
      end: Math.ceil(first.end),
      via: "https://example.com referrer bounce",
    });

    const fills = state.segments.map(function () {
      return el("span", { style: look.fill });
    });
    const bars = el(
      "div",
      { style: look.bars },
      fills.map(function (fill) {
        return el("div", { style: look.bar }, [fill]);
      })
    );

    const playIcon = iconPlay();
    const pauseIcon = iconPause();
    pauseIcon.style.display = "none";
    const symbol = el("div", { style: look.symbol }, [playIcon, pauseIcon]);
    const chevronLeft = el("div", { style: Object.assign({ left: "10px" }, look.chevron) }, [
      iconChevron("left"),
    ]);
    const chevronRight = el("div", { style: Object.assign({ right: "10px" }, look.chevron) }, [
      iconChevron("right"),
    ]);

    const zoneLeft = el("button", {
      type: "button",
      style: Object.assign({ flex: "0 0 28%" }, look.zone),
      "aria-label": "Previous moment",
    });
    const zoneMid = el("button", {
      type: "button",
      style: Object.assign({ flex: "1 1 auto" }, look.zone),
      "aria-label": "Play",
    });
    const zoneRight = el("button", {
      type: "button",
      style: Object.assign({ flex: "0 0 28%" }, look.zone),
      "aria-label": "Next moment",
    });
    zoneLeft.addEventListener("click", goBack);
    zoneMid.addEventListener("click", togglePlay);
    zoneRight.addEventListener("click", goForward);
    ringOnFocus(zoneLeft);
    ringOnFocus(zoneMid);
    ringOnFocus(zoneRight);

    const time = el("span", { style: look.time });
    time.style.setProperty("display", state.showTimestamps ? "inline-block" : "none", "important");
    time.style.marginLeft = "auto";
    const mute = el("button", {
      type: "button",
      style: look.mute,
      "aria-label": state.muted ? "Unmute" : "Mute",
      "aria-pressed": state.muted ? "true" : "false",
    });
    mute.append(state.muted ? iconMuted() : iconSound());
    mute.addEventListener("click", toggleMute);
    mute.addEventListener("mouseenter", function () {
      mute.style.background = "rgba(0, 0, 0, 0.75)";
    });
    mute.addEventListener("mouseleave", function () {
      mute.style.background = "rgba(0, 0, 0, 0.55)";
    });
    ringOnFocus(mute);

    const error = el("div", {
      style: look.error,
      text: "This highlight can't play beside the video.",
    });
    error.hidden = true;
    const veil = el("div", { style: look.veil, text: "Loading highlight" });

    const ratio = usableAspect(state.aspect);
    const frame = el("div", { role: "group", style: look.frame });
    frame.style.aspectRatio = String(ratio);
    frame.style.width = "min(100%, calc(80dvh * " + ratio + "))";
    frame.style.height = "auto";
    frame.style.maxHeight = "none";
    frame.setAttribute(
      "aria-label",
      state.title ? "Most replayed moments from " + state.title : "Most replayed moments"
    );
    frame.append(
      iframe,
      bars,
      symbol,
      chevronLeft,
      chevronRight,
      el("div", { style: look.zones }, [zoneLeft, zoneMid, zoneRight]),
      el("div", { style: look.meta }, [mute, time]),
      veil,
      error
    );

    const sub = el("p", { style: look.highlight });
    const head = el("div", { style: look.head }, [el("h2", { style: look.title, text: "Gist" }), sub]);

    ui = {
      frame: frame,
      sub: sub,
      time: time,
      fills: fills,
      mid: zoneMid,
      mute: mute,
      muteMode: null,
      error: error,
      veil: veil,
      symbol: symbol,
      playIcon: playIcon,
      pauseIcon: pauseIcon,
      chevronLeft: chevronLeft,
      chevronRight: chevronRight,
      hoverLeft: false,
      hoverRight: false,
      midHover: false,
      pauseReady: false,
      flashSide: null,
    };

    zoneLeft.addEventListener("mouseenter", function () {
      ui.hoverLeft = true;
      syncChevrons();
    });
    zoneLeft.addEventListener("mouseleave", function () {
      ui.hoverLeft = false;
      syncChevrons();
    });
    zoneRight.addEventListener("mouseenter", function () {
      ui.hoverRight = true;
      syncChevrons();
    });
    zoneRight.addEventListener("mouseleave", function () {
      ui.hoverRight = false;
      syncChevrons();
    });
    zoneMid.addEventListener("mouseenter", function () {
      ui.midHover = true;
      syncSymbol();
    });
    zoneMid.addEventListener("mouseleave", function () {
      ui.midHover = false;
      ui.pauseReady = true;
      syncSymbol();
    });

    paintShell([head, el("div", { style: look.shell }, [frame])]);
    layoutFrame();
    requestAnimationFrame(layoutFrame);
    updateChrome();
    seekMain(first.start);

    let tries = 0;
    listenTimer = setInterval(function () {
      tries += 1;
      if (ready || tries > 25) {
        clearInterval(listenTimer);
        listenTimer = null;
        return;
      }
      handshake();
      hideEmbedChrome();
    }, 200);
    iframe.addEventListener("load", function () {
      handshake();
      hideEmbedChrome();
    });

    timeTimer = setInterval(function () {
      hideEmbedChrome();
      if (ready) command("getCurrentTime");
    }, 250);
  }

  function applyPayload(payload) {
    if (!payload || payload.videoId !== watchVideoId()) return;
    if (state.shownFor === payload.videoId && state.rendered && !state.loading) {
      const upgrading = !state.segments.length && payload.markers.length;
      if (!upgrading) {
        const nextAspect = usableAspect(payload.aspect);
        if (ui && ui.frame && Math.abs(nextAspect - state.aspect) > 0.03) {
          state.aspect = nextAspect;
          layoutFrame();
        }
        if (!document.getElementById("gist-of-yt-root")) placeHost();
        return;
      }
    }

    state.shownFor = payload.videoId;
    state.videoId = payload.videoId;
    state.title = payload.title || "";
    if (isBrave) {
      console.info("[Gist of YT] decision", {
        videoId: payload.videoId,
        browser: "Brave",
        note: "Extension not supported in Brave.",
      });
      renderUnsupported();
      return;
    }
    state.aspect = usableAspect(payload.aspect);
    const report = GistPeaks.inspect
      ? GistPeaks.inspect(payload.markers, payload.duration)
      : {
          stories: GistPeaks.findStoryPoints(payload.markers, payload.duration),
          outcome: payload.markers.length ? "highlights" : "no-markers",
          markerCount: payload.markers.length,
        };
    state.segments = report.stories;
    state.emptyReason = report.outcome === "below-threshold" ? "flat" : "none";
    console.info("[Gist of YT] decision", {
      videoId: payload.videoId,
      title: payload.title,
      duration: payload.duration,
      outcome: report.outcome,
      markerCount: report.markerCount,
      intensity: { min: report.min, max: report.max, median: report.median },
      thresholds: {
        floor: report.floor,
        minProminence: report.minProminence,
        paddingSeconds: report.paddingSeconds,
        maxStories: report.maxStories,
        rule: "A moment must reach floor and stand minProminence above the curve around it. The clip starts where the peak rises and stops halfway down the drop, leaving out the long low tail. floor is 68% of the hottest sample, and at least 0.32.",
      },
      stories: report.stories,
      note:
        report.outcome === "no-markers"
          ? "YouTube did not include heatmap samples, so the peak threshold never ran."
          : report.outcome === "below-threshold"
            ? "Heatmap samples were found, and every bump was below the peak threshold."
            : "Showing the peaks that cleared the threshold.",
    });

    if (!state.segments.length) renderEmpty();
    else renderPlayer();
  }

  function sanitize(payload) {
    if (!payload || typeof payload.videoId !== "string") return null;
    if (!/^[\w-]{11}$/.test(payload.videoId)) return null;
    const markers = Array.isArray(payload.markers)
      ? payload.markers
          .filter(function (marker) {
            return marker && Number.isFinite(marker.center) && Number.isFinite(marker.intensity);
          })
          .slice(0, 400)
      : [];
    const duration = Number(payload.duration);
    const aspect = Number(payload.aspect);
    return {
      videoId: payload.videoId,
      title: typeof payload.title === "string" ? payload.title.slice(0, 200) : "",
      duration: Number.isFinite(duration) ? duration : 0,
      aspect: Number.isFinite(aspect) ? aspect : 16 / 9,
      markers: markers,
    };
  }

  function onPageData(payload) {
    const clean = sanitize(payload);
    if (!clean) return;
    if (!storageReady || !braveReady) {
      queued = clean;
      return;
    }
    applyPayload(clean);
  }

  function flushQueued() {
    if (!storageReady || !braveReady || !queued) return;
    const payload = queued;
    queued = null;
    applyPayload(payload);
  }

  function parseMessage(data) {
    if (typeof data === "string") {
      try {
        return JSON.parse(data);
      } catch (err) {
        return null;
      }
    }
    return data;
  }

  function onMessage(event) {
    const data = parseMessage(event.data);
    if (!data) return;
    if (event.source === window && data.source === PAGE_SOURCE && data.type === "browser") {
      if (data.brave === true) markBrave();
      if (!braveReady) {
        braveReady = true;
        flushQueued();
      }
      return;
    }
    if (event.source === window && data.source === PAGE_SOURCE && data.type === "player-data") {
      onPageData(data.payload);
      return;
    }
    if (!iframe || event.source !== iframe.contentWindow) return;
    if (event.origin !== "https://www.youtube.com") return;

    if (data.event === "onReady") {
      if (!ready) onPlayerReady();
    }

    const info = data.info;
    if (data.event === "infoDelivery" && typeof info === "number" && awaitingTime) {
      awaitingTime = false;
      onTime(info);
    }
    if (info && typeof info === "object") {
      if (typeof info.playerState === "number") onPlayerState(info.playerState);
      if (info.currentTime != null) {
        awaitingTime = false;
        onTime(info.currentTime);
      }
      if (info.errorCode != null) showEmbedError();
    }
    if (data.event === "onStateChange" && typeof info === "number") onPlayerState(info);
    if (data.event === "onError") showEmbedError();
  }

  function layoutFrame() {
    if (!ui || !ui.frame || !ui.frame.isConnected) return;
    const shell = ui.frame.parentElement;
    const column = shell ? shell.clientWidth : 0;
    if (!column) return;
    const ratio = usableAspect(state.aspect);
    const maxHeight = Math.max(220, window.innerHeight * 0.8);
    const width = Math.min(column, maxHeight * ratio);
    const height = width / ratio;
    ui.frame.style.width = width + "px";
    ui.frame.style.height = height + "px";
    ui.frame.style.maxHeight = "none";
    ui.frame.style.aspectRatio = "auto";
    ui.frame.style.margin = "0 auto";
  }

  let contextGone = false;
  let watchTimer = null;

  function runtimeAlive() {
    if (contextGone) return false;
    try {
      if (!chrome.runtime || !chrome.runtime.id) {
        contextGone = true;
        return false;
      }
      return true;
    } catch (err) {
      contextGone = true;
      return false;
    }
  }

  function fetchHeatmap(videoId) {
    if (!videoId || heatmapFetchFor === videoId || !runtimeAlive()) return;
    heatmapFetchFor = videoId;
    try {
      chrome.runtime.sendMessage({ type: "heatmap", videoId: videoId }, function (response) {
        let failed = false;
        try {
          failed = !chrome.runtime || !chrome.runtime.id || Boolean(chrome.runtime.lastError);
        } catch (err) {
          failed = true;
        }
        if (failed) {
          contextGone = true;
          if (watchTimer) clearInterval(watchTimer);
          if (heatmapFetchFor === videoId) heatmapFetchFor = null;
          console.info("[Gist of YT] extension was reloaded, refresh the tab");
          return;
        }
        if (!response || response.videoId !== watchVideoId() || !response.markers || !response.markers.length) {
          console.info("[Gist of YT] reloaded watch page had no replay data", {
            videoId: videoId,
            markerCount: response && response.markers ? response.markers.length : 0,
          });
          return;
        }
        console.info("[Gist of YT] loaded replay data for navigation", {
          videoId: videoId,
          markerCount: response.markers.length,
        });
        onPageData(response);
      });
    } catch (err) {
      contextGone = true;
      if (watchTimer) clearInterval(watchTimer);
      if (heatmapFetchFor === videoId) heatmapFetchFor = null;
      console.info("[Gist of YT] extension was reloaded, refresh the tab");
    }
  }

  function onNavigate() {
    if (!isWatchPage()) {
      removeHost();
      return;
    }
    const id = watchVideoId();
    if (state.shownFor && state.shownFor !== id) removeHost();
    beginLoading();
    fetchHeatmap(id);
    window.postMessage({ source: CONTENT_SOURCE, type: "request" }, "*");
    if (navRetry) clearInterval(navRetry);
    let tries = 0;
    navRetry = setInterval(function () {
      tries += 1;
      if (!isWatchPage() || watchVideoId() !== id || tries > 16) {
        clearInterval(navRetry);
        navRetry = null;
        return;
      }
      placeHost();
      layoutFrame();
      if (!document.getElementById("gist-of-yt-root")) {
        window.postMessage({ source: CONTENT_SOURCE, type: "request" }, "*");
      }
    }, 400);
  }

  function placeHost() {
    if (building || !isWatchPage() || !state.shownFor) return;
    const point = insertionPoint();
    if (!point) return;
    const host = document.getElementById("gist-of-yt-root");
    if (!host) {
      if (isBrave || state.unsupported) renderUnsupported();
      else if (state.loading) beginLoading();
      else if (state.segments.length) renderPlayer();
      else renderEmpty();
      return;
    }
    insertHost(host, point);
    applyTheme(host);
    layoutFrame();
  }

  function schedulePlace() {
    if (placeScheduled) return;
    placeScheduled = true;
    requestAnimationFrame(function () {
      placeScheduled = false;
      placeHost();
    });
  }

  function init() {
    if (browserIsBrave()) {
      markBrave();
      braveReady = true;
    }
    window.addEventListener("message", onMessage);
    window.postMessage({ source: CONTENT_SOURCE, type: "browser-request" }, "*");
    setTimeout(function () {
      if (braveReady) return;
      braveReady = true;
      flushQueued();
    }, 400);

    function applySettings(data) {
      state.autoplay = Boolean(data && data.autoplay === true);
      state.startUnmuted = Boolean(data && data.startUnmuted === true);
      state.showTimestamps = Boolean(data && data.showTimestamps === true);
      state.followMain = Boolean(data && data.followMain === true);
      if (ui) updateChrome();
    }

    function readSettings(done) {
      if (!runtimeAlive()) {
        if (done) done();
        return;
      }
      try {
        chrome.storage.local.get(
          { autoplay: false, startUnmuted: false, showTimestamps: false, followMain: false },
          function (data) {
            let failed = false;
            try {
              failed = Boolean(chrome.runtime && chrome.runtime.lastError);
            } catch (err) {
              failed = true;
            }
            if (failed) {
              contextGone = true;
              if (done) done();
              return;
            }
            applySettings(data);
            if (done) done();
          }
        );
      } catch (err) {
        contextGone = true;
        if (done) done();
      }
    }

    readSettings(function () {
      storageReady = true;
      flushQueued();
    });
    window.addEventListener("focus", function () {
      readSettings();
    });

    try {
      chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== "local") return;
      if (changes.showTimestamps) {
        state.showTimestamps = changes.showTimestamps.newValue === true;
        if (ui) updateChrome();
      }
      if (changes.followMain) {
        state.followMain = changes.followMain.newValue === true;
        if (state.followMain && state.segments[state.index]) seekMain(state.segments[state.index].start);
      }
      if (changes.startUnmuted) {
        state.startUnmuted = changes.startUnmuted.newValue === true;
        if (state.rendered && state.segments.length && ui) {
          state.muted = !state.startUnmuted;
          pushVolume();
          if (!state.muted) {
            window.postMessage({ source: CONTENT_SOURCE, type: "pause-main" }, "*");
          }
          updateChrome();
        }
      }
      if (!changes.autoplay) return;
      const enabled = changes.autoplay.newValue === true;
      state.autoplay = enabled;
      if (!state.rendered || !state.segments.length || !ui) return;
      if (enabled) {
        state.userPaused = false;
        state.wantPlay = true;
        if (!state.playing) showSegment(state.index, true);
        return;
      }
      state.userPaused = true;
      state.wantPlay = false;
      if (state.playing) {
        state.playing = false;
        command("pauseVideo");
        updateChrome();
      }
    });
    } catch (err) {
      contextGone = true;
    }

    document.addEventListener("yt-navigate-start", onNavigate);
    document.addEventListener("yt-navigate-finish", onNavigate);
    window.addEventListener("resize", layoutFrame);
    new MutationObserver(schedulePlace).observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
    const themeObserver = new MutationObserver(applyThemeToHost);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["dark", "darker-dark-theme", "style", "class"],
    });
    const watchAppTheme = function () {
      const app = document.querySelector("ytd-app");
      if (!app || app === watchedApp) return;
      watchedApp = app;
      themeObserver.observe(app, {
        attributes: true,
        attributeFilter: ["dark", "darker-dark-theme", "is-dark-theme", "style", "class"],
      });
      applyThemeToHost();
    };
    watchAppTheme();
    new MutationObserver(watchAppTheme).observe(document.documentElement, { childList: true, subtree: true });

    if (isWatchPage()) {
      beginLoading();
      fetchHeatmap(watchVideoId());
      window.postMessage({ source: CONTENT_SOURCE, type: "request" }, "*");
    }
    let seenVideo = isWatchPage() ? watchVideoId() || "" : "";
    watchTimer = setInterval(function () {
      if (!runtimeAlive()) {
        clearInterval(watchTimer);
        watchTimer = null;
        return;
      }
      const id = isWatchPage() ? watchVideoId() || "" : "";
      if (id === seenVideo) return;
      seenVideo = id;
      onNavigate();
    }, 300);
  }

  init();
})();
