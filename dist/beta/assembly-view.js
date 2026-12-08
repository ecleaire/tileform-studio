import * as THREE from 'three';
import {OrbitControls} from '../vendor/OrbitControls.js';
import {parseSTL, PITCH} from '../core.js?v=1.9.14';
import {workspaceSize, boardSize, cellKey, insideCorners, pieceMesh, filletMesh, filletFile} from './assembly-solid.js?v=3';
import {loadTechnicSTL, presets} from './technic-assets.js';

export function createView(host,selectCell,movePart,canMove) {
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
  const frameGeometry = new THREE.BoxGeometry(workspaceSize,workspaceSize,workspaceSize);
  const frame = new THREE.LineSegments(new THREE.EdgesGeometry(frameGeometry),new THREE.LineBasicMaterial({color:0x7d91ac,transparent:true,opacity:.35}));
  frameGeometry.dispose();
  frame.position.set(center,-center,workspaceSize/2);
  scene.add(frame);
  let radius = span * .68;
  document.querySelector('#maker-volume').onclick = () => {
    controls.target.copy(frame.position);
    camera.position.copy(frame.position).add(new THREE.Vector3(160,-230,170));
    radius = workspaceSize * .91;
    camera.zoom = 1;
    resize();
    controls.update();
  };
  function setView(top) {
    radius = span * .68;
    controls.target.set(center,-center,0);
    camera.position.copy(controls.target).add(top ? new THREE.Vector3(0,-.001,120) : new THREE.Vector3(34,-75,100));
    camera.zoom = 1;
    resize();
    controls.update();
    draw();
  }
  document.querySelector('#maker-top').onclick = () => setView(true);
  document.querySelector('#maker-iso').onclick = () => setView(false);
  setView(false);
  const ray = new THREE.Raycaster();
  const plane = new THREE.Plane(new THREE.Vector3(0,0,1),0);
  const canvas = renderer.domElement;
  let press, drag;
  function pointerPoint(event) {
    const box = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(2*(event.clientX-box.left)/box.width-1,1-2*(event.clientY-box.top)/box.height),camera);
    return ray.ray.intersectPlane(plane,new THREE.Vector3());
  }
  function cellAt(point) {
    if (!point) return;
    const x=Math.round(point.x/PITCH), y=Math.round(-point.y/PITCH);
    if (x>=0 && x<boardSize && y>=0 && y<boardSize) return cellKey(x,y);
  }
  function dragOffset(event) {
    const point = pointerPoint(event);
    if (!point) return;
    return [Math.round((point.x-drag.start.x)/PITCH),Math.round((drag.start.y-point.y)/PITCH)];
  }
  canvas.addEventListener('pointerdown',event=>{
    if (!event.isPrimary || event.button!==0) return;
    press = [event.clientX,event.clientY];
    const point = pointerPoint(event);
    const hit = ray.intersectObjects(model.children,false).find(hit=>hit.object.userData.cell!==undefined);
    const source = hit?.object.userData.cell ?? cellAt(point);
    const part = requested?.get(source);
    if (!part || !point) return;
    drag = {id:event.pointerId,source,start:point,meshes:model.children.filter(mesh=>
      mesh.userData.cell===source || (part.beam && mesh.userData.beam===part.beam))};
    if (canMove()) highlight(source);
    canvas.setPointerCapture(event.pointerId);
    event.stopImmediatePropagation();
  },true);
  canvas.addEventListener('pointermove',event=>{
    if (!drag || drag.id!==event.pointerId || !canMove()) return;
    const offset = dragOffset(event);
    if (!offset) return;
    selectionFrame.position.set(offset[0]*PITCH,-offset[1]*PITCH,0);
    for (const mesh of drag.meshes) mesh.position.copy(selectionFrame.position);
    draw();
  });
  function finish(event) {
    if (!drag || drag.id!==event.pointerId) return;
    const {source,meshes} = drag;
    const offset = dragOffset(event);
    const click = Math.hypot(event.clientX-press[0],event.clientY-press[1])<=4;
    drag = press = null;
    meshes.forEach(mesh=>mesh.position.set(0,0,0));
    highlight();
    event.stopImmediatePropagation();
    if (event.type!=='pointerup') return;
    if (click) return selectCell(source);
    if (!offset || !canMove()) return;
    const x=source%boardSize+offset[0], y=Math.floor(source/boardSize)+offset[1];
    if (x>=0 && x<boardSize && y>=0 && y<boardSize) movePart(source,cellKey(x,y));
  }
  canvas.addEventListener('pointercancel',finish,true);
  canvas.addEventListener('lostpointercapture',finish,true);
  canvas.addEventListener('pointerup',finish,true);
  canvas.addEventListener('pointerup',event=>{
    if (!press) return;
    const click = Math.hypot(event.clientX-press[0],event.clientY-press[1])<=4;
    press = null;
    const target = cellAt(pointerPoint(event));
    if (click && target!==undefined) selectCell(target);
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
  const selectedMaterial = new THREE.MeshStandardMaterial({color:0x247cdd,roughness:.55});
  const bounds = new THREE.Box3();
  const selectionFrame = new THREE.Group();
  selectionFrame.name = 'selected-technic-part';
  const outline = new THREE.Box3Helper(bounds,0x093d87);
  outline.material.depthTest = false;
  outline.material.depthWrite = false;
  outline.renderOrder = 2;
  selectionFrame.add(outline);
  selectionFrame.visible = false;
  scene.add(selectionFrame);
  let requested, activeCell;
  function highlight(cell = activeCell) {
    const part = requested?.get(cell);
    bounds.makeEmpty();
    selectionFrame.position.set(0,0,0);
    for (const mesh of model.children) {
      const chosen = part && (mesh.userData.cell===cell || (part.beam && mesh.userData.beam===part.beam));
      mesh.material = chosen ? selectedMaterial : materials.get(mesh.userData.kind);
      if (chosen) bounds.expandByObject(mesh);
    }
    selectionFrame.visible = !bounds.isEmpty();
    if (selectionFrame.visible) bounds.expandByScalar(.55);
    draw();
  }
  function clear() {
    selectionFrame.visible = false;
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
