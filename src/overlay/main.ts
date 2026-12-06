import * as THREE from 'three';

const canvas = document.getElementById('canvas') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({
  canvas,
  alpha: true,
  antialias: true,
  premultipliedAlpha: true,
});
renderer.setClearColor(0x000000, 0);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight, false);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 1000);
camera.position.z = 120;

const count = 80;
const geo = new THREE.ConeGeometry(0.9, 2.8, 4);
geo.rotateZ(-Math.PI / 2);
const mat = new THREE.MeshBasicMaterial({ color: 0x161822, transparent: true, opacity: 0.85 });
const mesh = new THREE.InstancedMesh(geo, mat, count);
scene.add(mesh);

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight, false);
});

const dummy = new THREE.Object3D();
let t = 0;
function loop() {
  t += 0.02;
  for (let i = 0; i < count; i++) {
    const a = t + i * 0.11;
    dummy.position.set(Math.sin(a * 0.9) * 52, Math.sin(a * 1.8) * 24, Math.cos(a * 0.7) * 20);
    dummy.rotation.set(0, 0, Math.cos(a * 0.9) * 0.5);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
  renderer.render(scene, camera);
  requestAnimationFrame(loop);
}
loop();
