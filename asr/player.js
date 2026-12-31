(function () {
  "use strict";

  var apiPromise = null;
  var player = null;
  var ready = false;
  var mounting = false;
  var pendingId = "";
  var tickTimer = 0;
  var timeHandler = null;
  var stateHandler = null;

  function loadApi() {
    if (window.YT && window.YT.Player) return Promise.resolve();
    if (apiPromise) return apiPromise;
    apiPromise = new Promise(function (resolve, reject) {
      var previous = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = function () {
        if (typeof previous === "function") previous();
        resolve();
      };
      var script = document.createElement("script");
      script.src = "https://www.youtube.com/iframe_api";
      script.async = true;
      script.onerror = function () {
        reject(new Error("YouTube IFrame API failed to load"));
      };
      document.head.appendChild(script);
    });
    return apiPromise;
  }

  function startTicker() {
    stopTicker();
    tickTimer = window.setInterval(function () {
      if (typeof timeHandler === "function") timeHandler(getTime(), isPlaying());
    }, 200);
  }

  function stopTicker() {
    if (tickTimer) {
      window.clearInterval(tickTimer);
      tickTimer = 0;
    }
  }

  function getTime() {
    if (!ready || !player || typeof player.getCurrentTime !== "function") return 0;
    try {
      return player.getCurrentTime() || 0;
    } catch (err) {
      return 0;
    }
  }

  function isPlaying() {
    if (!ready || !player || typeof player.getPlayerState !== "function") return false;
    try {
      return player.getPlayerState() === 1;
    } catch (err) {
      return false;
    }
  }

  function pause() {
    if (!ready || !player || typeof player.pauseVideo !== "function") return;
    try {
      player.pauseVideo();
    } catch (err) {
      /* Player may not be ready yet. */
    }
  }

  function seekTo(sec) {
    if (!ready || !player || typeof player.seekTo !== "function") return;
    try {
      player.seekTo(Math.max(0, sec || 0), true);
    } catch (err) {
      /* Ignore seek errors before the player is ready. */
    }
  }

  function cueTo(sec) {
    if (!ready || !player) return;
    try {
      player.cueVideoById({
        videoId: pendingId,
        startSeconds: Math.max(0, sec || 0)
      });
    } catch (err) {
      seekTo(sec);
      pause();
    }
  }

  function playFrom(sec) {
    if (!ready || !player) return;
    try {
      player.loadVideoById({
        videoId: pendingId,
        startSeconds: Math.max(0, sec || 0)
      });
    } catch (err) {
      seekTo(sec);
      try {
        player.playVideo();
      } catch (playErr) {
        /* Autoplay may be blocked until a user gesture. */
      }
    }
  }

  function seekBy(delta) {
    seekTo(getTime() + (delta || 0));
  }

  function fitPlayer() {
    if (!ready || !player || typeof player.setSize !== "function") return;
    var frame = document.getElementById("yt-frame");
    if (!frame) return;
    var width = Math.round(frame.clientWidth);
    var height = Math.round(frame.clientHeight);
    if (width > 0 && height > 0) {
      try {
        player.setSize(width, height);
      } catch (err) {
        /* Ignore resize errors while the panel is collapsing. */
      }
      var iframe = frame.querySelector("iframe");
      if (iframe) {
        iframe.setAttribute("width", String(width));
        iframe.setAttribute("height", String(height));
        iframe.style.width = width + "px";
        iframe.style.height = height + "px";
      }
    }
  }

  function mount(youtubeId, elementId) {
    pendingId = youtubeId || "";
    if (!pendingId) return Promise.resolve(false);
    return loadApi().then(function () {
      if (player && ready) {
        player.cueVideoById(pendingId);
        return true;
      }
      if (mounting) {
        return new Promise(function (resolve) {
          var wait = window.setInterval(function () {
            if (ready) {
              window.clearInterval(wait);
              resolve(true);
            }
          }, 50);
        });
      }
      mounting = true;
      return new Promise(function (resolve) {
        player = new window.YT.Player(elementId, {
          width: "100%",
          height: "100%",
          videoId: pendingId,
          playerVars: {
            playsinline: 1,
            rel: 0,
            modestbranding: 1,
            enablejsapi: 1,
            origin: window.location.origin
          },
          events: {
            onReady: function () {
              ready = true;
              mounting = false;
              var iframe = document.querySelector("#" + elementId + " iframe") || document.getElementById(elementId);
              if (iframe && iframe.tagName === "IFRAME") {
                iframe.setAttribute("playsinline", "1");
                iframe.setAttribute("allow", "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture");
                iframe.setAttribute("tabindex", "-1");
              }
              startTicker();
              fitPlayer();
              window.setTimeout(fitPlayer, 250);
              resolve(true);
            },
            onStateChange: function (event) {
              if (typeof stateHandler === "function") stateHandler(event.data);
              if (typeof timeHandler === "function") timeHandler(getTime(), event.data === 1);
            },
            onError: function (event) {
              if (typeof stateHandler === "function") stateHandler(-2, event.data);
            }
          }
        });
      });
    });
  }

  window.AsrYtPlayer = {
    loadApi: loadApi,
    mount: mount,
    cueTo: cueTo,
    playFrom: playFrom,
    seekBy: seekBy,
    pause: pause,
    getTime: getTime,
    isPlaying: isPlaying,
    onTime: function (handler) { timeHandler = handler; },
    onState: function (handler) { stateHandler = handler; },
    isReady: function () { return ready; },
    fit: fitPlayer
  };
})();
