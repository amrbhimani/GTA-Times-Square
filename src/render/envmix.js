// Two filtered environment maps averaged into a third, turned to where the sun is. The clock (src/core/tod.js) moves
// the light a little at a time, and filtering a new map from the sky each time would stall frames; filtering is linear,
// so the average of two filtered maps is the filtered map of their average. Every mip level is copied the same way
// three's PMREMGenerator writes it: a box seen from inside, face by face.
import * as THREE from 'three';

export function createEnvMix(renderer, like) {
  const size = like.image[0].width, levels = like.mipmaps.length;
  if (!like.isCubeTexture || !levels) throw Error('envmix: expected a filtered cube map from PMREMGenerator');
  const target = new THREE.WebGLCubeRenderTarget(size, { minFilter: like.minFilter, magFilter: like.magFilter, generateMipmaps: false, type: like.type, colorSpace: like.colorSpace, depthBuffer: false });
  for (let l = 0; l < levels; l++) target.texture.mipmaps.push({ width: size >> l, height: size >> l });
  target.texture.name = 'env_mix'; target.texture.isPMREMTexture = true;
  const uniforms = { tA: { value: null }, tB: { value: null }, uGain: { value: new THREE.Vector2() }, uTurnA: { value: new THREE.Vector2(1, 0) }, uTurnB: { value: new THREE.Vector2(1, 0) }, uLod: { value: 0 } };
  const box = new THREE.Mesh(new THREE.BoxGeometry(5, 5, 5), new THREE.ShaderMaterial({
    name: 'env_mix', uniforms, vertexShader: THREE.ShaderChunk.cube_vert, side: THREE.BackSide, blending: THREE.NoBlending, depthTest: false, depthWrite: false, toneMapped: false,
    fragmentShader: /* glsl */`
      varying vec3 vWorldDirection;
      uniform samplerCube tA; uniform samplerCube tB; uniform vec2 uGain; uniform vec2 uTurnA; uniform vec2 uTurnB; uniform float uLod;
      vec3 turned( vec3 d, vec2 t ) { return vec3( d.x * t.x + d.z * t.y, d.y, d.z * t.x - d.x * t.y ); }
      void main() {
        vec3 d = normalize( vWorldDirection );
        gl_FragColor = vec4( textureLod( tA, turned( d, uTurnA ), uLod ).rgb * uGain.x + textureLod( tB, turned( d, uTurnB ), uLod ).rgb * uGain.y, 1.0 );
      }`,
  }));
  const camera = new THREE.CubeCamera(1, 10, target);
  return {
    texture: target.texture,
    // a and b were filtered with their sun at azimuth 0; in the result it is at azA and azB
    draw(a, gainA, azA, b, gainB, azB) {
      uniforms.tA.value = a; uniforms.tB.value = b; uniforms.uGain.value.set(gainA, gainB); uniforms.uTurnA.value.set(Math.cos(azA), Math.sin(azA)); uniforms.uTurnB.value.set(Math.cos(azB), Math.sin(azB));
      for (let l = 0; l < levels; l++) {
        uniforms.uLod.value = l; camera.activeMipmapLevel = l;
        target.viewport.set(0, 0, size >> l, size >> l);
        camera.update(renderer, box);
      }
      target.viewport.set(0, 0, size, size);
    },
  };
}
