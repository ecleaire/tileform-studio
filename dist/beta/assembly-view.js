import {rotationHandles} from './rotation-handles.js?v=1';
import * as THREE from 'three';
import {OrbitControls} from '../vendor/OrbitControls.js';
import {parseSTL, PITCH} from '../core.js?v=1.9.14';
import {workspaceSize, boardSize, cellKey, levelHeights, splitLayers, insideCorners, pieceMesh, filletMesh, filletFile} from './assembly-solid.js?v=7';
import {loadTechnicSTL, modelFile} from './technic-assets.js?v=3';

export function createView(host,selectCell,movePart,canMove,footprint,isPlacing,pointTool,firstPoint,rotateSelection) {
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
  let positionHandles=()=>{};
  const draw = () => {
    renderer.render(scene,camera);
    positionHandles();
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
  const home = () => frameView(new THREE.Vector3(center,-center,grid.position.z+.1),homeDirection,span*.68);
  nav('iso').onclick = home;
  nav('volume').onclick = () => frameView(new THREE.Vector3(center,-center,workspaceSize/2),homeDirection,workspaceSize*.95);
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
  function pointerPoint(event,surface=plane) {
    const box = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(2*(event.clientX-box.left)/box.width-1,1-2*(event.clientY-box.top)/box.height),camera);
    return ray.ray.intersectPlane(surface,new THREE.Vector3());
  }
  function cellAt(point) {
    if (!point) return;
    const x=Math.round(point.x/PITCH), y=Math.round(-point.y/PITCH);
    if (x>=0 && x<boardSize && y>=0 && y<boardSize) return cellKey(x,y);
  }
  function dragOffset(event) {
    const point = pointerPoint(event,drag.surface);
    if (!point || !drag.start) return;
    return [Math.round((point.x-drag.start.x)/PITCH),Math.round((drag.start.y-point.y)/PITCH)];
  }
  canvas.addEventListener('pointerdown',event=>{
    if (!event.isPrimary) {
      if (press) press.multitouch = true;
      clearGhost();
      return;
    }
    if (event.button!==0) return;
    press = {id:event.pointerId,x:event.clientX,y:event.clientY,moved:false,multitouch:false};
    const point = pointerPoint(event);
    const hit = ray.intersectObjects(model.children,false).find(hit=>hit.object.userData.cell!==undefined && hit.object.userData.level===activeLevel);
    const source = hit?.object.userData.cell ?? cellAt(point);
    if (pointTool()) {
      event.preventDefault();
      press.pick = true;
      press.origin = pointTool()==='distance' ? source : cellAt(point);
      canvas.setPointerCapture(event.pointerId);
      event.stopImmediatePropagation();
      return;
    }
    const part = requested?.get(source);
    press.touchPlace = event.pointerType==='touch' && isPlacing() && !part;
    controls.touches.ONE = press.touchPlace ? -1 : THREE.TOUCH.ROTATE;
    if (press.touchPlace && point) previewPoint(point);
    else clearGhost();
    if (!part) return;
    event.preventDefault();
    let surface = plane;
    // In a side view, dragging along the floor ray is undefined. Project the
    // screen displacement through the picked face and keep the part on the board.
    const axis = camera.getWorldDirection(new THREE.Vector3());
    if (hit && Math.abs(axis.z)<.08) surface = new THREE.Plane().setFromNormalAndCoplanarPoint(axis,hit.point);
    drag = {id:event.pointerId,source,surface,start:pointerPoint(event,surface)};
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
    if (press?.pick) {
      if (!press.multitouch) previewPoint(pointerPoint(event),press.origin);
      return;
    }
    if (!drag) {
      if (!press || (press.touchPlace && !press.multitouch)) previewPoint(pointerPoint(event));
      else clearGhost();
      return;
    }
    if (drag.id!==event.pointerId || press.multitouch || !canMove()) return;
    const offset = dragOffset(event);
    if (!offset) return;
    selectionFrame.position.set(offset[0]*PITCH,-offset[1]*PITCH,0);
    showGhost(footprint(drag.source%boardSize+offset[0],Math.floor(drag.source/boardSize)+offset[1],drag.source));
    draw();
  });
  function finish(event) {
    if (press?.pick && press.id===event.pointerId) {
      const gesture=press;
      press=null;
      clearPreview();
      event.stopImmediatePropagation();
      if (event.type!=='pointerup' || gesture.multitouch || !pointTool()) return;
      if (!gesture.moved) {
        if (gesture.origin!==undefined) selectCell(gesture.origin);
      } else if (pointTool()!=='distance') {
        const destination=cellAt(pointerPoint(event));
        if (destination===undefined || gesture.origin===undefined) return;
        if (firstPoint()===null) selectCell(gesture.origin);
        if (firstPoint()!==null) selectCell(destination);
      }
      return;
    }
    if (!drag || drag.id!==event.pointerId) {
      if (event.type!=='pointerup' && press?.id===event.pointerId) { press = null; clearGhost(); }
      return;
    }
    const {source} = drag;
    const offset = dragOffset(event);
    const click = isTap(event);
    const cancelled = event.type!=='pointerup' || press.multitouch;
    drag = press = null;
    clearGhost();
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
    const touchDrop = press.touchPlace && press.moved && !press.multitouch;
    const click = isTap(event) || touchDrop;
    press = null;
    clearGhost();
    const target = cellAt(pointerPoint(event));
    if (target===undefined || !click) return;
    if (touchDrop && footprint(target%boardSize,Math.floor(target/boardSize)).some(part=>part.blocked)) return;
    selectCell(target);
  });
  canvas.addEventListener('pointerleave',()=>{
    if (!press) clearPreview();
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
  const ghost = new THREE.Group();
  ghost.name = 'placement-preview';
  scene.add(ghost);
  const previewMaterials = [0x218f91,0xd23841].map(color=>new THREE.MeshBasicMaterial({
    color,transparent:true,opacity:.58,depthWrite:false,depthTest:false
  }));
  let ghostPlan = [], ghostKey = '', loadingGhost = false;
  function clearGhost() {
    ghostPlan = [];
    ghostKey = '';
    if (!ghost.children.length) return;
    for (const mesh of ghost.children) mesh.geometry.dispose();
    ghost.clear();
    draw();
  }
  const firstMarker = new THREE.Mesh(new THREE.RingGeometry(2.4,3.1,32),new THREE.MeshBasicMaterial({
    color:0x154e98,side:THREE.DoubleSide,depthTest:false,depthWrite:false
  }));
  firstMarker.visible=false;
  firstMarker.renderOrder=3;
  scene.add(firstMarker);
  const marquee = new THREE.LineLoop(new THREE.BufferGeometry(),new THREE.LineBasicMaterial({color:0x154e98,depthTest:false}));
  marquee.renderOrder=3;
  marquee.visible=false;
  scene.add(marquee);
  function clearPreview() {
    clearGhost();
    nav('endpoint-count').textContent='';
    if (marquee.visible) { marquee.visible=false; draw(); }
  }
  function previewCell(x,y,gestureStart) {
    const anchor=firstPoint() ?? gestureStart;
    marquee.visible=pointTool()==='range' && anchor!=null;
    if (marquee.visible) {
      const ax=anchor%boardSize, ay=Math.floor(anchor/boardSize);
      const left=(Math.min(ax,x)-.5)*PITCH, right=(Math.max(ax,x)+.5)*PITCH;
      const bottom=-(Math.max(ay,y)+.5)*PITCH, top=-(Math.min(ay,y)-.5)*PITCH;
      marquee.geometry.setFromPoints([[left,top],[right,top],[right,bottom],[left,bottom]].map(([px,py])=>new THREE.Vector3(px,py,baseHeight)));
      marquee.geometry.computeBoundingSphere();
    }
    const plan=footprint(x,y,undefined,gestureStart);
    showGhost(plan);
    nav('endpoint-count').textContent=pointTool()==='endpoints' && plan.length ? plan.length+' L' : '';
    if (marquee.visible) draw();
  }
  function previewPoint(point,gestureStart) {
    if (!point || inspection.visible) return clearGhost();
    previewCell(Math.round(point.x/PITCH),Math.round(-point.y/PITCH),gestureStart);
  }
  function showGhost(plan) {
    if (!plan.length || inspection.visible) return clearGhost();
    ghostPlan = plan;
    const missing = [...new Set(plan.map(modelFile))].filter(file=>!sources.has(file));
    if (missing.length) {
      ghost.visible = false;
      draw();
      if (!loadingGhost) {
        loadingGhost = true;
        Promise.all(missing.map(async file=>sources.set(file,parseSTL(await loadTechnicSTL(file))))).then(()=>{
          loadingGhost = false;
          showGhost(ghostPlan);
        }).catch(()=>{loadingGhost=false;clearGhost();});
      }
      return;
    }
    ghost.visible = true;
    const key = plan.map(p=>[p.x-plan[0].x,p.y-plan[0].y,p.shape,p.turn,p.bore,p.axis,p.pose,p.beam ? p.direction : null,p.thickness].join('/')).join('|');
    if (key!==ghostKey) {
      clearGhost();
      ghostKey = key;
      ghostPlan = plan;
      const neighbors=new Map(plan.map(p=>[cellKey(p.x,p.y),p]));
      for (const part of plan) {
        const geometry = new THREE.BufferGeometry();
        const positions=pieceMesh({...part,z:0},neighbors,sources);
        for (let j=0;j<positions.length;j+=3) {
          positions[j]-=part.x*PITCH;
          positions[j+1]+=part.y*PITCH;
        }
        geometry.setAttribute('position',new THREE.BufferAttribute(positions,3));
        const mesh = new THREE.Mesh(geometry,previewMaterials[0]);
        mesh.renderOrder = 1;
        ghost.add(mesh);
      }
    }
    plan.forEach((part,i)=>{
      const mesh = ghost.children[i];
      mesh.position.set(part.x*PITCH,-part.y*PITCH,baseHeight);
      mesh.material = previewMaterials[part.blocked?1:0];
    });
    draw();
  }

  const inspection = new THREE.Group();
  inspection.name = 'disconnected-components';
  inspection.visible = false;
  scene.add(inspection);
  function endInspection() {
    inspection.visible = false;
    nav('end-inspection').hidden = true;
    model.visible = true;
    for (const mesh of inspection.children) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    inspection.clear();
  }
  nav('end-inspection').onclick = () => { endInspection(); highlight(); };
  function inspect(components) {
    endInspection();
    clearGhost();
    for (const [i,part] of components.entries()) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position',new THREE.BufferAttribute(part.vertices,3));
      geometry.setIndex(new THREE.BufferAttribute(part.triangles,1));
      geometry.computeVertexNormals();
      inspection.add(new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({
        color:new THREE.Color().setHSL((.55+i*.618)%1,.68,.48)
      })));
    }
    model.visible = selectionFrame.visible = false;
    inspection.visible = true;
    nav('end-inspection').hidden = false;
    nav('fit').click();
    host.scrollIntoView({block:'nearest'});
  }

  const dimensionPanel = nav('dimensions');
  function measure() {
    if (dimensionPanel.hidden) return;
    const size = new THREE.Vector3();
    const total = new THREE.Box3().setFromObject(model);
    nav('size').textContent = total.isEmpty() ? '—' : total.getSize(size).toArray().map(v=>Number(v.toFixed(2))).join(' × ')+' mm';
    const part = requested?.get(activeCell);
    const selectedBounds = new THREE.Box3();
    if (part) for (const mesh of model.children) {
      if (mesh.userData.level===activeLevel && (mesh.userData.cell===activeCell || (part.beam && mesh.userData.beam===part.beam))) selectedBounds.expandByObject(mesh);
    }
    selectedBounds.getSize(size);
    nav('part-length').textContent = selectedBounds.isEmpty() ? '—' : Number(Math.max(size.x,size.y).toFixed(2))+' mm';
  }
  nav('measure').onclick = () => {
    dimensionPanel.hidden = !dimensionPanel.hidden;
    nav('measure').setAttribute('aria-pressed',String(!dimensionPanel.hidden));
    measure();
  };
  let activeLevel=0, baseHeight=0, renderedAssembly;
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
  let requested, activeCell, groupSelection=new Set(), marked=null;
  const handles=rotationHandles(host,()=>camera,rotateSelection,showGhost,clearGhost);
  positionHandles=()=>handles(bounds,activeCell!=null && selectionFrame.visible && !drag);
  function highlight(cell = activeCell) {
    const part = requested?.get(cell);
    bounds.makeEmpty();
    selectionFrame.position.set(0,0,0);
    for (const mesh of model.children) {
      const chosen = mesh.userData.level===activeLevel && (groupSelection.has(mesh.userData.cell) || mesh.userData.cell===marked || (part && (mesh.userData.cell===cell || (part.beam && mesh.userData.beam===part.beam))));
      mesh.material = chosen ? selectedMaterial : materials.get(mesh.userData.kind);
      if (chosen) bounds.expandByObject(mesh);
    }
    selectionFrame.visible = !inspection.visible && !bounds.isEmpty();
    measure();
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
  function add(positions,kind,level,cell,beam) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.BufferAttribute(positions,3));
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry,materials.get(kind));
    mesh.userData = {kind,level,cell,beam};
    model.add(mesh);
  }
  async function update(cells,selection,group,first,level,assembly) {
    const offsets=levelHeights(assembly);
    if (activeLevel!==level) {
      const dz=offsets[level]-baseHeight;
      camera.position.z+=dz; controls.target.z+=dz; controls.update();
    }
    activeLevel=level;
    baseHeight=offsets[level];
    grid.position.z=baseHeight-.1;
    plane.constant=-baseHeight;
    groupSelection=group; marked=first;
    firstMarker.visible=first!==null;
    if (first!==null) firstMarker.position.set(first%boardSize*PITCH,-Math.floor(first/boardSize)*PITCH,baseHeight+(cells.get(first)?.thickness ?? 0));
    clearPreview();
    if (inspection.visible) endInspection();
    activeCell = selection;
    if (requested===cells && renderedAssembly===assembly) return highlight();
    renderedAssembly=assembly;
    selectionFrame.visible=false;
    positionHandles();
    requested = cells;
    const layers=splitLayers(assembly);
    const corners=[...layers].flatMap(([z,layer])=>insideCorners(layer).map(c=>({...c,z,base:offsets[z]})));
    const files = new Set([...assembly.values()].map(modelFile));
    if (corners.length) files.add(filletFile);
    try {
      await Promise.all([...files].map(async file=>{
        if (!sources.has(file)) sources.set(file,parseSTL(await loadTechnicSTL(file)));
      }));
      if (requested!==cells || renderedAssembly!==assembly) return;
      clear();
      for (const [z,layer] of layers) for (const piece of layer.values()) add(pieceMesh(piece,layer,sources,assembly,offsets),piece.shape,z,cellKey(piece.x,piece.y),piece.beam);
      for (const corner of corners) add(filletMesh(corner,sources.get(filletFile)),'fillet',corner.z);
      highlight();
      message.textContent = '';
      resize();
    } catch {
      if (requested!==cells || renderedAssembly!==assembly) return;
      clear();
      draw();
      requested = undefined;
      message.textContent = '3Dモデルを読み込めませんでした。';
    }
  }
  return {update,inspect,previewCell,clearPreview};
}
