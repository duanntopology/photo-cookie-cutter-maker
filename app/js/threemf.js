// Minimal 3MF writer (core spec only): one mesh object, millimetres, metadata block.
// Produces a Blob. Uses the browser's deflate when available, otherwise stores uncompressed.

const M3MF_NS = 'urn:3mf-manager:1';
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function modelXml(positions, indices, name, core, extra) {
  const out = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>\n');
  out.push(`<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m3mf="${M3MF_NS}">\n`);
  for (const [key, v] of Object.entries(core)) if (v) out.push(` <metadata name="${key}" preserve="1" type="xs:string">${esc(v)}</metadata>\n`);
  for (const [key, v] of Object.entries(extra)) if (v) out.push(` <metadata name="m3mf:${key}" preserve="1" type="xs:string">${esc(v)}</metadata>\n`);
  out.push(` <resources>\n  <object id="1" name="${esc(name)}" type="model">\n   <mesh>\n    <vertices>\n`);
  const n = (v) => { const s = v.toFixed(4); return s === '-0.0000' ? '0.0000' : s; };
  let chunk = [];
  for (let i = 0; i < positions.length; i += 3) {
    chunk.push(`<vertex x="${n(positions[i])}" y="${n(positions[i + 1])}" z="${n(positions[i + 2])}"/>`);
    if (chunk.length === 4096) { out.push(chunk.join('\n') + '\n'); chunk = []; }
  }
  out.push(chunk.join('\n') + '\n    </vertices>\n    <triangles>\n');
  chunk = [];
  for (let i = 0; i < indices.length; i += 3) {
    chunk.push(`<triangle v1="${indices[i]}" v2="${indices[i + 1]}" v3="${indices[i + 2]}"/>`);
    if (chunk.length === 4096) { out.push(chunk.join('\n') + '\n'); chunk = []; }
  }
  out.push(chunk.join('\n') + '\n    </triangles>\n   </mesh>\n  </object>\n </resources>\n');
  out.push(' <build>\n  <item objectid="1"/>\n </build>\n</model>\n');
  return out.join('');
}

const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>';
const RELS = '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>';

let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) { let c = i; for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[i] = c >>> 0; }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function deflateRaw(bytes) {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const cs = new CompressionStream('deflate-raw');
    const stream = new Blob([bytes]).stream().pipeThrough(cs);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch (e) { return null; }
}

async function zip(files) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const [name, text] of files) {
    const raw = enc.encode(text), nameB = enc.encode(name);
    const crc = crc32(raw);
    const comp = raw.length > 512 ? await deflateRaw(raw) : null;
    const data = comp || raw, method = comp ? 8 : 0;
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, method, true);
    lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true); lh.setUint32(22, raw.length, true); lh.setUint16(26, nameB.length, true); lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), nameB, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, method, true);
    ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true); ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true); ch.setUint32(24, raw.length, true); ch.setUint16(28, nameB.length, true);
    ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), nameB);
    offset += 30 + nameB.length + data.length;
  }
  const cSize = central.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'model/3mf' });
}

// meta: { title, designer, description, application, project, materials, printer, status, version, license }
export async function make3mf(positions, indices, meta) {
  const today = new Date();
  const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const core = {
    Title: meta.title,
    Designer: meta.designer,
    Description: meta.description,
    Copyright: meta.designer ? `(c) ${today.getFullYear()} ${meta.designer}` : '',
    LicenseTerms: meta.designer ? (meta.license || 'All rights reserved') : '',
    CreationDate: iso,
    Application: meta.application,
  };
  const extra = { Project: meta.project, Materials: meta.materials, Printer: meta.printer, Status: meta.status, Version: meta.version };
  const xml = modelXml(positions, indices, meta.title, core, extra);
  return zip([['[Content_Types].xml', CONTENT_TYPES], ['_rels/.rels', RELS], ['3D/3dmodel.model', xml]]);
}
