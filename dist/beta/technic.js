import {binarySTL, PITCH} from '../core.js?v=1.9.14';
import {browserSettings} from '../settings.js?v=1.9.14-beta.1';

const storage = browserSettings(true);
const key = 'tileform.beam.v1';
const width = 7.8;
const form = document.querySelector('#beam-form');
const fields = [...form.querySelectorAll('input')];
const canvas = document.querySelector('#beam-preview');
const context = canvas.getContext('2d');
const size = document.querySelector('#beam-size');
const download = document.querySelector('#beam-export');
const status = document.querySelector('#beam-status');
let exporting = false;

try {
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

function render() {
  const valid = fields.every(field => field.validity.valid);
  for (const field of fields) field.setAttribute('aria-invalid', String(!field.validity.valid));
  download.disabled = !valid || exporting;
  context?.clearRect(0, 0, canvas.width, canvas.height);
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
  if (beam) {
    try { storage.setItem(key, JSON.stringify(beam)); } catch {}
  }
});
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (exporting) return;
  const beam = render();
  if (!beam) return;
  exporting = download.disabled = true;
  status.textContent = 'ビームを作成中…';
  try {
    const buffer = await makeBeam(beam);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([buffer], {type: 'model/stl'}));
    link.download = `Tileform_Technic_Beam_${beam.holes}-holes_${beam.diameter}mm_${beam.thickness}mm.stl`;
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
    download.disabled = fields.some(field => !field.validity.valid);
  }
});

render();
