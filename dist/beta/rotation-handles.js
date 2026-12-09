import {Vector3} from 'three';

// Handles stay a constant screen size while the ring follows the camera.
export function rotationHandles(host, cameraNow, change, preview, clear) {
  const overlay=host.parentElement.querySelector('.rotation-tools');
  const buttons=[...overlay.querySelectorAll('button')], canvas=overlay.querySelector('canvas');
  const navigation=host.parentElement.querySelector('.view-navigation');
  const pen=canvas.getContext('2d'), center=new Vector3(), projected=new Vector3();
  let gesture, origin;
  function screen(p) {
    projected.copy(p).project(cameraNow());
    return [(projected.x+1)*host.clientWidth/2,(1-projected.y)*host.clientHeight/2];
  }
  function update(bounds,visible) {
    overlay.hidden=!visible || bounds.isEmpty();
    if (overlay.hidden) return;
    bounds.getCenter(center);
    const [x,y]=screen(center);
    origin=[x,y];
    const width=host.clientWidth,height=host.clientHeight;
    let middle=Math.max(52,Math.min(width-52,x));
    let top=Math.max(20,Math.min(height-20,y-46));
    const navRight=navigation.offsetLeft+navigation.offsetWidth;
    const navBottom=navigation.offsetTop+navigation.offsetHeight;
    if(middle-54<navRight && top-18<navBottom) {
      if(navRight+108<=width) middle=navRight+54;
      else if(navBottom+40<=height) top=navBottom+20;
    }
    buttons.forEach((button,i)=>{
      button.style.left=(middle+(i?34:-34))+'px';
      button.style.top=top+'px';
    });
    canvas.hidden=!gesture;
    if (!gesture) return;
    if(canvas.width!==host.clientWidth || canvas.height!==host.clientHeight) {
      canvas.width=host.clientWidth; canvas.height=host.clientHeight;
    }
    pen.clearRect(0,0,canvas.width,canvas.height);
    const axis=gesture.axis, pts=[];
    for(let i=0;i<=72;i++) {
      const t=i*Math.PI/36,p=center.clone();
      p[axis==='x'?'y':'x']+=Math.cos(t);
      p.z+=Math.sin(t);
      const [sx,sy]=screen(p); pts.push([sx-x,sy-y]);
    }
    const scale=62/Math.max(.001,...pts.map(([dx,dy])=>Math.hypot(dx,dy)));
    pen.beginPath();
    pts.forEach(([dx,dy],i)=>pen[i?'lineTo':'moveTo'](x+dx*scale,y+dy*scale));
    pen.strokeStyle='rgba(28,166,199,.65)';pen.lineWidth=8;pen.stroke();
    const label=gesture.steps*90+'°';
    pen.fillStyle='#fff';pen.fillRect(x-24,y+14,48,22);
    pen.fillStyle='#26334a';pen.textAlign='center';pen.font='bold 14px system-ui';pen.fillText(label,x,y+30);
  }
  function angle(e) {
    const r=host.getBoundingClientRect();
    return Math.atan2(e.clientY-r.top-origin[1],e.clientX-r.left-origin[0]);
  }
  for(const button of buttons) {
    const axis=button.dataset.axis;
    button.onclick=e=>{if(!e.detail) change(axis,1,true);};
    button.onpointerdown=e=>{
      if(e.button!==0 || !e.isPrimary || !origin) return;
      e.preventDefault(); button.setPointerCapture(e.pointerId);
      gesture={id:e.pointerId,axis,last:angle(e),sum:0,steps:0,x:e.clientX,y:e.clientY,moved:false};
      preview(change(axis,0,false));
    };
    button.onpointermove=e=>{
      if(gesture?.id!==e.pointerId) return;
      const a=angle(e),delta=a-gesture.last;
      gesture.sum+=Math.atan2(Math.sin(delta),Math.cos(delta));gesture.last=a;
      if(Math.hypot(e.clientX-gesture.x,e.clientY-gesture.y)>4) gesture.moved=true;
      gesture.steps=Math.round(gesture.sum/(Math.PI/2));
      preview(change(axis,gesture.steps,false));
    };
    function finish(e) {
      if(gesture?.id!==e.pointerId) return;
      const steps=gesture.moved?gesture.steps:1;
      gesture=null; canvas.hidden=true;clear();
      if(e.type==='pointerup' && steps%4) change(axis,steps,true);
    }
    button.onpointerup=button.onpointercancel=button.onlostpointercapture=finish;
  }
  return update;
}
