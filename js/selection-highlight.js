// Shader for the trail rings.
//
// Each ring is a rectangular border around an image, drawn as a quad that
// hovers a hair in front of the (opaque) image, so only the part extending past
// the image outline is visible. It is a wide soft glow in world units, and one
// material is shared by every ring so the whole active trail reads as one
// halo — the focused image included, since it is usually the one just added.
// The colour is the accent token of the UI, passed in by the caller.
import * as THREE from 'three';
import { S } from './state.js';

const VERTEX_SHADER = `
varying vec2 vUv;
varying vec2 vHalfSize;
void main() {
  vUv = uv;
  // The geometry is a unit plane, so the instance matrix's column lengths are
  // the quad's world width and height. Passing them down lets the border keep
  // a constant thickness no matter how the quad is stretched.
  vHalfSize = vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz)) * 0.5;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`;

const FRAGMENT_SHADER_TRAIL = `
varying vec2 vUv;
varying vec2 vHalfSize;
uniform vec3 uColor;   // ring color
uniform float uOpacity; // peak alpha at the outer edge
uniform float uFade;    // world units the glow reaches inward from the edge
uniform float uTime;    // seconds, reserved for a pulse

void main() {
  // Distance to the nearest edge, in world units. A rectangular field rather
  // than a radial one, so images of any aspect get the same even border
  // instead of an ellipse squashed to fit.
  vec2 p = abs(vUv - 0.5) * 2.0 * vHalfSize;
  float edge = min(vHalfSize.x - p.x, vHalfSize.y - p.y);

  // 1 at the outer edge, fading to 0 uFade units inside.
  float ring = 1.0 - smoothstep(0.0, uFade, edge);

  gl_FragColor = vec4(uColor, ring * uOpacity);
}
`;

function makeMaterial(fragmentShader, uniforms) {
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERTEX_SHADER,
    fragmentShader,
    side: THREE.DoubleSide,
    transparent: true,
    // The ring writes depth even though it is transparent, so a ring further
    // back is depth-rejected instead of blending through this one: the halo of
    // the active trail stays a single readable outline rather than a stack of
    // overlapping quads.
    depthWrite: true,
  });
}

// `margin` is the per-side gap in world units between the image's outline and
// the quad's edge, matching the value passed to `placeRing()`: the glow is a
// ramp that starts at the quad's edge and reaches zero `2 * margin` inward, so
// it peaks exactly on the image outline.
// `color` is a CSS colour string or hex: the caller passes the UI's accent.
export function createTrailRingMaterial({ color = '#000000', margin = 0.4 } = {}) {
  return makeMaterial(FRAGMENT_SHADER_TRAIL, {
    uColor:   { value: new THREE.Color(color) },
    uOpacity: { value: 1.0 },
    uFade:    { value: margin * 2 },
    uTime:    { value: 0 },
  });
}

// Called every frame from updateTrailAndSelection so the trail rings can pulse.
export function updateSelectionHighlightTime() {
  const t = performance.now() / 1000;
  for (const mesh of [S.selectionHighlightMesh]) {
    const mat = mesh && mesh.material;
    if (mat && mat.uniforms && mat.uniforms.uTime) {
      mat.uniforms.uTime.value = t;
    }
  }
}
