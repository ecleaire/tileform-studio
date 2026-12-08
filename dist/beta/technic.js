import {binarySTL, PITCH} from '../core.js?v=1.9.14';
import {browserSettings} from '../settings.js?v=1.9.14-beta.1';

const storage = browserSettings(true);
const key = 'tileform.beam.v1';
const partKey = 'tileform.beam.part.v1';
const width = 7.8;
const presets = new Map(['two-rounded','one-rounded','square'].map(shape => [shape, `technic-1l-${shape}-v1.0.0.stl`]));
const presetBuffers = new Map();
const form = document.querySelector('#beam-form');
const part = document.querySelector('#beam-part');
const dimensions = form.querySelector('fieldset');
const fields = [...dimensions.querySelectorAll('input')];
const canvas = document.querySelector('#beam-preview');
const context = canvas.getContext('2d');
const size = document.querySelector('#beam-size');
const download = document.querySelector('#beam-export');
const status = document.querySelector('#beam-status');
let exporting = false;

try {
  const selected = storage.getItem(partKey);
  if (presets.has(selected)) part.value = selected;
  const saved = JSON.parse(storage.getItem(key));
  for (const field of fields) {
    const value = saved?.[field.name];
    if (!Number.isFinite(value)) continue;
    field.value = value;
    if (!field.validity.valid) field.value = field.defaultValue;
  }
} catch {}

function drawPreview({holes, diameter, length}) {
  if (!context) return;
  const scale = Math.min((canvas.width - 32) / length, (canvas.height - 32) / width);
  const left = (canvas.width - length * scale) / 2;
  const top = (canvas.height - width * scale) / 2;
  const radius = width * scale / 2;
  context.beginPath();
  context.roundRect(left, top, length * scale, width * scale, radius);
  for (let index = 0; index < holes; index++) {
    const center = left + radius + index * PITCH * scale;
    const holeRadius = diameter * scale / 2;
    context.moveTo(center + holeRadius, canvas.height / 2);
    context.arc(center, canvas.height / 2, holeRadius, 0, 2 * Math.PI);
  }
  context.fillStyle = '#547658';
  context.fill('evenodd');
}

async function loadPreset(filename) {
  if (!presetBuffers.has(filename)) {
    const request = fetch(new URL(`./assets/${filename}`, import.meta.url)).then(async response => {
      if (!response.ok) throw Error(`Could not load ${filename}`);
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength < 84 || buffer.byteLength !== 84 + new DataView(buffer).getUint32(80,true) * 50) {
        throw Error(`Invalid STL: ${filename}`);
      }
      return buffer;
    }).catch(error => {
      presetBuffers.delete(filename);
      throw error;
    });
    presetBuffers.set(filename, request);
  }
  return presetBuffers.get(filename);
}

function drawPreset(buffer) {
  if (!context) return;
  const view = new DataView(buffer);
  const triangles = view.getUint32(80,true);
  const scale = (canvas.height - 24) / width;
  context.clearRect(0, 0, canvas.width, canvas.height);
  // Draw the recessed face around the pin hole before the outer top face.
  for (const top of [false, true]) {
    context.beginPath();
    for (let index = 0; index < triangles; index++) {
      const face = 84 + index * 50;
      if (view.getFloat32(face + 8,true) < .99 || (view.getFloat32(face + 20,true) === Math.fround(width)) !== top) continue;
      for (let vertex = 0; vertex < 3; vertex++) {
        const offset = face + 12 + 12 * vertex;
        const x = canvas.width / 2 + view.getFloat32(offset,true) * scale;
        const y = canvas.height / 2 - view.getFloat32(offset + 4,true) * scale;
        if (vertex === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      }
      context.closePath();
    }
    context.fillStyle = top ? '#547658' : '#9fb19a';
    context.fill();
  }
}

function render() {
  const preset = presets.get(part.value);
  dimensions.disabled = dimensions.hidden = Boolean(preset);
  context?.clearRect(0, 0, canvas.width, canvas.height);
  status.textContent = '';
  if (preset) {
    size.textContent = '7.8 × 7.8 × 7.8 mm';
    download.disabled = exporting;
    loadPreset(preset).then(buffer => {
      if (presets.get(part.value) === preset) drawPreset(buffer);
    }).catch(() => {
      if (presets.get(part.value) === preset && !exporting) status.textContent = '1L パーツを読み込めませんでした。STLのダウンロードで再試行できます。';
    });
    return {preset};
  }
  const valid = fields.every(field => field.validity.valid);
  for (const field of fields) field.setAttribute('aria-invalid', String(!field.validity.valid));
  download.disabled = !valid || exporting;
  size.textContent = '';
  status.textContent = valid ? '' : '各入力欄に表示された範囲の値を入力してください。';
  if (!valid) return null;

  const [holes, diameter, thickness] = fields.map(field => field.valueAsNumber);
  const length = (holes - 1) * PITCH + width;
  size.textContent = `${length} × ${width} × ${thickness} mm`;
  drawPreview({holes, diameter, length});
  return {holes, diameter, thickness};
}

async function makeBeam({holes, diameter, thickness}) {
  const {engine} = await import('../solid.js?v=1.9.14');
  const {CrossSection} = await engine();
  const shapes = [];
  const keep = shape => {
    shapes.push(shape);
    return shape;
  };
  try {
    const start = keep(CrossSection.circle(width / 2, 64));
    const end = keep(start.translate([(holes - 1) * PITCH, 0]));
    const outline = keep(CrossSection.hull([start, end]));
    const circle = keep(CrossSection.circle(diameter / 2, 64));
    const cuts = Array.from({length: holes}, (_, index) => keep(circle.translate([index * PITCH, 0])));
    const profile = keep(CrossSection.difference([outline, ...cuts]));
    if (profile.numContour() !== holes + 1) throw Error('Invalid beam profile');
    const solid = keep(profile.extrude(thickness));
    if (!(solid.volume() > 0)) throw Error('Empty beam');
    return binarySTL(solid.getMesh());
  } finally {
    shapes.reverse().forEach(shape => shape.delete());
  }
}

form.addEventListener('input', () => {
  const beam = render();
  try {
    storage.setItem(partKey, part.value);
    if (beam && !beam.preset) storage.setItem(key, JSON.stringify(beam));
  } catch {}
});
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (exporting) return;
  const beam = render();
  if (!beam) return;
  exporting = download.disabled = true;
  status.textContent = 'ビームを作成中…';
  try {
    const buffer = beam.preset ? await loadPreset(beam.preset) : await makeBeam(beam);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([buffer], {type: 'model/stl'}));
    link.download = beam.preset || `Tileform_Technic_Beam_${beam.holes}-holes_${beam.diameter}mm_${beam.thickness}mm.stl`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    status.textContent = 'ビームのダウンロードを開始しました。';
  } catch (error) {
    console.error(error);
    status.textContent = 'ビームを出力できませんでした。再試行してください。';
  } finally {
    exporting = false;
    download.disabled = !presets.has(part.value) && fields.some(field => !field.validity.valid);
  }
});

render();
