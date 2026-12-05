// Goldook cinematic layer: a night valley of gold dust that you fly through as you scroll.
// Original code: three.js points on a procedural terrain, mouse push, blooming gold flowers,
// a hover "lift" on the main button, a soft synthesized ambient drone, and film backgrounds.
(function () {
  var doc = document.documentElement, body = document.body;
  var loader = document.getElementById("loader");
  var reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  function ready() { loader && loader.classList.add("gone"); setTimeout(function () { body.classList.add("ready"); }, 250); }

  // header goes solid after the hero
  addEventListener("scroll", function () { body.classList.toggle("scrolled", scrollY > innerHeight * 0.5); }, { passive: true });

  // film backgrounds play only while on screen
  var vio = new IntersectionObserver(function (es) { es.forEach(function (e) { var v = e.target; if (e.isIntersecting) { v.preload = "auto"; v.play().catch(function () {}); } else v.pause(); }); }, { threshold: 0.05 });
  document.querySelectorAll("video.film").forEach(function (v) { vio.observe(v); });

  // a soft spotlight follows the pointer on cards
  document.querySelectorAll(".cine a.card").forEach(function (c) {
    c.addEventListener("pointermove", function (e) { var r = c.getBoundingClientRect(); c.style.setProperty("--mx", (e.clientX - r.left) + "px"); c.style.setProperty("--my", (e.clientY - r.top) + "px"); });
  });

  // phones tilt gently with scroll
  var phones = document.querySelectorAll(".phones-band .phone"), band = document.querySelector(".phones-band");
  function tiltPhones() {
    if (!band || reduce) return;
    var r = band.getBoundingClientRect(), p = Math.min(1, Math.max(0, 1 - r.top / innerHeight));
    phones.forEach(function (ph, i) {
      var s = i ? 1 : -1;
      ph.style.transform = "translateY(" + ((1 - p) * 140 * (i ? 1.3 : 1)) + "px) rotate(" + (s * (5 + (1 - p) * 8)) + "deg) rotateY(" + (s * -(1 - p) * 18) + "deg)";
    });
  }
  addEventListener("scroll", tiltPhones, { passive: true }); tiltPhones();

  // ---------- the valley ----------
  var canvas = document.getElementById("gl");
  var THREE = window.THREE;
  var gl = null;
  try { gl = THREE && new THREE.WebGLRenderer({ canvas: canvas, antialias: false, alpha: true, powerPreference: "high-performance" }); } catch (e) { gl = null; }
  if (!gl) { ready(); return; }

  var small = innerWidth < 760;
  var PR = Math.min(devicePixelRatio || 1, small ? 1.5 : 1.75);
  gl.setPixelRatio(PR);
  var scene = new THREE.Scene();
  var cam = new THREE.PerspectiveCamera(58, 1, 0.1, 400);
  var L = 170;

  function hgt(x, z) { return 0.0055 * x * x + 1.6 * Math.sin(z * 0.045 + x * 0.03) + 0.54 * Math.sin(x * 0.21 + z * 0.11) - 3.0; }

  var DUST = small ? 26000 : 60000, BLOOM = small ? 1400 : 2600, AIR = small ? 700 : 1500, N = DUST + BLOOM + AIR;
  var pos = new Float32Array(N * 3), kind = new Float32Array(N), rnd = new Float32Array(N * 3);
  var seed = 7; function R() { seed = seed * 16807 % 2147483647; return (seed - 1) / 2147483646; }
  for (var i = 0; i < N; i++) {
    var k = i < DUST ? 0 : i < DUST + BLOOM ? 1 : 2;
    var x = (R() - 0.5) * (k === 1 ? 70 : 104);
    if (k === 1 && Math.abs(x) < 2.5) x += x < 0 ? -3 : 3; // keep the flight line clear
    pos[i * 3] = x;
    pos[i * 3 + 1] = k === 0 ? R() * 0.25 : k === 1 ? 0.3 + R() * 0.7 : 1 + R() * 9;
    pos[i * 3 + 2] = -R() * L;
    kind[i] = k;
    rnd[i * 3] = R(); rnd[i * 3 + 1] = R(); rnd[i * 3 + 2] = R();
  }
  var geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aKind", new THREE.BufferAttribute(kind, 1));
  geo.setAttribute("aRnd", new THREE.BufferAttribute(rnd, 3));

  var U = {
    uTime: { value: 0 }, uCam: { value: 0 }, uL: { value: L }, uMouse: { value: new THREE.Vector2(9, 9) },
    uAspect: { value: 1 }, uDisperse: { value: 0 }, uH: { value: innerHeight * PR }
  };
  var mat = new THREE.ShaderMaterial({
    uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: [
      "uniform float uTime,uCam,uL,uAspect,uDisperse,uH;uniform vec2 uMouse;",
      "attribute float aKind;attribute vec3 aRnd;",
      "varying float vA,vK,vGlow;varying vec3 vC;",
      "float hgt(float x,float z){return 0.0055*x*x+1.6*sin(z*0.045+x*0.03)+0.54*sin(x*0.21+z*0.11)-3.0;}",
      "void main(){",
      " float top=uCam+8.0;",
      " float z=top-mod(top-position.z,uL);",
      " float x=position.x;",
      " if(aKind>1.5){x+=sin(uTime*0.15+aRnd.y*20.0)*1.5;}",
      " float y=hgt(x,z)+position.y;",
      " if(aKind>1.5){y+=sin(uTime*0.3+aRnd.x*30.0)*0.6;}",
      " float d=uDisperse*(0.35+0.65*aRnd.z);",
      " y+=d*(2.0+aRnd.x*9.0)+d*sin(uTime*0.9+aRnd.y*6.28)*0.7;",
      " x+=d*(aRnd.y-0.5)*7.0;",
      " vec4 mv=viewMatrix*vec4(x,y,z,1.0);",
      " float dist=max(-mv.z,0.1);",
      " vec4 p=projectionMatrix*mv;",
      " vec2 ndc=p.xy/p.w;",
      " vec2 dv=(ndc-uMouse)*vec2(uAspect,1.0);",
      " float md=length(dv);",
      " float push=exp(-md*md/0.04)*0.16;",
      " ndc+=normalize(dv+1e-5)/vec2(uAspect,1.0)*push;",
      " p.xy=ndc*p.w;",
      " gl_Position=p;",
      " float bloom=smoothstep(80.0,16.0,dist);",
      " float size=aKind>0.5&&aKind<1.5?(0.55+aRnd.z*0.8)*mix(0.12,1.0,bloom):aKind>1.5?0.08+aRnd.z*0.1:0.07+aRnd.z*0.13;",
      " size*=1.0+uDisperse*0.6;",
      " gl_PointSize=clamp(size*projectionMatrix[1][1]*uH*0.5/dist,1.0,90.0);",
      " vA=smoothstep(uL-8.0,uL*0.45,dist)*smoothstep(0.8,4.0,dist);",
      " vA*=0.55+0.45*sin(uTime*(0.8+aRnd.x*2.5)+aRnd.y*40.0);",
      " vGlow=exp(-md*md/0.012);",
      " vec3 c=mix(vec3(0.50,0.32,0.07),vec3(1.0,0.83,0.45),aRnd.x);",
      " if(aRnd.y>0.965)c=vec3(1.0,0.95,0.84);",
      " if(aRnd.y<0.04)c=vec3(0.95,0.56,0.40);",
      " if(aKind>0.5&&aKind<1.5)c=mix(vec3(0.95,0.62,0.16),vec3(1.0,0.86,0.42),aRnd.x);",
      " vC=c;vK=aKind;",
      "}"
    ].join("\n"),
    fragmentShader: [
      "varying float vA,vK,vGlow;varying vec3 vC;",
      "void main(){",
      " vec2 c=gl_PointCoord-0.5;float r=length(c);float a;vec3 col=vC;",
      " if(vK>0.5&&vK<1.5){",
      "  float ang=atan(c.y,c.x);float petal=0.30+0.11*cos(ang*6.0);",
      "  float shape=smoothstep(petal,petal-0.1,r);",
      "  float core=smoothstep(0.1,0.0,r);",
      "  a=shape*0.55+exp(-r*r*16.0)*0.5+core;col=mix(col,vec3(1.0,0.97,0.88),core);",
      " } else { a=exp(-r*r*30.0)+exp(-r*r*7.0)*0.22; }",
      " col*=1.0+vGlow*2.2;",
      " a*=vA*(1.0+vGlow*1.5);",
      " if(a<0.004)discard;",
      " gl_FragColor=vec4(col*a,a);",
      "}"
    ].join("\n")
  });
  var pts = new THREE.Points(geo, mat); pts.frustumCulled = false; scene.add(pts);

  function size() {
    var w = innerWidth, h = innerHeight;
    gl.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix();
    U.uAspect.value = w / h; U.uH.value = h * PR;
  }
  addEventListener("resize", size); size();

  var mouse = { x: 9, y: 9, tx: 9, ty: 9 }, tilt = { x: 0, y: 0 };
  addEventListener("pointermove", function (e) { mouse.tx = e.clientX / innerWidth * 2 - 1; mouse.ty = -(e.clientY / innerHeight * 2 - 1); }, { passive: true });
  doc.addEventListener("pointerleave", function () { mouse.tx = 9; mouse.ty = 9; });

  // hover lift on the main button: flowers float up as glowing particles, the drone muffles
  var lift = 0, liftT = 0;
  document.querySelectorAll(".hero .btn-gold").forEach(function (b) {
    b.addEventListener("pointerenter", function () { liftT = 1; muffle(true); });
    b.addEventListener("pointerleave", function () { liftT = 0; muffle(false); });
  });

  var travel = 0, drift = 0, last = performance.now(), prevT = 0, speed = 0, first = true, vig = document.querySelector(".vig");
  function frame(now) {
    var dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (!document.hidden) {
      U.uTime.value += dt;
      drift += dt * (reduce ? 0 : 1.4) * (1 - lift * 0.95);
      var target = drift + scrollY * 0.05;
      travel += (target - travel) * Math.min(1, dt * 3.2);
      var v = Math.abs(travel - prevT) / Math.max(dt, 0.001); prevT = travel;
      speed += (Math.min(1, v / 25) - speed) * 0.08;
      vig.style.setProperty("--speed", speed.toFixed(3));
      lift += (liftT - lift) * Math.min(1, dt * 2.2);
      U.uDisperse.value = lift * lift * (3 - 2 * lift);
      mouse.x += ((mouse.tx > 5 ? 9 : mouse.tx) - mouse.x) * (mouse.tx > 5 || Math.abs(mouse.x) > 5 ? 1 : 0.15);
      mouse.y += ((mouse.ty > 5 ? 9 : mouse.ty) - mouse.y) * (mouse.ty > 5 || Math.abs(mouse.y) > 5 ? 1 : 0.15);
      U.uMouse.value.set(mouse.x, mouse.y);
      var mx = mouse.tx > 5 ? 0 : mouse.tx, my = mouse.ty > 5 ? 0 : mouse.ty;
      tilt.x += (mx - tilt.x) * 0.04; tilt.y += (my - tilt.y) * 0.04;
      var cz = -travel;
      U.uCam.value = cz;
      cam.position.set(tilt.x * 1.2, hgt(0, cz) + 3.4 + tilt.y * 0.5, cz);
      cam.lookAt(tilt.x * 4, hgt(0, cz - 30) + 0.2 + tilt.y * 1.6, cz - 30);
      gl.render(scene, cam);
      if (first) { first = false; ready(); }
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  setTimeout(ready, 4000); // never leave the cover up

  // ---------- ambient sound (synthesized, starts off) ----------
  var btn = document.getElementById("sound"), ac = null, master, lp, bellTimer;
  function startAudio() {
    var C = window.AudioContext || window.webkitAudioContext; if (!C) return false;
    ac = new C(); master = ac.createGain(); master.gain.value = 0;
    lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 2400;
    master.connect(lp); lp.connect(ac.destination);
    [[110, 0], [164.8, 4], [220, -3], [329.6, 2]].forEach(function (f, i) {
      var o = ac.createOscillator(), g = ac.createGain(); o.type = i % 2 ? "triangle" : "sine";
      o.frequency.value = f[0]; o.detune.value = f[1]; g.gain.value = [0.16, 0.06, 0.07, 0.025][i];
      var lfo = ac.createOscillator(), lg = ac.createGain(); lfo.frequency.value = 0.05 + i * 0.03; lg.gain.value = g.gain.value * 0.6;
      lfo.connect(lg); lg.connect(g.gain); lfo.start(); o.connect(g); g.connect(master); o.start();
    });
    bellTimer = setInterval(function () {
      if (!ac || master.gain.value < 0.01) return;
      var notes = [659.3, 740, 880, 987.8, 1318.5], o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
      o.frequency.value = notes[Math.floor(Math.random() * notes.length)];
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.05, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 3.5);
      o.connect(g); g.connect(master); o.start(t); o.stop(t + 3.6);
    }, 2600);
    return true;
  }
  function muffle(on) { if (ac) lp.frequency.setTargetAtTime(on ? 380 : 2400, ac.currentTime, 0.4); }
  if (btn) btn.addEventListener("click", function () {
    if (!ac && !startAudio()) return;
    ac.resume();
    var on = btn.getAttribute("aria-pressed") !== "true";
    master.gain.setTargetAtTime(on ? 0.5 : 0, ac.currentTime, 0.8);
    btn.setAttribute("aria-pressed", String(on));
  });
})();
