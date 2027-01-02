/* Goldi browser demo call: mic -> mu-law 8kHz -> WebSocket (Twilio Media Streams
   protocol) -> playback. Usage: GoldiDemoCall.start(wsUrl, token, onState)
   Every terminal state goes through one cleanup: the microphone track is stopped, the
   socket closed and the AudioContext closed, so a server-side end, a timeout, an error
   or a visitor's stop all release the mic. stop() exists before the socket opens. */
(function () {
  function mulawEncode(sample) {
    var BIAS = 0x84, CLIP = 32635;
    var sign = sample < 0 ? 0x80 : 0;
    sample = Math.min(CLIP, Math.abs(sample)) + BIAS;
    var exp = 7;
    for (var mask = 0x4000; !(sample & mask) && exp > 0; mask >>= 1) exp--;
    var mant = (sample >> (exp + 3)) & 0x0F;
    return (~(sign | (exp << 4) | mant)) & 0xFF;
  }
  function mulawDecode(u) {
    u = ~u & 0xFF;
    var sign = u & 0x80, exp = (u >> 4) & 7, mant = u & 0x0F;
    var sample = ((mant << 3) + 0x84) << exp;
    return (sign ? 0x84 - sample : sample - 0x84) / 32768;
  }
  var mic = null, ctx = null, ws = null, done = false;

  function cleanup(state) {
    if (done) return;
    done = true;
    try {
      if (ws && ws.readyState === 1) ws.send(JSON.stringify({ event: "stop", streamSid: "MZbrowser" }));
    } catch (e) {}
    try { if (ws) ws.close(); } catch (e) {}
    try {
      if (mic) mic.getTracks().forEach(function (t) { t.stop(); });  // release the microphone
    } catch (e) {}
    try { if (ctx && ctx.state !== "closed") ctx.close(); } catch (e) {}
    mic = null; ws = null; ctx = null;
    if (typeof cleanup.notify === "function") cleanup.notify(state || "ended");
  }

  window.GoldiDemoCall = {
    /* Safe to call at any moment, including before the socket opens or twice in a row. */
    stop: function () { cleanup("ended"); },
    start: function (wsUrl, token, onState) {
      onState = onState || function () {};
      cleanup.notify = onState;
      done = false;
      mic = null; ctx = null; ws = null;
      navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      .then(function (stream) {
        mic = stream;
        ctx = new (window.AudioContext || window.webkitAudioContext)();
        var playAt = 0;
        ws = new WebSocket(wsUrl + "?token=" + encodeURIComponent(token));
        ws.onopen = function () {
          ws.send(JSON.stringify({ event: "connected", protocol: "Call", version: "1.0.0" }));
          ws.send(JSON.stringify({ event: "start", sequenceNumber: "1",
            start: { streamSid: "MZbrowser", callSid: "CAbrowser",
                     mediaFormat: { encoding: "audio/x-mulaw", sampleRate: 8000, channels: 1 } },
            streamSid: "MZbrowser" }));
          onState("live");
          var src = ctx.createMediaStreamSource(stream);
          var proc = ctx.createScriptProcessor(4096, 1, 1);
          // the mic feeds the encoder, not the speakers: route through a silent gain node
          var mute = ctx.createGain();
          mute.gain.value = 0;
          src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
          proc.onaudioprocess = function (e) {
            if (!ws || ws.readyState !== 1) return;
            var input = e.inputBuffer.getChannelData(0);
            var ratio = ctx.sampleRate / 8000, out = [];
            for (var i = 0; i < input.length; i += ratio) {
              var s = Math.max(-1, Math.min(1, input[Math.floor(i)]));
              out.push(mulawEncode(s * 32767));
            }
            var bin = ""; out.forEach(function (b) { bin += String.fromCharCode(b); });
            ws.send(JSON.stringify({ event: "media", streamSid: "MZbrowser",
              media: { payload: btoa(bin) } }));
          };
        };
        ws.onmessage = function (ev) {
          var m = JSON.parse(ev.data);
          if (m.event !== "media" || !ctx) return;
          var bin = atob(m.media.payload), buf = ctx.createBuffer(1, bin.length, 8000);
          var ch = buf.getChannelData(0);
          for (var i = 0; i < bin.length; i++) ch[i] = mulawDecode(bin.charCodeAt(i));
          var node = ctx.createBufferSource(); node.buffer = buf; node.connect(ctx.destination);
          playAt = Math.max(playAt, ctx.currentTime + 0.05);
          node.start(playAt); playAt += buf.duration;
        };
        // the server ended the call (the 180 s cut closes the socket): release the mic too
        ws.onclose = function () { cleanup("ended"); };
        ws.onerror = function () { cleanup("error"); };
      }).catch(function () { cleanup("mic-denied"); });
    }
  };
})();
