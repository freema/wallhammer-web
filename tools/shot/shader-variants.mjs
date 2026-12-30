// The page variants of the shader check (`shader-check.mjs --variants`): pages that make programs the default pages
// of the examples do not. Each is an example's name or a page file of one, optionally with the `#hash` that turns a
// mode on. A variant belongs here only while it makes programs of its own: run the check with `--variants` and read
// the `(N new)` of its line; a variant with 0 new adds nothing and is left out.

export const SHADER_VARIANTS = [
  // Painted surfaces writing the other depth encodings read by the ink pass.
  'bellhaven#depth=reversed',
  'bellhaven#depth=logarithmic',
  // The second page of the example: its own small set of programs.
  'endless/sphere.html',
  // The far strip of the ground and the damaged cells.
  'endless#strip=1',
  'endless#dmg=1',
  // Cascaded shadows and the other depth mappings change the lighting and depth parts of nearly every program.
  'endless#shadows=cascades',
  'endless#depth=reversed',
  'endless#depth=logarithmic',
  // Without the cloud volume the sky and the lighting are built from other parts.
  'endless#vol=0',
  // Without the atmosphere, and with the logarithmic depth (the page's default is the reversed one).
  'planet#atm=0',
  'planet#depth=logarithmic',
  // Octahedral normals of the ground: their own colour programs, alone and with the extra channel's vertex hook.
  'planet#normals=oct16',
  'planet#normals=oct16&extra=lift',
  // The ground's lift hook that reads the cover (liftCover): its own colour and shadow programs.
  'planet#canopy=cover',
  // Affine placements of one registered mesh: their own colour and shadow programs.
  'endless#affine=1',
  // The props with the dither of the fade (colour and shadow programs with the band).
  'endless#fade=1',
  // The cloud shadows computed per fragment instead of read from the texture.
  'fantasy-village#cs=0',
  // Bloom: the half-float main target, the chain's prefilter, down and up programs and the composite present.
  'fantasy-village#bloom=1&e=1',
  // The surfaces lit at the vertices with the other ways to receive shadows, and with the lookup of the cascades.
  'map#receive=soft',
  'map#receive=vertex',
  'map#receive=vertex&shadows=cascades',
  'map#shadows=cascades',
  // The fixed light and the statements at the end of the pixel shader.
  'map#lit=fixed',
  // Stepped diffuse lighting with sharp, filtered and disabled shadow lookups.
  'map#lit=toon',
  'map#lit=toon&receive=soft',
  'map#lit=toon&receive=none',
  // The picture shown by the device's plain copy instead of the palette pass, and the pass after bloom.
  'pixel-look#palette=0',
  'pixel-look#bloom=1',
];
