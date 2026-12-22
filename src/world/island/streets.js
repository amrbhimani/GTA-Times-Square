import * as THREE from 'three';
import { offMirror } from '../sunshadow.js';

function trace(g, p) {
  g.beginPath(); g.moveTo(p[0], p[1]);
  for (let i = 2; i < p.length; i += 2) g.lineTo(p[i],p[i+1]);
}

// The texture encodes surface boundaries only. All the colour, roughness,
// normal maps, wetness and reflections come from the same materials as Midtown.
export function surfaceTile(G, x, z, size, geometry, roads, parks) {
  const map = G.level.island;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size * 3;
  const g = canvas.getContext('2d');
  g.setTransform(3,0,0,3,-3*x,-3*z);
  trace(g,map.coast); g.clip();
  g.fillStyle = '#f00'; g.fillRect(x,z,size,size);
  g.fillStyle = '#00f';
  for (const p of parks) { trace(g,p); g.fill(); }
  g.strokeStyle = '#0f0'; g.lineJoin = g.lineCap = 'round';
  for (const road of roads) {
    g.lineWidth = road.width; trace(g,road.p); g.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.anisotropy = 4;
  const group = new THREE.Group();
  group.name = 'Manhattan terrain';
  const surfaces = ['sidewalk_concrete','asphalt_wet','leaves'];
  for (let i = 0; i < surfaces.length; i++) {
    if ((i === 1 && !roads.length) || (i === 2 && !parks.length)) continue;
    const original = G.mats.get(surfaces[i]), material = original.clone();
    material.alphaMap = texture; material.alphaTest = .49;
    // Preserve the existing PBR shader hook and use a different channel for
    // each layer. A small overlap covers antialiased crossings of the masks.
    material.onBeforeCompile = shader => {
      original.onBeforeCompile(shader);
      shader.fragmentShader = shader.fragmentShader.replace('#include <alphamap_fragment>',
        `diffuseColor.a *= texture2D(alphaMap, vAlphaMapUv)[${i}];`);
    };
    material.customProgramCacheKey = () => original.customProgramCacheKey() + 'island-mask-' + i;
    const mesh = new THREE.Mesh(geometry,material);
    mesh.name = 'Manhattan ' + surfaces[i]; mesh.receiveShadow = true;
    mesh.renderOrder = -i;
    offMirror(G,mesh); group.add(mesh);
  }
  return {group,dispose() {
    group.removeFromParent(); group.children.forEach(o => o.material.dispose());
    texture.dispose(); geometry.dispose();
  }};
}

