import * as THREE from 'three';
import {HEIGHT, PITCH, modelInset} from './core.js?v=1.9.11';

export function drawSplitPreview(layer, {cols, rows, modelVersion, gap}, {pieces, pending, selected}) {
  for (const child of [...layer.children]) {
    child.geometry.dispose();
    child.material.dispose();
    child.removeFromParent();
  }
  const pitch = PITCH + gap;
  const inset = modelInset(modelVersion) + gap / 2;
  const xAt = (x) => (x - cols / 2) * pitch + (x === 0 ? inset : x === cols ? -inset : 0);
  const yAt = (y) => (rows / 2 - y) * pitch + (y === 0 ? -inset : y === rows ? inset : 0);
  const edges = (piece, limits, outline) => {
    const {x, y} = piece;
    const right = x + piece.cols, bottom = y + piece.rows;
    const lines = [];
    if (outline) lines.push([x,y,right,y], [x,y,x,bottom]);
    if (outline || right < limits.x + limits.cols) lines.push([right,y,right,bottom]);
    if (outline || bottom < limits.y + limits.rows) lines.push([x,bottom,right,bottom]);
    return lines;
  };
  function draw(name, lines, color, width, height, dashed = false) {
    if (!lines.length) return;
    const triangles = [];
    for (const [left,top,right,bottom] of lines) {
      const x = xAt(left), y = yAt(top), endX = xAt(right), endY = yAt(bottom);
      const horizontal = top === bottom;
      const length = horizontal ? endX - x : y - endY;
      const step = dashed ? 4 : length;
      for (let start = 0; start < length; start += step) {
        const end = Math.min(length, start + (dashed ? 2.6 : length));
        const x1 = horizontal ? x + start : x - width / 2;
        const x2 = horizontal ? x + end : x + width / 2;
        const y1 = horizontal ? y - width / 2 : y - end;
        const y2 = horizontal ? y + width / 2 : y - start;
        const topZ = HEIGHT + height, bottomZ = -height;
        triangles.push(x1,y1,topZ, x2,y1,topZ, x2,y2,topZ, x1,y1,topZ, x2,y2,topZ, x1,y2,topZ);
        triangles.push(x1,y1,bottomZ, x2,y2,bottomZ, x2,y1,bottomZ, x1,y1,bottomZ, x1,y2,bottomZ, x2,y2,bottomZ);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(triangles, 3));
    const marker = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
      color, toneMapped: false
    }));
    marker.name = name;
    layer.add(marker);
  }
  draw('confirmed', pieces.flatMap(piece => edges(piece, {x:0,y:0,cols,rows}, false)), 0x12665b, .75, .04);
  if (selected) draw('selected', edges(selected, selected, true), 0x205995, .48, .07);
  if (pending) {
    const within = pending.filter(piece => piece.x >= selected.x && piece.y >= selected.y
      && piece.x + piece.cols <= selected.x + selected.cols && piece.y + piece.rows <= selected.y + selected.rows);
    draw('draft', within.flatMap(piece => edges(piece, selected, false)), 0xb84c15, .85, .1, true);
  }
}
