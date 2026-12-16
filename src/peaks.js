(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.GistPeaks = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const PADDING_SECONDS = 5;
  const MAX_STORIES = 8;

  function smooth(values, radius) {
    return values.map(function (_, index) {
      let sum = 0;
      let count = 0;
      for (let i = index - radius; i <= index + radius; i += 1) {
        if (i >= 0 && i < values.length) {
          sum += values[i];
          count += 1;
        }
      }
      return sum / count;
    });
  }

  function median(values) {
    const sorted = values.slice().sort(function (a, b) {
      return a - b;
    });
    const mid = Math.floor(sorted.length / 2);
    if (sorted.length % 2) return sorted[mid];
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }

  function prominence(scores, index) {
    let left = null;
    for (let i = index - 1; i >= 0; i -= 1) {
      if (scores[i] > scores[index]) break;
      left = left == null ? scores[i] : Math.min(left, scores[i]);
    }
    let right = null;
    for (let i = index + 1; i < scores.length; i += 1) {
      if (scores[i] > scores[index]) break;
      right = right == null ? scores[i] : Math.min(right, scores[i]);
    }
    // A peak on the first or last sample only has one side to descend.
    if (left == null && right == null) return 0;
    if (left == null) return scores[index] - right;
    if (right == null) return scores[index] - left;
    return scores[index] - Math.max(left, right);
  }

  function collectPeaks(scores, floor) {
    const peaks = [];
    let index = 0;
    while (index < scores.length) {
      const previous = index === 0 ? -Infinity : scores[index - 1];
      if (scores[index] < previous) {
        index += 1;
        continue;
      }
      let end = index;
      while (
        end + 1 < scores.length &&
        scores[end + 1] <= scores[index] + 0.012 &&
        scores[end + 1] >= scores[index] - 0.012
      ) {
        end += 1;
      }
      const next = end + 1 < scores.length ? scores[end + 1] : -Infinity;
      let best = index;
      for (let cursor = index + 1; cursor <= end; cursor += 1) {
        if (scores[cursor] > scores[best]) best = cursor;
      }
      if (scores[best] === scores[index] && scores[best] === scores[end]) {
        best = Math.floor((index + end) / 2);
      }
      if (scores[best] >= floor && scores[best] >= previous && scores[best] > next) {
        peaks.push(best);
      }
      index = end + 1;
    }
    return peaks;
  }

  function findStoryPoints(markers, duration) {
    if (!Array.isArray(markers) || markers.length < 3) return [];

    const ordered = markers
      .filter(function (marker) {
        return marker && Number.isFinite(marker.center) && Number.isFinite(marker.intensity);
      })
      .sort(function (a, b) {
        return a.center - b.center;
      });
    if (ordered.length < 3) return [];

    const scores = smooth(
      ordered.map(function (marker) {
        return marker.intensity;
      }),
      1
    );
    const max = scores.reduce(function (best, value) {
      return Math.max(best, value);
    }, 0);
    if (max <= 0) return [];

    const lastMarker = ordered[ordered.length - 1];
    const videoDuration = duration > 0 ? duration : Number.isFinite(lastMarker.end) ? lastMarker.end : lastMarker.center;
    const raw = ordered.map(function (marker) {
      return marker.intensity;
    });
    const floor = Math.max(0.32, max * 0.68);
    const minProminence = Math.max(0.1, max * 0.22);

    let indexes = collectPeaks(scores, floor).filter(function (index) {
      return prominence(scores, index) >= minProminence;
    });

    if (!indexes.length && max >= 0.4 && max - median(scores) >= 0.12) {
      let hottest = 0;
      for (let i = 1; i < scores.length; i += 1) {
        if (scores[i] > scores[hottest]) hottest = i;
      }
      indexes = [hottest];
    }

    const peaks = indexes.map(function (index) {
      const edges = peakEdges(raw, snapToCrest(raw, index));
      const start = markerStart(ordered, edges.from);
      const end = markerEnd(ordered, edges.to);
      return {
        center: ordered[index].center,
        intensity: scores[index],
        start: Math.max(0, Math.min(start, end)),
        end: Math.min(videoDuration, Math.max(start, end)),
      };
    });
    peaks.sort(function (a, b) {
      return b.intensity - a.intensity;
    });

    const kept = [];
    for (let i = 0; i < peaks.length; i += 1) {
      const peak = peaks[i];
      const inside = kept.some(function (other) {
        return peak.center >= other.start && peak.center < other.end;
      });
      if (inside) continue;
      if (peak.end - peak.start < 0.25) continue;
      kept.push(peak);
      if (kept.length >= MAX_STORIES) break;
    }
    kept.sort(function (a, b) {
      return a.center - b.center;
    });

    const windows = kept;

    const stories = [];
    for (let i = 0; i < windows.length; i += 1) {
      const window = windows[i];
      if (window.end - window.start < 0.25) continue;
      const previous = stories[stories.length - 1];
      if (previous && window.start < previous.end) {
        if (window.end <= previous.end) continue;
        const mid = (previous.end + window.start) / 2;
        previous.end = mid;
        const next = { start: mid, end: window.end, intensity: window.intensity };
        if (previous.end - previous.start < 0.25) {
          previous.start = next.start;
          previous.end = next.end;
          previous.intensity = next.intensity;
        } else if (next.end - next.start >= 0.25) {
          stories.push(next);
        }
      } else {
        stories.push({ start: window.start, end: window.end, intensity: window.intensity });
      }
    }

    return stories.filter(function (story) {
      return story.end - story.start >= 0.25;
    });
  }

  // The clip starts where the peak rises. The descent is kept through the steep
  // drop and stops halfway back to the valley, so a long low tail is left out.
  function snapToCrest(scores, index) {
    let best = index;
    let guard = 0;
    while (guard < scores.length) {
      const left = best > 0 ? scores[best - 1] : -Infinity;
      const right = best + 1 < scores.length ? scores[best + 1] : -Infinity;
      if (left > scores[best] && left >= right) best -= 1;
      else if (right > scores[best]) best += 1;
      else break;
      guard += 1;
    }
    return best;
  }

  function peakEdges(scores, index) {
    function walk(step, riseFraction) {
      let minScore = scores[index];
      let minAt = index;
      let cursor = index;
      for (let i = index + step; i >= 0 && i < scores.length; i += step) {
        if (scores[i] > scores[index]) break;
        if (scores[i] < minScore) {
          minScore = scores[i];
          minAt = i;
        }
        const rise = scores[i] - minScore;
        const drop = scores[index] - minScore;
        if (minAt !== index && rise > Math.max(0.03, drop * riseFraction) && scores[i] > scores[cursor]) break;
        cursor = i;
      }
      return {
        index: minAt,
        score: minScore,
        dropped: minScore < scores[index] - 0.0001,
      };
    }

    const left = walk(-1, 0.25);
    const right = walk(1, 0.35);
    const leftFloor = left.dropped ? left.score + 0.02 : scores[index];
    const drop = Math.max(0, scores[index] - (right.dropped ? right.score : scores[index]));
    const rightFloor = (right.dropped ? right.score : scores[index]) + drop * 0.5;
    let from = index;
    let to = index;
    while (from > left.index && scores[from - 1] > leftFloor) from -= 1;
    while (to < right.index && scores[to + 1] > rightFloor) to += 1;
    return { from: from, to: to };
  }

  function markerStart(ordered, index) {
    const marker = ordered[index];
    if (Number.isFinite(marker.start)) return marker.start;
    if (index > 0) return (ordered[index - 1].center + marker.center) / 2;
    const width = ordered.length > 1 ? ordered[1].center - marker.center : 0;
    return Math.max(0, marker.center - width / 2);
  }

  function markerEnd(ordered, index) {
    const marker = ordered[index];
    if (Number.isFinite(marker.end) && marker.end > marker.center) return marker.end;
    if (index + 1 < ordered.length) return (marker.center + ordered[index + 1].center) / 2;
    const width = index > 0 ? marker.center - ordered[index - 1].center : 0;
    return marker.center + width / 2;
  }

  function normalizeMarker(marker) {
    if (!marker || typeof marker !== "object") return null;
    const source = marker.heatMarkerRenderer || marker;
    const startMs = Number(source.startMillis != null ? source.startMillis : source.timeRangeStartMillis);
    const durationMs = Number(
      source.durationMillis != null ? source.durationMillis : source.markerDurationMillis
    );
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

  function normalizeMarkers(list) {
    if (!Array.isArray(list)) return [];
    const markers = [];
    for (let i = 0; i < list.length; i += 1) {
      const marker = normalizeMarker(list[i]);
      if (marker) markers.push(marker);
    }
    return markers;
  }

  function isHeatmapList(list) {
    if (!list || !Array.isArray(list.markers) || !list.markers.length) return false;
    if (typeof list.markerType === "string" && list.markerType.toUpperCase().indexOf("HEATMAP") !== -1) {
      return true;
    }
    const sample = list.markers[0] && (list.markers[0].heatMarkerRenderer || list.markers[0]);
    return Boolean(
      sample &&
        (sample.intensityScoreNormalized != null || sample.heatMarkerIntensityScoreNormalized != null)
    );
  }

  function markersFromMutations(mutations) {
    if (!Array.isArray(mutations)) return [];
    for (let i = 0; i < mutations.length; i += 1) {
      const list = mutations[i] && mutations[i].payload && mutations[i].payload.macroMarkersListEntity
        ? mutations[i].payload.macroMarkersListEntity.markersList
        : null;
      if (!isHeatmapList(list)) continue;
      const markers = normalizeMarkers(list.markers);
      if (markers.length) return markers;
    }
    return [];
  }

  function markersFromOverlay(data) {
    const map =
      data &&
      data.playerOverlays &&
      data.playerOverlays.playerOverlayRenderer &&
      data.playerOverlays.playerOverlayRenderer.decoratedPlayerBarRenderer &&
      data.playerOverlays.playerOverlayRenderer.decoratedPlayerBarRenderer.decoratedPlayerBarRenderer &&
      data.playerOverlays.playerOverlayRenderer.decoratedPlayerBarRenderer.decoratedPlayerBarRenderer.playerBar &&
      data.playerOverlays.playerOverlayRenderer.decoratedPlayerBarRenderer.decoratedPlayerBarRenderer.playerBar
        .multiMarkersPlayerBarRenderer &&
      data.playerOverlays.playerOverlayRenderer.decoratedPlayerBarRenderer.decoratedPlayerBarRenderer.playerBar
        .multiMarkersPlayerBarRenderer.markersMap;
    if (!Array.isArray(map)) return [];
    for (let i = 0; i < map.length; i += 1) {
      const heat = map[i] && map[i].value && map[i].value.heatmap && map[i].value.heatmap.heatmapRenderer;
      const markers = normalizeMarkers(heat && heat.heatMarkers);
      if (markers.length) return markers;
    }
    return [];
  }

  function markersIn(data) {
    if (!data || typeof data !== "object") return [];
    const mutations =
      data.frameworkUpdates &&
      data.frameworkUpdates.entityBatchUpdate &&
      data.frameworkUpdates.entityBatchUpdate.mutations;
    const fromMutations = markersFromMutations(mutations);
    if (fromMutations.length) return fromMutations;
    const fromOverlay = markersFromOverlay(data);
    if (fromOverlay.length) return fromOverlay;
    return normalizeMarkers(data.heatmap && data.heatmap.heatMarkers);
  }

  function extractMarkers(data) {
    const found = markersIn(data);
    if (found.length || !data || !data.response || data.response === data) return found;
    return markersIn(data.response);
  }

  function inspect(markers, duration) {
    const list = Array.isArray(markers) ? markers : [];
    const intensities = [];
    for (let i = 0; i < list.length; i += 1) {
      if (list[i] && Number.isFinite(list[i].intensity)) intensities.push(list[i].intensity);
    }
    const max = intensities.reduce(function (best, value) {
      return Math.max(best, value);
    }, 0);
    const mid = intensities.length ? median(intensities) : 0;
    const stories = findStoryPoints(list, duration);
    let outcome = "highlights";
    if (!intensities.length) outcome = "no-markers";
    else if (!stories.length) outcome = "below-threshold";
    return {
      stories: stories,
      outcome: outcome,
      markerCount: intensities.length,
      min: intensities.length ? Math.min.apply(null, intensities) : 0,
      max: max,
      median: mid,
      floor: intensities.length ? Math.max(0.32, max * 0.68) : null,
      minProminence: intensities.length ? Math.max(0.1, max * 0.22) : null,
      paddingSeconds: 0,
      maxStories: MAX_STORIES,
    };
  }

  function formatTime(seconds) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const paddedSecs = String(secs).padStart(2, "0");
    if (hours > 0) return hours + ":" + String(minutes).padStart(2, "0") + ":" + paddedSecs;
    return minutes + ":" + paddedSecs;
  }

  function findHeatmapDeep(data) {
    const queue = [data];
    const depths = [0];
    const seen = new Set();
    let head = 0;
    let steps = 0;
    while (head < queue.length && steps < 5000) {
      const node = queue[head];
      const depth = depths[head];
      head += 1;
      if (!node || typeof node !== "object" || depth > 7 || seen.has(node)) continue;
      seen.add(node);
      steps += 1;
      const list = node.macroMarkersListEntity && node.macroMarkersListEntity.markersList;
      if (isHeatmapList(list)) {
        const markers = normalizeMarkers(list.markers);
        if (markers.length) return markers;
      }
      const direct = markersIn(node);
      if (direct.length) return direct;
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length && i < 40; i += 1) {
          queue.push(node[i]);
          depths.push(depth + 1);
        }
        continue;
      }
      const keys = Object.keys(node);
      for (let i = 0; i < keys.length && i < 40; i += 1) {
        const value = node[keys[i]];
        if (value && typeof value === "object") {
          queue.push(value);
          depths.push(depth + 1);
        }
      }
    }
    return [];
  }

  return {
    findStoryPoints: findStoryPoints,
    extractMarkers: extractMarkers,
    findHeatmapDeep: findHeatmapDeep,
    inspect: inspect,
    formatTime: formatTime,
    PADDING_SECONDS: PADDING_SECONDS,
    MAX_STORIES: MAX_STORIES,
  };
});
