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
  const ortho = new THREE.OrthographicCamera(-1,1,1,-1,.1,3000);
  const perspective = new THREE.PerspectiveCamera(45,1,.1,3000);
  perspective.up.set(0,0,1);
  let camera = ortho;
  camera.up.set(0,0,1);
  camera.position.set(45,-70,85);
  const controls = new OrbitControls(camera,renderer.domElement);
  controls.enablePan = false;
  controls.minZoom = .35;
  controls.maxZoom = 5;
  controls.minDistance = 8;
  controls.maxDistance = 1200;
  const cube = document.querySelector('#view-cube');
  // CSS uses Y down. The cube's local right, down and front are world +X, -Z and -Y.
  const cubeBasis = new THREE.Matrix4().makeBasis(new THREE.Vector3(1,0,0),new THREE.Vector3(0,0,-1),new THREE.Vector3(0,-1,0));
  const cssAxes = new THREE.Matrix4().makeScale(1,-1,1);
  const cubeRotation = new THREE.Matrix4();
  const draw = () => {
    renderer.render(scene,camera);
    cubeRotation.extractRotation(camera.matrixWorldInverse).multiply(cubeBasis).premultiply(cssAxes);
    cube.style.transform = 'matrix3d('+cubeRotation.elements.join(',')+')';
  };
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
  const nav = name => document.querySelector('#maker-'+name);
  const homeDirection = new THREE.Vector3(34,-75,100).normalize();
  const direction = () => camera.position.clone().sub(controls.target).normalize();
  const aspectRatio = () => host.clientWidth / (host.clientHeight || 1) || 1;
  const slope = Math.tan(THREE.MathUtils.degToRad(perspective.fov/2));
  function frameView(target,axis,halfSize) {
    radius = halfSize;
    camera.zoom = 1;
    controls.target.copy(target);
    const height = radius / Math.min(1,aspectRatio());
    camera.position.copy(target).addScaledVector(axis,camera.isPerspectiveCamera ? height/slope : 300);
    controls.update();
    resize();
  }
  const home = () => frameView(new THREE.Vector3(center,-center,0),homeDirection,span*.68);
  nav('iso').onclick = home;
  nav('volume').onclick = () => frameView(frame.position,homeDirection,workspaceSize*.95);
  const axes = {front:[0,-1,0],back:[0,1,0],right:[1,0,0],left:[-1,0,0],top:[0,-.000001,1],bottom:[0,-.000001,-1]};
  for (const [name,axis] of Object.entries(axes)) nav(name).onclick = () => {
    const distance = camera.position.distanceTo(controls.target);
    camera.position.copy(controls.target).addScaledVector(new THREE.Vector3(...axis).normalize(),distance);
    controls.update();
  };
  // Capture on a stationary surface so rotating a face cannot interrupt its gesture.
  const cubeSurface = cube.parentElement;
  let cubeGesture;
  let suppressFaceClick = false;
  cubeSurface.addEventListener('pointerdown',event => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressFaceClick = false;
    cubeGesture = {face:event.target.closest('[data-face]'),id:event.pointerId,x:event.clientX,y:event.clientY,
      theta:controls.getAzimuthalAngle(),phi:controls.getPolarAngle(),distance:camera.position.distanceTo(controls.target)};
    cubeSurface.setPointerCapture(event.pointerId);
  });
  cubeSurface.addEventListener('pointermove',event => {
    if (cubeGesture?.id !== event.pointerId) return;
    const dx = event.clientX-cubeGesture.x, dy = event.clientY-cubeGesture.y;
    if (!suppressFaceClick && Math.hypot(dx,dy)<4) return;
    suppressFaceClick = true;
    const theta = cubeGesture.theta-dx*.018;
    const phi = THREE.MathUtils.clamp(cubeGesture.phi-dy*.018,.00001,Math.PI-.00001);
    const axis = new THREE.Vector3(Math.sin(phi)*Math.sin(theta),-Math.sin(phi)*Math.cos(theta),Math.cos(phi));
    camera.position.copy(controls.target).addScaledVector(axis,cubeGesture.distance);
    controls.update();
  });
  const endCubeGesture = event => {
    if (cubeGesture?.id !== event.pointerId) return;
    if (event.type === 'pointerup' && !suppressFaceClick) cubeGesture.face?.click();
    cubeGesture = null;
  };
  cubeSurface.addEventListener('pointerup',endCubeGesture);
  cubeSurface.addEventListener('lostpointercapture',endCubeGesture);
  cubeSurface.addEventListener('click',event => {
    if (event.detail) event.stopImmediatePropagation();
  },true);
  nav('fit').onclick = () => {
    const box = new THREE.Box3().setFromObject(model);
    if (box.isEmpty()) return home();
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    frameView(sphere.center,direction(),Math.max(8,sphere.radius*1.25));
  };
  function zoom(factor) {
    if (camera.isPerspectiveCamera) {
      const distance = THREE.MathUtils.clamp(camera.position.distanceTo(controls.target)/factor,controls.minDistance,controls.maxDistance);
      const axis = direction();
      camera.position.copy(controls.target).addScaledVector(axis,distance);
    } else {
      camera.zoom = THREE.MathUtils.clamp(camera.zoom*factor,controls.minZoom,controls.maxZoom);
    }
    controls.update();
    resize();
  }
  nav('zoom-in').onclick = () => zoom(1.25);
  nav('zoom-out').onclick = () => zoom(.8);
  nav('projection').onclick = () => {
    const axis = direction();
    const height = camera.isPerspectiveCamera ? camera.position.distanceTo(controls.target)*slope : ortho.top/ortho.zoom;
    scene.remove(camera);
    camera = camera === ortho ? perspective : ortho;
    scene.add(camera);
    controls.object = camera;
    nav('projection').setAttribute('aria-pressed',String(camera.isPerspectiveCamera));
    frameView(controls.target,axis,height*Math.min(1,aspectRatio()));
  };
  home();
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
    if (!event.isPrimary) {
      if (press) press.multitouch = true;
      return;
    }
    if (event.button!==0) return;
    press = {id:event.pointerId,x:event.clientX,y:event.clientY,moved:false,multitouch:false};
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
  function isTap(event) {
    return press?.id===event.pointerId && !press.moved && !press.multitouch &&
      Math.hypot(event.clientX-press.x,event.clientY-press.y)<=4;
  }
  canvas.addEventListener('pointermove',event=>{
    if (press?.id===event.pointerId && Math.hypot(event.clientX-press.x,event.clientY-press.y)>4) press.moved = true;
    if (!drag || drag.id!==event.pointerId || press.multitouch || !canMove()) return;
    const offset = dragOffset(event);
    if (!offset) return;
    selectionFrame.position.set(offset[0]*PITCH,-offset[1]*PITCH,0);
    for (const mesh of drag.meshes) mesh.position.copy(selectionFrame.position);
    draw();
  });
  function finish(event) {
    if (!drag || drag.id!==event.pointerId) {
      if (event.type!=='pointerup' && press?.id===event.pointerId) press = null;
      return;
    }
    const {source,meshes} = drag;
    const offset = dragOffset(event);
    const click = isTap(event);
    const cancelled = event.type!=='pointerup' || press.multitouch;
    drag = press = null;
    meshes.forEach(mesh=>mesh.position.set(0,0,0));
    highlight();
    event.stopImmediatePropagation();
    if (cancelled) return;
    if (click) return selectCell(source);
    if (!offset || !canMove()) return;
    const x=source%boardSize+offset[0], y=Math.floor(source/boardSize)+offset[1];
    if (x>=0 && x<boardSize && y>=0 && y<boardSize) movePart(source,cellKey(x,y));
  }
  canvas.addEventListener('pointercancel',finish,true);
  canvas.addEventListener('lostpointercapture',finish,true);
  canvas.addEventListener('pointerup',finish,true);
  canvas.addEventListener('pointerup',event=>{
    if (press?.id!==event.pointerId) return;
    const click = isTap(event);
    press = null;
    const target = cellAt(pointerPoint(event));
    if (click && target!==undefined) selectCell(target);
  });
  function resize() {
    const {clientWidth:w, clientHeight:h} = host;
    if (!w || !h) return;
    renderer.setSize(w,h,false);
    const aspect = w/h;
    if (camera.isPerspectiveCamera) camera.aspect = aspect;
    else {
      camera.top = radius / Math.min(1,aspect);
      camera.bottom = -camera.top;
      camera.right = camera.top * aspect;
      camera.left = -camera.right;
    }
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
