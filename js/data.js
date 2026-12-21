// Loads and merges the catalog, atlas sheets, captions and search index into
// the shared state, and builds the instanced image mesh.
import * as THREE from 'three';
import { S, IMAGE_SIZE } from './state.js';
import { recalculateTargets, snapToLayout } from './scene.js';
import { t } from './i18n.js';
import { dataPath, SET } from './sets.js';

// Bound to uHiresTexture whenever no high-res original is active. Binding a
// real 1x1 texture (rather than null) keeps the sampler valid, so the atlas
// branch of the shader can never end up reading a freed texture unit.
export const HIRES_PLACEHOLDER = new THREE.DataTexture(
  new Uint8Array([0, 0, 0, 255]), 1, 1
);
HIRES_PLACEHOLDER.needsUpdate = true;

// ---------------------------------------------------------------------------
// Authored metadata helpers
// ---------------------------------------------------------------------------

/** Author-written keywords from IPTC IIM, falling back to XMP, as an array. */
export function authoredKeywords(metadata) {
  const iptc = (metadata && metadata.iptc) || {};
  const xmp = (metadata && metadata.xmp) || {};
  const raw = iptc.keywords || xmp.keywords || [];
  return Array.isArray(raw) ? raw : [raw];
}

// A scanned archive carries no date of its own — EXIF says when the scan was
// made — so the era lives in the keyword list as a bare year ("1940", "1700").
const ERA_TOKEN = /^(?:ca\.?\s*)?((?:1[0-9]|20)\d{2})s?$/i;

/**
 * Split an authored keyword list into the years it encodes and the keywords
 * proper. The years are a date field, not keywords, and the info panel shows
 * them as such.
 *
 * @returns {{years: number[], keywords: string[]}} Years ascending, keywords
 *          de-duplicated case-insensitively and in authored order.
 */
export function splitEraKeywords(keywords) {
  const years = [];
  const rest = [];
  const seen = new Set();

  for (const raw of keywords) {
    const keyword = String(raw).trim();
    if (!keyword) continue;

    const match = ERA_TOKEN.exec(keyword);
    if (match) {
      const year = Number(match[1]);
      if (!years.includes(year)) years.push(year);
      continue;
    }

    const key = keyword.toLocaleLowerCase('it');
    if (seen.has(key)) continue;
    seen.add(key);
    rest.push(keyword);
  }

  years.sort((a, b) => a - b);
  return { years, keywords: rest };
}

/** Earliest year the archive gives an image, or null when it gives none. */
function imageYear(metadata) {
  const { years } = splitEraKeywords(authoredKeywords(metadata));
  return years.length ? years[0] : null;
}

/**
 * Fail loudly when the packed atlases cannot be bound by this GPU.
 *
 * Both limits are hard WebGL constraints that otherwise show up as a black
 * viewport or a wall of GL errors: a sheet larger than MAX_TEXTURE_SIZE is
 * refused outright, and every sheet needs its own sampler in the fragment
 * shader (plus one for the focused image's high-res texture), so too many
 * sheets overflows the texture-unit budget.
 */
function assertAtlasFits(numAtlases, atlasSize) {
  const renderer = S.renderer;
  if (!renderer) return;

  const gl = renderer.getContext();
  const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  if (atlasSize > maxSize) {
    throw new Error(
      `Atlas sheets are ${atlasSize}px but this GPU supports at most ${maxSize}px. ` +
      `Repack with: ATLAS_SIZE=${maxSize} python pack.py`
    );
  }

  const maxUnits = gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS);
  if (numAtlases + 1 > maxUnits) {
    throw new Error(
      `${numAtlases} atlas sheets need ${numAtlases + 1} texture units but this ` +
      `GPU has ${maxUnits}. Repack with larger sheets so there are fewer of them: ` +
      `ATLAS_SIZE=${Math.min(maxSize, atlasSize * 2)} python pack.py`
    );
  }
}

/**
 * Replace the loader's animation with a failure message.
 *
 * The overlay is the only thing still on screen while the catalog loads, so it
 * is also the only place an error can land that the viewer will see. Replacing
 * its contents takes the pulsing tiles with it.
 */
function showLoadError(html) {
  const loadingEl = document.getElementById('loading');
  if (loadingEl) loadingEl.innerHTML = html;
}

/**
 * Decode one atlas sheet without blocking the main thread.
 *
 * `createImageBitmap` decodes off-thread, leaving only the GPU upload on the
 * main thread; `TextureLoader` hands three an `<img>` whose JPEG decode happens
 * synchronously inside the first `texImage2D`. three ignores `flipY` for
 * ImageBitmap sources, so the vertical flip is baked in at decode time and
 * `Texture.flipY` is turned off to match.
 *
 * Falls back to the `<img>` path where `createImageBitmap` is missing or
 * refuses the file (`file://`, engines without it).
 */
async function loadAtlasTexture(index) {
  const url = dataPath(`atlases/atlas_${index}.jpg`);
  if (typeof createImageBitmap === 'function') {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      const bitmap = await createImageBitmap(await response.blob(), {
        imageOrientation: 'flipY',
      });
      const texture = new THREE.Texture(bitmap);
      texture.flipY = false;
      texture.needsUpdate = true;
      return texture;
    } catch (error) {
      console.warn(`Atlas ${index}: createImageBitmap failed, using <img>`, error);
    }
  }
  return new THREE.TextureLoader().loadAsync(url);
}

/**
 * Resolve once the browser has had a chance to paint. The timer is the
 * fallback for a hidden tab, where rAF never fires and boot would stall.
 */
function nextFrame() {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 64);
    requestAnimationFrame(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

export async function loadCatalog() {
  try {
    const [landscapeResponse, atlasMetaResponse, captionsResponse, searchResponse, setConfigResponse] = await Promise.all([
      fetch(dataPath('output/landscape_catalog_3d.json')),
      fetch(dataPath('atlases/metadata.json')),
      fetch(dataPath('output/captions.json')).catch(() => null),
      fetch(dataPath('output/search_index.json')).catch(() => null),
      // The set's own presentation choices (which metadata the card shows).
      // Optional: a set that ships no config gets the full card.
      fetch(dataPath('config.json')).catch(() => null)
    ]);

    if (!landscapeResponse.ok || !atlasMetaResponse.ok) {
      showLoadError(`
        <div style="font-size: var(--fs-xl); margin-bottom: 12px;">🖼️</div>
        <div class="error-title" style="color: var(--text); font-size: var(--fs-lg);">${t('error.noCatalogTitle')}</div>
        <div class="error-message" style="margin: 10px auto 16px; max-width: 480px; line-height: var(--lh-body);">
          ${t('error.noCatalogBody')}
        </div>
        <div style="background: var(--bg-fill); border: 1px solid var(--border); padding: 14px 18px; border-radius: 0; font-family: var(--font-mono); font-size: var(--fs-base); text-align: left; max-width: 500px; margin: 0 auto; line-height: var(--lh-body); color: var(--text);">
          <div style="color: var(--text-dim);">${t('error.stepBuild')}</div>
          <div style="color: #15803d;">python backend/build.py --set ${SET}</div>
        </div>
      `);
      return false;
    }

    const landscapeItems = await landscapeResponse.json();
    const atlasMeta = await atlasMetaResponse.json();

    if (!Array.isArray(landscapeItems) || !atlasMeta || !Array.isArray(atlasMeta.items)) {
      throw new Error("Invalid catalog format. Please rebuild with 'python backend/build.py'.");
    }

    const captionItems = captionsResponse && captionsResponse.ok ? await captionsResponse.json().catch(() => []) : [];
    const searchItems = searchResponse && searchResponse.ok ? await searchResponse.json().catch(() => []) : [];
    // A malformed config must not cost the archive its card: the reader in
    // js/info-fields.js validates what it needs and falls back to every field.
    S.setConfig = setConfigResponse && setConfigResponse.ok
      ? await setConfigResponse.json().catch(() => null)
      : null;

    const gridDim = atlasMeta.gridDim || 16;
    // Needed by the shader to inset sampling by exactly one texel. Derived from
    // gridDim when the field is missing, so the two can never disagree.
    const atlasSize = atlasMeta.atlasSize || gridDim * (atlasMeta.tileSize || 256);
    S.gridDim = gridDim;

    const landscapeByFilename = new Map(landscapeItems.map(entry => {
      const filename = entry.url ? entry.url.split('/').pop() : `${entry.id}.jpg`;
      return [filename, entry];
    }));

    const captionByFilename = new Map(captionItems.map(entry => [entry.filename, entry]));
    const searchByFilename = new Map(searchItems.map(entry => [entry.filename, entry]));

    // Scans of the same print are common ("… copia.jpg" next to the original).
    // Two copies share an embedding, so they land on exactly the same point of
    // every projection and read as one image with a doubled outline — and in
    // Parallax they also force the whole layout to scale up. Keep the first
    // copy of each content hash and drop the rest.
    const entries = [];
    const seenHashes = new Set();
    atlasMeta.items.forEach((atlasItem, index) => {
      const match = landscapeByFilename.get(atlasItem.filename) || landscapeItems[index] || {};
      const hash = match.metadata && match.metadata.hash;
      if (hash) {
        if (seenHashes.has(hash)) return;
        seenHashes.add(hash);
      }
      entries.push({ atlasItem, match });
    });

    S.catalogData = entries.map(({ atlasItem, match }) => {
      const caption = captionByFilename.get(atlasItem.filename) || {};
      const search = searchByFilename.get(atlasItem.filename) || {};

      const umapPos3D = match.umapPos3D || { x: 0, y: 0, z: 0 };
      const dinoUmapPos3D = match.dinoUmapPos3D || { x: 0, y: 0, z: 0 };
      const colorPos3D = match.colorPos3D || { x: 0, y: 0, z: 0 };

      return {
        id: atlasItem.id,
        filename: atlasItem.filename,
        umapPos3D,
        umapPos2D: match.umapPos2D || { x: umapPos3D.x, y: 0, z: umapPos3D.z },
        dinoUmapPos3D,
        dinoUmapPos2D: match.dinoUmapPos2D || { x: dinoUmapPos3D.x, y: 0, z: dinoUmapPos3D.z },
        colorPos3D,
        colorPos2D: match.colorPos2D || { x: colorPos3D.x, y: 0, z: colorPos3D.z },
        atlasIndex: atlasItem.atlasIndex,
        uvOffset: atlasItem.uvOffset,
        // Source width/height. 1 keeps pre-letterbox atlases rendering as squares.
        aspect: atlasItem.aspect || 1.0,
        dominantColor: match.dominantColor || { hex: '#808080' },
        metadata: match.metadata || {},
        // Chronological sort key for the grid: the era the archive catalogued
        // the picture under, or null when it carries no year at all.
        year: imageYear(match.metadata),
        caption: caption.caption || match.caption || '',
        keywords: caption.keywords || match.keywords || [],
        tags: caption.tags || match.tags || [],
        alt_captions: caption.alt_captions || match.alt_captions || [],
        caption_confidence: caption.caption_confidence || 0,
        search_text: search.search_text || match.search_text || '',
        search_tokens: search.search_tokens || match.search_tokens || []
      };
    });

    // Load atlas textures. One sheet per atlasIndex; loaded in parallel
    // because they are independent and each is now several MB.
    const numAtlases = Math.max(...S.catalogData.map(i => i.atlasIndex)) + 1;
    assertAtlasFits(numAtlases, atlasSize);

    // The sheets are the whole wait: decoding runs off the main thread, the
    // uploads are spread over a frame each, and the loader animates until the
    // first layout is on screen (js/main.js hides it).
    const atlasTextures = await Promise.all(
      Array.from({ length: numAtlases }, (_, i) => loadAtlasTexture(i))
    );

    // Upload one sheet per frame instead of leaving all of them to the first
    // render: an 8192² sheet is 256 MiB of RGBA, so eleven of them in a single
    // task freeze the page for seconds. The first render then finds every
    // sheet already resident.
    const gl = S.renderer.getContext();
    // three skips UNPACK_FLIP_Y_WEBGL for ImageBitmap sources (the flip is
    // baked in above), which leaves the flag at whatever the previous upload
    // set. Pin it so the pre-flipped sheets are never flipped twice.
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    for (let i = 0; i < atlasTextures.length; i++) {
      S.renderer.initTexture(atlasTextures[i]);
      if (i < atlasTextures.length - 1) await nextFrame();
    }

    // Instanced mesh
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uTextures: { value: atlasTextures },
        uHiresTexture: { value: HIRES_PLACEHOLDER },
        // width / height of the currently bound high-res original. The quad is
        // already shaped to the atlas tile's aspect, so this normally matches
        // and maps 1:1; the frag shader contain-fits when it doesn't.
        uHiresAspect: { value: 1.0 },
        // How far non-results fade toward vec3(0.88) while a search is active (0..1).
        uDimAmount: { value: 0.8 },
        // Distance fog: a linear ramp in view depth toward the viewport colour.
        // Near/far are world depths auto-fitted to the cloud (js/scene.js), so
        // the ramp survives projection-scale changes.
        uFogColor: { value: new THREE.Color(0xffffff) },
        uFogNear: { value: 0 },
        uFogFar: { value: 1 },
        uFogAmount: { value: 0 },
        // Proximity fade: opacity ramps 0 -> 1 between these view depths, so a
        // photo dissolves instead of being clipped through as the camera flies
        // into it.
        uFadeFrom: { value: S.fadeFrom },
        uFadeTo: { value: S.fadeTo }
      },
      vertexShader: `
        attribute vec2 aUvOffset;
        attribute float aAtlasIndex;
        attribute float aUseHires;
        attribute float aAspect;
        attribute float aDim;
        attribute float aTrailOpacity;
        varying vec2 vUv;
        varying vec2 vRawUv;
        varying float vAtlasIndex;
        varying float vUseHires;
        varying float vAspect;
        varying float vDim;
        varying float vTrailOpacity;
        varying float vFogDepth;
        void main() {
          vAtlasIndex = aAtlasIndex;
          vUseHires = aUseHires;
          vRawUv = uv;
          vAspect = aAspect;
          vDim = aDim;
          vTrailOpacity = aTrailOpacity;

          // Contain-fit: the longer side spans the full quad, the shorter one
          // shrinks. Same fractions pack.py used to letterbox into the tile.
          vec2 fit = vec2(min(1.0, aAspect), min(1.0, 1.0 / aAspect));

          // Sample only the region of the tile the image actually occupies,
          // inset by one atlas texel. The inset matters: the letterbox edge is
          // a hard black boundary, and JPEG rings across it.
          const float INSET = ${gridDim}.0 / ${atlasSize}.0;
          vec2 halfFit = fit * 0.5;
          vec2 lo = vec2(0.5) - halfFit + INSET;
          vec2 hi = vec2(0.5) + halfFit - INSET;
          vUv = mix(lo, hi, uv) * (1.0 / ${gridDim}.0) + aUvOffset;

          // Billboard on the GPU. The instance matrix carries translation only,
          // so we transform the quad's centre into view space and then offset by
          // the local XY. In view space the camera looks down -Z, so an XY offset
          // is by definition parallel to the near plane and the quad always faces
          // the viewer — no per-frame CPU rotation, and camera movement alone
          // never dirties the instance buffer.
          vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          mvPosition.xy += position.xy * fit;
          gl_Position = projectionMatrix * mvPosition;

          // View-space depth of the quad's centre. The billboard offset is XY
          // only, so this is the true fog depth for the whole quad.
          vFogDepth = -mvPosition.z;
        }
      `,
      fragmentShader: `
        uniform sampler2D uTextures[${Math.max(numAtlases, 1)}];
        uniform sampler2D uHiresTexture;
        uniform float uHiresAspect;
        uniform float uDimAmount;
        varying vec2 vUv;
        varying vec2 vRawUv;
        varying float vAtlasIndex;
        varying float vUseHires;
        varying float vAspect;
        varying float vDim;
        varying float vTrailOpacity;
        varying float vFogDepth;
        uniform vec3 uFogColor;
        uniform float uFogNear;
        uniform float uFogFar;
        uniform float uFogAmount;
        uniform float uFadeFrom;
        uniform float uFadeTo;
        void main() {
          if (vUseHires > 0.5) {
            // The quad is already shaped to vAspect, so normally the high-res
            // original maps 1:1. Contain-fit anyway to stay correct when the
            // two disagree — e.g. the 256px square fallback in images/.
            vec2 hiresUv = vRawUv;
            float r = uHiresAspect / vAspect;
            if (r > 1.0) {
              hiresUv.y = (hiresUv.y - 0.5) * r + 0.5;
            } else {
              hiresUv.x = (hiresUv.x - 0.5) / r + 0.5;
            }
            if (hiresUv.x < 0.0 || hiresUv.x > 1.0 ||
                hiresUv.y < 0.0 || hiresUv.y > 1.0) discard;
            gl_FragColor = texture2D(uHiresTexture, hiresUv);
          } else {
            int index = int(vAtlasIndex);
            vec4 color = vec4(0.0);
            ${Array.from({ length: numAtlases }, (_, i) => `
              if (index == ${i}) color = texture2D(uTextures[${i}], vUv);
            `).join(' else ')}
            gl_FragColor = color;
          }
          // Search results keep full brightness; everything else fades toward
          // the pale end of the palette (the viewport is light). vDim is only
          // set for instances outside the active search set, so this is a
          // no-op while no search is running.
          gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.88), vDim * uDimAmount);

          // Fog goes last: it is the atmosphere everything sits in, so a search
          // result in the distance still reads as distant.
          float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth) * uFogAmount;
          gl_FragColor.rgb = mix(gl_FragColor.rgb, uFogColor, fogFactor);

          // Proximity fade, applied to opacity rather than colour so the photo
          // genuinely dissolves. Discarding the near-zero tail stops a faded
          // quad from still writing depth and punching a hole in what is behind.
          gl_FragColor.a *= smoothstep(uFadeFrom, uFadeTo, vFogDepth);
          // Trail dimming: while a trail is selected, everything outside it is
          // pushed back by fading it out, which reads as depth rather than as a
          // colour wash. 1 for members and whenever no trail is selected.
          gl_FragColor.a *= vTrailOpacity;
          if (gl_FragColor.a < 0.01) discard;
        }
      `,
      side: THREE.DoubleSide,
      // Needed for the proximity fade. Instances inside one draw call cannot be
      // depth-sorted, so the blend order is instance order; that only shows in
      // the fade band, where the quads are nearest the camera anyway.
      transparent: true
    });

    const count = S.catalogData.length;
    const geometry = new THREE.PlaneGeometry(IMAGE_SIZE, IMAGE_SIZE);
    S.instancedMesh = new THREE.InstancedMesh(geometry, material, count);

    // Animated instance bounds must not use the initial layout for culling.
    S.instancedMesh.frustumCulled = false;

    const uvOffsets = new Float32Array(count * 2);
    const atlasIndices = new Float32Array(count);
    const useHires = new Float32Array(count);
    const dim = new Float32Array(count); // 1 = dimmed (image is not selected)
    // 1 = fully opaque. Lowered for the images outside the trail being viewed.
    const trailOpacity = new Float32Array(count).fill(1);
    const aspects = new Float32Array(count);

    // Half width/height of each quad after the contain-fit. Kept on S so the
    // hit test (scene.js) and the trail ring (trails.js) shape themselves the
    // same way the vertex shader does, instead of each redoing the maths.
    S.quadHalf = new Float32Array(count * 2);

    S.catalogData.forEach((item, i) => {
      const pos = item.umapPos3D;
      S.currentPositions.push(new THREE.Vector3(pos.x, pos.y, pos.z));
      S.targetPositions.push(new THREE.Vector3(pos.x, pos.y, pos.z));

      // Translation only: orientation is applied in the vertex shader.
      S.instancedMesh.setMatrixAt(i, S.dummy.matrix.makeTranslation(pos.x, pos.y, pos.z));

      uvOffsets[i * 2] = item.uvOffset[0];
      uvOffsets[i * 2 + 1] = item.uvOffset[1];
      atlasIndices[i] = item.atlasIndex;

      const aspect = item.aspect > 0 ? item.aspect : 1.0;
      aspects[i] = aspect;
      S.quadHalf[i * 2] = (IMAGE_SIZE / 2) * Math.min(1, aspect);
      S.quadHalf[i * 2 + 1] = (IMAGE_SIZE / 2) * Math.min(1, 1 / aspect);

      S.imageDataMap.set(i, {
        filename: item.filename,
        url: item.url,
        metadata: item.metadata,
        dominantColor: item.dominantColor,
        caption: item.caption,
        keywords: item.keywords,
        tags: item.tags,
        caption_confidence: item.caption_confidence
      });
    });

    geometry.setAttribute('aUvOffset', new THREE.InstancedBufferAttribute(uvOffsets, 2));
    geometry.setAttribute('aAtlasIndex', new THREE.InstancedBufferAttribute(atlasIndices, 1));
    geometry.setAttribute('aUseHires', new THREE.InstancedBufferAttribute(useHires, 1));
    geometry.setAttribute('aDim', new THREE.InstancedBufferAttribute(dim, 1));
    geometry.setAttribute('aTrailOpacity', new THREE.InstancedBufferAttribute(trailOpacity, 1));
    geometry.setAttribute('aAspect', new THREE.InstancedBufferAttribute(aspects, 1));

    S.scene.add(S.instancedMesh);
    recalculateTargets();
    // The very first layout lands settled: the app opens on its 2D map rather
    // than morphing out of the 3D coordinates the mesh was built with.
    snapToLayout();

  } catch (err) {
    console.error('Error loading catalog data:', err);
    showLoadError(`
      <div class="error-title">${t('error.loadTitle')}</div>
      <div class="error-message">${err.message}</div>
      <div class="error-hint">${t('error.loadHint')}</div>
    `);
    throw err;
  }

  return true;
}
