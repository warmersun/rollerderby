import * as THREE from 'three';

type Track = <T extends { dispose(): void }>(resource: T) => T;

function paint(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d')!);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return map;
}

// Front projection in millimetres, with the origin between the eyes.
function faceTexture(skin: THREE.Color) {
  return paint(512, 512, (ctx) => {
    ctx.fillStyle = skin.getStyle();
    ctx.fillRect(0, 0, 512, 512);
    ctx.translate(256, 256);
    ctx.scale(2, 2);
    const fill = (color: string, path: string) => {
      ctx.fillStyle = color;
      ctx.fill(new Path2D(path));
    };
    const ink = '#311b20';
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.scale(side, 1);
      const blush = ctx.createRadialGradient(53, 26, 1, 53, 26, 32);
      blush.addColorStop(0, '#e3574c51');
      blush.addColorStop(1, '#e3574c00');
      ctx.fillStyle = blush;
      ctx.fillRect(20, -7, 66, 66);
      // Lifted brows, upper lash line and smiling lower lids.
      fill('#502e26', 'M16 -17 Q17 -26 36 -29 Q52 -31 65 -17 Q49 -24 39 -23 Q27 -22 16 -17');
      fill('#9c4e3655', 'M14 2 Q30 -22 58 -8 L63 -2 Q37 -13 14 2');
      const eye = new Path2D('M15 3 Q33 -16 57 0 Q40 9 15 3');
      ctx.fillStyle = '#fff6e8';
      ctx.fill(eye);
      ctx.save();
      ctx.clip(eye);
      for (const [x, y, r, c] of [[35, 0, 10, ink], [35, 0, 8, '#85411c'], [35, -1, 6, '#1e1017'], [35 - side * 3, -3, 2.6, 'white']] as const) {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = c;
        ctx.fill();
      }
      ctx.restore();
      fill(ink, 'M14 4 Q29 -17 53 -5 L62 -8 L56 -3 L65 -4 Q62 0 55 1 Q34 -13 14 4');
      fill('#85402999', 'M22 5 Q43 8 54 2 Q45 11 22 5 M50 10 L62 6 Q57 10 50 10');
      fill('#9f59454d', 'M26 10 Q45 15 56 8 Q42 18 26 10 M57 3 L69 1 L60 4');
      fill('#813f32', 'M5 35 Q12 28 18 34 L14 34 Z');
      fill('#903f3266', 'M25 34 Q46 40 48 55 Q45 44 25 34');
      ctx.restore();
    }
    ctx.scale(1.06, 1);
    fill('#a84941', 'M-42 51 Q-25 51 -7 47 L0 49 L8 47 Q33 50 42 49 Q5 102 -42 51');
    fill('#491830', 'M-41 51 Q-4 56 41 49 Q3 89 -41 51');
    fill('#fffaf0', 'M-35 52 Q0 55 35 50 L26 59 Q0 65 -26 60 Z');
    fill('#9954db', 'M-27 61 Q3 64 27 59 Q2 79 -27 61');
    fill('#ffbaa1', 'M-12 73 Q1 75 12 72 Q2 78 -12 73');
  });
}

function faceGeometry() {
  const geo = new THREE.SphereGeometry(1, 80, 56, -Math.PI / 2);
  const { position, uv } = geo.attributes;
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i) * 103;
    const y = position.getY(i) * 122;
    const front = position.getZ(i);
    let z = front * 108;
    if (front > 0) {
      // Round cheeks, a soft nose bridge and a chin that projects below the smile.
      const bump = (cx: number, cy: number, w: number, h: number) =>
        Math.exp(-(((Math.abs(x) - cx) / w) ** 2 + ((y - cy) / h) ** 2));
      z += 9 * bump(0, -4, 13, 33) + 16 * bump(0, -25, 17, 13)
        + 6 * bump(14, -29, 9, 7) + 7 * bump(53, -27, 26, 20)
        + 20 * bump(0, -89, 56, 35) - 5 * bump(36, 0, 23, 13);
    }
    position.setXYZ(i, x / 1000, y / 1000, z / 1000);
    // Sample plain skin behind each ear without stretching the face across the seam.
    const u = front >= 0 ? 0.5 + x / 256 : Math.round(uv.getX(i));
    uv.setXY(i, u, 0.5 + y / 256);
  }
  geo.computeVertexNormals();
  return geo;
}

function helmetTexture() {
  return paint(1024, 384, (ctx) => {
    ctx.fillStyle = '#090a10';
    ctx.fillRect(0, 0, 1024, 384);
    // The UV seam is at the back. Both halves meet above the rear jammer star.
    for (const edge of [0, 1024]) {
      const colors = ['#ff2339', '#ff7900', '#ffe500', '#13dc65', '#00aeff', '#9745ff'];
      colors.forEach((color, i) => {
        ctx.beginPath();
        ctx.ellipse(edge, 384, 224 - i * 16, 330 - i * 20, 0, Math.PI, Math.PI * 2);
        ctx.strokeStyle = color;
        ctx.lineWidth = 21;
        ctx.stroke();
      });
    }
    ctx.lineJoin = 'round';
    const sticker = (shape: string, color: string, border = 6) => {
      const path = new Path2D(shape);
      ctx.lineWidth = border;
      ctx.strokeStyle = '#fffaf2';
      ctx.stroke(path);
      ctx.fillStyle = color;
      ctx.fill(path);
    };
    // Red lips at the brow, two-scoop ice cream, lightning and flower decals.
    sticker('M480 338 L501 317 L512 321 L523 317 L544 338 Q514 381 480 338Z', '#ff3136');
    ctx.fillStyle = '#630f24';
    ctx.fill(new Path2D('M490 338 Q512 342 534 338 Q512 353 490 338'));
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(512, 0);
      ctx.scale(side, 1);
      ctx.translate(86, 259);
      ctx.rotate(0.23);
      if (side === 1) {
        sticker('M-20 0 L1 77 L21 0Z', '#ffb451');
        sticker('M-22 -22 C-35 -82 35 -82 21 -22Z', '#ff6fa3');
        sticker('M-28 3 C-30 -49 30 -49 28 3 Q19 13 10 5 Q0 15 -10 5 Q-22 14 -28 3Z', '#52ceff');
      } else {
        sticker('M-31 29 L-11 -40 L13 -34 L15 4 L40 27 L31 42 L-31 42Z', '#29c8ef');
        sticker('M-27 49 a10 10 0 1 0 20 0 a10 10 0 1 0 -20 0 M12 49 a10 10 0 1 0 20 0 a10 10 0 1 0 -20 0', '#ff548b');
      }
      ctx.restore();
      ctx.save();
      ctx.translate(512 + side * 155, 232);
      ctx.rotate(side * 0.18);
      sticker('M0 -55 L-27 7 L-6 7 L-20 61 L31 -16 L7 -16 L27 -55Z', '#ffcf1a');
      ctx.restore();
      for (const [dx, y, color] of [[44, 211, '#ff8bcc'], [89, 151, '#1edce2'], [164, 329, '#f65d87']] as const) {
        ctx.save();
        ctx.translate(512 + dx * side, y);
        for (let i = 0; i < 5; i++) {
          ctx.rotate(Math.PI * 0.4);
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(0, 11, 8, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = '#ffda21';
        ctx.beginPath();
        ctx.arc(0, 0, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
    ctx.fillStyle = '#252631';
    ctx.fillRect(0, 371, 1024, 13);
  });
}

function helmetGeometry() {
  // Use an open sphere so Three.js keeps both triangles of each rim segment.
  const rows = 24;
  const geo = new THREE.SphereGeometry(1, 64, rows, -Math.PI / 2, 2 * Math.PI, 0, Math.PI / 2);
  const { position, uv } = geo.attributes;
  for (let i = 0; i < position.count; i++) {
    const angle = (uv.getX(i) - 0.5) * 2 * Math.PI;
    // Keep the brow above the eyes and extend the back down over the nape.
    const rim = 1.68 - 0.33 * Math.cos(angle) - 0.08 * Math.cos(2 * angle);
    const theta = rim * Math.min(1, (1 - uv.getY(i)) * rows / (rows - 1));
    // Fold the last row inward to form a solid black lip above the forehead.
    const radius = Math.sin(theta) * (uv.getY(i) === 0 ? 0.61 : 1);
    uv.setY(i, Math.max(0, (uv.getY(i) * rows - 1) / (rows - 1)));
    position.setXYZ(i, 0.133 * radius * Math.sin(angle),
      0.018 + 0.136 * Math.cos(theta), -0.008 + 0.145 * radius * Math.cos(angle));
  }
  geo.computeVertexNormals();
  return geo;
}

export function addPlayerHead(head: THREE.Group, skin: THREE.MeshStandardMaterial, track: Track) {
  const material = (color: number) => track(new THREE.MeshStandardMaterial({ color, roughness: 0.74 }));
  const add = (geometry: THREE.BufferGeometry, mat: THREE.Material) => {
    const mesh = new THREE.Mesh(geometry, mat);
    mesh.castShadow = true;
    head.add(mesh);
    return mesh;
  };
  const face = track(new THREE.MeshStandardMaterial({ map: track(faceTexture(skin.color)), roughness: 0.78 }));
  add(track(faceGeometry()), face);
  const map = track(helmetTexture());
  const shell = track(new THREE.MeshStandardMaterial({
    map, roughness: 0.24, metalness: 0.16,
    emissiveMap: map, emissive: 0xffffff, emissiveIntensity: 0.38,
  }));
  add(track(helmetGeometry()), shell);

  const round = track(new THREE.SphereGeometry(1, 16, 12));
  const hair = material(0x3c241e);
  const chestnut = material(0x613928);
  const strap = material(0x16131a);
  const tube = (points: number[][], radius: number, mat: THREE.Material, taper = false) => {
    const curve = new THREE.CatmullRomCurve3(points.map(([x, y, z]) => new THREE.Vector3(x, y, z)));
    const geo = track(new THREE.TubeGeometry(curve, 18, radius, 7));
    if (taper) {
      const { position, normal, uv } = geo.attributes;
      const point = new THREE.Vector3();
      const axis = new THREE.Vector3();
      for (let i = 0; i < position.count; i++) {
        point.fromBufferAttribute(position, i);
        point.addScaledVector(axis.fromBufferAttribute(normal, i), -radius * uv.getX(i) ** 3);
        position.setXYZ(i, point.x, point.y, point.z);
      }
    }
    add(geo, mat);
  };
  const nape = add(round, hair);
  nape.position.set(0, -0.036, -0.074);
  nape.scale.set(0.106, 0.078, 0.076);
  for (const s of [-1, 1]) {
    const ear = add(round, skin);
    ear.position.set(s * 0.103, -0.023, 0);
    ear.scale.set(0.016, 0.029, 0.02);
    tube([[s * 0.119, 0.027, 0.044], [s * 0.101, -0.052, 0.029],
      [s * 0.064, -0.094, 0.031], [s * 0.018, -0.12, 0.041], [-s * 0.002, -0.121, 0.041]], 0.007, strap);
    tube([[s * 0.115, 0.004, -0.062], [s * 0.112, -0.045, -0.023],
      [s * 0.099, -0.055, 0.028]], 0.006, strap);
    // Short, loose curls gathered low behind the ears.
    for (let i = 0; i < 4; i++) {
      const x = s * (0.018 + i * 0.023);
      const z = -0.14 + i * 0.019;
      const y = -0.131 + (i % 2) * 0.021;
      const lock = add(round, i % 2 ? hair : chestnut);
      lock.position.set(x, -0.084, z);
      lock.scale.set(0.036, 0.056, 0.039);
      lock.rotation.x = 0.46;
      tube([[x, -0.05, z], [x + s * 0.024, -0.08, z - 0.039],
        [x + s * 0.008, y, z - 0.056], [x + s * 0.042, y - 0.006, z - 0.053],
        [x + s * 0.053, y + 0.021, z - 0.06]], 0.014, i % 2 ? chestnut : hair, true);
    }
  }
  const buckle = add(track(new THREE.BoxGeometry(0.022, 0.018, 0.018)), material(0xde2724));
  buckle.position.set(0.075, -0.084, 0.032);
  buckle.rotation.z = 0.8;
}
