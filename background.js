const cache = new Map();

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

function normalizeMarker(marker) {
  if (!marker || typeof marker !== "object") return null;
  const source = marker.heatMarkerRenderer || marker;
  const startMs = Number(source.startMillis != null ? source.startMillis : source.timeRangeStartMillis);
  const durationMs = Number(source.durationMillis != null ? source.durationMillis : source.markerDurationMillis);
  const intensity = Number(
    source.intensityScoreNormalized != null
      ? source.intensityScoreNormalized
      : source.heatMarkerIntensityScoreNormalized
  );
  if (!Number.isFinite(startMs) || !Number.isFinite(intensity)) return null;
  const duration = Number.isFinite(durationMs) && durationMs > 0 ? durationMs / 1000 : 0;
  const start = startMs / 1000;
  return { start: start, end: start + duration, center: start + duration / 2, intensity: intensity };
}

function markersFromList(list) {
  if (!list || !Array.isArray(list.markers) || !list.markers.length) return [];
  const sample = list.markers[0] && (list.markers[0].heatMarkerRenderer || list.markers[0]);
  const heatmap =
    (typeof list.markerType === "string" && list.markerType.toUpperCase().indexOf("HEATMAP") !== -1) ||
    Boolean(sample && (sample.intensityScoreNormalized != null || sample.heatMarkerIntensityScoreNormalized != null));
  if (!heatmap) return [];
  const markers = [];
  for (let i = 0; i < list.markers.length; i += 1) {
    const marker = normalizeMarker(list.markers[i]);
    if (marker) markers.push(marker);
  }
  return markers;
}

function markersFor(data) {
  const queue = [data];
  const seen = new Set();
  let head = 0;
  let steps = 0;
  while (head < queue.length && steps < 8000) {
    const node = queue[head];
    head += 1;
    if (!node || typeof node !== "object" || seen.has(node)) continue;
    seen.add(node);
    steps += 1;
    const entity = node.macroMarkersListEntity;
    const direct = markersFromList(entity && entity.markersList);
    if (direct.length) return direct;
    const legacy = markersFromList(node.heatmap);
    if (legacy.length) return legacy;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length && i < 30; i += 1) queue.push(node[i]);
      continue;
    }
    const keys = Object.keys(node);
    for (let i = 0; i < keys.length && i < 40; i += 1) {
      const value = node[keys[i]];
      if (value && typeof value === "object") queue.push(value);
    }
  }
  return [];
}

function aspectFrom(player) {
  const formats = []
    .concat((player && player.streamingData && player.streamingData.formats) || [])
    .concat((player && player.streamingData && player.streamingData.adaptiveFormats) || []);
  let best = null;
  for (let i = 0; i < formats.length; i += 1) {
    const width = Number(formats[i].width);
    const height = Number(formats[i].height);
    if (width > 0 && height > 0 && (!best || width > best.width)) best = { width: width, height: height };
  }
  if (best) return best.width / best.height;
  return 16 / 9;
}

function fetchHeatmap(videoId) {
  const hit = cache.get(videoId);
  if (hit && Date.now() - hit.at < 120000) return Promise.resolve(hit.value);
  return fetch("https://www.youtube.com/watch?v=" + encodeURIComponent(videoId), {
    credentials: "include",
    cache: "no-store",
    headers: { accept: "text/html" },
  })
    .then(function (response) {
      return response.text();
    })
    .then(function (text) {
      const data = text ? readAssignment(text, "ytInitialData") : null;
      const player = text ? readAssignment(text, "ytInitialPlayerResponse") : null;
      const details = player && player.videoDetails ? player.videoDetails : null;
      const playerId = details && details.videoId;
      const markers = !playerId || playerId === videoId ? markersFor(data) : [];
      const value = {
        videoId: videoId,
        title: details && (!playerId || playerId === videoId) && details.title ? details.title : "",
        duration: details && (!playerId || playerId === videoId) ? Number(details.lengthSeconds) || 0 : 0,
        aspect: details && (!playerId || playerId === videoId) ? aspectFrom(player) : 16 / 9,
        markers: markers,
      };
      cache.set(videoId, { at: Date.now(), value: value });
      return value;
    });
}

chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (!message || message.type !== "heatmap" || !/^[\w-]{11}$/.test(message.videoId || "")) return;
  fetchHeatmap(message.videoId).then(sendResponse, function () {
    sendResponse({ videoId: message.videoId, title: "", duration: 0, aspect: 16 / 9, markers: [] });
  });
  return true;
});
