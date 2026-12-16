# Gist of YT

Gist of YT is a Chrome extension for YouTube watch pages. It reads the most-replayed heatmap YouTube already loaded for the video, finds the peaks, and plays each one as a short clip above the recommendations.

The clip follows that peak: it starts where replay interest rises and stops partway down the drop, so a long low tail is left out. It uses the same aspect ratio as the video and stays within the width of the recommendations column.

## Install

1. Download or clone this repository.
2. Open `chrome://extensions`.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and choose this folder (the one that contains `manifest.json`).
5. Open a YouTube video and refresh the page.

After you pull updates, click the reload button on the extension card, then refresh the YouTube tab.

Brave is not supported. The sidebar shows “Extension not supported” there.

## Settings

Open the extension’s toolbar button.

- **Autoplay** is off by default. Turn it on to play the first highlight when the gist opens.
- **Start unmuted** plays the highlight with sound. The main video pauses while that sound is on.
- **Timestamps** shows the highlight time at the bottom right of the clip.
- **Follow highlights** moves the main video to the start of each highlight and leaves it paused.

Click the middle of a clip to play or pause. Click the left or right edge to move between highlights.

## What it does not do

It does not use a separate YouTube API. Replay data comes from the watch page YouTube already sent. Videos without a most-replayed heatmap show “No replay highlights yet.”
