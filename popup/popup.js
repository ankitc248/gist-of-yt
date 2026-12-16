function bindSwitch(id, key, defaultOn) {
  const toggle = document.querySelector("#" + id);
  let touched = false;
  chrome.storage.local.get({ [key]: defaultOn }, function (data) {
    if (touched) return;
    const enabled = Boolean(data && data[key]);
    toggle.setAttribute("aria-checked", enabled ? "true" : "false");
  });
  toggle.addEventListener("click", function () {
    touched = true;
    const enabled = toggle.getAttribute("aria-checked") !== "true";
    toggle.setAttribute("aria-checked", enabled ? "true" : "false");
    const update = {};
    update[key] = enabled;
    chrome.storage.local.set(update);
  });
}

bindSwitch("autoplay", "autoplay", false);
bindSwitch("start-unmuted", "startUnmuted", false);
bindSwitch("timestamps", "showTimestamps", false);
bindSwitch("follow-main", "followMain", false);
