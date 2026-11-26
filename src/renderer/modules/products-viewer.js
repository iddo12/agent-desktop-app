// 3D viewer for the My Products side panel (v1.166.0). An ES module loaded with import() only when a product that has a model is opened;
// three.js and its STL / GLB loaders and orbit controls are the copies in ../vendor/three (no CDN, no network).
// mount(host, { kind: "stl"|"glb", data: ArrayBuffer|Uint8Array }) -> { dispose() }. It throws when the file cannot be shown; the caller then keeps the picture.
// Drag = orbit, wheel = zoom, right-drag = pan. It draws only when something changes (controls, resize), never in a loop.
import * as THREE from "../../vendor/three/three.module.min.js";
import { STLLoader } from "../../vendor/three/STLLoader.js";
import { GLTFLoader } from "../../vendor/three/GLTFLoader.js";
import { OrbitControls } from "../../vendor/three/OrbitControls.js";

function toBuffer(d) {
  if (d instanceof ArrayBuffer) return d;
  if (d && d.buffer instanceof ArrayBuffer) return d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength);
  throw new Error("no data");
}
function parseGlb(buf) { return new Promise((ok, err) => new GLTFLoader().parse(buf, "", ok, err)); }

export async function mount(host, { kind, data }) {
  const buf = toBuffer(data);
  let object, zUp = false;
  if (kind === "stl") {
    const geo = new STLLoader().parse(buf);
    if (!geo.attributes.position || !geo.attributes.position.count) throw new Error("empty model");
    geo.computeVertexNormals();
    object = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xb8c0cc, metalness: 0.25, roughness: 0.55 }));
    zUp = true;   // CAD files are Z-up
  } else if (kind === "glb") {
    object = (await parseGlb(buf)).scene;
  } else throw new Error("unsupported");

  const box = new THREE.Box3().setFromObject(object);
  if (box.isEmpty()) throw new Error("empty model");
  const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(size.length() / 2, 1e-6);
  object.position.sub(center);   // centre on the origin

  const scene = new THREE.Scene();
  scene.add(object);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x667788, 1.1));
  const key = new THREE.DirectionalLight(0xffffff, 1.6); key.position.set(1, 1.5, 2); scene.add(key);
  const fill = new THREE.DirectionalLight(0xffffff, 0.5); fill.position.set(-2, -1, -1); scene.add(fill);

  const camera = new THREE.PerspectiveCamera(40, 1, radius / 100, radius * 100);
  if (zUp) camera.up.set(0, 0, 1);
  camera.position.set(radius * 1.9, -radius * 1.9, radius * 1.2);
  if (!zUp) camera.position.set(radius * 1.9, radius * 1.2, radius * 1.9);
  camera.lookAt(0, 0, 0);

  const canvas = document.createElement("canvas");
  canvas.className = "pd-3d-canvas";
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  host.appendChild(canvas);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = false;
  controls.minDistance = radius * 0.4; controls.maxDistance = radius * 12;
  let disposed = false, queued = false;
  const draw = () => { queued = false; if (!disposed) renderer.render(scene, camera); };
  const want = () => { if (!queued && !disposed) { queued = true; requestAnimationFrame(draw); } };
  controls.addEventListener("change", want);
  const resize = () => {
    const w = host.clientWidth || 300, h = host.clientHeight || 240;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); want();
  };
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : null;
  if (ro) ro.observe(host);
  resize();
  renderer.render(scene, camera);   // first frame at once (also proves WebGL works)

  return {
    dispose() {
      if (disposed) return; disposed = true;
      try { if (ro) ro.disconnect(); controls.dispose(); } catch (e) { /* ignore */ }
      scene.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { for (const k in m) if (m[k] && m[k].isTexture) m[k].dispose(); m.dispose(); });
      });
      try { renderer.dispose(); renderer.forceContextLoss(); } catch (e) { /* ignore */ }
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
    },
  };
}
