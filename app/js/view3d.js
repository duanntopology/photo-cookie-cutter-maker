// 3D preview of the cutter (three.js). Z is up, the bed is the XY plane.

import * as THREE from 'three';
import { OrbitControls } from '../vendor/three/OrbitControls.js';

export class View3D {
  constructor(host) {
    this.host = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    host.appendChild(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(32, 1, 1, 4000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(-70, -190, 170);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.addEventListener('change', () => this.requestRender());
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8c95a3, 1.15));
    const key = new THREE.DirectionalLight(0xffffff, 1.5);
    key.position.set(-120, -160, 260);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0xffffff, 0.5);
    fill.position.set(180, 120, 80);
    this.scene.add(fill);
    // from underneath, at a slant: shows the file name recessed into the back when the cutter is turned over
    const under = new THREE.DirectionalLight(0xffffff, 1.3);
    under.position.set(-140, 160, -200);
    this.scene.add(under);
    this.material = new THREE.MeshStandardMaterial({ color: 0xd9345b, roughness: 0.55, metalness: 0.0, flatShading: true, vertexColors: true });
    this.mesh = null;
    this.bed = null;
    this.fitted = false;
    this._raf = 0;
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    const tick = () => { if (this.controls.update()) this.requestRender(); requestAnimationFrame(tick); };
    tick();
  }

  setColors({ part, bed, grid }) {
    this.material.color.set(part);
    this.bedColors = { bed, grid };
    if (this.bed) { this.scene.remove(this.bed); this.bed = null; this.makeBed(this.bedSize || 200); }
    this.requestRender();
  }

  makeBed(size) {
    this.bedSize = size;
    const g = new THREE.Group();
    const c = this.bedColors || { bed: 0xe7eaee, grid: 0xc4cad3 };
    const grid = new THREE.GridHelper(size, Math.round(size / 10), c.grid, c.grid);
    grid.rotation.x = Math.PI / 2;
    grid.position.z = -0.02;
    grid.material.transparent = true;
    grid.material.opacity = 0.7;
    g.add(grid);
    this.bed = g;
    this.scene.add(g);
  }

  // shadeZ: faces lying flat at this height (the floor of the recessed file name) are drawn darker,
  // so the name can be read when the cutter is turned over.
  setMesh(positions, indices, shadeZ = null) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    const flat = geo.toNonIndexed();
    flat.computeVertexNormals();
    geo.dispose();
    {
      const pos = flat.attributes.position.array, col = new Float32Array(pos.length).fill(1);
      if (shadeZ != null) {
        for (let t = 0; t < pos.length; t += 9) {
          if (Math.abs(pos[t + 2] - shadeZ) < 1e-3 && Math.abs(pos[t + 5] - shadeZ) < 1e-3 && Math.abs(pos[t + 8] - shadeZ) < 1e-3) col.fill(0.38, t, t + 9);
        }
      }
      flat.setAttribute('color', new THREE.BufferAttribute(col, 3));
    }
    if (this.mesh) { this.mesh.geometry.dispose(); this.mesh.geometry = flat; }
    else { this.mesh = new THREE.Mesh(flat, this.material); this.scene.add(this.mesh); }
    flat.computeBoundingSphere();
    const r = flat.boundingSphere.radius;
    const bedSize = Math.max(120, Math.ceil((r * 2.6) / 20) * 20);
    if (!this.bed || bedSize !== this.bedSize) { if (this.bed) this.scene.remove(this.bed); this.makeBed(bedSize); }
    if (!this.fitted) { this.fit(r); this.fitted = true; }
    this.requestRender();
  }

  fit(r) {
    const d = (r / Math.sin((this.camera.fov * Math.PI) / 360)) * 1.08;
    const dir = new THREE.Vector3(-0.32, -0.78, 0.62).normalize();
    this.controls.target.set(0, 0, 4);
    this.camera.position.copy(dir.multiplyScalar(d)).add(this.controls.target);
    this.controls.update();
  }

  refit() { if (this.mesh) { this.fit(this.mesh.geometry.boundingSphere.radius); this.requestRender(); } }

  clear() {
    if (this.mesh) { this.scene.remove(this.mesh); this.mesh.geometry.dispose(); this.mesh = null; this.fitted = false; this.requestRender(); }
  }

  resize() {
    const w = this.host.clientWidth || 300, h = this.host.clientHeight || 300;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  requestRender() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; this.renderer.render(this.scene, this.camera); });
  }
}
