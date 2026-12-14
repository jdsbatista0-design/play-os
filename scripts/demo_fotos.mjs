// Fotos ilustrativas para o catálogo de decoração do banco DEMO (só para demonstração local).
// Desenha balões simples (sem bibliotecas) e devolve PNG em data URL: foto (640 px) e miniatura (320 px).
// No sistema de verdade a equipe usa as fotos reais das decorações da Play.
import zlib from 'node:zlib';

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function bloco(tipo, dados) {
  const len = Buffer.alloc(4); len.writeUInt32BE(dados.length);
  const td = Buffer.concat([Buffer.from(tipo, 'ascii'), dados]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function pngRGB(w, h, px) {
  const linha = w * 3;
  const raw = Buffer.alloc((linha + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (linha + 1)] = 0; px.copy(raw, y * (linha + 1) + 1, y * linha, (y + 1) * linha); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), bloco('IHDR', ihdr), bloco('IDAT', zlib.deflateSync(raw, { level: 9 })), bloco('IEND', Buffer.alloc(0))]);
}

const COR = {
  rosa: [236, 122, 160], dourado: [214, 176, 64], branco: [246, 246, 248], azul: [72, 132, 204], prata: [188, 194, 205],
  lilas: [170, 132, 212], verde: [116, 186, 138], vermelho: [214, 64, 74], preto: [52, 56, 66], nude: [226, 190, 170],
};
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

function tela(w, fundo) {
  const px = Buffer.alloc(w * w * 3);
  for (let i = 0; i < w * w; i++) { px[i * 3] = fundo[0]; px[i * 3 + 1] = fundo[1]; px[i * 3 + 2] = fundo[2]; }
  return px;
}
function misturar(px, w, x, y, cor, a) {
  if (x < 0 || y < 0 || x >= w || y >= w || a <= 0) return;
  const i = (y * w + x) * 3;
  for (let k = 0; k < 3; k++) px[i + k] = Math.round(px[i + k] * (1 - a) + cor[k] * a);
}
function disco(px, w, cx, cy, r, cor, alfa = 1) {
  const x0 = Math.max(0, Math.floor(cx - r - 1)), x1 = Math.min(w - 1, Math.ceil(cx + r + 1));
  const y0 = Math.max(0, Math.floor(cy - r - 1)), y1 = Math.min(w - 1, Math.ceil(cy + r + 1));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      const cob = Math.min(1, Math.max(0, r - d + 0.5));
      if (cob > 0) misturar(px, w, x, y, cor, cob * alfa);
    }
  }
}
function balao(px, w, cx, cy, r, cor) {
  const escuro = cor.map((c) => Math.round(c * 0.8));
  const claro = cor.map((c) => Math.round(c + (255 - c) * 0.55));
  disco(px, w, cx, cy, r, escuro);
  disco(px, w, cx - r * 0.06, cy - r * 0.06, r * 0.9, cor);
  disco(px, w, cx - r * 0.36, cy - r * 0.38, r * 0.2, claro, 0.9);
}
function linha(px, w, xa, ya, xb, yb, cor, esp = 1.2) {
  const x0 = Math.max(0, Math.floor(Math.min(xa, xb) - esp - 1)), x1 = Math.min(w - 1, Math.ceil(Math.max(xa, xb) + esp + 1));
  const y0 = Math.max(0, Math.floor(Math.min(ya, yb) - esp - 1)), y1 = Math.min(w - 1, Math.ceil(Math.max(ya, yb) + esp + 1));
  const dx = xb - xa, dy = yb - ya, L2 = dx * dx + dy * dy || 1;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const t = Math.max(0, Math.min(1, ((x + 0.5 - xa) * dx + (y + 0.5 - ya) * dy) / L2));
      const d = Math.hypot(x + 0.5 - (xa + t * dx), y + 0.5 - (ya + t * dy));
      const cob = Math.min(1, Math.max(0, esp - d + 0.5));
      if (cob > 0) misturar(px, w, x, y, cor, cob * 0.8);
    }
  }
}
function retangulo(px, w, x0, y0, x1, y1, cor) {
  for (let y = Math.max(0, Math.round(y0)); y < Math.min(w, Math.round(y1)); y++) {
    for (let x = Math.max(0, Math.round(x0)); x < Math.min(w, Math.round(x1)); x++) misturar(px, w, x, y, cor, 1);
  }
}

// Cenas desenhadas numa grade de 640 e escaladas para o tamanho pedido
const CENAS = {
  arco(px, w, s, cores, r) {
    retangulo(px, w, 0, 520 * s, w, w, [222, 214, 206]);
    for (let i = 0; i <= 46; i++) {
      const ang = Math.PI - (i / 46) * Math.PI;
      const raio = (16 + r() * 22) * s;
      const cx = (320 + Math.cos(ang) * 230 + (r() - 0.5) * 34) * s;
      const cy = (520 - Math.sin(ang) * 300 + (r() - 0.5) * 34) * s;
      balao(px, w, cx, cy, raio, cores[i % cores.length]);
    }
  },
  painel(px, w, s, cores, r) {
    retangulo(px, w, 0, 560 * s, w, w, [222, 214, 206]);
    for (let y = 120; y <= 520; y += 34) {
      for (let x = 110; x <= 530; x += 34) balao(px, w, (x + (r() - 0.5) * 12) * s, (y + (r() - 0.5) * 12) * s, (17 + r() * 6) * s, cores[Math.floor(r() * cores.length)]);
    }
  },
  coluna(px, w, s, cores, r) {
    retangulo(px, w, 250 * s, 575 * s, 390 * s, 600 * s, [120, 120, 128]);
    for (let y = 560; y >= 170; y -= 30) {
      const c = cores[Math.floor((560 - y) / 30) % cores.length];
      for (const dx of [-36, 0, 36]) balao(px, w, (320 + dx + (r() - 0.5) * 6) * s, y * s, 24 * s, c);
    }
    balao(px, w, 320 * s, 120 * s, 56 * s, cores[0]);
  },
  buque(px, w, s, cores, r) {
    const base = [320 * s, 560 * s];
    const pos = [[320, 150], [250, 200], [390, 200], [210, 280], [430, 280], [290, 270], [355, 285]];
    for (const [x, y] of pos) linha(px, w, x * s, (y + 46) * s, base[0], base[1], [150, 150, 160], 1.1 * Math.max(1, s));
    pos.forEach(([x, y], i) => balao(px, w, x * s, y * s, (44 + r() * 10) * s, cores[i % cores.length]));
    retangulo(px, w, 300 * s, 555 * s, 340 * s, 590 * s, [96, 96, 108]);
  },
  centro_mesa(px, w, s, cores, r) {
    retangulo(px, w, 0, 540 * s, w, w, [214, 200, 186]);
    retangulo(px, w, 70 * s, 528 * s, 570 * s, 545 * s, [182, 162, 140]);
    const pos = [[300, 300], [345, 290], [322, 255], [280, 340], [365, 335]];
    for (const [x, y] of pos) linha(px, w, x * s, (y + 26) * s, 320 * s, 505 * s, [150, 150, 160], 1 * Math.max(1, s));
    pos.forEach(([x, y], i) => balao(px, w, x * s, y * s, 26 * s, cores[i % cores.length]));
    retangulo(px, w, 296 * s, 500 * s, 344 * s, 530 * s, [235, 235, 238]);
  },
  bubble(px, w, s, cores, r) {
    disco(px, w, 320 * s, 280 * s, 190 * s, [255, 255, 255], 0.55);
    disco(px, w, 320 * s, 280 * s, 186 * s, [240, 244, 250], 0.35);
    for (let i = 0; i < 9; i++) balao(px, w, (240 + r() * 160) * s, (210 + r() * 150) * s, (24 + r() * 10) * s, cores[i % cores.length]);
    disco(px, w, 240 * s, 180 * s, 28 * s, [255, 255, 255], 0.7);
    linha(px, w, 320 * s, 470 * s, 320 * s, 600 * s, [150, 150, 160], 1.4 * Math.max(1, s));
  },
};

export function fotoDecorDemo(cena, nomesCores, seed = 7) {
  const cores = nomesCores.map((c) => COR[c] || COR.branco);
  const gerar = (w) => {
    const px = tela(w, [238, 241, 245]);
    (CENAS[cena] || CENAS.buque)(px, w, w / 640, cores, rng(seed));
    return 'data:image/png;base64,' + pngRGB(w, w, px).toString('base64');
  };
  return { foto: gerar(640), foto_mini: gerar(320) };
}
