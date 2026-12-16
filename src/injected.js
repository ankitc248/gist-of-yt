(function () {
  if (window.top !== window) return;

  function reportBrowser() {
    function notify(brave) {
      window.postMessage({ source: "gist-of-yt", type: "browser", brave: brave === true }, "*");
    }
    let branded = false;
    try {
      const brands = navigator.userAgentData && navigator.userAgentData.brands;
      if (brands) {
        for (let i = 0; i < brands.length; i += 1) {
          if (brands[i] && brands[i].brand === "Brave") branded = true;
        }
      }
    } catch (err) {}
    const api = navigator.brave;
    if (api && typeof api.isBrave === "function") {
      Promise.resolve(api.isBrave())
        .then(function (value) {
          notify(value === true || branded);
        })
        .catch(function () {
          notify(branded);
        });
      return;
    }
    notify(branded);
  }

  if (!globalThis.GistPeaks || typeof globalThis.GistPeaks.extractMarkers !== "function") {
    console.info("[Gist of YT] reader did not start", { reason: "peaks module missing" });
    return;
  }

  const PAGE_SOURCE = "gist-of-yt";
  const CONTENT_SOURCE = "gist-of-yt-content";
  let timer = null;
  let pollingFor = null;
  let latestPageData = null;
  let heatmapData = null;
  let heatmapVideoId = null;
  let savedMarkers = null;
  let savedMarkersFor = null;
  let pendingHeatmap = null;
  let pendingHeatmapId = null;
  let parsedInitial = null;
  let scriptScanDone = false;
  const observed = [];

  console.info("[Gist of YT] reader started", { href: location.href });

  function isWatchPage() {
    return location.pathname === "/watch";
  }

  function videoIdFromUrl() {
    try {
      return new URL(location.href).searchParams.get("v");
    } catch (err) {
      return null;
    }
  }

  function dataVideoId(data, depth) {
    if (!data || typeof data !== "object" || (depth || 0) > 3) return "";
    const endpoint = data.currentVideoEndpoint && data.currentVideoEndpoint.watchEndpoint;
    if (endpoint && endpoint.videoId) return endpoint.videoId;
    const watch = data.endpoint && data.endpoint.watchEndpoint;
    if (watch && watch.videoId) return watch.videoId;
    if (data.videoDetails && data.videoDetails.videoId) return data.videoDetails.videoId;
    const nested = data.playerResponse || data.player;
    if (nested && nested.videoDetails && nested.videoDetails.videoId) return nested.videoDetails.videoId;
    const owned = heatmapOwnerId(data);
    if (owned) return owned;
    if (data.response && data.response !== data) {
      const fromResponse = dataVideoId(data.response, (depth || 0) + 1);
      if (fromResponse) return fromResponse;
    }
    if (data.pageData && data.pageData !== data) {
      const fromPage = dataVideoId(data.pageData, (depth || 0) + 1);
      if (fromPage) return fromPage;
    }
    return "";
  }

  function heatmapOwnerId(data) {
    const mutations =
      data &&
      data.frameworkUpdates &&
      data.frameworkUpdates.entityBatchUpdate &&
      data.frameworkUpdates.entityBatchUpdate.mutations;
    if (!Array.isArray(mutations)) return "";
    for (let i = 0; i < mutations.length; i += 1) {
      const entity = mutations[i] && mutations[i].payload && mutations[i].payload.macroMarkersListEntity;
      const markerType = entity && entity.markersList && entity.markersList.markerType;
      if (entity && entity.externalVideoId && typeof markerType === "string" && markerType.indexOf("HEATMAP") !== -1) {
        return entity.externalVideoId;
      }
    }
    return "";
  }

  function markersFrom(data) {
    let markers = [];
    try {
      markers = GistPeaks.extractMarkers(data) || [];
    } catch (err) {
      markers = [];
    }
    if (!markers.length && data && typeof GistPeaks.findHeatmapDeep === "function") {
      try {
        markers = GistPeaks.findHeatmapDeep(data) || [];
      } catch (err) {
        markers = [];
      }
    }
    return markers;
  }

  function keepMarkers(markers, id) {
    if (!markers || !markers.length) return;
    savedMarkers = markers;
    savedMarkersFor = id || videoIdFromUrl() || null;
    heatmapVideoId = savedMarkersFor;
  }

  function remember(data, via) {
    if (!data || typeof data !== "object") return false;
    const id = dataVideoId(data);
    const wanted = videoIdFromUrl();
    const markers = markersFrom(data);
    if (id && wanted && id !== wanted) {
      if (markers.length) {
        pendingHeatmap = data;
        pendingHeatmapId = id;
      }
      return false;
    }
    latestPageData = data;
    if (markers.length) {
      heatmapData = data;
      keepMarkers(markers, id || wanted || null);
    }
    if (via) {
      console.info("[Gist of YT] watched YouTube response", {
        via: via,
        videoId: id || wanted || null,
        markerCount: markers.length,
        markerTypes: markerTypes(data),
        topKeys: Object.keys(data).slice(0, 14),
      });
      observed.push({ via: via, videoId: id || null, markerCount: markers.length });
    }
    return true;
  }

  function markerTypes(data) {
    const mutations =
      data &&
      data.frameworkUpdates &&
      data.frameworkUpdates.entityBatchUpdate &&
      data.frameworkUpdates.entityBatchUpdate.mutations;
    if (!Array.isArray(mutations)) return [];
    const types = [];
    for (let i = 0; i < mutations.length && types.length < 12; i += 1) {
      const payload = mutations[i] && mutations[i].payload;
      const markerType = payload && payload.macroMarkersListEntity && payload.macroMarkersListEntity.markersList
        ? payload.macroMarkersListEntity.markersList.markerType
        : "";
      if (markerType) types.push(markerType);
      else if (payload) types.push("payload:" + Object.keys(payload).slice(0, 3).join(","));
    }
    return types;
  }

  function requestUrl(input) {
    if (!input) return "";
    if (typeof input === "string") return input;
    if (typeof input.url === "string") return input.url;
    if (typeof input.href === "string") return input.href;
    return "";
  }

  function isInnertube(url) {
    return url.indexOf("/youtubei/v1/") !== -1;
  }

  function watchResponseText(url, text) {
    if (!text || text.indexOf("macroMarkersListEntity") === -1 && text.indexOf("heatMarker") === -1) {
      observed.push({ via: url.split("?")[0].split("/").slice(-2).join("/"), videoId: null, markerCount: 0, skippedParse: true });
      return;
    }
    try {
      remember(JSON.parse(text), url.split("?")[0]);
    } catch (err) {
      console.info("[Gist of YT] could not parse a YouTube response", { url: url.split("?")[0], error: String(err) });
    }
  }

  function installResponseWatch() {
    try {
    if (window.fetch && !window.fetch.__gistWrapped) {
      const originalFetch = window.fetch;
      const wrapped = function () {
        const result = originalFetch.apply(this, arguments);
        const url = requestUrl(arguments[0]);
        if (isInnertube(url) && result && typeof result.then === "function") {
          result.then(function (response) {
            try {
              response.clone().text().then(function (text) {
                watchResponseText(url, text);
                schedule();
              }).catch(function () {});
            } catch (err) {
              /* clone can fail if the body was already used */
            }
          }).catch(function () {});
        }
        return result;
      };
      wrapped.__gistWrapped = true;
      window.fetch = wrapped;
    }

    const xhrOpen = XMLHttpRequest.prototype.open;
    const xhrSend = XMLHttpRequest.prototype.send;
    if (!xhrOpen.__gistWrapped) {
      XMLHttpRequest.prototype.open = function (method, url) {
        this.__gistUrl = typeof url === "string" ? url : "";
        return xhrOpen.apply(this, arguments);
      };
      XMLHttpRequest.prototype.open.__gistWrapped = true;
      XMLHttpRequest.prototype.send = function () {
        this.addEventListener("load", function () {
          const url = this.__gistUrl || "";
          if (!isInnertube(url)) return;
          if (this.responseType === "json" && this.response && typeof this.response === "object") {
            remember(this.response, url.split("?")[0]);
          } else if (!this.responseType || this.responseType === "text") {
            watchResponseText(url, this.responseText || "");
          }
          schedule();
        });
        return xhrSend.apply(this, arguments);
      };
    }
    } catch (err) {
      console.info("[Gist of YT] could not watch YouTube responses", err);
    }
  }

  function readPlayerResponse() {
    const player = document.getElementById("movie_player");
    if (player && typeof player.getPlayerResponse === "function") {
      try {
        const response = player.getPlayerResponse();
        if (response) return response;
      } catch (err) {
        /* Player can throw while it is booting. */
      }
    }
    return window.ytInitialPlayerResponse || null;
  }

  function elementData(selector) {
    const el = document.querySelector(selector);
    if (!el) return null;
    try {
      if (el.data && typeof el.data === "object") return el.data;
    } catch (err) {
      return null;
    }
    return null;
  }

  function extractJsonObject(text, fromIndex) {
    const brace = text.indexOf("{", fromIndex);
    if (brace < 0) return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = brace; i < text.length; i += 1) {
      const ch = text.charAt(i);
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          try {
            return JSON.parse(text.slice(brace, i + 1));
          } catch (err) {
            return null;
          }
        }
      }
    }
    return null;
  }

  function readInitialScript() {
    if (parsedInitial || scriptScanDone) return parsedInitial;
    const scripts = document.scripts;
    for (let i = 0; i < scripts.length; i += 1) {
      const text = scripts[i].textContent || "";
      if (text.indexOf("MARKER_TYPE_HEATMAP") === -1 || text.indexOf("ytInitialData") === -1) continue;
      const parsed = extractJsonObject(text, text.indexOf("ytInitialData"));
      if (parsed) {
        parsedInitial = parsed;
        return parsed;
      }
    }
    if (document.readyState !== "loading") scriptScanDone = true;
    return null;
  }

  function sourcesFor(wanted) {
    const scriptData = readInitialScript();
    const named = [
      ["navigation-event", latestPageData],
      ["ytd-watch-flexy.data", elementData("ytd-watch-flexy")],
      ["ytd-app.data", elementData("ytd-app")],
      ["ytInitialData", window.ytInitialData || null],
      ["inline-script", scriptData],
      ["player-response", readPlayerResponse()],
    ];
    const sources = [];
    if (heatmapData && (!heatmapVideoId || heatmapVideoId === wanted)) {
      sources.push({ name: "watched-response", data: heatmapData, videoId: heatmapVideoId });
    }
    for (let i = 0; i < named.length; i += 1) {
      const data = named[i][1];
      if (!data) continue;
      const id = dataVideoId(data);
      if (id && wanted && id !== wanted) continue;
      sources.push({ name: named[i][0], data: data, videoId: id || null });
    }
    return sources;
  }

  function liveAspect(wanted) {
    const player = document.getElementById("movie_player");
    if (!player || typeof player.getVideoData !== "function") return 0;
    try {
      const data = player.getVideoData();
      if (!data || data.video_id !== wanted || typeof player.getVideoAspectRatio !== "function") return 0;
      const ratio = Number(player.getVideoAspectRatio());
      if (ratio > 0.3 && ratio < 3.5) return ratio;
    } catch (err) {
      return 0;
    }
    return 0;
  }

  function summarize(source) {
    let markerCount = 0;
    try {
      markerCount = GistPeaks.extractMarkers(source.data).length;
    } catch (err) {
      markerCount = -1;
    }
    const mutations =
      source.data.frameworkUpdates &&
      source.data.frameworkUpdates.entityBatchUpdate &&
      source.data.frameworkUpdates.entityBatchUpdate.mutations;
    return {
      name: source.name,
      videoId: source.videoId,
      markerCount: markerCount,
      topKeys: Object.keys(source.data).slice(0, 12),
      mutationCount: Array.isArray(mutations) ? mutations.length : 0,
      markerTypes: markerTypes(source.data),
    };
  }

  function aspectFrom(response) {
    if (!response) return 16 / 9;
    const player = document.getElementById("movie_player");
    let playerVideoId = null;
    if (player && typeof player.getVideoData === "function") {
      try {
        playerVideoId = player.getVideoData().video_id;
      } catch (err) {
        playerVideoId = null;
      }
    }
    if (
      player &&
      typeof player.getVideoAspectRatio === "function" &&
      (!playerVideoId || !response.videoDetails || playerVideoId === response.videoDetails.videoId)
    ) {
      try {
        const ratio = Number(player.getVideoAspectRatio());
        if (ratio > 0.3 && ratio < 3.5) return ratio;
      } catch (err) {
        /* Fall through to the format list YouTube already sent. */
      }
    }

    const formats = []
      .concat((response.streamingData && response.streamingData.formats) || [])
      .concat((response.streamingData && response.streamingData.adaptiveFormats) || []);
    let best = null;
    for (let i = 0; i < formats.length; i += 1) {
      const width = Number(formats[i].width);
      const height = Number(formats[i].height);
      if (width > 0 && height > 0 && (!best || width > best.width)) best = { width: width, height: height };
    }
    if (best) return best.width / best.height;
    return 16 / 9;
  }

  function payloadFor(wanted) {
    const sources = sourcesFor(wanted);
    let markers = [];
    let foundIn = "";
    if (savedMarkersFor === wanted && savedMarkers && savedMarkers.length) {
      markers = savedMarkers;
      foundIn = "saved";
    }
    if (!markers.length) {
      for (let i = 0; i < sources.length; i += 1) {
        let found = [];
        try {
          found = GistPeaks.extractMarkers(sources[i].data) || [];
        } catch (err) {
          found = [];
        }
        if (found.length) {
          markers = found;
          foundIn = sources[i].name;
          keepMarkers(found, wanted);
          break;
        }
      }
    }

    const player = readPlayerResponse();
    const playerId = dataVideoId(player);
    const playerMatches = Boolean(player && playerId && playerId === wanted);
    const details = playerMatches && player.videoDetails ? player.videoDetails : null;
    let duration = details ? Number(details.lengthSeconds) || 0 : 0;
    if (!duration && markers.length) duration = markers[markers.length - 1].center;

    const live = liveAspect(wanted);
    const aspectKnown = Boolean(live) || playerMatches;
    const pageReady = sources.some(function (source) {
      return source.videoId === wanted && source.name !== "player-response";
    });

    return {
      videoId: wanted,
      title: details && details.title ? details.title : "",
      duration: duration,
      aspect: live || (playerMatches ? aspectFrom(player) : 16 / 9),
      aspectKnown: aspectKnown,
      markers: markers,
      pageReady: pageReady,
      foundIn: foundIn,
      sources: sources,
    };
  }

  function publish(payload) {
    window.postMessage(
      {
        source: PAGE_SOURCE,
        type: "player-data",
        payload: {
          videoId: payload.videoId,
          title: payload.title,
          duration: payload.duration,
          aspect: payload.aspect,
          markers: payload.markers,
        },
      },
      "*"
    );
  }

  let lastLogKey = "";

  function logRead(payload, outcome) {
    const key = payload.videoId + ":" + outcome + ":" + payload.markers.length + ":" + payload.foundIn;
    if (key === lastLogKey) return;
    lastLogKey = key;
    const intensities = payload.markers.map(function (marker) {
      return marker.intensity;
    });
    console.info("[Gist of YT] page read", {
      outcome: outcome,
      videoId: payload.videoId,
      foundIn: payload.foundIn || null,
      markerCount: payload.markers.length,
      duration: payload.duration,
      pageReady: payload.pageReady,
      intensity: intensities.length
        ? {
            min: Math.min.apply(null, intensities),
            max: Math.max.apply(null, intensities),
          }
        : null,
      sources: payload.sources.map(summarize),
      observedResponses: observed.slice(-6),
      note: payload.markers.length
        ? "Heatmap samples came from " + payload.foundIn + ". Peak filtering happens next, in the content script."
        : "No heatmap list was in the page data, the player response, the inline watch script, or YouTube's own next/player responses. The peak threshold was not applied.",
    });
  }

  function schedule() {
    if (!isWatchPage()) {
      if (timer) clearInterval(timer);
      timer = null;
      pollingFor = null;
      return;
    }
    const wanted = videoIdFromUrl();
    if (!wanted) return;
    if (timer && pollingFor === wanted) return;
    if (timer) clearInterval(timer);
    pollingFor = wanted;
    if (pendingHeatmapId === wanted) {
      heatmapData = pendingHeatmap;
      heatmapVideoId = pendingHeatmapId;
      keepMarkers(markersFrom(pendingHeatmap), wanted);
      pendingHeatmap = null;
      pendingHeatmapId = null;
    }
    if (heatmapVideoId && heatmapVideoId !== wanted) {
      heatmapData = null;
      heatmapVideoId = null;
    }
    if (savedMarkersFor && savedMarkersFor !== wanted) {
      savedMarkers = null;
      savedMarkersFor = null;
    }
    if (heatmapRequestFor && heatmapRequestFor !== wanted) heatmapRequestFor = null;
    if (watchHtmlFor && watchHtmlFor !== wanted) watchHtmlFor = null;
    if (latestPageData) {
      const latestId = dataVideoId(latestPageData);
      if (latestId && latestId !== wanted) latestPageData = null;
    }

    let tries = 0;
    let postedEmpty = false;
    let publishedKey = "";
    if (savedMarkersFor !== wanted) loadReplayData(wanted);
    try {
      const readyNow = payloadFor(wanted);
      if (readyNow.markers.length) publish(readyNow);
    } catch (err) {
      console.info("[Gist of YT] read failed", err);
    }
    timer = setInterval(function () {
      tries += 1;
      try {
        const id = videoIdFromUrl();
        if (id !== wanted) {
          clearInterval(timer);
          timer = null;
          pollingFor = null;
          schedule();
          return;
        }
        const payload = payloadFor(id);
        if (payload.markers.length) {
          const aspectKey = payload.aspectKnown ? String(Math.round(payload.aspect * 1000)) : "pending";
          const key = id + ":" + payload.markers.length + ":" + aspectKey;
          if (key !== publishedKey) {
            publishedKey = key;
            logRead(payload, "markers");
            publish(payload);
          }
          if (payload.aspectKnown || tries >= 24) {
            clearInterval(timer);
            timer = null;
            pollingFor = null;
          }
          return;
        }
        if (tries === 4 || tries === 12 || tries === 24) requestHeatmap(id);
        if (!payload.markers.length && !postedEmpty && tries >= 48) {
          logRead(payload, "no-markers");
          publish(payload);
          postedEmpty = true;
        }
      } catch (err) {
        console.info("[Gist of YT] read failed", err);
      }
      if (tries >= 80) {
        clearInterval(timer);
        timer = null;
        pollingFor = null;
      }
    }, 250);
  }

  function pauseMain() {
    const player = document.getElementById("movie_player");
    if (player && typeof player.pauseVideo === "function") {
      try {
        player.pauseVideo();
      } catch (err) {
        console.info("[Gist of YT] could not pause the main player", err);
      }
    }
  }

  function seekMain(seconds) {
    const player = document.getElementById("movie_player");
    const time = Number(seconds);
    if (!player || !Number.isFinite(time) || typeof player.seekTo !== "function") return;
    try {
      if (typeof player.pauseVideo === "function") player.pauseVideo();
      player.seekTo(Math.max(0, time), true);
      if (typeof player.pauseVideo === "function") {
        player.pauseVideo();
        setTimeout(function () {
          player.pauseVideo();
        }, 80);
      }
    } catch (err) {
      console.info("[Gist of YT] could not move the main player", err);
    }
  }

  let heatmapRequestFor = null;
  let watchHtmlFor = null;

  function ytcfgGet(name) {
    try {
      if (window.ytcfg && typeof window.ytcfg.get === "function") return window.ytcfg.get(name);
    } catch (err) {
      return null;
    }
    return null;
  }

  function readAssignment(text, token) {
    const needles = [token + " =", token + "="];
    for (let i = 0; i < needles.length; i += 1) {
      const at = text.indexOf(needles[i]);
      if (at < 0) continue;
      const parsed = extractJsonObject(text, at);
      if (parsed) return parsed;
    }
    const at = text.indexOf(token);
    if (at < 0) return null;
    return extractJsonObject(text, at);
  }

  function loadReplayData(videoId) {
    requestWatchHtml(videoId);
    requestHeatmap(videoId);
  }

  function requestWatchHtml(videoId) {
    if (!videoId || watchHtmlFor === videoId || savedMarkersFor === videoId) return;
    watchHtmlFor = videoId;
    console.info("[Gist of YT] reading watch page for navigation", { videoId: videoId });
    fetch("https://www.youtube.com/watch?v=" + encodeURIComponent(videoId), {
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "text/html" },
    })
      .then(function (response) {
        return response.text();
      })
      .then(function (text) {
        if (videoIdFromUrl() !== videoId) return;
        if (!text || text.indexOf("ytInitialData") === -1) {
          console.info("[Gist of YT] watch page had no player data", { videoId: videoId, length: text ? text.length : 0 });
          watchHtmlFor = null;
          return;
        }
        const data = readAssignment(text, "ytInitialData");
        const player = readAssignment(text, "ytInitialPlayerResponse");
        if (data) remember(data, "watch-html");
        if (player) remember(player, "watch-html-player");
        const markerCount = savedMarkersFor === videoId && savedMarkers ? savedMarkers.length : 0;
        console.info("[Gist of YT] read watch page", { videoId: videoId, markerCount: markerCount });
        if (!markerCount) watchHtmlFor = null;
        schedule();
      })
      .catch(function (err) {
        if (watchHtmlFor === videoId) watchHtmlFor = null;
        console.info("[Gist of YT] could not read the watch page", err);
      });
  }

  function requestHeatmap(videoId) {
    if (!videoId || heatmapRequestFor === videoId || savedMarkersFor === videoId) return;
    const key = ytcfgGet("INNERTUBE_API_KEY");
    const context = ytcfgGet("INNERTUBE_CONTEXT");
    if (!key || !context) return;
    heatmapRequestFor = videoId;
    const client = context.client || {};
    console.info("[Gist of YT] asking YouTube for this video's replay data", { videoId: videoId });
    fetch(
      "https://www.youtube.com/youtubei/v1/next?prettyPrint=false&key=" + encodeURIComponent(key),
      {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-youtube-client-name": "1",
          "x-youtube-client-version": client.clientVersion || ytcfgGet("INNERTUBE_CLIENT_VERSION") || "",
        },
        body: JSON.stringify({
          context: context,
          videoId: videoId,
          contentCheckOk: true,
          racyCheckOk: true,
        }),
      }
    )
      .then(function (response) {
        return response.json();
      })
      .then(function (data) {
        const markers = data ? markersFrom(data) : [];
        if (data) remember(data, "navigation-next");
        console.info("[Gist of YT] navigation response", { videoId: videoId, markerCount: markers.length });
        if (videoIdFromUrl() !== videoId) return;
        schedule();
      })
      .catch(function (err) {
        if (heatmapRequestFor === videoId) heatmapRequestFor = null;
        console.info("[Gist of YT] could not read navigation data", err);
      });
  }

  function onPageEvent(event) {
    const detail = event && event.detail;
    if (detail) {
      remember(detail);
      remember(detail.pageData);
      remember(detail.response);
      remember(detail.playerResponse);
      if (detail.pageData) {
        remember(detail.pageData.response);
        remember(detail.pageData.playerResponse);
      }
    }
    schedule();
  }

  installResponseWatch();

  window.addEventListener("message", function (event) {
    if (event.source !== window || !event.data || event.data.source !== CONTENT_SOURCE) return;
    if (event.data.type === "browser-request") reportBrowser();
    if (event.data.type === "request") schedule();
    if (event.data.type === "pause-main") pauseMain();
    if (event.data.type === "seek-main") seekMain(event.data.seconds);
  });

  document.addEventListener("yt-navigate-start", onPageEvent);
  document.addEventListener("yt-navigate-finish", onPageEvent);
  document.addEventListener("yt-page-data-updated", onPageEvent);
  const originalPushState = history.pushState;
  const originalReplaceState = history.replaceState;
  history.pushState = function () {
    const result = originalPushState.apply(this, arguments);
    setTimeout(schedule, 0);
    return result;
  };
  history.replaceState = function () {
    const result = originalReplaceState.apply(this, arguments);
    setTimeout(schedule, 0);
    return result;
  };
  window.addEventListener("popstate", function () {
    setTimeout(schedule, 0);
  });
  if (window.ytInitialData) remember(window.ytInitialData);
  schedule();
})();
