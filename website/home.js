/* Home page: the subject-filter demo, the screenshot tour and the download picker. */
(function () {
  "use strict";
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var $$ = function (s, el) { return Array.prototype.slice.call((el || document).querySelectorAll(s)); };

  /* ---------- NATS subject matching ---------- */

  function patternError(pattern) {
    if (!pattern) return "Type a subject to subscribe to.";
    if (/\s/.test(pattern)) return "A subject can't contain spaces.";
    var t = pattern.split(".");
    if (t.indexOf("") !== -1) return "Remove the empty word: dots can't start, end or repeat.";
    if (t.indexOf(">") !== -1 && t.indexOf(">") !== t.length - 1) return "> can only be the last word.";
    return "";
  }

  /* For a match, returns how each word matched ("lit" or "wild"); otherwise null. */
  function match(pattern, subject) {
    var p = pattern.split("."), s = subject.split("."), how = [];
    for (var i = 0; i < p.length; i++) {
      if (p[i] === ">") {
        if (s.length <= i) return null;
        while (how.length < s.length) how.push("wild");
        return how;
      }
      if (i >= s.length) return null;
      if (p[i] === "*") how.push("wild");
      else if (p[i] === s[i]) how.push("lit");
      else return null;
    }
    return p.length === s.length ? how : null;
  }

  /* ---------- demo ---------- */

  var feed = $("#feed");
  if (feed) {
    var SAMPLES = [
      ["orders.created", { orderId: "ord_5121", amount: 249.9, city: "Pune" }],
      ["orders.eu.created", { orderId: "ord_5122", amount: 58.2, city: "Berlin" }],
      ["payments.captured", { orderId: "ord_5121", method: "upi" }],
      ["orders.us.paid", { orderId: "ord_5117", amount: 412.0, city: "Austin" }],
      ["inventory.low", { sku: "KB-204", left: 3 }],
      ["orders.shipped", { orderId: "ord_5109", carrier: "DHL" }],
      ["users.created", { userId: "u_884", plan: "team" }],
      ["orders.eu.cancelled", { orderId: "ord_5101", reason: "duplicate" }],
      ["payments.eu.refunded", { orderId: "ord_5096", amount: 19.5 }],
      ["orders.paid", { orderId: "ord_5120", amount: 77.45, city: "Osaka" }]
    ];
    var input = $("#subject"), status = $("#demo-status"), payload = $("#payload");
    var pauseBtn = $("#pause"), count = $("#count");
    var reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    var rows = [], next = 0, selected = null, paused = reduced, visible = true, ROWS = 8;

    function take() { var m = SAMPLES[next % SAMPLES.length]; next++; return { subject: m[0], data: m[1] }; }
    for (var i = 0; i < ROWS; i++) rows.unshift(take());

    function subjectNode(subject, how) {
      var span = document.createElement("span");
      span.className = "subj";
      subject.split(".").forEach(function (word, i) {
        if (i) span.appendChild(document.createTextNode("."));
        var w = document.createElement("span");
        if (how) w.className = how[i];
        w.textContent = word;
        span.appendChild(w);
      });
      return span;
    }

    function render() {
      var pattern = input.value.trim(), error = patternError(pattern), got = 0;
      var focused = feed.contains(document.activeElement) ? rows.indexOf(document.activeElement.row) : -1;
      feed.textContent = "";
      rows.forEach(function (row) {
        var how = error ? null : match(pattern, row.subject);
        if (how) got++;
        var li = document.createElement("li");
        if (!how && !error) li.className = "miss";
        var b = document.createElement("button");
        b.type = "button";
        b.row = row;
        b.setAttribute("aria-pressed", String(row === selected));
        b.appendChild(subjectNode(row.subject, how));
        var body = document.createElement("span");
        body.className = "body";
        body.textContent = JSON.stringify(row.data);
        b.appendChild(body);
        li.appendChild(b);
        feed.appendChild(li);
      });
      if (focused > -1) feed.children[focused].firstChild.focus();
      input.setAttribute("aria-invalid", String(!!error));
      status.classList.toggle("bad", !!error);
      status.textContent = error || explain(pattern);
      count.textContent = error ? "" : got + " of " + rows.length + " messages reach this subscription";
      $$(".presets button").forEach(function (b) { b.setAttribute("aria-pressed", String(b.textContent === pattern)); });
    }

    function explain(pattern) {
      var t = pattern.split(".");
      if (t[t.length - 1] === ">") return "> takes one or more words, however deep the subject goes.";
      if (t.indexOf("*") !== -1) return "* takes exactly one word, so longer and shorter subjects are left out.";
      return "No wildcard: only this exact subject arrives. Try * or > in place of a word.";
    }

    function show(row) {
      selected = row;
      payload.textContent = row.subject + "\n" + JSON.stringify(row.data, null, 2);
    }

    feed.addEventListener("click", function (e) {
      var b = e.target.closest("button");
      if (!b) return;
      show(b.row);
      setPaused(true);
      $$("button", feed).forEach(function (x) { x.setAttribute("aria-pressed", String(x === b)); });
    });
    input.addEventListener("input", render);
    $$(".presets button").forEach(function (b) {
      b.addEventListener("click", function () { input.value = b.textContent; render(); });
    });

    function setPaused(p) { paused = p; pauseBtn.textContent = p ? "Resume" : "Pause"; }
    pauseBtn.addEventListener("click", function () { setPaused(!paused); });

    if ("IntersectionObserver" in window) {
      new IntersectionObserver(function (es) { visible = es[0].isIntersecting; }).observe(feed);
    }
    setInterval(function () {
      // Holds still while you're reading it, so rows don't move under the pointer.
      if (paused || !visible || document.hidden || feed.matches(":hover") || feed.contains(document.activeElement)) return;
      rows.unshift(take());
      rows.pop();
      render();
    }, 1600);

    setPaused(paused);
    show(rows.filter(function (r) { return match(input.value, r.subject); })[0] || rows[0]);
    render();
  }

  /* ---------- tour ---------- */

  var tabs = $$('.tour-nav [role="tab"]');
  function select(tab, focus) {
    tabs.forEach(function (t) {
      var on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
    });
    if (focus) tab.focus();
  }
  tabs.forEach(function (tab, i) {
    tab.addEventListener("click", function () { select(tab); });
    tab.addEventListener("keydown", function (e) {
      var d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      select(tabs[(i + d + tabs.length) % tabs.length], true);
    });
  });

  var zoom = $("#zoom");
  if (zoom && zoom.showModal) {
    var big = $("img", zoom);
    $$("button.shot").forEach(function (b) {
      b.addEventListener("click", function () {
        var theme = document.documentElement.dataset.theme === "dark" ? ".on-dark" : ".on-light";
        var img = $(theme, b);
        big.src = img.getAttribute("src").replace("-1360.webp", "-2720.webp");
        big.alt = img.alt;
        zoom.showModal();
      });
    });
    zoom.addEventListener("click", function () { zoom.close(); });
  }

  /* ---------- copy ---------- */

  $$("[data-copy]").forEach(function (b) {
    b.addEventListener("click", function () {
      var done = function (label) {
        b.textContent = label;
        setTimeout(function () { b.textContent = "Copy"; }, 1600);
      };
      if (!navigator.clipboard) return done("Press Ctrl+C");
      navigator.clipboard.writeText(b.dataset.copy).then(function () { done("Copied"); }, function () { done("Not copied"); });
    });
  });

  /* ---------- download picker ---------- */

  var REPO = "himanshu-systems/nats-studio";
  var LATEST = "https://github.com/" + REPO + "/releases/latest";
  var BUILDS = {
    "win-exe": { re: /_x64-setup\.exe$/, label: "Download setup (.exe)" },
    "win-msi": { re: /_x64_en-US\.msi$/, label: "Download .msi" },
    "mac-arm": { re: /_aarch64\.dmg$/, label: "Download for Apple Silicon" },
    "mac-intel": { re: /_x64\.dmg$/, label: "Download for Intel Macs" },
    "linux-appimage": { re: /_amd64\.AppImage$/, label: "Download AppImage" },
    "linux-deb": { re: /_amd64\.deb$/, label: "Download .deb" },
    "linux-rpm": { re: /\.x86_64\.rpm$/, label: "Download .rpm" }
  };
  var assets = {}, version = "";

  var STEPS = {
    windows: ["Run the file you downloaded.", "The builds aren't code-signed yet. If SmartScreen appears, choose <strong>More info</strong>, then <strong>Run anyway</strong>."],
    mac: ["Open the .dmg and drag NATS Studio into Applications.", "The builds aren't notarised yet. Open the app once, then go to <strong>System Settings → Privacy &amp; Security</strong> and choose <strong>Open Anyway</strong>.", "If macOS says the app is damaged, run <code>xattr -cr \"/Applications/NATS Studio.app\"</code> in Terminal."],
    appimage: ["Make it executable: <code>chmod +x NATS.Studio_*.AppImage</code>", "Run it: <code>./NATS.Studio_*.AppImage</code>", "If it asks for FUSE, install <code>libfuse2</code> from your distribution."],
    deb: ["In the folder you downloaded to, run <code>sudo apt install ./NATS.Studio_*_amd64.deb</code>", "Open NATS Studio from your app menu."],
    rpm: ["In the folder you downloaded to, run <code>sudo dnf install ./NATS.Studio-*.x86_64.rpm</code>", "Open NATS Studio from your app menu."],
    any: ["Choose your build in the table below.", "The builds aren't code-signed yet, so Windows and macOS warn on first launch."]
  };

  function webglRenderer() {
    try {
      var gl = document.createElement("canvas").getContext("webgl");
      var info = gl && gl.getExtension("WEBGL_debug_renderer_info");
      return String(gl && gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || "");
    } catch (e) { return ""; }
  }

  function detect() {
    var ua = navigator.userAgent, uad = navigator.userAgentData;
    var hints = uad && uad.getHighEntropyValues
      ? uad.getHighEntropyValues(["architecture", "bitness"]).catch(function () { return {}; })
      : Promise.resolve({});
    return hints.then(function (h) {
      var arch = h.architecture || ""; // "arm" or "x86" on Chromium browsers
      var ipad = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
      if (/Android|iPhone|iPad|iPod/.test(ua) || ipad) return { os: "mobile" };
      if (/Windows/.test(ua)) return { os: "windows", arch: arch === "arm" ? "arm" : "x64" };
      if (/Macintosh|Mac OS X/.test(ua)) {
        if (arch) return { os: "mac", arch: arch === "arm" ? "arm" : "x64" };
        var gpu = webglRenderer();
        if (/Apple M\d/.test(gpu)) return { os: "mac", arch: "arm" };
        if (/Intel|AMD|Radeon/.test(gpu)) return { os: "mac", arch: "x64" };
        return { os: "mac", arch: "unknown" }; // Safari hides the chip
      }
      if (/CrOS/.test(ua)) return { os: "other" };
      if (/Linux|X11/.test(ua)) {
        if (arch === "arm" || /aarch64|armv\d|arm64/i.test(ua)) return { os: "linux", arch: "arm" };
        var pkg = /Ubuntu|Debian|Mint/i.test(ua) ? "deb" : /Fedora|Red Hat|SUSE|CentOS/i.test(ua) ? "rpm" : "appimage";
        return { os: "linux", arch: "x64", pkg: pkg };
      }
      return { os: "other" };
    });
  }

  function recommend(d) {
    if (d.os === "windows") return {
      title: "NATS Studio for Windows", short: "Download for Windows", ids: ["win-exe", "win-msi"], steps: STEPS.windows,
      why: d.arch === "arm"
        ? "You're on an ARM PC. There's no ARM build yet; Windows 11 runs the x64 build through emulation."
        : "For 64-bit Windows 10 and 11. The .msi suits managed installs."
    };
    if (d.os === "mac") {
      if (d.arch === "x64") return { title: "NATS Studio for Intel Macs", short: "Download for Intel Mac", ids: ["mac-intel", "mac-arm"], steps: STEPS.mac, why: "Your browser reports an Intel processor." };
      return {
        title: d.arch === "arm" ? "NATS Studio for Apple Silicon" : "NATS Studio for macOS",
        short: d.arch === "arm" ? "Download for Apple Silicon" : "Download for Mac",
        ids: ["mac-arm", "mac-intel"], steps: STEPS.mac,
        why: d.arch === "arm"
          ? "Your browser reports an Apple chip."
          : "Your browser doesn't say which chip you have. Check  → About This Mac: “Apple M…” means Apple Silicon."
      };
    }
    if (d.os === "linux" && d.arch === "arm") return {
      title: "No Linux ARM build yet", short: "See all downloads", ids: [], steps: STEPS.any,
      why: "The Linux packages are x64 only. On ARM you can build from source; the docs list what's needed."
    };
    if (d.os === "linux") {
      var order = { appimage: ["linux-appimage", "linux-deb", "linux-rpm"], deb: ["linux-deb", "linux-appimage"], rpm: ["linux-rpm", "linux-appimage"] };
      return {
        title: "NATS Studio for Linux", short: "Download for Linux", ids: order[d.pkg], steps: STEPS[d.pkg],
        why: "For x64 distributions as new as Ubuntu 22.04. AppImage runs without installing."
      };
    }
    if (d.os === "mobile") return {
      title: "NATS Studio runs on computers", short: "See desktop downloads", ids: [], steps: STEPS.any,
      why: "There's no phone or tablet app. Open nats.studio on your Windows, macOS or Linux computer."
    };
    return { title: "Choose your download", short: "See all downloads", ids: [], steps: STEPS.any, why: "We couldn't tell which system you're on." };
  }

  function href(id) { return assets[id] ? assets[id].url : LATEST; }
  function mb(bytes) { return (bytes / 1048576).toFixed(1) + " MB"; }

  var picked = null;
  function paint() {
    $$("tr[data-build]").forEach(function (tr) {
      var id = tr.dataset.build, a = assets[id];
      $("a", tr).href = href(id);
      $(".size", tr).textContent = a ? mb(a.size) : "";
    });
    if (version) $$("[data-version]").forEach(function (el) { el.textContent = "Version " + version; });
    if (!picked) return;

    var rec = picked, first = rec.ids[0];
    $("#pick-title").textContent = rec.title;
    $("#pick-why").textContent = rec.why;
    $("#first-run").innerHTML = rec.steps.map(function (s) { return "<li>" + s + "</li>"; }).join("");
    var box = $("#pick-btns");
    box.textContent = "";
    (rec.ids.length ? rec.ids : [""]).forEach(function (id, i) {
      var a = document.createElement("a");
      a.className = "btn" + (i === 0 ? " btn-primary" : "");
      a.href = id ? href(id) : "#builds";
      a.textContent = id ? BUILDS[id].label : "See all builds";
      box.appendChild(a);
    });
    $$("tr[data-build]").forEach(function (tr) { tr.classList.toggle("yours", tr.dataset.build === first); });
    $$("[data-download]").forEach(function (a) {
      a.href = first ? href(first) : "#download";
      var label = $("[data-label]", a);
      if (label) label.textContent = rec.short;
    });
    var note = $("#hero-note");
    if (note) {
      var file = assets[first];
      note.textContent = first
        ? (version ? "Version " + version + (file ? ", " + mb(file.size) : "") + ". " : "") + "Free and open source."
        : rec.why;
    }
  }

  function loadRelease() {
    var cached = null;
    try { cached = JSON.parse(sessionStorage.getItem("release")); } catch (e) { /* ignore */ }
    if (cached) return Promise.resolve(cached);
    // Falls back to the releases page if GitHub is unreachable or rate-limited.
    return fetch("https://api.github.com/repos/" + REPO + "/releases/latest", { headers: { Accept: "application/vnd.github+json" } })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (r) {
        var slim = { tag: r.tag_name, assets: r.assets.map(function (a) { return { name: a.name, url: a.browser_download_url, size: a.size }; }) };
        try { sessionStorage.setItem("release", JSON.stringify(slim)); } catch (e) { /* ignore */ }
        return slim;
      });
  }

  detect().then(function (d) { picked = recommend(d); paint(); });
  loadRelease().then(function (r) {
    version = String(r.tag || "").replace(/^v/, "");
    Object.keys(BUILDS).forEach(function (id) {
      var found = r.assets.filter(function (a) { return BUILDS[id].re.test(a.name); })[0];
      if (found) assets[id] = found;
    });
    paint();
  }).catch(function () { /* links already point at the releases page */ });
})();
