// 360° viewer: orbit/pinch/auto-rotate, soft shadows, live dimension labels,
// and export to GLB (Android/web) and USDZ (iPhone "View in your room").
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { buildModel, makeMaterials } from './models.js';
import { fmt } from './geometry.js';

export class Viewer {
  constructor(host) {
    this.host = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.85;
    host.appendChild(this.renderer.domElement);

    this.labels = new CSS2DRenderer();
    this.labels.domElement.className = 'labels-layer';
    host.appendChild(this.labels.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xf3f1ee);
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.4;

    this.camera = new THREE.PerspectiveCamera(40, 1, 0.05, 50);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.02; // don't go under the floor
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 1.2;
    this.controls.addEventListener('start', () => { this.controls.autoRotate = false; });

    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(2.5, 4, 3);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -3, right: 3, top: 3, bottom: -3, near: 0.5, far: 12 });
    sun.shadow.bias = -0.0005;
    sun.shadow.radius = 4;
    this.scene.add(sun, new THREE.HemisphereLight(0xffffff, 0xd8d0c4, 0.6));

    const floor = new THREE.Mesh(new THREE.CircleGeometry(6, 64), new THREE.ShadowMaterial({ opacity: 0.22 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);

    this.mats = makeMaterials();
    this.model = null;
    this.dimGroup = new THREE.Group();
    this.scene.add(this.dimGroup);
    this.showDims = true;

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    this.renderer.setAnimationLoop(() => {
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      this.labels.render(this.scene, this.camera);
    });
  }

  resize() {
    const w = this.host.clientWidth || 1, h = this.host.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.labels.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** (Re)build the model. Keeps the camera unless `frame` is true. */
  show({ type, dims, opts, covered, unit, tileM, labelFor }, frame = false) {
    if (this.model) {
      this.scene.remove(this.model);
      this.model.traverse((o) => o.geometry?.dispose());
    }
    const built = buildModel(type, dims, opts, this.mats, covered, tileM);
    this.model = built.group;
    this.scene.add(this.model);
    this.drawDims(built.annotations, dims, unit, labelFor);
    if (frame) this.frame();
  }

  /** Show any object (e.g. a customer's scan) with dimension lines. */
  /** focusDims: frame on the measured furniture (dimension lines), not the whole scan with its floor/room. */
  showObject(object, annotations, values, unit, labelFor, frame = true, focusDims = false) {
    if (this.model && this.model !== object) {
      this.scene.remove(this.model);
      this.model.traverse((o) => o.geometry?.dispose());
    }
    this.model = object;
    object.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    this.scene.add(object);
    this.drawDims(annotations, values, unit, labelFor);
    if (frame) this.frame(focusDims);
  }

  drawDims(annotations, dims, unit, labelFor) {
    for (const c of [...this.dimGroup.children]) {
      this.dimGroup.remove(c);
      c.traverse((o) => { if (o.isCSS2DObject) o.element.remove(); o.geometry?.dispose(); });
    }
    const lineMat = new THREE.LineBasicMaterial({ color: 0x1f6feb, depthTest: false, transparent: true });
    for (const a of annotations) {
      const g = new THREE.BufferGeometry().setFromPoints([a.a, a.b]);
      const line = new THREE.Line(g, lineMat);
      line.renderOrder = 10;
      const el = document.createElement('div');
      el.className = 'dim-label';
      el.textContent = `${labelFor(a.key)} ${fmt(dims[a.key], unit)}`;
      const lbl = new CSS2DObject(el);
      lbl.position.copy(a.a).add(a.b).multiplyScalar(0.5);
      line.add(lbl);
      this.dimGroup.add(line);
    }
    this.dimGroup.visible = this.showDims;
  }

  setDimsVisible(v) {
    this.showDims = v;
    this.dimGroup.visible = v;
    this.dimGroup.traverse((o) => { if (o.isCSS2DObject) o.element.style.display = v ? '' : 'none'; });
  }

  frame(focusDims = false) {
    // include the dimension lines so their labels are never cut off
    const dimBox = new THREE.Box3().setFromObject(this.dimGroup);
    const box = focusDims && !dimBox.isEmpty() ? dimBox : new THREE.Box3().setFromObject(this.model).union(dimBox);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const c = sphere.center, r = sphere.radius * 1.15; // margin for label text
    // fit inside whichever field of view is narrower (portrait phones: the horizontal one)
    const vf = THREE.MathUtils.degToRad(this.camera.fov) / 2;
    const hf = Math.atan(Math.tan(vf) * this.camera.aspect);
    const dist = r / Math.sin(Math.min(vf, hf));
    const dir = new THREE.Vector3(0.55, 0.42, 0.72).normalize();
    this.controls.target.copy(c);
    this.camera.position.copy(c).addScaledVector(dir, dist);
    this.controls.minDistance = r * 0.8;
    this.controls.maxDistance = dist * 3;
    this.controls.update();
  }

  setAutoRotate(v) { this.controls.autoRotate = v; }

  snapshot() { return this.renderer.domElement.toDataURL('image/png'); }

  async exportGLB() {
    const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
    const buf = await new GLTFExporter().parseAsync(this.model, { binary: true });
    return new Blob([buf], { type: 'model/gltf-binary' });
  }

  async exportUSDZ() {
    const { USDZExporter } = await import('three/examples/jsm/exporters/USDZExporter.js');
    const buf = await new USDZExporter().parseAsync(this.model);
    return new Blob([buf], { type: 'model/vnd.usdz+zip' });
  }
}
