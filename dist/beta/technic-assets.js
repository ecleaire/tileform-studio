export const partWidth = 7.8;
export const presets = new Set(['two-rounded','one-rounded','square']);
export const boreDiameter = piece => piece.bore==='horizontal' ? 4.9 : 5;
export function modelFile(piece) {
  const axis = piece.bore==='horizontal' ? 'horizontal' : 'vertical';
  return `technic-1l-${piece.shape}-${axis}-d${boreDiameter(piece).toFixed(2)}mm-v1.5.0.stl`;
}
const buffers = new Map();

export function loadTechnicSTL(filename) {
  if (!buffers.has(filename)) {
    const request = fetch(new URL(`./assets/${filename}`, import.meta.url)).then(async response => {
      if (!response.ok) throw Error(`Could not load ${filename}`);
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength < 84 || buffer.byteLength !== 84 + new DataView(buffer).getUint32(80,true) * 50) {
        throw Error(`Invalid STL: ${filename}`);
      }
      return buffer;
    }).catch(error => {
      buffers.delete(filename);
      throw error;
    });
    buffers.set(filename, request);
  }
  return buffers.get(filename);
}
