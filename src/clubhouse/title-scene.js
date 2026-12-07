// title-scene.js — the live backdrop behind the title screen (title.js): the
// course's sky, enclosing hills, clouds and water, as from a hole with the
// hole's land taken away, and a fairway running over the water to the logo so
// the logo's green reads as an island. Its own engine on its own canvas,
// disposed when the title screen closes; the clubhouse loads behind it.
//
// Reuses the golf game's builders (src/game/config.js, utils.js, clouds.js,
// scene.js), loaded before this file on index.html.
(function (global) {
  const screen = global.Title?.screen;
  if (!screen || !screen.isConnected) return;

  // The logo's green ellipse in balls-golf.png: centre height and width as
  // fractions of the image.
  const LOGO_GREEN = { y: 0.835, w: 0.98, aspect: 1600 / 1000 };
  const ISLAND_R = 8.4; // m: the island the logo's green stands for

  const canvas = document.createElement("canvas");
  canvas.className = "title-canvas";
  screen.prepend(canvas);
  const engine = new BABYLON.Engine(canvas, true, {
    preserveDrawingBuffer: false,
    stencil: false,
  });
  const scene = new BABYLON.Scene(engine);

  const env = BABYLON.CubeTexture.CreateFromPrefilteredData(
    CONFIG.ENVIRONMENT.ENV_TEXTURE_PATH,
    scene,
  );
  const sky = scene.createDefaultSkybox(
    env,
    true,
    // The game's stops at the near hills; from the far side of the lake both
    // rings are well past that.
    3000,
    CONFIG.ENVIRONMENT.SKYBOX_PBRBRIGHT,
  );
  if (sky) sky.rotation.y = Math.PI; // as SceneSetup.createEnvironment
  scene.environmentTexture = env;
  const ambient = new BABYLON.HemisphericLight(
    "ambient",
    new BABYLON.Vector3(0, 1, 0),
    scene,
  );
  ambient.intensity = CONFIG.LIGHTING.AMBIENT_INTENSITY;
  ambient.groundColor = new BABYLON.Color3(0.25, 0.45, 0.1);
  const sun = new BABYLON.DirectionalLight(
    "sun",
    new BABYLON.Vector3(-0.5, -1, -0.5),
    scene,
  );
  sun.intensity = CONFIG.LIGHTING.SUN_INTENSITY;

  SceneSetup.createRollingHillsRing(scene, 183);
  SceneSetup.createTallerHillsRing(scene, 183);
  SceneSetup.createWaterRing(scene, 183);
  const water = scene.waterRing;
  const clouds = new CloudSystem(scene);
  const still = { x: 0, y: 0, z: 0 };
  const breeze = { getWindVector: () => new BABYLON.Vector3(-1.5, 0, 0.8) };

  // From the far shore (the near hills ring starts 303 m out) looking right across
  // it toward the hills at VIEW_DEG, where several humps line up, so they sit
  // low and distant; low over the water, about 5° down onto the island.
  const VIEW_DEG = 180;
  // Close to the island, so framing it to the logo's width needs a wide view:
  // that keeps the hills small. 2.6 m up over 30 m is the 5°.
  const CAM_BACK = 30;
  const CAM_UP = 2.6;
  const a = (VIEW_DEG * Math.PI) / 180;
  const dir = new BABYLON.Vector3(Math.cos(a), 0, Math.sin(a));
  const wl = water.position.y;
  const island = dir.scale(-210).addInPlaceFromFloats(0, wl, 0);
  const camera = new BABYLON.UniversalCamera(
    "titleCam",
    island.add(dir.scale(-CAM_BACK)).addInPlaceFromFloats(0, CAM_UP, 0),
    scene,
  );
  camera.minZ = 0.5;
  camera.maxZ = 10000;
  camera.setTarget(island);
  const islandDist = BABYLON.Vector3.Distance(camera.position, island);

  // A fairway (with a rough collar) from behind the camera to the island; UVs
  // in world metres, like the hole meshes, with the course's surface looks.
  const surface = (name, texPath, normalPath, color) => {
    const tex = (p) => {
      const t = new BABYLON.Texture(Shared.v(p), scene);
      t.uScale = t.vScale = 1 / 2.5;
      return t;
    };
    const m = new BABYLON.StandardMaterial(name, scene);
    m.diffuseColor = color;
    m.specularColor = new BABYLON.Color3(0.02, 0.02, 0.02);
    m.diffuseTexture = tex(texPath);
    m.bumpTexture = tex(normalPath);
    return m;
  };
  const strip = (name, material, extra, lift) => {
    const pos = [];
    const uv = [];
    const idx = [];
    const N = 40;
    // Built along local -x from behind the camera to the island (x = 0),
    // then turned to face dir.
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const x = (CAM_BACK + 8) * (1 - t);
      const hw = 2.4 + (3.6 - 2.4) * t + 0.25 * Math.sin(t * 9) + extra;
      for (const z of [-hw, hw]) {
        pos.push(x, lift, z);
        uv.push(x, z);
      }
      if (i < N)
        idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    }
    const mesh = new BABYLON.Mesh(name, scene);
    const vd = new BABYLON.VertexData();
    vd.positions = pos;
    vd.indices = idx;
    vd.uvs = uv;
    vd.normals = [];
    BABYLON.VertexData.ComputeNormals(pos, idx, vd.normals);
    vd.applyToMesh(mesh);
    mesh.material = material;
    mesh.position.copyFrom(island);
    mesh.rotation.y = Math.PI - a;
  };
  const T = CONFIG.TERRAIN;
  const P = CONFIG.PINS;
  strip(
    "titleRough",
    surface(
      "titleRoughMat",
      T.TEXTURE_PATH,
      T.NORMAL_MAP_PATH,
      new BABYLON.Color3(0.42, 0.62, 0.28),
    ),
    1.2,
    0.2,
  );
  strip(
    "titleFairway",
    surface(
      "titleFairwayMat",
      P.GREEN_TEXTURE_PATH,
      P.GREEN_NORMAL_MAP_PATH,
      new BABYLON.Color3(0.62, 0.8, 0.42),
    ),
    0,
    0.25,
  );

  // Frame the island under the logo's green, as wide as it: the field of view
  // sets the island's size, and an off-centre projection moves it from the
  // middle of the screen to wherever the layout put the logo.
  const logo = screen.querySelector(".title-logo");
  function frame() {
    const vw = engine.getRenderWidth();
    const vh = engine.getRenderHeight();
    const box = logo.getBoundingClientRect();
    if (!vw || !vh || !box.width) return;
    const sx = vw / canvas.clientWidth;
    const lw = Math.min(box.width, box.height * LOGO_GREEN.aspect) * sx;
    const lh = lw / LOGO_GREEN.aspect;
    const px = (box.left + box.width / 2) * sx;
    const py = box.top * sx + ((box.height * sx - lh) / 2 + lh * LOGO_GREEN.y);
    const greenW = lw * LOGO_GREEN.w;
    const fov = 2 * Math.atan((ISLAND_R * vh) / (islandDist * greenW));
    const m = BABYLON.Matrix.PerspectiveFovLH(
      fov,
      vw / vh,
      camera.minZ,
      camera.maxZ,
      engine.isNDCHalfZRange,
    );
    // Shear x/y by the island's offset in clip space (scaled by w = depth).
    const a = m.asArray().slice();
    a[8] += (px / vw) * 2 - 1;
    a[9] += 1 - (py / vh) * 2;
    camera.freezeProjectionMatrix(BABYLON.Matrix.FromArray(a));
  }
  const resize = () => {
    engine.resize();
    frame();
  };
  global.addEventListener("resize", resize);
  if (!logo.complete) logo.addEventListener("load", frame);
  frame();

  let t = 0;
  engine.runRenderLoop(() => {
    const dt = engine.getDeltaTime() / 1000;
    t += dt;
    // As GolfGame.updateWater.
    const flow = t * 0.3;
    water.diffuseTex.uOffset = Math.cos(flow) * 0.15;
    water.diffuseTex.vOffset = Math.sin(flow) * 0.15;
    water.normalTex.uOffset = Math.cos(flow) * 0.075;
    water.normalTex.vOffset = Math.sin(flow) * 0.075;
    clouds.update(still, breeze);
    scene.render();
  });
  scene.executeWhenReady(() => canvas.classList.add("ready"));

  global.Title.choice.then(() =>
    setTimeout(() => {
      global.removeEventListener("resize", resize);
      engine.dispose();
    }, 400),
  );
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this));
