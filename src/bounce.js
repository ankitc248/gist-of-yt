(function () {
  if (window === window.top) return;

  const match = location.hash.match(/^#gist-embed=(.+)$/);
  if (!match) return;

  let target = match[1];
  try {
    const decoded = decodeURIComponent(target);
    if (decoded.indexOf("https://www.youtube.com/embed/") === 0) target = decoded;
  } catch (err) {
    return;
  }

  if (!/^https:\/\/www\.youtube\.com\/embed\/[\w-]{11}([?#].*)?$/.test(target)) return;
  location.replace(target);
})();
