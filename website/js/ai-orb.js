/* =====================================================================
   ai-orb.js
   A real, shader-based 3D "AI entity" orb — not a spinning icon. Uses
   a custom vertex shader (3D simplex noise, the standard technique for
   this) to organically deform the surface like it's breathing/alive,
   and a fragment shader with fresnel-style rim glow so the edges light
   up, matching the genuine current pattern used by real AI voice/agent
   interfaces (an "idle / excited" reactive glowing orb), not a
   decorative default.

   Public API: initAIOrb(canvas) returns { setColor(hex), excite(), nudge() }
   - setColor: recolors the orb (used when a role is picked)
   - excite(): a brief burst of faster, larger deformation + brighter
     glow — the "coming alive" moment when a role is selected or the
     agent is created
   - nudge(): a much smaller pulse, used for lighter interactions (like
     typing a name) so it feels responsive without being distracting
===================================================================== */

function initAIOrb(canvas) {
  const noop = { setColor() {}, excite() {}, nudge() {} };
  if (!canvas || typeof THREE === 'undefined') return noop;

  try {
    return buildOrb(canvas);
  } catch (err) {
    // A real device/browser without usable WebGL throws here — fail
    // safe rather than letting this halt the rest of the wizard's
    // script (role selection, name field, create button all live in
    // the same inline script block right after this call).
    console.warn('[ai-orb] Could not initialize the 3D preview, continuing without it:', err.message);
    canvas.style.display = 'none';
    return noop;
  }
}

function buildOrb(canvas) {
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const stage = canvas.parentElement;
  let width = stage.clientWidth, height = stage.clientHeight || 260;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 100);
  camera.position.z = 4.2;

  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(width, height);

  // --- Uniforms driven live from JS: color, time, and an "energy"
  //     level that ramps up during excite() and settles back to a calm
  //     idle baseline. ---
  const uniforms = {
    uTime: { value: 0 },
    uEnergy: { value: 0.25 },
    uColor: { value: new THREE.Color(0x35e8c0) },
  };

  // Ashima Arts' 3D simplex noise (webgl-noise) — the standard, widely
  // used public-domain noise function for exactly this kind of organic
  // surface deformation; not something proprietary.
  const noiseGLSL = `
    vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
    vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
    vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
    vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
    float snoise(vec3 v){
      const vec2 C=vec2(1.0/6.0,1.0/3.0); const vec4 D=vec4(0.0,0.5,1.0,2.0);
      vec3 i=floor(v+dot(v,C.yyy)); vec3 x0=v-i+dot(i,C.xxx);
      vec3 g=step(x0.yzx,x0.xyz); vec3 l=1.0-g; vec3 i1=min(g.xyz,l.zxy); vec3 i2=max(g.xyz,l.zxy);
      vec3 x1=x0-i1+C.xxx; vec3 x2=x0-i2+C.yyy; vec3 x3=x0-D.yyy;
      i=mod289(i);
      vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
      float n_=0.142857142857; vec3 ns=n_*D.wyz-D.xzx;
      vec4 j=p-49.0*floor(p*ns.z*ns.z);
      vec4 x_=floor(j*ns.z); vec4 y_=floor(j-7.0*x_);
      vec4 x=x_*ns.x+ns.yyyy; vec4 y=y_*ns.x+ns.yyyy; vec4 h=1.0-abs(x)-abs(y);
      vec4 b0=vec4(x.xy,y.xy); vec4 b1=vec4(x.zw,y.zw);
      vec4 s0=floor(b0)*2.0+1.0; vec4 s1=floor(b1)*2.0+1.0; vec4 sh=-step(h,vec4(0.0));
      vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy; vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
      vec3 p0=vec3(a0.xy,h.x); vec3 p1=vec3(a0.zw,h.y); vec3 p2=vec3(a1.xy,h.z); vec3 p3=vec3(a1.zw,h.w);
      vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
      p0*=norm.x; p1*=norm.y; p2*=norm.z; p3*=norm.w;
      vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0); m=m*m;
      return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
    }
  `;

  const vertexShader = `
    uniform float uTime;
    uniform float uEnergy;
    varying float vNoise;
    varying vec3 vNormal;
    ${noiseGLSL}
    void main() {
      float n = snoise(position * 1.6 + uTime * 0.35);
      float displacement = n * (0.09 + uEnergy * 0.22);
      vec3 displaced = position + normal * displacement;
      vNoise = n;
      vNormal = normal;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
    }
  `;

  const fragmentShader = `
    uniform vec3 uColor;
    uniform float uEnergy;
    varying float vNoise;
    varying vec3 vNormal;
    void main() {
      // Fresnel-style rim glow — brighter toward the silhouette edge,
      // the single most recognizable trait of this style of AI orb.
      float fresnel = pow(1.0 - abs(dot(normalize(vNormal), vec3(0.0, 0.0, 1.0))), 2.2);
      vec3 core = uColor * (0.55 + vNoise * 0.3);
      vec3 glow = uColor + vec3(0.4, 0.4, 0.4);
      vec3 finalColor = mix(core, glow, fresnel * (0.6 + uEnergy * 0.5));
      float alpha = 0.55 + fresnel * 0.45;
      gl_FragColor = vec4(finalColor, alpha);
    }
  `;

  const geometry = new THREE.IcosahedronGeometry(1.15, 5);
  const material = new THREE.ShaderMaterial({
    uniforms, vertexShader, fragmentShader,
    transparent: true,
  });
  const orbMesh = new THREE.Mesh(geometry, material);
  scene.add(orbMesh);

  // A thin structured wireframe shell around the orb — the "digital,
  // intentional" counterpoint to the organic noise surface, a common
  // pairing in this genre of design (organic core + geometric shell).
  const wireGeo = new THREE.IcosahedronGeometry(1.5, 1);
  const wireMat = new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.06 });
  const wireMesh = new THREE.Mesh(wireGeo, wireMat);
  scene.add(wireMesh);

  // A soft particle halo drifting around the orb for extra depth.
  const PARTICLE_COUNT = 90;
  const particlePositions = new Float32Array(PARTICLE_COUNT * 3);
  for (let i = 0; i < PARTICLE_COUNT; i++) {
    const r = 1.9 + Math.random() * 0.9;
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);
    particlePositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    particlePositions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta);
    particlePositions[i * 3 + 2] = r * Math.cos(phi);
  }
  const particleGeo = new THREE.BufferGeometry();
  particleGeo.setAttribute('position', new THREE.BufferAttribute(particlePositions, 3));
  const particleMat = new THREE.PointsMaterial({ color: 0x8b7cff, size: 0.035, transparent: true, opacity: 0.5 });
  const particles = new THREE.Points(particleGeo, particleMat);
  scene.add(particles);

  const ambient = new THREE.AmbientLight(0xffffff, 0.6);
  scene.add(ambient);

  // Neutral baseline temperament — overridden per role via setPersonality().
  const personality = {
    spin: 0.15,          // how fast it turns on its axis
    wobble: 0.15,        // how much it tilts and sways
    restlessness: 0.05,  // how actively the particle halo drifts
    idleEnergy: 0.25,    // resting surface deformation
  };

  let energyTarget = personality.idleEnergy;
  let targetColor = uniforms.uColor.value.clone();
  let scaleTarget = 1.0;
  let clock = new THREE.Clock();

  function animate() {
    requestAnimationFrame(animate);
    const t = clock.getElapsedTime();
    uniforms.uTime.value = t;
    uniforms.uEnergy.value += (energyTarget - uniforms.uEnergy.value) * 0.04;

    if (!prefersReducedMotion) {
      orbMesh.rotation.y = t * personality.spin;
      orbMesh.rotation.x = Math.sin(t * 0.1) * personality.wobble;
      wireMesh.rotation.y = -t * (personality.spin * 0.53);
      particles.rotation.y = t * personality.restlessness;
    }

    // Smoothly ease toward the target color rather than snapping —
    // a hard color swap reads as mechanical; a real creature/entity
    // doesn't change color instantly.
    uniforms.uColor.value.lerp(targetColor, 0.06);
    particleMat.color.lerp(targetColor, 0.06);

    // Ease the scale pulse back toward resting size after an excite().
    const currentScale = orbMesh.scale.x;
    const nextScale = currentScale + (scaleTarget - currentScale) * 0.12;
    orbMesh.scale.setScalar(nextScale);

    renderer.render(scene, camera);
  }
  animate();

  window.addEventListener('resize', () => {
    width = stage.clientWidth; height = stage.clientHeight || 260;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height);
  });

  return {
    setColor(hex) {
      targetColor = new THREE.Color(hex);
    },
    /* Each role gets a genuinely different visual temperament — not the
       same orb recoloured. A Complaint Taker moves slowly and softly
       (its actual job is de-escalation); a Lead Generator is quick and
       restless (its job is chasing interest); an Appointment Setter is
       steady and precise (its job is pinning down exact details). The
       motion is the personality. */
    setPersonality(profile) {
      if (!profile) return;
      if (typeof profile.spin === 'number') personality.spin = profile.spin;
      if (typeof profile.wobble === 'number') personality.wobble = profile.wobble;
      if (typeof profile.restlessness === 'number') personality.restlessness = profile.restlessness;
      if (typeof profile.idleEnergy === 'number') {
        personality.idleEnergy = profile.idleEnergy;
        energyTarget = profile.idleEnergy;
      }
    },
    excite() {
      energyTarget = 1.0;
      scaleTarget = 1.18;
      setTimeout(() => { energyTarget = personality.idleEnergy; scaleTarget = 1.0; }, 900);
    },
    nudge() {
      energyTarget = Math.min(1.0, personality.idleEnergy + 0.3);
      scaleTarget = 1.06;
      setTimeout(() => { energyTarget = personality.idleEnergy; scaleTarget = 1.0; }, 350);
    },
  };
}
