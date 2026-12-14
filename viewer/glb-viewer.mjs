/**
 * Sculta GLB Viewer — a dependency-injected, framework-agnostic 3D preview component.
 *
 * Design rules (they matter for the DSH plugin this will be embedded in):
 *   1. No imports. three.js and its loaders are handed in, so the same file works with a
 *      classic <script> page and with whatever copy of three a plugin bundle ships.
 *   2. No framework. Mount into any element; React/Vue only need a ref + lifecycle call.
 *   3. Everything is disposed by `dispose()`: rAF, ResizeObserver, controls, GPU resources.
 *   4. Loads are generation-guarded: a slow first file never overwrites a newer one.
 *
 * Usage:
 *   const viewer = createGlbViewer({
 *     container: el,
 *     THREE, GLTFLoader: THREE.GLTFLoader, OrbitControls: THREE.OrbitControls,
 *     url: '/out/flange.glb',            // or: buffer: arrayBuffer, name: 'flange.glb'
 *   });
 *   viewer.loadBuffer(arrayBuffer, 'assembly.glb');
 *   viewer.setWireframe(true); viewer.fit(); viewer.dispose();
 */
export function createGlbViewer(options = {}) {
  const {
    container,
    THREE,
    GLTFLoader,
    OrbitControls,
    url = null,
    buffer = null,
    name = '',
    background = 0x0b1017,
    grid = true,
    onLoad = null,
    onError = null,
  } = options;

  if (!container) throw new Error('createGlbViewer: container is required');
  if (!THREE) throw new Error('createGlbViewer: THREE is required');
  if (!GLTFLoader) throw new Error('createGlbViewer: GLTFLoader is required');

  // ---- renderer / scene ----
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(background);

  const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 10000);
  camera.position.set(3, 2, 4);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  if ('outputEncoding' in renderer && THREE.sRGBEncoding !== undefined) {
    renderer.outputEncoding = THREE.sRGBEncoding;
  }
  renderer.domElement.style.display = 'block';
  container.appendChild(renderer.domElement);

  const controls = OrbitControls ? new OrbitControls(camera, renderer.domElement) : null;
  if (controls) {
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.screenSpacePanning = true;
  }

  // ---- lighting: readable even for GLBs that carry no lights ----
  const hemi = new THREE.HemisphereLight(0xdfe9ff, 0x1a2230, 0.85);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  const KEY_BASE = new THREE.Vector3(4, 6, 5);
  key.position.copy(KEY_BASE);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0x9db8ff, 0.9);
  fill.position.set(-5, 2, -4);
  scene.add(fill);
  const FILL_BASE = fill.position.clone();

  const gridHelper = new THREE.GridHelper(10, 20, 0x3b4a5e, 0x222c39);
  gridHelper.material.transparent = true;
  gridHelper.material.opacity = 0.65;
  gridHelper.visible = Boolean(grid);
  scene.add(gridHelper);
  let gridBaseY = 0;
  let gridOffset = 0;
  const applyGridY = () => { gridHelper.position.y = gridBaseY + gridOffset; };

  // Metals only reflect the environment: without one, a metallic=0.9 part is
  // nearly black on a dark background. Build a tiny sky→ground gradient.
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 64;
    const ctx2d = canvas.getContext('2d');
    const gradient = ctx2d.createLinearGradient(0, 0, 0, 64);
    gradient.addColorStop(0, '#eef4ff');
    gradient.addColorStop(0.45, '#9fb4d8');
    gradient.addColorStop(0.55, '#46505f');
    gradient.addColorStop(1, '#1b1f26');
    ctx2d.fillStyle = gradient;
    ctx2d.fillRect(0, 0, 128, 64);
    const source = new THREE.CanvasTexture(canvas);
    source.mapping = THREE.EquirectangularReflectionMapping;
    if (THREE.sRGBEncoding !== undefined) source.encoding = THREE.sRGBEncoding;
    const pmrem = new THREE.PMREMGenerator(renderer);
    const target = pmrem.fromEquirectangular(source);
    scene.environment = target.texture;
    source.dispose();
    pmrem.dispose();
  } catch { /* keep flat lighting */ }

  const pivot = new THREE.Group();
  scene.add(pivot);

  // ---- state ----
  let model = null;
  let baseName = name || '';
  let generation = 0;
  let disposed = false;
  let size = new THREE.Vector3(1, 1, 1);
  let wireframe = false;
  const loader = new GLTFLoader();

  const fail = (error) => {
    const message = error && error.message ? error.message : String(error);
    if (typeof onError === 'function') onError(message);
    return message;
  };

  const disposeTree = (root) => {
    if (!root) return;
    root.traverse((node) => {
      if (node.geometry) node.geometry.dispose();
      const materials = Array.isArray(node.material) ? node.material : (node.material ? [node.material] : []);
      for (const material of materials) {
        if (!material) continue;
        for (const value of Object.values(material)) {
          if (value && value.isTexture) value.dispose();
        }
        material.dispose();
      }
    });
  };

  const applyWireframe = () => {
    if (!model) return;
    model.traverse((node) => {
      if (!node.isMesh) return;
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      for (const material of materials) if (material) material.wireframe = wireframe;
    });
  };

  const fit = () => {
    if (!model) return false;
    const box = new THREE.Box3().setFromObject(model);
    const center = box.getCenter(new THREE.Vector3());
    size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z) || 1;

    pivot.position.set(-center.x, -center.y, -center.z);

    camera.near = maxDim / 1000;
    camera.far = maxDim * 1000;
    const aspect = camera.aspect || 1;
    const distance = (maxDim * 1.9) / Math.min(1, aspect);
    camera.position.set(distance * 0.62, distance * 0.48, distance * 0.78);
    camera.updateProjectionMatrix();

    if (controls) {
      controls.target.set(0, 0, 0);
      controls.minDistance = maxDim * 0.05;
      controls.maxDistance = maxDim * 12;
      controls.update();
    } else {
      camera.lookAt(0, 0, 0);
    }

    gridHelper.scale.setScalar(Math.max(maxDim / 5, 0.001));
    gridBaseY = -size.y / 2;
    applyGridY();
    return true;
  };

  const resize = () => {
    if (disposed) return;
    const width = container.clientWidth || 1;
    const height = container.clientHeight || 1;
    renderer.setSize(width, height, true);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };

  const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
  if (observer) observer.observe(container);
  else window.addEventListener('resize', resize);
  resize();

  const tick = () => {
    if (disposed) return;
    frame = requestAnimationFrame(tick);
    if (controls) controls.update();
    renderer.render(scene, camera);
  };
  let frame = requestAnimationFrame(tick);

  const stats = () => {
    let triangles = 0;
    let meshes = 0;
    if (model) {
      model.traverse((node) => {
        if (!node.isMesh) return;
        meshes += 1;
        const geometry = node.geometry;
        if (!geometry) return;
        triangles += (geometry.index ? geometry.index.count : (geometry.attributes.position ? geometry.attributes.position.count : 0)) / 3;
      });
    }
    return {
      name: baseName,
      meshes,
      triangles: Math.round(triangles),
      size: size.toArray(),
      sizeMm: size.toArray().map((v) => v * 1000),
    };
  };

  const adopt = (gltf, label) => {
    if (disposed) {
      disposeTree(gltf.scene);
      return;
    }
    if (model) {
      pivot.remove(model);
      disposeTree(model);
    }
    model = gltf.scene;
    model.traverse((node) => {
      if (!node.isMesh) return;
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      for (const material of materials) {
        if (!material) continue;
        if (material.map && THREE.sRGBEncoding !== undefined) material.map.encoding = THREE.sRGBEncoding;
        if (material.color && material.color.isColor && material.color.convertSRGBToLinear) {
          material.color.convertSRGBToLinear();
        }
      }
    });
    pivot.add(model);
    baseName = label || baseName || 'model.glb';
    fit();
    applyWireframe();
    if (typeof onLoad === 'function') onLoad(stats());
  };

  const loadBuffer = (arrayBuffer, label = '') => {
    const token = ++generation;
    try {
      loader.parse(arrayBuffer, '', (gltf) => {
        if (token !== generation) { disposeTree(gltf.scene); return; }
        adopt(gltf, label);
      }, (error) => {
        if (token !== generation) return;
        fail(error);
      });
    } catch (error) {
      fail(error);
    }
    return token;
  };

  const loadUrl = async (target, label = '') => {
    const token = ++generation;
    try {
      const response = await fetch(target);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const arrayBuffer = await response.arrayBuffer();
      if (token !== generation) return token;
      return loadBuffer(arrayBuffer, label || String(target).split('/').pop());
    } catch (error) {
      if (token === generation) fail(error);
    }
    return token;
  };

  const api = {
    get scene() { return scene; },
    get camera() { return camera; },
    get renderer() { return renderer; },
    get controls() { return controls; },
    get model() { return model; },
    loadUrl,
    loadBuffer,
    fit,
    stats,
    setWireframe(value) { wireframe = Boolean(value); applyWireframe(); return wireframe; },
    setGrid(value) { gridHelper.visible = Boolean(value); return gridHelper.visible; },
    // Raise/lower the floor grid by a value in millimetres (scene units are metres).
    setGridOffset(mm = 0) {
      gridOffset = Number(mm) / 1000;
      applyGridY();
      return gridOffset * 1000;
    },
    setAutoRotate(value) {
      if (!controls) return false;
      controls.autoRotate = Boolean(value);
      controls.autoRotateSpeed = 1.6;
      return controls.autoRotate;
    },
    setBackground(color) { scene.background = new THREE.Color(color); },
    // Scene controls: light rig orientation/strength and a model-space rotation
    // that is independent from the orbit camera (used by the right-hand panel).
    setLightRotation(xDeg = 0, yDeg = 0, zDeg = 0) {
      const euler = new THREE.Euler(
        (xDeg * Math.PI) / 180,
        (yDeg * Math.PI) / 180,
        (zDeg * Math.PI) / 180,
        'XYZ',
      );
      key.position.copy(KEY_BASE).applyEuler(euler);
      fill.position.copy(FILL_BASE).applyEuler(euler);
    },
    setLightIntensity(percent = 100) {
      const scale = Math.max(0, Math.min(4, percent / 100));
      key.intensity = 2.2 * scale;
      fill.intensity = 0.9 * scale;
      hemi.intensity = 0.85 * scale;
    },
    setModelRotation(xDeg = 0, yDeg = 0, zDeg = 0) {
      pivot.rotation.set(
        (xDeg * Math.PI) / 180,
        (yDeg * Math.PI) / 180,
        (zDeg * Math.PI) / 180,
        'XYZ',
      );
    },
    screenshot(type = 'image/png') {
      renderer.render(scene, camera);
      return renderer.domElement.toDataURL(type);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(frame);
      if (observer) observer.disconnect();
      else window.removeEventListener('resize', resize);
      if (controls) controls.dispose();
      if (model) { pivot.remove(model); disposeTree(model); model = null; }
      disposeTree(scene);
      renderer.dispose();
      if (renderer.domElement.parentNode === container) container.removeChild(renderer.domElement);
    },
  };

  if (url) void loadUrl(url);
  else if (buffer) loadBuffer(buffer, name);

  return api;
}

export default createGlbViewer;
