import * as THREE from 'three';
import {OrbitControls} from '../vendor/OrbitControls.js';
import {parseSTL, PITCH} from '../core.js?v=1.9.14';
import {boardSize, cellKey, insideCorners, pieceMesh, filletMesh, filletFile} from './assembly-solid.js?v=2';
import {loadTechnicSTL, presets} from './technic-assets.js';

export function createView(host,selectCell) {
  const renderer = new THREE.WebGLRenderer({antialias:true, alpha:true});
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  host.append(renderer.domElement);
  renderer.domElement.setAttribute('aria-label','3Dビュー');
  renderer.domElement.setAttribute('role','img');
  const scene = new THREE.Scene();
  const model = new THREE.Group();
  model.name = 'technic-assembly';
  scene.add(model, new THREE.HemisphereLight(0xffffff, 0xb5c2db, 2));
  const light = new THREE.DirectionalLight(0xffffff, 2.5);
  light.position.set(-40,-35,75);
  scene.add(light);
  const camera = new THREE.OrthographicCamera(-1,1,1,-1,.1,600);
  camera.up.set(0,0,1);
  camera.position.set(45,-70,85);
  const controls = new OrbitControls(camera,renderer.domElement);
  controls.enablePan = false;
  controls.minZoom = .35;
  controls.maxZoom = 5;
  const draw = () => renderer.render(scene,camera);
  controls.addEventListener('change',draw);
  const span = boardSize * PITCH;
  const center = (span-PITCH)/2;
  const grid = new THREE.GridHelper(span,boardSize,0x8299b3,0xaebdd0);
  grid.rotation.x = Math.PI/2;
  grid.position.set(center,-center,-.1);
  scene.add(grid,camera);
  const radius = span * .68;
  function setView(top) {
    controls.target.set(center,-center,0);
    camera.position.copy(controls.target).add(top ? new THREE.Vector3(0,-.001,120) : new THREE.Vector3(34,-75,100));
    camera.zoom = 1;
    camera.updateProjectionMatrix();
    controls.update();
    draw();
  }
  document.querySelector('#maker-top').onclick = () => setView(true);
  document.querySelector('#maker-iso').onclick = () => setView(false);
  setView(false);
  const ray = new THREE.Raycaster();
  const plane = new THREE.Plane(new THREE.Vector3(0,0,1),0);
  let press;
  const canvas = renderer.domElement;
  canvas.addEventListener('pointerdown',event=>{
    press = event.isPrimary && event.button===0 ? [event.clientX,event.clientY] : null;
  });
  canvas.addEventListener('pointercancel',()=>{ press=null; });
  canvas.addEventListener('pointerup',event=>{
    if (!press || Math.hypot(event.clientX-press[0],event.clientY-press[1])>4) return;
    press = null;
    const box = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(2*(event.clientX-box.left)/box.width-1,1-2*(event.clientY-box.top)/box.height),camera);
    const hit = ray.intersectObjects(model.children,false).find(hit=>hit.object.userData.cell!==undefined);
    if (hit) return selectCell(hit.object.userData.cell);
    const point = ray.ray.intersectPlane(plane,new THREE.Vector3());
    if (!point) return;
    const x=Math.round(point.x/PITCH), y=Math.round(-point.y/PITCH);
    if (x>=0 && x<boardSize && y>=0 && y<boardSize) selectCell(cellKey(x,y));
  });
  function resize() {
    const {clientWidth:w, clientHeight:h} = host;
    if (!w || !h) return;
    renderer.setSize(w,h,false);
    const aspect = w/h;
    camera.top = radius / Math.min(1,aspect);
    camera.bottom = -camera.top;
    camera.right = camera.top * aspect;
    camera.left = -camera.right;
    camera.updateProjectionMatrix();
    draw();
  }
  new ResizeObserver(resize).observe(host);
  const materials = new Map(Object.entries({square:0xd37694,'one-rounded':0xdeb341,'two-rounded':0x5e639e,fillet:0x318da1})
    .map(([key,color])=>[key,new THREE.MeshStandardMaterial({color,roughness:.7})]));
  const sources = new Map();
  const message = document.querySelector('#maker-view-status');
  const highlighted = new Map([...materials].map(([kind,material])=>{
    const active = material.clone();
    active.emissive.setHex(0x53401a);
    return [kind,active];
  }));
  let requested, activeCell;
  function highlight() {
    for (const mesh of model.children) {
      mesh.material = ((mesh.userData.cell===activeCell || (mesh.userData.beam && mesh.userData.beam===requested?.get(activeCell)?.beam)) ? highlighted : materials).get(mesh.userData.kind);
    }
    draw();
  }
  function clear() {
    for (const mesh of [...model.children]) {
      model.remove(mesh);
      mesh.geometry.dispose();
    }
  }
  function add(positions,kind,cell,beam) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.BufferAttribute(positions,3));
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry,materials.get(kind));
    mesh.userData = {kind,cell,beam};
    model.add(mesh);
  }
  return async (cells,selection) => {
    activeCell = selection;
    if (requested === cells) return highlight();
    requested = cells;
    const corners = insideCorners(cells);
    const files = new Set([...cells.values()].map(piece=>presets.get(piece.shape)));
    if (corners.length) files.add(filletFile);
    try {
      await Promise.all([...files].map(async file=>{
        if (!sources.has(file)) sources.set(file,parseSTL(await loadTechnicSTL(file)));
      }));
      if (requested !== cells) return;
      clear();
      for (const piece of cells.values()) add(pieceMesh(piece,cells,sources),piece.shape,cellKey(piece.x,piece.y),piece.beam);
      for (const corner of corners) add(filletMesh(corner,sources.get(filletFile)),'fillet');
      highlight();
      message.textContent = '';
      resize();
    } catch {
      if (requested !== cells) return;
      clear();
      draw();
      requested = undefined;
      message.textContent = '3Dモデルを読み込めませんでした。';
    }
  };
}
